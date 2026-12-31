// The only place that maps goal stage and old task status to each other.
import { TaskStatus } from '../tasks/task.enums';

export type GoalStage = 'backlog' | 'discuss' | 'ready' | 'running' | 'done';
export type Place = 'new' | 'next' | 'later' | 'dropped';
export type Size = 'small' | 'medium' | 'large';

/** A goal write sets the stage and derives the status from it. */
export function statusOfStage(stage: GoalStage, openApprove: boolean): TaskStatus {
  if (stage === 'done') return TaskStatus.DONE;
  if (stage !== 'running') return TaskStatus.TODO;
  return openApprove ? TaskStatus.QA_TEST : TaskStatus.IN_PROGRESS;
}

/** An old status write keeps the status as sent and derives the stage from it. */
export function stageAfterStatus(current: GoalStage, status: TaskStatus): GoalStage {
  if (status === TaskStatus.DONE) return 'done';
  if (status !== TaskStatus.TODO) return 'running';
  return current === 'running' || current === 'done' ? 'ready' : current;
}

if (require.main === module) {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  const { TODO, IN_PROGRESS, DEV_TEST, QA_TEST, DONE } = TaskStatus;

  const statuses: Array<[GoalStage, TaskStatus, TaskStatus]> = [
    // stage, without an open approve, with one
    ['backlog', TODO, TODO],
    ['discuss', TODO, TODO],
    ['ready', TODO, TODO],
    ['running', IN_PROGRESS, QA_TEST],
    ['done', DONE, DONE],
  ];
  for (const [stage, plain, approve] of statuses) {
    assert.equal(statusOfStage(stage, false), plain, stage);
    assert.equal(statusOfStage(stage, true), approve, `${stage} with approve`);
  }

  const order = [TODO, IN_PROGRESS, DEV_TEST, QA_TEST, DONE];
  const stages: Record<GoalStage, GoalStage[]> = {
    // one column per status, in the order above
    backlog: ['backlog', 'running', 'running', 'running', 'done'],
    discuss: ['discuss', 'running', 'running', 'running', 'done'],
    ready: ['ready', 'running', 'running', 'running', 'done'],
    running: ['ready', 'running', 'running', 'running', 'done'],
    done: ['ready', 'running', 'running', 'running', 'done'],
  };
  for (const current of Object.keys(stages) as GoalStage[]) {
    order.forEach((status, i) =>
      assert.equal(stageAfterStatus(current, status), stages[current][i], `${current} after ${status}`),
    );
  }
  console.log('goal stage: ok');
}
