const assert = require('node:assert/strict');
const { Events } = require('../dist/qa-runs/events');

async function check() {
  let allowed = true;
  const access = { assertProjectAccess: async () => {
    if (!allowed) throw Error('revoked');
    return { organizationId: 'org' };
  }};
  const db = { getRepository: () => ({ find: async ({ where }) => {
    assert.deepEqual(where, { projectId: 'p', userId: 'owner' });
    return ['a','b'].map(id => ({
      id, active: true, state: {
        revision: { workflowId: 'w', revision: 3, draft: {
          journey: 'Checkout', steps: [{ id: 'a' }, { id: 'b' }],
        }},
        branches: [{ stepId: id, status: 'leased', lease: { secret: true } }],
      },
    }));
  }}) };
  const events = new Events(db, access);
  const summaries = await events.summaries('p', 'owner');
  assert.deepEqual(summaries, ['a','b'].map((runId, i) => ({
    runId, projectId: 'p', name: 'Checkout', state: 'running', progress: (i+1)+'/2',
    webUrl: '/organizations/org/projects/p/workflows?view=live&run='+runId+'&workflow=w&revision=3',
  })));
  allowed = false;
  await assert.rejects(events.summaries('p', 'owner'), /revoked/);
}
check().catch(error => { console.error(error); process.exitCode = 1; });
