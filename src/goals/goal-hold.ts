// Holding and letting go of goal rows. Shared by the job routes and the agent heartbeat,
// so it takes the transaction and imports no service.
import { EntityManager } from 'typeorm';
import type { AgentRun } from '../agent-runs/agent-run.entity';
import type { Task } from '../tasks/task.entity';
import { HOLD_MS, STOPPED_REASON, takenRules, type RuleStep } from './goal-jobs.util';

/** The goal of the job, or of the second check, this run holds. */
export async function heldGoal(manager: EntityManager, runId: string): Promise<string | null> {
  const [row] = await manager.query(
    'SELECT COALESCE(parent_task_id, id) AS goal FROM tasks WHERE held_by_run_id=$1 ORDER BY held_until DESC LIMIT 1',
    [runId],
  );
  return row?.goal ?? null;
}

/** Renews what these runs still hold in the goal named by a call. */
export async function renewHolds(manager: EntityManager, runIds: string[], taskId: string): Promise<void> {
  if (!runIds.length) return;
  await manager.query(
    `UPDATE tasks SET held_until = now() + $3 * interval '1 millisecond'
     WHERE held_by_run_id = ANY($1::uuid[]) AND held_until > now()
       AND COALESCE(parent_task_id, id) = (SELECT COALESCE(parent_task_id, id) FROM tasks WHERE id=$2)`,
    [runIds, taskId, HOLD_MS],
  );
}

/** A working sign renews what its run still holds. */
export async function renewRunHolds(manager: EntityManager, runId: string): Promise<void> {
  await manager.query(
    `UPDATE tasks SET held_until = now() + $2 * interval '1 millisecond'
     WHERE held_by_run_id = $1 AND held_until > now()`,
    [runId, HOLD_MS],
  );
}

/**
 * The rules this goal's steps may not change now, each with the number of the goal that has it.
 * A goal that waits for another one owns no rule meanwhile: that other goal could need it to finish.
 */
export async function ruleHolds(manager: EntityManager, goal: Task): Promise<Map<string, number>> {
  const steps: RuleStep[] = await manager.query(
    `SELECT g.task_number AS number, g.goal_started_at AS "startedAt", g.goal_stage = 'running' AND NOT g.stopped
         AND NOT EXISTS (SELECT 1 FROM tasks w WHERE w.id = ANY(g.after_ids) AND w.goal_stage <> 'done') AS running,
       s.job_rules AS rules, COALESCE(s.held_until > now() AND s.goal_stage <> 'done', false) AS held
     FROM tasks s JOIN tasks g ON g.id = s.parent_task_id
     WHERE s.project_id = $1 AND g.id <> $2 AND g.goal_stage <> 'done' AND cardinality(s.job_rules) > 0`,
    [goal.projectId, goal.id],
  );
  const mine = { number: goal.taskNumber, startedAt: goal.goalStartedAt, running: goal.goalStage === 'running' };
  return takenRules(mine, steps);
}

/** Fills `jobTitle`, which a run carries when it is sent out. */
export async function withJobTitles(manager: EntityManager, runs: AgentRun[]): Promise<AgentRun[]> {
  const ids = runs.flatMap((run) => run.jobId ?? []);
  const rows: Array<{ id: string; title: string }> = ids.length
    ? await manager.query('SELECT id, title FROM tasks WHERE id = ANY($1::uuid[])', [ids])
    : [];
  const titles = new Map(rows.map((row) => [row.id, row.title]));
  for (const run of runs) run.jobTitle = titles.get(run.jobId ?? '') ?? null;
  return runs;
}

/** Gives back everything the run holds. An unfinished job waits again. */
export async function releaseHolds(manager: EntityManager, runId: string): Promise<void> {
  await manager.query(
    `UPDATE tasks SET held_by_run_id=NULL, held_until=NULL, goal_stage='ready', status='todo'
     WHERE held_by_run_id=$1 AND parent_task_id IS NOT NULL AND goal_stage <> 'done'`,
    [runId],
  );
  await manager.query('UPDATE tasks SET held_by_run_id=NULL, held_until=NULL WHERE held_by_run_id=$1', [runId]);
}

/**
 * A delivered Stop: the job is free, the goal waits for the person, and a note says why.
 * Changes `run`; the caller saves it. `run.jobId` stays, so the agent's last note is still taken.
 */
export async function applyStop(
  manager: EntityManager,
  run: AgentRun,
  goalId: string,
  agent: string,
  hasNote: boolean,
): Promise<void> {
  await releaseHolds(manager, run.id);
  await manager.query(`UPDATE tasks SET stopped=true WHERE id=$1 AND goal_stage <> 'done'`, [goalId]);
  if (!hasNote) {
    await manager.query(`INSERT INTO goal_notes (task_id, kind, agent, body) VALUES ($1, 'handoff', $2, $3)`, [
      goalId,
      agent,
      JSON.stringify({ done: STOPPED_REASON, next: run.step ? `Last step: ${run.step}`.slice(0, 1000) : '' }),
    ]);
  }
  if (run.state !== 'done') run.state = 'waiting';
  run.reason = STOPPED_REASON;
}
