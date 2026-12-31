import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ObserverService } from '../observer/observer.service';
import { Project } from '../projects/project.entity';
import type { QaEnvironment } from '../qa-info/qa-info.util';
import { Task } from '../tasks/task.entity';
import { SaveGoalDto } from './dto/goal.dto';
import { GoalNote } from './goal-note.entity';
import { GoalsEventsService } from './goals-events.service';
import { GoalsService, Moved } from './goals.service';
import { clean, fingerprint, isNoise, MANY, ownFrame, routeOf, titleOf, worthABug, writesData } from './live-errors.util';

const INTERVAL_MS = 5 * 60_000;
/** Lines reach the Observer in batches, so the newest minutes are left for the next tick. */
const LAG_MS = 2 * 60_000;
/** The first read of a project. */
const FIRST_MS = 60 * 60_000;
/** The Observer keeps seven days. */
const KEPT_MS = 7 * 24 * 60 * 60_000;
const PAGES = 50;
const NEW_PER_HOUR = 5;
const OFTEN = 10;
const MANY_TITLE = 'Many different errors at once';
const AGENT = 'Live errors';

type LogLine = { ts: string; lineId?: string | null; message: string };

type Profile = {
  projectId: string;
  organizationId: string;
  environments: QaEnvironment[];
  updatedById: string | null;
};

/** One error as seen in this read. */
type Seen = { fingerprint: string; where: string; line: string; count: number; lastMs: number };

/** A row of `live_error_groups` after this read was added to it. */
type Group = Seen & { total: number; taskId: string | null; firstLine: string };

type Writer = { userId: string; orgId: string; project: Project };

const stamp = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const SEEN = /^Seen \d+ times?\. Last seen .*$/m;
const seenText = (count: number, ms: number) => `Seen ${count} ${count === 1 ? 'time' : 'times'}. Last seen ${stamp(ms)}.`;

@Injectable()
export class LiveErrorsScheduler implements OnModuleInit {
  private readonly logger = new Logger(LiveErrorsScheduler.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly observer: ObserverService,
    private readonly goals: GoalsService,
    private readonly events: GoalsEventsService,
  ) {}

  onModuleInit(): void {
    if (process.env.ARC_SKIP_TASK_BOOT_SWEEP !== '1') void this.tick();
    setInterval(() => void this.tick(), INTERVAL_MS);
  }

  async tick(now = Date.now()): Promise<void> {
    try {
      const profiles: Profile[] = await this.dataSource.query(
        `SELECT q.project_id AS "projectId", p.organization_id AS "organizationId",
                q.environments, q.updated_by_id AS "updatedById"
         FROM project_qa_profiles q JOIN projects p ON p.id = q.project_id WHERE q.live_errors`,
      );
      let unread: unknown;
      for (const profile of profiles) {
        try {
          await this.locked(profile.projectId, () => this.readProject(profile, now));
        } catch (error) {
          if (error instanceof Unread) unread ??= error.cause;
          else this.logger.error(`Live errors failed for project ${profile.projectId}`, error);
        }
      }
      // One line a tick, however many projects the Observer did not answer for.
      if (unread) this.logger.warn(`Live errors not read, the Observer did not answer: ${(unread as Error).message}`);
    } catch (error) {
      this.logger.error('Live errors tick failed', error);
    }
  }

  /** One API copy at a time reads a project; the others skip it. */
  private async locked(projectId: string, work: () => Promise<void>): Promise<void> {
    const runner = this.dataSource.createQueryRunner();
    const key = [`live-errors:${projectId}`];
    try {
      const [{ taken }] = await runner.query('SELECT pg_try_advisory_lock(hashtextextended($1, 1339)) AS taken', key);
      if (!taken) return;
      try {
        await work();
      } finally {
        await runner.query('SELECT pg_advisory_unlock(hashtextextended($1, 1339))', key);
      }
    } finally {
      await runner.release();
    }
  }

