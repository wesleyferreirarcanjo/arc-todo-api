// The text a person pastes to start goals, and what of them can run at the same time. No database access here.

export type StartTool = 'claude_code' | 'codex' | 'other';

export type StartGoal = {
  displayId: string;
  title: string;
  /** Every job is done and it waits for the second check. */
  check?: boolean;
};

const MAX_TEXT = 2000;

// The text runs our skill, never the `/goal` function of the tool. Claude Code starts a skill with `/name`,
// Codex with `$name`. Other tools differ, so they get plain words.
export const SKILL: Record<StartTool, string> = {
  claude_code: '/arc-todo-goals',
  codex: '$arc-todo-goals',
  other: 'Use the arc-todo-goals skill:',
};

export function startText(input: {
  project: string;
  goals: StartGoal[];
  batchId: string;
  tool: StartTool;
}): string {
  const { project, goals, batchId, tool } = input;
  const single = goals.length === 1 ? goals[0] : null;
  const finish = single
    ? `goal ${single.displayId} is Done or needs the person.`
    : 'every goal of the batch is Done or needs the person.';
  const order = single ? `${single.check ? 'check' : 'execute'} ${single.displayId}` : `execute batch ${batchId.slice(0, 8)}`;
  // Reading takes no step, so the agent that leads keeps none for itself. Only a check is taken at once.
  const call = !single
    ? `start_goals(batch_id="${batchId}")`
    : single.check
      ? `take_job(goal_id="${single.displayId}", check=true)`
      : `get_goal(goal_id="${single.displayId}")`;
  const lines = (list: string) => [
    `${SKILL[tool]} ${order} in Arc Todo project ${project}`,
    `Call ${call}. Keep going until ${finish}`,
    `${single ? 'Goal' : 'Goals'}: ${list}`,
    ...(single?.check ? [] : ['Run as many helpers side by side as the steps allow.']),
    `This folder must belong to project ${project}. If it does not, change nothing and say so.`,
  ].join('\n');

  // Titles share what the fixed lines and the numbers leave free.
  const fixed = lines(goals.map((goal) => goal.displayId).join(', ')).length;
  const room = Math.floor((MAX_TEXT - 1 - fixed) / goals.length) - 1;
  const named = goals.map((goal) => {
    const title = goal.title.replace(/\s+/g, ' ').trim();
    if (title.length <= room) return `${goal.displayId} ${title}`;
    return room < 8 ? goal.displayId : `${goal.displayId} ${title.slice(0, room - 1).trimEnd()}…`;
  });
  return lines(named.join(', '));
}

export type PlanGoal = {
  displayId: string;
  touches: string[];
  /** Numbers of goals it waits for that are not done. */
  waitsFor: string[];
  check?: boolean;
};

/**
 * `now`: groups that do not touch the same files, so different groups run at the same time and the goals
 * of one group run one after another. `later`: goals that wait for another goal.
 */
export function runPlan<T extends PlanGoal>(goals: T[]): { now: T[][]; later: { goal: T; waitsFor: string[] }[] } {
  let groups: { goals: T[]; touches: Set<string> }[] = [];
  for (const goal of goals.filter((item) => !item.waitsFor.length)) {
    // A check changes no files.
    const touches = goal.check ? [] : goal.touches;
    const met = groups.filter((group) => touches.some((item) => group.touches.has(item)));
    const joined = {
      goals: [...met.flatMap((group) => group.goals), goal],
      touches: new Set([...met.flatMap((group) => [...group.touches]), ...touches]),
    };
    groups = [...groups.filter((group) => !met.includes(group)), joined];
  }
  return {
    now: groups.map((group) => group.goals),
    later: goals.filter((goal) => goal.waitsFor.length).map((goal) => ({ goal, waitsFor: goal.waitsFor })),
  };
}

// ponytail: runnable self-check via npm run test:goal-batches
if (require.main === module) {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  const batchId = '3f9a1c22-0000-4000-8000-000000000000';
  const goals = [
    { displayId: '#arc-12', title: 'Repeat posts every week' },
    { displayId: '#arc-15', title: 'Faster\nupload' },
  ];
  const base = { project: 'arc', goals, batchId };
  const batch = [
    '/arc-todo-goals execute batch 3f9a1c22 in Arc Todo project arc',
    `Call start_goals(batch_id="${batchId}"). Keep going until every goal of the batch is Done or needs the person.`,
    'Goals: #arc-12 Repeat posts every week, #arc-15 Faster upload',
    'Run as many helpers side by side as the steps allow.',
    'This folder must belong to project arc. If it does not, change nothing and say so.',
  ].join('\n');
  assert.equal(startText({ ...base, tool: 'claude_code' }), batch);
  assert.equal(startText({ ...base, tool: 'codex' }), batch.replace('/arc', () => '$arc'));
  assert.equal(
    startText({ ...base, tool: 'other' }),
    batch.replace('/arc-todo-goals', 'Use the arc-todo-goals skill:'),
  );

  const one = startText({ ...base, goals: [goals[0]], tool: 'claude_code' });
  assert.equal(
    one,
    [
      '/arc-todo-goals execute #arc-12 in Arc Todo project arc',
      'Call get_goal(goal_id="#arc-12"). Keep going until goal #arc-12 is Done or needs the person.',
      'Goal: #arc-12 Repeat posts every week',
      'Run as many helpers side by side as the steps allow.',
      'This folder must belong to project arc. If it does not, change nothing and say so.',
    ].join('\n'),
  );
  const check = startText({ ...base, goals: [{ ...goals[0], check: true }], tool: 'codex' });
  assert.ok(check.startsWith('$arc-todo-goals check #arc-12 '));
  assert.ok(check.includes('take_job(goal_id="#arc-12", check=true).') && !check.includes('helpers'));

  for (const count of [20, 50]) {
    const many = Array.from({ length: count }, (_, i) => ({ displayId: `#arc-${1000 + i}`, title: 'Long title '.repeat(30) }));
    const text = startText({ ...base, goals: many, tool: 'claude_code' });
    assert.ok(text.length < MAX_TEXT, `${count} goals: ${text.length}`);
    assert.ok(many.every((goal) => text.includes(goal.displayId)));
  }

  const plan = (rows: Array<[string, string[], string[]?, boolean?]>) => {
    const made = runPlan(rows.map(([displayId, touches, waitsFor = [], check]) => ({ displayId, touches, waitsFor, check })));
    return {
      now: made.now.map((group) => group.map((goal) => goal.displayId).join('+')),
      later: made.later.map((row) => `${row.goal.displayId}<${row.waitsFor}`),
    };
  };
  assert.deepEqual(plan([['a', []], ['b', []]]), { now: ['a', 'b'], later: [] });
  // c joins the two groups it touches.
  assert.deepEqual(plan([['a', ['api']], ['b', ['web']], ['c', ['api', 'web']], ['d', ['docs']]]).now, ['a+b+c', 'd']);
  assert.deepEqual(plan([['a', ['api']], ['b', ['api'], ['a']]]), { now: ['a'], later: ['b<a'] });
  assert.deepEqual(plan([['a', ['api']], ['b', ['api'], [], true]]).now, ['a', 'b']);
  console.log('start text: ok');
}
