const assert = require('node:assert/strict');
const { buildGraph } = require('../dist/workflows/screen-graph');
const draft = {
  module: 'Checkout',
  journey: 'Forma Guest',
  entry: 'A',
  screens: ['A', 'B', 'C'].map((id) => ({ id, description: id, version: 1 })),
  steps: ['A', 'B', 'C'].map((id) => ({
    id,
    screenId: id,
    action: 'click',
    target: id,
    outcome: { expected: ['$53'] },
  })),
  edges: [
    { from: 'A', to: 'B', condition: 'valid ZIP' },
    { from: 'A', to: 'C', condition: 'declined' },
  ],
};
const rev = { projectId: 'p', workflowId: 'w', revision: 1, id: 'rev', draft };
const visits = ['A', 'B', 'A', 'invalid', 'invalid', 'dialog', 'A'].map(
  (sourceState, i) => ({
    projectId: 'p',
    revisionId: 'rev',
    runId: 'r',
    order: i + 1,
    environment: 'test',
    buildRef: 'b',
    persona: i === 6 ? 'admin' : 'guest',
    branchId: i === 6 ? '2' : '1',
    stepId: sourceState === 'B' ? 'B' : 'A',
    sourceState,
    action: 'click',
    before: 'mask' + i,
    geometry: { x: 0.5 },
    outcome: i === 3 ? 'retry' : i === 4 ? 'failed' : 'passed',
  }),
);
const graph = buildGraph(
  'p',
  [rev],
  [...visits, { ...visits[0], projectId: 'other', before: 'private' }],
  'b',
);
assert.equal(graph.states.length, 5);
assert.deepEqual(
  graph.states
    .find((s) => s.id === graph.groups[0].entryId)
    .visits.map((v) => v.order),
  [1, 3, 7],
);
assert.equal(graph.visits.length, 7);
assert.equal(graph.visits[4].geometry.x, 0.5);
assert.equal(graph.visits[4].before, 'mask4');
assert(!JSON.stringify(graph).includes('private'));
assert(
  graph.edges.some((e) => !e.authored && e.from === e.to && e.count === 1),
);
assert(
  graph.edges.some((e) => e.authored && e.label === 'declined' && !e.count),
);
assert.equal(graph.steps.find((s) => s.stepId === 'C').coverage, 'untested');
// A negative control that failed as pinned is healthy, one that passed is not.
for (const [verdict, status, expected] of [['matched', 'failed', 'fresh'], ['wrong-failure', 'failed', 'failed'], ['unexpected-pass', 'passed', 'failed']])
  assert.equal(buildGraph('p', [rev], [{ ...visits[0], verdict, status, outcome: status }], 'b')
    .steps.find((s) => s.stepId === 'A').coverage, expected);
assert.equal(
  buildGraph('p', [rev], visits, 'new').steps[0].coverage,
  'changed',
);
assert.equal(
  buildGraph('p', [rev], [{ ...visits[0], before: null }]).steps[0].coverage,
  'unknown',
);
const resultGraph = buildGraph('p', [rev], [{...visits[0], resultState:'warning', after:'masked-result'}]);
assert.equal(resultGraph.visits.length, 1);
assert.equal(resultGraph.states.find(s => s.resultVisit)?.resultVisit.after, 'masked-result');
const { WorkflowsService } = require('../dist/workflows/workflows.service');
async function verifyMap() {
  let reads = 0;
  const workflowId = 'aef59d2c-e120-4d73-bcfe-8a89975e0d01';
  const origin = 'https://forma.test';
  const preview = {userId:'user',revisionId:rev.id,stateId:graph.groups[0].entryId,href:origin+'/delivery'};
  const grant = {workflowId, operations:['navigate'], origin, preview};
  const service = new WorkflowsService(
    {
      query: async (query, args) => {
        reads++;
        if (query.includes('FROM workflows')) return [{...rev,workflowId,origins:[origin],grants:[grant]}];
        assert.match(query, /q.project_id=\$1 AND q.user_id=\$2/);
        assert.deepEqual(args.slice(0, 3), ['p', 'user', ['rev']]);
        return visits.map((v) => ({
          data: v,
          seq: v.order,
          revisionId: 'rev',
          runId: 'r',
          buildRef: 'b',
          environment: 'test',
        }));
      },
    },
    { assertProjectAccess: async (user) => assert.equal(user, 'user') },
  );
  await assert.rejects(service.readMap('p', 'other', {}));
  assert.equal(reads, 0);
  const summary = await service.readMap('p', 'user', { zoom: 'groups' });
  assert.equal(reads, 1);
  assert.equal(summary.groups.length, 1);
  const detail = await service.readMap('p', 'user', {
    stateId: graph.groups[0].entryId,
  });
  assert.equal(detail.states.length, 1);
  assert.equal(detail.states[0].visits.length, 3);
  assert.equal(detail.states[0].approvedPage, undefined);
  const approved = async () => (await service.readMap('p','user',{workflowId})).states[0].approvedPage;
  assert.equal(await approved(), preview.href);
  for (const [key,value] of Object.entries({userId:'other',revisionId:'old',stateId:'other',href:'https://other.test/'})) {
    grant.preview = {...preview,[key]:value};
    assert.equal(await approved(), undefined);
  }
}
verifyMap().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
