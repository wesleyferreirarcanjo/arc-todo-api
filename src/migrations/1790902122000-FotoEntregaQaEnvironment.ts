import { MigrationInterface, QueryRunner } from 'typeorm';

const environment = '99cc6bae-f70d-4fe0-a447-812240bc9236';
const project = 'd08c1b0e-abe2-44c2-bf4c-0f5076a49a57';
const origin = 'https://9kgk87h5qx3tjyykgaw7rlch.201.23.65.73.sslip.io';
const read = ['navigate'];
const click = ['navigate', 'submit'];

// Read-only FotoEntrega journeys on its disposable test site. Journeys that change data get no grant.
const grants = (
  [
    ['f213ba32-86b2-46a3-a8e8-e7f275a504c2', 'guest', click], // public-landing
    ['5375b737-0d5e-4da1-9b94-d56e2e51bee8', 'guest', click], // public-landing-features
    ['0b63914c-f270-4526-bec8-d870df6de4d1', 'guest', click], // auth-links
    ['441cc23d-a566-4432-874a-f900bb351373', 'guest', click], // auth-show-password
    ['eb76776e-0bfa-4be2-87be-a2b31d4c7d03', 'guest', read], // auth-guard
    ['07c2be63-e2b1-43c9-9ed7-f901a90b81b3', 'guest', click], // auth-bad-links
    ['11256cbe-be83-4b11-a8e5-708d34943fcc', 'guest', read], // gallery-unavailable
    ['4d980d78-82ec-4a78-957d-bbc5b783786e', 'guest', click], // tour-demo
    ['3e354db8-dcdf-4b20-92ec-7df5f46254aa', 'member', click], // app-nav
    ['7d9f3370-f0cc-420b-b8e4-9cb6428337c2', 'member', read], // app-login-redirect
    ['29c8878d-eed8-40a1-965b-98399e7b004b', 'member', click], // deliveries-detail
    ['f3ec8a02-771c-477c-8162-7bd5dd79c0af', 'member', click], // deliveries-expired
    ['f357e17b-ee20-4984-acda-ac781ebc8d7e', 'member', click], // nova-form
    ['cc43b5fa-de3c-4122-9980-4e376f65e8c7', 'member', click], // editor-sections
    ['9ee1c90e-e7f7-4e77-a807-24ed79105540', 'member', click], // activity-filter
    ['b1628a3e-748e-412e-a2b6-468b7c78a5a5', 'member', click], // usage-panels
    ['2ac568b3-b19d-456a-9682-29e70084090c', 'member', click], // plan-payment-link
    ['ab7c44ee-6edd-421b-9a70-921490da2f30', 'member', click], // account-delete-cancel
    ['e10c0043-4a98-4509-9f6e-63bb556a841c', 'member', click], // internal-pages
  ] as const
).map(([workflowId, accountId, operations]) => ({ workflowId, accountId, origin, operations }));

export class FotoEntregaQaEnvironment1790902122000 implements MigrationInterface {
  // A database without the FotoEntrega project is left alone.
  async up(q: QueryRunner) {
    await q.query(
      `INSERT INTO qa_environments (id, project_id, kind, origins, deployed_build, grants)
       SELECT $1, id, 'test', ARRAY[$3]::text[], 'index-C380Nmma', $4::jsonb FROM projects WHERE id=$2
       ON CONFLICT (id) DO NOTHING`,
      [environment, project, origin, JSON.stringify(grants)],
    );
  }

  async down(q: QueryRunner) {
    await q.query('DELETE FROM qa_environments WHERE id=$1', [environment]);
  }
}
