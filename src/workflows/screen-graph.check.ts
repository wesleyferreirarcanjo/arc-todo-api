import { strict as assert } from 'node:assert';
import { buildGraph } from './screen-graph';
import type { WorkflowRevision } from './workflow.entity';

function revision(workflowId: string, destination: string) {
  const screens = ['/bag', destination].map((description, i) => ({
    id: workflowId.toLowerCase() + '/screen-' + i,
    description,
    version: 1,
  }));
  const steps = screens.map(({ id }, i) => ({
    id: workflowId + i,
    screenId: id,
    action: 'click',
    target: 'Next',
    outcome: { expected: [] },
  }));
  return {
    id: workflowId,
    projectId: 'p',
    workflowId,
    revision: 1,
    draft: {
      screens,
      steps,
      entry: steps[0].id,
      edges: [{ from: steps[0].id, to: steps[1].id, condition: 'next' }],
    },
  } as unknown as WorkflowRevision;
}

const a = revision('A', '/delivery');
const graph = buildGraph('p', [a, revision('B', '/catalog')], []);
assert.equal(graph.states.length, 3);
const bag = graph.states.find((state) => state.title === '/bag')!;
assert.deepEqual(bag.members, [
  { workflowId: 'A', screenId: 'a/screen-0', stepIds: ['A0'] },
  { workflowId: 'B', screenId: 'b/screen-0', stepIds: ['B0'] },
]);
assert.deepEqual(graph.groups.map((group) => group.entryId), [bag.id, bag.id]);
assert.deepEqual(graph.edges.map((edge) => edge.workflowIds), [['A'], ['B']]);

const shared = buildGraph('p', [a, revision('B', '/delivery')], []);
assert.equal(shared.edges.length, 1);
assert.deepEqual(shared.edges[0].workflowIds, ['A', 'B']);
