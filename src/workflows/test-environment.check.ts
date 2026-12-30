import { strict as assert } from 'node:assert';
import { parseTestEnvironment } from './test-environment';
import { WorkflowsService } from './workflows.service';

const id = '6a4f0c1e-8f0b-4a51-9d3e-0c1b2a3d4e5f';
const grant = { workflowId: id, accountId: 'member', operations: ['navigate' as const], reviewedPages: [{ path: '/tasks', mask: [] }] };
const site = { origin: 'https://test.example.com', deployedBuild: 'abc', grants: [grant] };

async function check() {
  assert.equal(parseTestEnvironment(site).grants[0].origin, site.origin);
  for (const bad of [
    { ...site, origin: 'http://test.example.com' }, { ...site, origin: 'https://test.example.com/' }, { ...site, deployedBuild: '' },
    { ...site, grants: [grant, grant] }, { ...site, grants: [{ ...grant, operations: [] }] },
    { ...site, grants: [{ ...grant, reviewedPages: [{ path: '/*', mask: [] }] }] },
  ]) assert.throws(() => parseTestEnvironment(bad));
  const service = (owner: boolean, answers: unknown[]) => {
    const sql: string[] = [];
    const query = async (text: string) => (sql.push(text), answers.shift() ?? []);
    const db = { query, transaction: (work: (m: unknown) => unknown) => work({ query }) };
    const revisions = {
      assertOwner: async () => { if (!owner) throw Error('owner only'); },
      getRevision: async () => ({ id, revision: 2 }),
      verifyPin: async (project: string, row: { id: string }) => {
        assert.equal(project, 'p');
        assert.equal(row.id, id);
      },
    };
    const made = Object.assign(Object.create(WorkflowsService.prototype), {
      db, revisions, access: { assertProjectAccess: async () => undefined },
    }) as WorkflowsService;
    return { made, sql };
  };
  await assert.rejects(service(false, []).made.publish('u', 'p', id, 2), /owner only/);
  await assert.rejects(service(false, []).made.saveTestEnvironment('u', 'p', site), /owner only/);
  for (const run of [[], [{ passed: false }]]) {
    const s = service(true, [run]);
    await assert.rejects(s.made.publish('u', 'p', id, 2), /every branch passes/);
    assert.equal(s.sql.length, 1);
  }
  assert.deepEqual(await service(true, [[{ passed: true }]]).made.publish('u', 'p', id, 2), { workflowId: id, publishedRevision: 2 });
  await assert.rejects(service(true, [[], [{ id }]]).made.saveTestEnvironment('u', 'p', site), /cannot be a test site/);
  await assert.rejects(service(true, [[], [], []]).made.saveTestEnvironment('u', 'p', site), /Link every workflow/);
  const saved = await service(true, [[], [], [{ workflow_id: id }], [{ id }]]).made.saveTestEnvironment('u', 'p', site);
  assert.equal((saved as { kind: string }).kind, 'test');
}
void check();
