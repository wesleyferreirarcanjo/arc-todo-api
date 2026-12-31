// Brings every old card of one project over to goals. Only goal fields and goal rows are
// written, with plain SQL, so no old text and no updated_at ever changes.
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { isDeepStrictEqual } from 'node:util';
import { DataSource, EntityManager } from 'typeorm';
import { formatTaskDisplayId } from '../../common/utils/acronym.util';
import { appError } from '../../errors/app-errors';
import { ProjectAccessService } from '../../projects/project-access.service';
import { TaskStatus } from '../../tasks/task.enums';
import { stageAfterStatus } from '../goal-stage.util';
import { GoalFill, goalFromTask, GoalSourceTask } from './goal-from-task.util';

export interface ImportReport {
  cards: number;
  goals: number;
  jobs: number;
  archived: number;
  byStage: Record<string, number>;
  waitingForCheck: number;
  /** At most UNCLEAR_MAX entries, open work first; `unclearTotal` counts all of them. */
  unclear: { taskId: string; displayId: string; title: string; why: string }[];
  unclearTotal: number;
  deletedPictures: number;
  /** Cards that run would fill, or has filled. */
  changed: number;
  /** Systems and features that run would create, or has created, from the product map. */
  systems: number;
}

export interface SwitchState {
  goalsSince: Date | null;
  /** Open cards of the old board, and how many of them are the same open work in Goals. */
  cardsBefore: number;
  goalsAfter: number;
  missing: { taskId: string; displayId: string; title: string; why: string }[];
  /** Cards a run of the import would still fill. */
  toBring: number;
  /** The newest import that can still be undone. */
  importId: string | null;
}

const PAGE = 500;
export const UNCLEAR_MAX = 200;
const AGENT = 'import';

// Goal fields an import writes, then the ones it only watches to know a card moved on.
const WRITTEN = [
  'goal_stage', 'goal_place', 'goal_size', 'goal_objective', 'goal_limits', 'goal_suggestion', 'stopped',
] as const;
const WATCHED = [...WRITTEN, 'system_id', 'feature_id', 'goal_position'] as const;
const JSON_FIELDS = new Set<string>(['goal_limits', 'goal_suggestion']);

type Fields = Record<(typeof WATCHED)[number], any>;
interface CardRef {
  id: string;
  parentTaskId: string | null;
  taskNumber: number;
  title: string;
  status: TaskStatus;
  archivedInCycleId: string | null;
}
type Card = CardRef & GoalSourceTask & Fields & { held: boolean };

interface Change {
  card: Card;
  before: Fields;
  after: Fields;
  lines: GoalFill['lines'];
  note: GoalFill['handoff'];
}

interface NewSystem {
  name: string;
  about: string | null;
  mapId: string;
  recordId: string;
  /** Record id of the module above a feature. */
  parent: string | null;
}

const pick = (row: Fields, keys: readonly (keyof Fields)[]) =>
  Object.fromEntries(keys.map((key) => [key, row[key]])) as Fields;

const CARD_SQL = `SELECT id, parent_task_id AS "parentTaskId", task_number AS "taskNumber", title, status,
  archived_in_cycle_id AS "archivedInCycleId", criticity, description,
  business_description AS "businessDescription", plan_code_description AS "planCodeDescription",
  test_description AS "testDescription", qa_checklist_state AS "qaChecklistState",
  is_bug AS "isBug", bug_reason AS "bugReason", ${WATCHED.join(', ')},
  COALESCE(held_until > now(), false) AS held
  FROM tasks WHERE id = ANY($1) ORDER BY task_number, id`;

/** A card's goal fields after the import: only what is empty or still at its default is filled. */
function filled(card: Card, fill: GoalFill, isJob: boolean, busy: boolean): Fields {
  const next = pick(card, WATCHED);
  // An archived card's stage comes from the status it was archived with, not from anyone.
  const untouchedStage =
    card.goal_place === null &&
    (card.goal_stage === 'backlog' || (!!card.archivedInCycleId && !busy)) &&
    !(fill.stage === 'ready' && busy);
  if (untouchedStage) next.goal_stage = fill.stage;
  if (card.goal_objective === null) next.goal_objective = fill.objective;
  if (!card.goal_limits.length) next.goal_limits = fill.limits;
  if (next.goal_stage === 'running' && !busy) next.stopped = true;
  if (!isJob && next.goal_stage === 'backlog') {
    next.goal_place ??= 'new';
    next.goal_size ??= fill.size;
    next.goal_suggestion ??= fill.suggestion;
  }
  return next;
}