  private async readProject(profile: Profile, now: number): Promise<void> {
    const places = new Map<string, string>();
    for (const item of profile.environments) {
      if (!item.observerApp) continue;
      places.set(item.observerApp, `${item.name} (${new URL(item.url).host})`);
    }
    if (places.size === 0) return;

    const [row] = await this.dataSource.query(
      'SELECT live_errors_read_to AS "readTo" FROM project_qa_profiles WHERE project_id=$1',
      [profile.projectId],
    );
    const to = now - LAG_MS;
    const from = row.readTo ? Math.max(new Date(row.readTo).getTime() + 1, now - KEPT_MS) : to - FIRST_MS;
    if (from > to) return;

    const seen = new Map<string, Seen>();
    for (const [app, where] of places) {
      for (const line of await this.lines(app, from, to)) {
        if (isNoise(line.message)) continue;
        const key = fingerprint(line.message);
        if (!key) continue;
        const ms = Date.parse(line.ts);
        const group = seen.get(key);
        if (!group) {
          seen.set(key, { fingerprint: key, where, line: line.message, count: 1, lastMs: ms });
          continue;
        }
        group.count += 1;
        group.lastMs = Math.max(group.lastMs, ms);
        // The sample that decides alone is the one kept.
        if (!worthABug({ count: 1, lines: [group.line] }) && worthABug({ count: 1, lines: [line.message] })) {
          group.line = line.message;
        }
      }
    }

    // Counting and moving the reading point commit together: a restart neither skips nor counts twice.
    const groups = await this.dataSource.transaction(async (manager) => {
      const counted: Group[] = [];
      for (const item of seen.values()) {
        const [stored] = await manager.query(
          `INSERT INTO live_error_groups (project_id, fingerprint, count, first_line, last_seen_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (project_id, fingerprint) DO UPDATE
             SET count = live_error_groups.count + excluded.count,
                 last_seen_at = greatest(live_error_groups.last_seen_at, excluded.last_seen_at)
           RETURNING count, task_id, first_line`,
          [profile.projectId, item.fingerprint, item.count, cut(clean(item.line).split('\n')[0]), new Date(item.lastMs)],
        );
        counted.push({ ...item, total: stored.count, taskId: stored.task_id, firstLine: stored.first_line });
      }
      await manager.query('UPDATE project_qa_profiles SET live_errors_read_to=$2 WHERE project_id=$1 AND live_errors', [
        profile.projectId,
        new Date(to),
      ]);
      return counted;
    });
    if (groups.length) await this.raise(profile, groups.sort((a, b) => b.total - a.total));
  }

  /** Every error line of one app between two instants, newest first. */
  private async lines(app: string, from: number, to: number): Promise<LogLine[]> {
    const all: LogLine[] = [];
    let before: { beforeMs: string; beforeId?: string } | undefined;
    // ponytail: at most 50 000 lines a read, the oldest are left out; a grouped Observer query if a site logs more.
    for (let page = 0; page < PAGES; page += 1) {
      let answer: { lines: LogLine[]; hasMore: boolean };
      try {
        answer = (await this.observer.search({
          app,
          level: 'error',
          fromMs: String(from),
          toMs: String(to),
          limit: '1000',
          ...before,
        })) as typeof answer;
      } catch (error) {
        throw new Unread(error);
      }
      // Log text is untrusted: a cap keeps one huge line from stalling the pattern matching.
      all.push(...answer.lines.map((line) => ({ ...line, message: line.message.slice(0, 4000) })));
      const last = answer.lines[answer.lines.length - 1];
      if (!answer.hasMore || !last) return all;
      before = { beforeMs: String(Date.parse(last.ts)), ...(last.lineId && { beforeId: last.lineId }) };
    }
    this.logger.warn(`Live errors of ${app}: more than ${PAGES * 1000} lines, the oldest were left out`);
    return all;
  }

  /** Creates the bug of each error that deserves one, or adds to the one it has. */
  private async raise(profile: Profile, groups: Group[]): Promise<void> {
    // Goals are written as a member: the one who saved the QA info, when still one.
    const [member] = await this.dataSource.query(
      'SELECT user_id AS "userId" FROM project_members WHERE project_id=$1 ORDER BY (user_id = $2) DESC NULLS LAST, created_at LIMIT 1',
      [profile.projectId, profile.updatedById],
    );
    if (!member) return;
    const project = await this.dataSource.getRepository(Project).findOneByOrFail({ id: profile.projectId });
    const writer = { userId: member.userId, orgId: profile.organizationId, project };

    const [{ made }] = await this.dataSource.query(
      `SELECT count(*)::int AS made FROM live_error_groups g JOIN tasks t ON t.id = g.task_id
       WHERE g.project_id=$1 AND g.fingerprint <> $2 AND t.created_at > now() - interval '1 hour'`,
      [profile.projectId, MANY],
    );
    let left = NEW_PER_HOUR - made;
    const over: Group[] = [];
    for (const group of groups) {
      if (group.taskId) {
        await this.seenAgain(writer, group);
        continue;
      }
      if (!worthABug({ count: group.total, lines: [group.firstLine, group.line] })) continue;
      if (left <= 0) {
        over.push(group);
        continue;
      }
      left -= 1;
      const why = writesData(group.line) ? 'It fails while data is being saved.' : group.total >= OFTEN ? 'It happens often.' : null;
      await this.create(writer, group.fingerprint, this.bugOf(group), why);
    }
    if (over.length) await this.overflow(writer, over);
  }

