const assert = require('node:assert/strict');
const { ProjectsController } = require('../dist/projects/projects.controller');
const { TasksService } = require('../dist/tasks/tasks.service');

async function check() {
  const id = '850adb38-a3ae-4cb1-985f-bc11745cf60a';
  const project = Object.freeze({ id, name: 'Example', acronym: 'exa', organization: {} });
  const protectedIds = ['d08c1b0e-abe2-44c2-bf4c-0f5076a49a57', 'd91e47c8-3f18-4c0c-a2ef-4037c111e804'];
  const others = [
    ...protectedIds.map(id => ({ ...project, id })),
    ...['fot', 'ARJ'].map(acronym => ({ ...project, acronym })),
    ...['Foto Entrega', 'Arjus', ''].map(name => ({ ...project, name })),
    { ...project, id: '850adb38-a3ae-4cb1-985f-bc11745cf60b' },
    { ...project, acronym: null },
  ];
  const projects = new ProjectsController({
    findAll: async () => [project, ...others],
    findOne: async () => project,
    create: async () => project,
    update: async () => project,
  });
  const req = { user: { id: 'user' } };
  const detail = () => projects.findOne('org', id, req);
  delete process.env.ASSISTED_PROJECT_IDS;
  assert.equal((await detail()).assistedEnabled, false);
  for (const value of ['*', id.slice(0, -1), id + '0', id + ',*']) {
    process.env.ASSISTED_PROJECT_IDS = value;
    assert.equal((await detail()).assistedEnabled, false);
  }
  process.env.ASSISTED_PROJECT_IDS = [id, ...protectedIds].join(',');
  assert.equal((await detail()).assistedEnabled, true);
  assert.equal((await projects.create('org', {}, req)).assistedEnabled, true);
  assert.equal((await projects.update('org', id, {}, req)).assistedEnabled, true);
  assert.deepEqual((await projects.findAll('org', req)).map(p => p.assistedEnabled),
    [true, ...others.map(() => false)]);

  const qb = {
    innerJoinAndSelect() { return this; },
    where() { return this; },
    orderBy() { return this; },
    getMany: async () => [project, others[0]].map(project => ({ project })),
  };
  const tasks = new TasksService({ createQueryBuilder: () => qb }, null, null, null, { isAdmin: async () => true });
  tasks.enrichTaskResponses = async () => [{}, {}];
  assert.deepEqual((await tasks.findAllForUser('user', {})).map(t => t.project.assistedEnabled), [true, false]);
  delete process.env.ASSISTED_PROJECT_IDS;
  assert.equal((await detail()).assistedEnabled, false);
}

check().catch(error => { console.error(error); process.exitCode = 1; });