@Injectable()
export class GoalImportService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly access: ProjectAccessService,
  ) {}

  /** Writes nothing: the transaction is read only. */
  async preview(userId: string, orgId: string, projectId: string): Promise<ImportReport> {
    const acronym = await this.project(userId, orgId, projectId);
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      await manager.query('SET TRANSACTION READ ONLY');
      return (await this.plan(manager, projectId, acronym, async () => {})).report;
    });
  }

  async run(userId: string, orgId: string, projectId: string): Promise<ImportReport & { importId: string | null }> {
    const acronym = await this.project(userId, orgId, projectId);
    return this.db.transaction(async (manager) => {
      await this.lock(manager, projectId);
      let importId: string | null = null;
      const start = async () => {
        if (importId) return importId;
        const [row] = await manager.query(
          `INSERT INTO goal_imports (project_id, created_by_id, report) VALUES ($1, $2, '{}') RETURNING id`,
          [projectId, userId],
        );
        return (importId = row.id as string);
      };
      // Cards are written page by page, while their page is in hand.
      const { report, systems } = await this.plan(manager, projectId, acronym, async (changes) => {
        for (const change of changes) await this.write(manager, await start(), change);
      });
      const createdSystems = systems.length ? await this.writeSystems(manager, projectId, systems) : [];
      if (createdSystems.length) await start();
      if (importId) {
        await manager.query('UPDATE goal_imports SET report = $2::jsonb WHERE id = $1', [
          importId,
          JSON.stringify({ ...report, createdSystems }),
        ]);
      }
      return { ...report, importId };
    });
  }

  /** Puts back every card that still holds exactly what the import left on it. */
  async undo(userId: string, orgId: string, projectId: string, importId: string) {
    await this.project(userId, orgId, projectId);
    return this.db.transaction(async (manager) => {
      await this.lock(manager, projectId);
      const [project] = await manager.query('SELECT goals_since AS since FROM projects WHERE id = $1', [projectId]);
      if (project.since) throw appError('GOAL_IMPORT_ON_GOALS');
      const [run] = await manager.query(
        'SELECT report, undone_at FROM goal_imports WHERE id = $1 AND project_id = $2 FOR UPDATE',
        [importId, projectId],
      );
      if (!run) throw appError('GOAL_IMPORT_NOT_FOUND');
      if (run.undone_at) throw appError('GOAL_IMPORT_UNDONE');
      const items: { task_id: string; before: any; after: any }[] = await manager.query(
        'SELECT task_id, before, after FROM goal_import_items WHERE import_id = $1',
        [importId],
      );
      let restored = 0;
      let kept = 0;
      for (const item of items) {
        const [card] = await manager.query(CARD_SQL, [[item.task_id]]);
        const now = await this.rows(manager, item.task_id);
        // A card an agent or a person worked on since keeps everything, so its finish line stays whole.
        if (card.held || !isDeepStrictEqual({ fields: pick(card, WATCHED), ...now }, item.after.state)) {
          kept += 1;
          continue;
        }
        await this.setFields(manager, item.task_id, item.before);
        await manager.query(`DELETE FROM goal_lines WHERE id = ANY($1) AND source = 'import'`, [item.after.lineIds]);
        await manager.query('DELETE FROM goal_notes WHERE id = ANY($1)', [item.after.noteIds]);
        await manager.query('DELETE FROM goal_import_items WHERE import_id = $1 AND task_id = $2', [
          importId,
          item.task_id,
        ]);
        restored += 1;
      }
      await this.removeSystems(manager, run.report.createdSystems ?? []);
      await manager.query('UPDATE goal_imports SET undone_at = now() WHERE id = $1', [importId]);
      return { restored, kept };
    });
  }

  async switchState(userId: string, orgId: string, projectId: string): Promise<SwitchState> {
    const acronym = await this.project(userId, orgId, projectId);
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      await manager.query('SET TRANSACTION READ ONLY');
      return this.readiness(manager, projectId, acronym);
    });
  }

  /** Refused while any open card would be lost from sight or shown differently, or an agent holds one. */
  async switchOn(userId: string, orgId: string, projectId: string) {
    const acronym = await this.project(userId, orgId, projectId);
    return this.db.transaction(async (manager) => {
      await this.lock(manager, projectId);
      const { cardsBefore, goalsAfter, missing } = await this.readiness(manager, projectId, acronym);
      if (missing.length) throw appError('GOAL_SWITCH_BLOCKED');
      // Plain SQL: switching changes nothing else of the project.
      await manager.query('UPDATE projects SET goals_since = COALESCE(goals_since, now()) WHERE id = $1', [projectId]);
      return { cardsBefore, goalsAfter };
    });
  }

  /** Back to the old board. Both boards read the same rows, so nothing has to be moved. */
  async switchOff(userId: string, orgId: string, projectId: string) {
    const acronym = await this.project(userId, orgId, projectId);
    return this.db.transaction(async (manager) => {
      await this.lock(manager, projectId);
      await manager.query('UPDATE projects SET goals_since = NULL WHERE id = $1', [projectId]);
      const { cardsBefore, goalsAfter } = await this.readiness(manager, projectId, acronym);
      return { cardsBefore, goalsAfter };
    });
  }

  private async readiness(manager: EntityManager, projectId: string, acronym: string): Promise<SwitchState> {
    const pending = new Set<string>();
    await this.plan(manager, projectId, acronym, async (changes) => {
      for (const change of changes) pending.add(change.card.id);
    });
    // Open on either board, or held by an agent.
    const rows = await manager.query(
      `SELECT t.id, t.task_number AS "taskNumber", t.title, t.status, t.goal_stage AS stage,
         COALESCE(t.held_until > now(), false) AS held,
         t.parent_task_id IS NOT NULL AND (p.id IS NULL OR p.parent_task_id IS NOT NULL
           OR p.archived_in_cycle_id IS NOT NULL OR p.status = 'done') AS hidden
       FROM tasks t LEFT JOIN tasks p ON p.id = t.parent_task_id AND p.project_id = t.project_id
       WHERE t.project_id = $1 AND (COALESCE(t.held_until > now(), false)
         OR (t.archived_in_cycle_id IS NULL AND (t.status <> 'done' OR t.goal_stage <> 'done')))
       ORDER BY t.task_number, t.id`,
      [projectId],
    );
    let cardsBefore = 0;
    let goalsAfter = 0;
    const missing: SwitchState['missing'] = [];
    for (const row of rows) {
      const open = row.status !== TaskStatus.DONE;
      const why = row.held
        ? 'An agent is working on it'
        : stageAfterStatus(row.stage, row.status) !== row.stage
          ? 'The old board and Goals show a different state'
          : open && row.hidden
            ? 'Would not be seen in Goals: its main card is finished, elsewhere or itself a job'
            : open && pending.has(row.id)
              ? 'Not brought over yet'
              : null;
      if (open) cardsBefore += 1;
      if (open && !why) goalsAfter += 1;
      if (why) {
        missing.push({
          taskId: row.id,
          displayId: formatTaskDisplayId(acronym, row.taskNumber),
          title: row.title,
          why,
        });
      }
    }
    const [project] = await manager.query('SELECT goals_since AS since FROM projects WHERE id = $1', [projectId]);
    const [last] = await manager.query(
      'SELECT id FROM goal_imports WHERE project_id = $1 AND undone_at IS NULL ORDER BY created_at DESC, id LIMIT 1',
      [projectId],
    );
    return {
      goalsSince: project.since,
      cardsBefore,
      goalsAfter,
      missing,
      toBring: pending.size,
      importId: last?.id ?? null,
    };
  }

  private async project(userId: string, orgId: string, projectId: string): Promise<string> {
    await this.access.assertAdmin(userId);
    const project = await this.access.assertProjectAccess(userId, projectId);
    if (project.organizationId !== orgId) throw appError('PROJ_NOT_FOUND');
    return project.acronym;
  }

  /** One import or undo at a time per project, and the old board waits while its rows are read and written. */
  private async lock(manager: EntityManager, projectId: string) {
    await manager.query('SELECT id FROM projects WHERE id = $1 FOR NO KEY UPDATE', [projectId]);
    await manager.query('SELECT count(*) FROM (SELECT 1 FROM tasks WHERE project_id = $1 ORDER BY id FOR UPDATE) t', [
      projectId,
    ]);
  }

  private async plan(
    manager: EntityManager,
    projectId: string,
    acronym: string,
    apply: (changes: Change[]) => Promise<void>,
  ) {
    const refs: CardRef[] = await manager.query(
      `SELECT id, parent_task_id AS "parentTaskId", task_number AS "taskNumber", title, status,
         archived_in_cycle_id AS "archivedInCycleId" FROM tasks WHERE project_id = $1 ORDER BY task_number, id`,
      [projectId],
    );
    const byId = new Map(refs.map((ref) => [ref.id, ref]));
    const childrenOf = new Map<string, CardRef[]>();
    for (const ref of refs) {
      if (!ref.parentTaskId) continue;
      childrenOf.set(ref.parentTaskId, [...(childrenOf.get(ref.parentTaskId) ?? []), ref]);
    }
    const ids = async (sql: string) =>
      new Set<string>((await manager.query(sql, [projectId])).map((row: { id: string }) => row.id));
    const imported = await ids(
      `SELECT i.task_id AS id FROM goal_import_items i JOIN tasks t ON t.id = i.task_id WHERE t.project_id = $1`,
    );
    const lined = await ids(
      `SELECT DISTINCT l.task_id AS id FROM goal_lines l JOIN tasks t ON t.id = l.task_id WHERE t.project_id = $1`,
    );
    // Goals agents or people already work on in the new system: they are not old cards left behind.
    const native = await ids(
      `SELECT t.id FROM tasks t WHERE t.project_id = $1 AND (
         EXISTS (SELECT 1 FROM goal_notes n WHERE n.task_id = t.id)
         OR EXISTS (SELECT 1 FROM goal_needs d WHERE d.task_id = t.id)
         OR EXISTS (SELECT 1 FROM goal_lines l WHERE l.task_id = t.id AND l.source = 'goal'))`,
    );
    const [{ count: deletedPictures }] = await manager.query(
      `SELECT count(*)::int AS count FROM tasks t WHERE t.project_id = $1 AND t.archived_in_cycle_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM board_cycle_history_entries h WHERE h.task_id = t.id)
         AND NOT EXISTS (SELECT 1 FROM task_evidence e WHERE e.task_id = t.id)`,
      [projectId],
    );

    // Jobs of a goal written in the new system are new too.
    const written = await ids(
      `SELECT DISTINCT l.task_id AS id FROM goal_lines l JOIN tasks t ON t.id = l.task_id
       WHERE t.project_id = $1 AND l.source = 'goal'`,
    );

    const report: ImportReport = {
      cards: refs.length,
      goals: 0,
      jobs: 0,
      archived: 0,
      byStage: {},
      waitingForCheck: 0,
      unclear: [],
      unclearTotal: 0,
      deletedPictures,
      changed: 0,
      systems: 0,
    };
    const unclear: (ImportReport['unclear'][number] & { open: boolean; number: number })[] = [];
    const display = (number: number) => formatTaskDisplayId(acronym, number);

    for (let start = 0; start < refs.length; start += PAGE) {
      const cards: Card[] = await manager.query(CARD_SQL, [refs.slice(start, start + PAGE).map((ref) => ref.id)]);
      const changes: Change[] = [];
      for (const card of cards) {
        const isJob = !!card.parentTaskId;
        const children = (childrenOf.get(card.id) ?? []) as unknown as GoalSourceTask[];
        const fill = goalFromTask(card, children);
        const done = imported.has(card.id);
        const before = pick(card, WATCHED);
        const busy = card.held || native.has(card.id) || written.has(card.parentTaskId ?? '');
        const after = done ? before : filled(card, fill, isJob, busy);

        report[isJob ? 'jobs' : 'goals'] += 1;
        if (card.archivedInCycleId) report.archived += 1;
        report.byStage[after.goal_stage] = (report.byStage[after.goal_stage] ?? 0) + 1;
        if (!card.archivedInCycleId && [TaskStatus.DEV_TEST, TaskStatus.QA_TEST].includes(card.status)) {
          report.waitingForCheck += 1;
        }

        // A job has no objective or finish line of its own, so it is unclear only by its place.
        const why = isJob ? [] : [...fill.unclear];
        const parent = card.parentTaskId ? byId.get(card.parentTaskId) : undefined;
        if (card.parentTaskId && !parent) why.push('Main card is in another project');
        if (parent?.parentTaskId) why.push(`Job of a job, under ${display(parent.taskNumber)}`);
        const open = card.status !== TaskStatus.DONE && !card.archivedInCycleId;
        const parentDone = !!parent && (parent.status === TaskStatus.DONE || !!parent.archivedInCycleId);
        if (parent && parentDone && open) why.push(`Open job in the finished goal ${display(parent.taskNumber)}`);
        if (fill.stage === 'ready') why.push('Work already started in a To Do card');
        if (why.length) {
          unclear.push({
            taskId: card.id,
            displayId: display(card.taskNumber),
            title: card.title,
            why: why.join('; '),
            open,
            number: card.taskNumber,
          });
        }

        if (done) continue;
        const lines = isJob || lined.has(card.id) ? [] : fill.lines;
        // An agent already working on a card writes its own notes.
        const note = busy ? null : fill.handoff;
        if (!lines.length && !note && isDeepStrictEqual(before, after)) continue;
        report.changed += 1;
        changes.push({ card, before, after, lines, note });
      }
      await apply(changes);
    }

    report.unclearTotal = unclear.length;
    report.unclear = unclear
      .sort((a, b) => Number(b.open) - Number(a.open) || a.number - b.number)
      .slice(0, UNCLEAR_MAX)
      .map(({ open, number, ...entry }) => entry);

    const systems = await this.newSystems(manager, projectId);
    report.systems = systems.length;
    return { report, systems };
  }

  private async setFields(manager: EntityManager, taskId: string, fields: Fields) {
    const sets = WRITTEN.map((key, i) => `${key} = $${i + 2}${JSON_FIELDS.has(key) ? '::jsonb' : ''}`);
    await manager.query(`UPDATE tasks SET ${sets.join(', ')} WHERE id = $1`, [
      taskId,
      ...WRITTEN.map((key) =>
        JSON_FIELDS.has(key) && fields[key] !== null ? JSON.stringify(fields[key]) : fields[key],
      ),
    ]);
  }

  /** Every goal row of a card, as compared before an undo. */
  private async rows(manager: EntityManager, taskId: string) {
    return {
      lines: await manager.query(
        'SELECT id, position, text, done, proof FROM goal_lines WHERE task_id = $1 ORDER BY id',
        [taskId],
      ),
      notes: await manager.query('SELECT id, body FROM goal_notes WHERE task_id = $1 ORDER BY id', [taskId]),
      needs: await manager.query('SELECT id, state FROM goal_needs WHERE task_id = $1 ORDER BY id', [taskId]),
    };
  }

  private async write(manager: EntityManager, importId: string, { card, before, after, lines, note }: Change) {
    await this.setFields(manager, card.id, after);
    const lineIds: string[] = [];
    for (const [position, line] of lines.entries()) {
      const [row] = await manager.query(
        `INSERT INTO goal_lines (task_id, position, text, done, proof, source)
         VALUES ($1, $2, $3, $4, $5::jsonb, 'import') RETURNING id`,
        [card.id, position, line.text, line.done, line.proof && JSON.stringify(line.proof)],
      );
      lineIds.push(row.id);
    }
    const noteIds: string[] = [];
    if (note) {
      const [row] = await manager.query(
        `INSERT INTO goal_notes (task_id, kind, agent, body) VALUES ($1, 'handoff', $2, $3::jsonb) RETURNING id`,
        [card.id, AGENT, JSON.stringify(note)],
      );
      noteIds.push(row.id);
    }
    await manager.query(
      'INSERT INTO goal_import_items (import_id, task_id, before, after) VALUES ($1, $2, $3::jsonb, $4::jsonb)',
      [
        importId,
        card.id,
        JSON.stringify(before),
        JSON.stringify({ state: { fields: after, ...(await this.rows(manager, card.id)) }, lineIds, noteIds }),
      ],
    );
  }

  /** Modules of the product maps become systems and their features become features, once. */
  // ponytail: matched by map record only, so a system typed by hand with the same name is not reused.
  private async newSystems(manager: EntityManager, projectId: string): Promise<NewSystem[]> {
    const maps: { map_id: string; name: string }[] = await manager.query(
      'SELECT map_id, name FROM project_products WHERE project_id = $1',
      [projectId],
    );
    const records: { map_id: string; id: string; kind: string; parent_id: string | null; title: string }[] =
      await manager.query(
        `SELECT map_id, id, kind, parent_id, title FROM project_product_records
         WHERE project_id = $1 AND kind IN ('module', 'feature') ORDER BY map_id, id`,
        [projectId],
      );
    const existing: { map_id: string | null; record_id: string | null; parent_id: string | null; name: string }[] =
      await manager.query('SELECT map_id, record_id, parent_id, name FROM project_systems WHERE project_id = $1', [
        projectId,
      ]);
    const key = (mapId: string | null, recordId: string | null) => `${mapId}\n${recordId}`;
    const made = new Set(existing.map((row) => key(row.map_id, row.record_id)));
    const modules = new Set(records.filter((r) => r.kind === 'module').map((r) => key(r.map_id, r.id)));
    const mapName = new Map(maps.map((map) => [map.map_id, map.name]));
    return records
      .filter(
        (r) =>
          !made.has(key(r.map_id, r.id)) &&
          (r.kind === 'module' || modules.has(key(r.map_id, r.parent_id))),
      )
      .sort((a, b) => Number(a.kind === 'feature') - Number(b.kind === 'feature'))
      .map((r) => ({
        name: r.title,
        about: r.kind === 'module' && maps.length > 1 ? (mapName.get(r.map_id) ?? null) : null,
        mapId: r.map_id,
        recordId: r.id,
        parent: r.kind === 'feature' ? r.parent_id : null,
      }));
  }

  private async writeSystems(manager: EntityManager, projectId: string, systems: NewSystem[]) {
    const created: { id: string; name: string; about: string | null }[] = [];
    for (const [order, system] of systems.entries()) {
      let parentId: string | null = null;
      if (system.parent) {
        const [parent] = await manager.query(
          'SELECT id FROM project_systems WHERE project_id = $1 AND map_id = $2 AND record_id = $3',
          [projectId, system.mapId, system.parent],
        );
        parentId = parent.id;
      }
      const [row] = await manager.query(
        `INSERT INTO project_systems (project_id, parent_id, name, about, sort_order, map_id, record_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [projectId, parentId, system.name, system.about, order, system.mapId, system.recordId],
      );
      created.push({ id: row.id, name: system.name, about: system.about });
    }
    return created;
  }

  /** Features first. A system someone renamed, filled or gave a rule stays. */
  private async removeSystems(manager: EntityManager, created: { id: string; name: string; about: string | null }[]) {
    for (const system of [...created].reverse()) {
      await manager.query(
        `DELETE FROM project_systems s WHERE s.id = $1 AND s.name = $2 AND s.about IS NOT DISTINCT FROM $3
           AND NOT EXISTS (SELECT 1 FROM project_systems c WHERE c.parent_id = s.id)
           AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.system_id = s.id OR t.feature_id = s.id)
           AND NOT EXISTS (SELECT 1 FROM system_rules r WHERE r.system_id = s.id)`,
        [system.id, system.name, system.about],
      );
    }
  }
}
