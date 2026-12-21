import { MigrationInterface, QueryRunner } from 'typeorm';

const environment = 'b7bc4c9e-5499-4078-bb9f-bdc381a00f11';
const origin = 'https://ifo33mi1s8efs8myb5g441vh.201.23.65.113.sslip.io';
const read = ['navigate'];
const click = ['navigate', 'submit'];

// Read-only Arc Todo journeys. Every production step still waits for the owner's approval.
const grants = (
  [
    ['5e3afea2-0cd7-4195-be1c-02d759293e00', 'member', click],
    ['a45544cf-71e5-4d11-9de2-5362eb913abd', 'member', read],
    ['2b56c2a6-1def-49e7-ab13-b67526ccb752', 'member', click],
    ['41cba3aa-d9d1-4310-bc1d-2968bdb8e6b4', 'member', click],
    ['a0005507-9610-40c7-9adb-95db3a5a06fe', 'member', click],
    ['52a1d564-4940-4004-9c13-a8dd45b6b8c2', 'member', click],
    ['50bf3d9d-22cf-4cee-afb3-f04aa7910595', 'member', read],
    ['205a1de4-1880-49d5-a491-8b965a1fc1df', 'member', click],
    ['a902a4bb-2115-4ec4-94f9-b13983154757', 'member', click],
    ['e7397951-fea8-49ac-8a00-af178e4d27ea', 'member', click],
    ['1ff356a8-7c41-4ab8-888e-6a7b219f1956', 'member', click],
    ['c97edccb-d093-4d3e-9770-9c30fb2a4c68', 'member', click],
    ['60ebe749-cb0f-49dd-aa20-db521eca504b', 'admin', click],
    ['27e2e28a-ba54-4c31-b09b-6e48035b7128', 'member', read],
    ['86e0d707-e559-4747-83b5-c93cb88af0d0', 'admin', click],
    ['d385305a-201d-43cb-a191-46eebd122818', 'admin', click],
    ['d13e403f-76f5-4d86-820d-593df55332bf', 'admin', read],
    ['d1a66d6e-6d0e-47e8-b1fa-5481064db589', 'member', read],
    ['9eb573cb-4b03-4040-94c7-351e0769abc2', 'member', click],
    ['2cbdc28a-5bb6-4dfc-94b1-94060ad366a4', 'member', read],
    ['472a647b-858a-42e5-b176-8c282a2d51c6', 'member', read],
    ['c2d10fdc-c19d-44de-b219-236023991348', 'member', read],
    ['0fa455ed-d078-4bd1-8594-6176442f4967', 'member', read],
  ] as const
).map(([workflowId, accountId, operations]) => ({ workflowId, accountId, origin, operations }));

export class QaWorkflowGrants1790902120000 implements MigrationInterface {
  // Adds only what is missing. A database without this environment is left alone.
  async up(q: QueryRunner) {
    for (const grant of grants) {
      const row = JSON.stringify([grant]);
      await q.query(
        `UPDATE qa_environments SET grants = grants || $1::jsonb
         WHERE id=$2 AND origins @> ARRAY[$3]::text[] AND NOT grants @> $1::jsonb`,
        [row, environment, origin],
      );
    }
  }

  // Removes exact matches only, so older or wider grants stay.
  async down(q: QueryRunner) {
    await q.query(
      `UPDATE qa_environments SET grants = (
         SELECT coalesce(jsonb_agg(g), '[]') FROM jsonb_array_elements(grants) g WHERE g NOT IN (SELECT jsonb_array_elements($1::jsonb))
       ) WHERE id=$2`,
      [JSON.stringify(grants), environment],
    );
  }
}
