import { MigrationInterface, QueryRunner } from 'typeorm';

const environment = '99cc6bae-f70d-4fe0-a447-812240bc9236';
const project = 'd08c1b0e-abe2-44c2-bf4c-0f5076a49a57';
const maxBytes = 250 * 1024 * 1024;

// Fixed addresses each FotoEntrega workflow may picture. A run passes only with a closing picture.
// Delivery pages carry a changing ID and /app/ftp-lab can show camera credentials, so neither is listed.
const pages: Record<string, string[]> = {
  'f213ba32-86b2-46a3-a8e8-e7f275a504c2': ['/', '/login'], // public-landing
  '5375b737-0d5e-4da1-9b94-d56e2e51bee8': ['/'], // public-landing-features
  '0b63914c-f270-4526-bec8-d870df6de4d1': ['/login', '/esqueci-senha', '/cadastro'], // auth-links
  '441cc23d-a566-4432-874a-f900bb351373': ['/login'], // auth-show-password
  'eb76776e-0bfa-4be2-87be-a2b31d4c7d03': ['/login'], // auth-guard
  '07c2be63-e2b1-43c9-9ed7-f901a90b81b3': ['/verificar-email', '/login', '/redefinir-senha'], // auth-bad-links
  '11256cbe-be83-4b11-a8e5-708d34943fcc': ['/nao-existe-qa', '/nao-existe-qa/s/abc'], // gallery-unavailable
  '4d980d78-82ec-4a78-957d-bbc5b783786e': ['/tour-demo'], // tour-demo
  '3e354db8-dcdf-4b20-92ec-7df5f46254aa': ['/app', '/app/presets-de-cor', '/app/atividade', '/app/uso', '/app/plano', '/app/conta'], // app-nav
  '7d9f3370-f0cc-420b-b8e4-9cb6428337c2': ['/app'], // app-login-redirect
  '29c8878d-eed8-40a1-965b-98399e7b004b': ['/app'], // deliveries-detail
  'f3ec8a02-771c-477c-8162-7bd5dd79c0af': ['/app', '/app/plano'], // deliveries-expired
  'f357e17b-ee20-4984-acda-ac781ebc8d7e': ['/app/nova', '/app'], // nova-form
  'cc43b5fa-de3c-4122-9980-4e376f65e8c7': ['/app'], // editor-sections
  '9ee1c90e-e7f7-4e77-a807-24ed79105540': ['/app/atividade'], // activity-filter
  'b1628a3e-748e-412e-a2b6-468b7c78a5a5': ['/app/uso', '/app'], // usage-panels
  '2ac568b3-b19d-456a-9682-29e70084090c': ['/app/plano', '/app/conta'], // plan-payment-link
  'ab7c44ee-6edd-421b-9a70-921490da2f30': ['/app/conta'], // account-delete-cancel
  'e10c0043-4a98-4509-9f6e-63bb556a841c': ['/demo', '/app', '/handoff', '/app/stress-lab', '/app/preset-lab'], // internal-pages
};
const reviewed = Object.fromEntries(
  Object.entries(pages).map(([id, paths]) => [id, paths.map((path) => ({ path, mask: [] }))]),
);

export class FotoEntregaQaPictures1790902123000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(
      `UPDATE qa_environments SET grants = (
         SELECT jsonb_agg(CASE WHEN $2::jsonb->(g->>'workflowId') IS NULL THEN g
           ELSE g || jsonb_build_object('reviewedPages', $2::jsonb->(g->>'workflowId')) END ORDER BY n)
         FROM jsonb_array_elements(grants) WITH ORDINALITY AS a(g, n))
       WHERE id=$1 AND jsonb_array_length(grants) > 0`,
      [environment, JSON.stringify(reviewed)],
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
    await q.query(
      `UPDATE qa_environments SET grants = (
         SELECT jsonb_agg(g - 'reviewedPages' ORDER BY n)
         FROM jsonb_array_elements(grants) WITH ORDINALITY AS a(g, n))
       WHERE id=$1 AND jsonb_array_length(grants) > 0`,
      [environment],
    );
  }
}
