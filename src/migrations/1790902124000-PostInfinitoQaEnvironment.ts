import { MigrationInterface, QueryRunner } from 'typeorm';

const environment = '0f011bc6-fd1a-4ecb-8953-e18322e433bb';
const project = '599c25d5-c8ea-4435-abd9-e511ed39609b';
const origin = 'https://postinfinito-web-test.201.23.65.113.sslip.io';
const maxBytes = 250 * 1024 * 1024;
const read = ['navigate'];
const click = ['navigate', 'submit'];

// Read-only Post Infinito journeys on its test site, where every vendor is a mock.
// The last column lists the fixed addresses a run may picture. A run passes only with a closing picture.
// Connections, inbox, support and settings can show account details, so none is listed.
const grants = (
  [
    ['22e813c8-dcaf-4d6a-9a5a-0bca74243608', 'guest', click, ['/login', '/esqueci-senha', '/cadastro']], // auth-links
    ['2d169c30-fc07-4a37-aee9-3c73163ad30b', 'guest', click, ['/login']], // auth-show-password
    ['27c64612-ce24-4b82-8a59-9ce13e7426fc', 'guest', click, ['/login', '/cadastro', '/esqueci-senha']], // auth-empty-forms
    ['c899b2ca-0375-4cbf-9e6e-40efb1d4ba04', 'guest', click, ['/redefinir-senha', '/convite/convite-invalido', '/login']], // auth-bad-links
    ['caf4ebe1-37d2-4cd6-9924-3adf44e2c2a8', 'guest', read, ['/login']], // auth-guard-content
    ['ff87b48a-62a6-48ca-9203-49dfb77be053', 'guest', read, ['/login']], // auth-guard-account
    ['16566648-9007-41c5-908f-0708c56bee61', 'member', click, ['/inicio', '/posts', '/anuncios', '/aprovacoes', '/calendario']], // app-nav-content
    ['571669d7-788f-4da6-bc87-adc34c2f4b6a', 'member', click, ['/inicio', '/metricas', '/galeria', '/links', '/automacoes']], // app-nav-channel
    ['666f39af-2141-4dea-bb28-c4cfa633e4ab', 'member', read, ['/posts', '/aprovacoes', '/inicio']], // app-redirects
    ['8c3e2b94-c8d8-423d-bd7d-a22d5cb48aa5', 'member', click, ['/inicio']], // app-profile-menu
    ['214fa552-7a26-4897-89b9-6437e9895fee', 'member', read, ['/plano']], // plan-page
    ['98b98fbf-b39b-4609-b85c-32b228aaa0af', 'member', click, ['/galeria']], // library-tabs
    ['341fad9c-3c7c-40f6-902c-c65c2a537b57', 'member', click, ['/automacoes']], // automation-assistant
    ['149d9ec0-e50f-467d-a5dd-51878480251a', 'member', click, ['/automacoes', '/automacoes/etiquetas']], // automation-tags
    ['8f08c63f-6454-46eb-b64c-bde93511f72a', 'member', click, ['/aprovacoes']], // settings-approvals
  ] as const
).map(([workflowId, accountId, operations, paths]) => ({
  workflowId,
  accountId,
  origin,
  operations,
  reviewedPages: paths.map((path) => ({ path, mask: [] })),
}));

export class PostInfinitoQaEnvironment1790902124000 implements MigrationInterface {
  // A database without the Post Infinito project is left alone.
  async up(q: QueryRunner) {
    await q.query(
      `INSERT INTO qa_environments (id, project_id, kind, origins, deployed_build, grants)
       SELECT $1, id, 'test', ARRAY[$3]::text[], 'index-KPloeDvK', $4::jsonb FROM projects WHERE id=$2
       ON CONFLICT (id) DO NOTHING`,
      [environment, project, origin, JSON.stringify(grants)],
    );
    // Keep a limit an administrator already chose.
    await q.query(
      `INSERT INTO qa_evidence_policy (project_id, mode, retention_days, max_bytes)
       SELECT id, 'all', 30, $2::bigint FROM projects WHERE id=$1 ON CONFLICT (project_id) DO NOTHING`,
      [project, maxBytes],
    );
  }

  // The storage limit stays, because it may have been changed by hand since.
  async down(q: QueryRunner) {
    await q.query('DELETE FROM qa_environments WHERE id=$1', [environment]);
  }
}