  private bugOf(group: Group): SaveGoalDto {
    const sample = clean(group.line);
    const route = routeOf(sample);
    const frame = ownFrame(sample);
    return {
      title: titleOf(group.line),
      objective: [
        `Where: ${group.where}${route ? `, ${route.method} ${route.path}` : ''}`,
        `The server said: ${cut(sample.split('\n')[0])}`,
        frame && `Code: ${cut(frame)}`,
        seenText(group.total, group.lastMs),
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }

  private async create(writer: Writer, key: string, bug: SaveGoalDto, why: string | null): Promise<void> {
    const [card] = await this.goals.save(writer.userId, writer.orgId, writer.project.id, [
      { ...bug, kind: 'bug', addedBy: 'ai', place: 'new' },
    ]);
    // ponytail: a crash between these two statements makes the bug again; one transaction if `save` ever takes a manager.
    await this.dataSource.query('UPDATE live_error_groups SET task_id=$3 WHERE project_id=$1 AND fingerprint=$2', [
      writer.project.id,
      key,
      card.id,
    ]);
    if (!why) return;
    await this.dataSource.getRepository(Task).update(card.id, { goalSuggestion: { place: 'next', size: 'small', why } });
    this.events.goal(writer.project.id, card.id);
  }

  /** The error has a bug: keep its count current, and open it again when it came back. */
  private async seenAgain(writer: Writer, group: Pick<Group, 'taskId' | 'total' | 'lastMs'>): Promise<void> {
    const tasks = this.dataSource.getRepository(Task);
    const task = await tasks.findOneBy({ id: group.taskId!, projectId: writer.project.id });
    // Dropped by the person: counted, never raised again.
    if (!task || task.goalPlace === 'dropped') return;
    const objective = task.goalObjective?.replace(SEEN, () => seenText(group.total, group.lastMs));
    if (task.goalStage !== 'done') {
      if (objective && objective !== task.goalObjective) {
        await this.goals.save(writer.userId, writer.orgId, writer.project.id, [{ id: task.id, objective }]);
      }
      return;
    }
    // Lines written before the goal was done are not a return.
    const [{ back }] = await this.dataSource.query(
      'SELECT updated_at::timestamptz < $2::timestamptz AS back FROM tasks WHERE id=$1',
      [task.id, new Date(group.lastMs)],
    );
    if (back) await this.reopen(writer, task.id, objective ?? null);
  }

  private async reopen(writer: Writer, goalId: string, objective: string | null): Promise<void> {
    const moved: Moved[] = [];
    await this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [writer.project.id]);
      const task = await this.goals.goalRow(manager, writer.project.id, goalId);
      const previous = task.status;
      await this.goals.applyStage(manager, task, 'backlog');
      // An archived goal would come back out of sight.
      Object.assign(task, { goalPlace: 'new', goalObjective: objective, archivedInCycleId: null });
      await manager.save(task);
      await manager.save(manager.create(GoalNote, { taskId: goalId, kind: 'step', agent: AGENT, body: { text: 'Came back' } }));
      if (task.status !== previous) moved.push({ task, previous });
    });
    await this.goals.announce(writer.userId, writer.orgId, writer.project, moved);
    this.events.goal(writer.project.id, goalId);
  }

  /** Past the hourly limit every other new error shares one bug. */
  private async overflow(writer: Writer, over: Group[]): Promise<void> {
    const count = over.reduce((sum, group) => sum + group.count, 0);
    const lastMs = Math.max(...over.map((group) => group.lastMs));
    const [row] = await this.dataSource.query(
      `INSERT INTO live_error_groups (project_id, fingerprint, count, first_line, last_seen_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (project_id, fingerprint) DO UPDATE
         SET count = live_error_groups.count + excluded.count, last_seen_at = excluded.last_seen_at
       RETURNING count, task_id`,
      [writer.project.id, MANY, count, MANY_TITLE, new Date(lastMs)],
    );
    if (row.task_id) {
      await this.seenAgain(writer, { taskId: row.task_id, total: row.count, lastMs });
      return;
    }
    await this.create(writer, MANY, {
      title: MANY_TITLE,
      objective: [
        `Where: ${[...new Set(over.map((group) => group.where))].join(', ')}`,
        `The server said: more than ${NEW_PER_HOUR} different errors in one hour. Among them:`,
        ...over.slice(0, 5).map((group) => `- ${titleOf(group.line)}`),
        seenText(row.count, lastMs),
      ].join('\n'),
    }, 'Several parts of the site are failing.');
  }
}

class Unread extends Error {
  constructor(readonly cause: unknown) {
    super('Observer not read');
  }
}

const cut = (text: string) => (text.length > 300 ? `${text.slice(0, 299)}…` : text);
