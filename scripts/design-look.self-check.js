// The look of a project over a real database: members only, and nothing for a project without a design.
const assert = require('node:assert/strict');
const { randomUUID: uuid } = require('node:crypto');
const { DataSource } = require('typeorm');
const { withCluster } = require('./pg-cluster');
const { entities } = require('../dist/database/database.config');
const { DesignService } = require('../dist/design/design.service');

withCluster(async (options) => {
  const db = await new DataSource({ ...options, entities, synchronize: true }).initialize();
  try {
    const repo = (name) => db.getRepository(name);
    const org = await repo('Organization').save({ name: 'Org', slug: 'org' });
    const project = await repo('Project').save({ organizationId: org.id, name: 'Arc', acronym: 'arc', nextTaskNumber: 1 });
    const projects = { findOne: async (user) => { if (user !== 'member') throw new Error('no access'); return project; } };
    const service = new DesignService(repo('ProjectDesign'), repo('ProjectDesignPage'), repo('ProjectDesignAsset'),
      repo('ProjectDesignComponent'), repo('User'), db, projects, {}, {});
    const look = (user = 'member') => service.look(user, org.id, project.id);

    assert.equal(await look(), null);
    const design = await repo('ProjectDesign').save({ projectId: project.id, title: 'Arc' });
    const box = (w, h, color, children = []) => ({ id: uuid(), type: 'board', w, h, visible: true, radius: 8, fill: { color, opacity: 1 }, children });
    const words = { type: 'text', visible: true, text: { content: 'Save', color: '#FFFFFF' } };
    await repo('ProjectDesignPage').save({ designId: design.id, name: 'Home', kind: 'screen', sortOrder: 1, doc: { schema: 1, nodes: [box(1280, 900, '#F4F6FA')] } });
    await repo('ProjectDesignComponent').save({ id: uuid(), designId: design.id, name: 'Primary', path: 'Buttons', tree: box(120, 40, '#0866D6', [words]) });
    const { background, accent, radius } = await look();
    assert.deepEqual([background, accent, radius], ['#F4F6FA', '#0866D6', 8]);
    await assert.rejects(look('stranger'), /no access/);
    console.log('design-look: ok');
  } finally {
    await db.destroy();
  }
});
