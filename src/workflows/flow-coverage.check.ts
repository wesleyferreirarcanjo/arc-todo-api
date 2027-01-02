import { strict as assert } from 'node:assert';
import { buildCoverage, type CoverageRecord } from './flow-coverage';

const feature = (id: string, parentId: string | null, ...cases: string[]): CoverageRecord => ({
  id, kind: 'feature', parentId, title: 'Feature ' + id,
  body: cases.length ? { cases: cases.map((c) => ({ id: c, label: 'Case ' + c })) } : {},
});
const workflow = (workflowId: string, lastResult: string | null = null) => ({
  workflowId, revision: 1, name: 'Workflow ' + workflowId, lastResult, lastRunId: null,
});
const link = (featureId: string, caseId: string, workflowId: string) => ({ featureId, caseId, workflowId });

const records: CoverageRecord[] = [
  { id: 'board', kind: 'module', parentId: null, title: 'Board' },
  feature('create', 'board', 'ok', 'empty', 'offline'),
  feature('child', 'create'),
  feature('loose', null),
];
const result = buildCoverage(
  records,
  [
    link('create', 'ok', 'bad'),
    link('create', 'ok', 'good'),
    link('create', 'empty', 'bad'),
    link('create', 'empty', 'never'),
    link('create', 'gone', 'stale'),
    link('create', 'empty', 'foreign'),
  ],
  [{ featureId: 'create', caseId: 'offline', reason: 'No screen shows it' }],
  [workflow('bad', 'failed'), workflow('good', 'passed'), workflow('never'), workflow('stale', 'passed'), workflow('idle', 'passed')],
);
assert.deepEqual(
  [result.total, result.covered, result.skipped, result.percent],
  [4, 1, 1, 25],
);
const [board, other] = result.modules;
assert.deepEqual([board.title, board.total, board.covered, board.skipped], ['Board', 3, 1, 1]);
assert.deepEqual([other.title, other.total, other.covered], ['Other', 1, 0]);
const [ok, empty, offline] = board.features[0].flows;
// One failed and one passed workflow on the same flow: the flow is covered and names both.
assert.equal(ok.state, 'passed');
assert.deepEqual(ok.workflows.map((w) => w.lastResult), ['failed', 'passed']);
assert.equal(empty.state, 'failed');
assert.deepEqual([offline.state, offline.reason], ['skipped', 'No screen shows it']);
// A feature without cases is one flow, and nothing linked means missing.
assert.deepEqual(board.features[1].flows, [
  { caseId: '', label: 'Feature child', state: 'missing', workflows: [] },
]);
// A removed case never counts; its workflow covers nothing any more.
assert.deepEqual(result.stale, [link('create', 'gone', 'stale')]);
assert.deepEqual(result.unlinked.map((w) => w.workflowId), ['stale', 'idle']);

for (const state of ['failed', 'blocked', 'running', null]) {
  const one = buildCoverage([feature('f', null)], [link('f', '', 'w')], [], [workflow('w', state)]);
  assert.equal(one.covered, 0);
  assert.equal(one.modules[0].features[0].flows[0].state, state ?? 'none');
}

const many = Array.from({ length: 200 }, (_, i) => feature('f' + i, null));
const most = buildCoverage(
  many, many.slice(1).map((f) => link(f.id, '', 'w')), [], [workflow('w', 'passed')],
);
assert.deepEqual([most.covered, most.total, most.percent], [199, 200, 99]);
assert.equal(buildCoverage([], [], [], []).percent, null);

// A module without features is listed and changes no count; a module that only holds modules is not.
const holes = buildCoverage(
  [
    { id: 'area', kind: 'module', parentId: null, title: 'Area' },
    { id: 'full', kind: 'module', parentId: 'area', title: 'Full' },
    { id: 'hole', kind: 'module', parentId: null, title: 'Hole' },
    feature('f', 'full'),
  ],
  [link('f', '', 'w')], [], [workflow('w', 'passed')],
);
assert.deepEqual(holes.modules.map((m) => [m.title, m.total, m.features.length]), [['Full', 1, 1], ['Hole', 0, 0]]);
assert.deepEqual([holes.total, holes.percent], [1, 100]);
