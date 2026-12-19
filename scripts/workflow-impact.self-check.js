const assert = require('node:assert/strict');
const {
  affected,
  normalize,
  WorkflowImpact,
} = require('../dist/workflows/impact');
const input = {
  repository: 'forma',
  environmentRef: 'qa',
  requestId: 'delivery1',
  sourceRevision: 'commit1',
  stage: 'development',
  changedRefs: [{ ref: 'component:pay', fingerprint: ' b ' }],
};
const revisions = Array.from({ length: 13 }, (_, i) => ({
  workflowId: String(i),
  revision: 2,
  draft: {
    steps: [
      {
        id: 'pay',
        dependencies: [
          {
            repository: i === 12 ? 'other' : 'forma',
            ref: 'component:pay',
            fingerprint: 'a',
          },
        ],
      },
      {
        id: 'zip',
        dependencies: [
          { repository: 'forma', ref: 'rule:zip', fingerprint: 'x' },
        ],
      },
    ],
  },
}));
const development = normalize(input);
const matches = affected(revisions, development);
assert.equal(matches.length, 12);
assert.equal(new Set(matches.map((r) => r.workflowId)).size, 12);
assert(matches.every((r) => r.stepIds.join() === 'pay'));
assert.equal(
  affected(
    revisions,
    normalize({
      ...input,
      changedRefs: [{ ref: 'component:pay', fingerprint: 'a' }],
    }),
  ).length,
  0,
);
const missing = normalize({
  ...input,
  changedRefs: [{ ref: 'component:pay', fingerprint: null }],
});
assert.equal(affected(revisions, missing).length, 12);
assert.throws(() => normalize({ ...input, stage: 'deployment' }));
assert.throws(() =>
  normalize({
    ...input,
    changedRefs: [...input.changedRefs, ...missing.changedRefs],
  }),
);

async function checkDelivery() {
  let starts = 0;
  let deployed = 'b1';
  const reviews = [];
  const events = [];
  const tx = {
    query: async (sql) => {
      if (sql.includes('qa_environments'))
        return [{ deployed_build: deployed }];
      if (sql.includes('qa_runs')) starts++;
      if (sql.includes('workflow_revisions')) return revisions;
      assert.match(sql, /SELECT id FROM projects/);
    },
    findOneBy: async (_, q) => events.find((e) => e.requestId === q.requestId),
    createQueryBuilder() {
      let args;
      return {
        where() {
          return this;
        },
        andWhere(sql, params) {
          args = { sql, ...params };
          return this;
        },
        orderBy() {
          return this;
        },
        async getOne() {
          return events.findLast((e) =>
            args.sql.includes('=:buildRef')
              ? e.delivery.buildRef === args.buildRef
              : (e.delivery.stage === 'development') ===
                !args.sql.includes('<>'),
          );
        },
      };
    },
    save: async (_, event) => {
      events.push({
        ...event,
        id: String(events.length + 1),
        seq: events.length + 1,
      });
      return events.at(-1);
    },
  };
  const db = {
    transaction: (fn) => fn(tx),
    manager: { findBy: async () => reviews },
    query: async () => [],
    createQueryBuilder: () => ({
      distinctOn() {
        return this;
      },
      where() {
        return this;
      },
      andWhere() {
        return this;
      },
      orderBy() {
        return this;
      },
      addOrderBy() {
        return this;
      },
      getMany: async () =>
        [
          events[0],
          events.findLast((e) => e.delivery.stage !== 'development'),
        ].filter(Boolean),
    }),
  };
  const svc = new WorkflowImpact(db, { assertProjectAccess: async () => {} });
  const send = (d) => svc.recordImpact('project', 'member', d);
  const row = revisions[0];
  Object.assign(row.draft, { environmentRef: 'qa', screens: [{ id: 'pay' }] });
  Object.assign(row.draft.steps[0], {
    outcome: { expected: ['$53'] },
    screenId: 'pay',
  });
  const view = () => svc.listImpact(row, 'member', 'qa');
  const initial = await send(input);
  assert.deepEqual(await send(input), initial);
  assert.equal(events.length, 1);
  assert.equal((await view()).deployedBuild, null);
  await assert.rejects(send(missing));
  const release = {
    ...input,
    stage: 'deployment',
    requestId: 'd2',
    buildRef: 'b1',
  };
  assert.equal((await send(release)).affected.length, 12);
  assert.equal((await view()).changes.length, 1);
  assert.equal((await view()).changes[0].stage, 'deployment');
  await assert.rejects(
    send({ ...release, requestId: 'wrong', buildRef: 'b2' }),
  );
  deployed = 'b2';
  await send({
    ...missing,
    stage: 'deployment',
    requestId: 'd3',
    buildRef: 'b2',
  });
  assert((await view()).changes.some((c) => c.reason === 'missing'));
  deployed = 'b1';
  await send({ ...release, stage: 'rollback', requestId: 'd4' });
  assert.equal((await view()).deployedBuild, 'b1');
  assert.equal((await view()).changes[0].stage, 'rollback');
  assert.equal((await view()).changes[0].after, 'b');
  reviews.push({ buildRef: 'b1', through: 2 });
  assert.equal((await view()).changes.length, 0);
  assert.equal(starts, 0);
}
checkDelivery().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
