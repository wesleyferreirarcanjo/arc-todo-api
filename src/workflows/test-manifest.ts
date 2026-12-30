import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { validateDraft } from './revisions';
import { WorkflowDraft } from './workflow.entity';
import { importId, TestRepositories } from './import';

type Journey = {
  draft: WorkflowDraft;
  scenarios: string[];
  profiles: string[];
  guide: string[];
};
type Manifest = {
  version: 1;
  projectId: string;
  journeys: Record<string, Journey>;
  personas: Record<string, string>;
  recipes: Record<string, string>;
  scenarios: Record<string, string>;
  profiles: Record<string, number>;
  references: Record<string, string>;
};

function check(value: unknown, reason: string): asserts value {
  if (!value) throw new BadRequestException(reason);
}
function keys(value: unknown, allowed: string) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => allowed.split(' ').includes(k)), 'Invalid test manifest fields');
}
const identifier = (s: unknown) => typeof s === 'string' && /^[a-zA-Z0-9][\w.-]{0,127}$/.test(s);
const hash = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
function safeText(value: unknown) {
  return typeof value === 'string' && !!value.trim() && value.length <= 512 &&
    !/[@\x00-\x1f]|data:|https?:|(?:password|passwd|secret|token|api[_-]?key|authorization|bearer)\b\s*[:= ]\s*\S+|\d{9,}/i.test(value);
}

export function portableDraft(draft: WorkflowDraft) {
  validateDraft(draft);
  check(!draft.provenance.startsWith('extension-review:'), 'Recording requires review');
  const portable = { ...draft, provenance: 'recorded' };
  JSON.stringify(portable, (key, value) => {
    if (key === 'fingerprint') check(hash(value), 'Invalid dependency fingerprint');
    else if (typeof value === 'string')
      check(safeText(value), 'Unsafe test content');
    return value;
  });
  return portable;
}

function select<T>(collection: Record<string, T>, ids: string[], kind: string) {
  check(Array.isArray(ids) && ids.every(id => identifier(id) &&
    Object.prototype.hasOwnProperty.call(collection, id)), 'Invalid ' + kind + ' reference');
  return Object.fromEntries(ids.map(id => [id, collection[id]]));
}

export async function readTests(inventory: TestRepositories | undefined, project: string, commit: string) {
  check(typeof commit === 'string' && /^[a-f0-9]{40}$/.test(commit), 'Full Git commit required');
  const source = await inventory?.approved(project);
  if (!source || source.projectId !== project || !identifier(source.repository))
    throw new ForbiddenException('No approved test repository');
  if (!source.reviewed.has(commit)) throw new ForbiddenException('Test commit is not reviewed');
  let content: string;
  try {
    const git = (args: string[]) => promisify(execFile)('git',
      ['--no-replace-objects', '-C', source.root, 'cat-file', ...args],
      { maxBuffer: 1024 * 1024, timeout: 5000, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
    check((await git(['-t', commit])).stdout.trim() === 'commit', 'Expected Git commit');
    content = (await git(['blob', commit + ':tests.json'])).stdout;
  } catch {
    throw new NotFoundException('Missing test commit or unreadable tests.json');
  }
  let data: Manifest;
  try { data = JSON.parse(content); }
  catch { throw new BadRequestException('Invalid tests.json'); }
  keys(data, 'version projectId journeys personas recipes scenarios profiles references');
  check(data.version === 1 && data.projectId === project, 'Wrong manifest version or project');
  for (const name of ['journeys','personas','recipes','scenarios','profiles','references'] as const) {
    const table = data[name];
    check(table && typeof table === 'object' && !Array.isArray(table) &&
      Object.keys(table).every(identifier), 'Invalid manifest ' + name);
  }
  check([...Object.values(data.personas), ...Object.values(data.recipes),
    ...Object.values(data.scenarios)].every(safeText), 'Unsafe test definition');
  check(Object.values(data.profiles).every(n => Number.isSafeInteger(n) && n > 0), 'Invalid scale profile');
  check(Object.values(data.references).every(hash), 'Invalid visual reference hash');
  const digest = createHash('sha256').update(content).digest('hex');
  const repository = source.repository;
  return Object.entries(data.journeys).map(([journeyId, journey]) => {
    keys(journey, 'draft scenarios profiles guide');
    const { scenarios, profiles, guide } = journey;
    check(Array.isArray(guide) && guide.every(safeText), 'Invalid review guide');
    const draft = portableDraft(journey.draft);
    check(draft.personaRefs.length, 'Missing test persona');
    const links = draft.steps.flatMap(step => step.dependencies ?? []);
    check(links.every(dep => source.dependencies.includes(dep.repository) && hash(dep.fingerprint) &&
      /^[\w.-]+(?:\/[\w.-]+)*$/.test(dep.ref) && !dep.ref.split('/').includes('..')),
      'Unapproved or unpinned dependency');
    const dependencies = {
      personas: select(data.personas, draft.personaRefs, 'persona'),
      recipes: select(data.recipes, [draft.setupRef], 'recipe'),
      scenarios: select(data.scenarios, scenarios, 'scenario'),
      profiles: select(data.profiles, profiles, 'profile'),
      references: select(data.references, draft.screens.flatMap(s => s.maskedImageRef ? [s.maskedImageRef] : []), 'visual'),
      links, guide,
    };
    const workflowId = importId(project, 'git:' + repository + ':' + journeyId, 1);
    draft.provenance = 'git-test:' + workflowId + ':' + commit + ':' + digest;
    return { workflowId, repository, commit, journeyId, draft, dependencies };
  });
}
