// What one old card becomes as a goal. Pure: reads the card, writes nothing.
import { TaskCriticity, TaskStatus } from '../../tasks/task.enums';
import type { Task } from '../../tasks/task.entity';
import {
  normalizeQaChecklistState,
  parseQaChecklistItems,
} from '../../tasks/task-qa-checklist.util';
import type { LineProof } from '../goal-line.entity';
import type { GoalStage, Place, Size } from '../goal-stage.util';

export type GoalSourceTask = Pick<
  Task,
  | 'title' | 'status' | 'archivedInCycleId' | 'criticity' | 'taskNumber'
  | 'description' | 'businessDescription' | 'planCodeDescription' | 'testDescription'
  | 'qaChecklistState' | 'isBug' | 'bugReason'
>;

export interface GoalFill {
  stage: GoalStage;
  stopped: boolean;
  place: Place | null;
  size: Size | null;
  suggestion: { place: Place; size: Size; why: string } | null;
  objective: string | null;
  limits: string[];
  lines: { text: string; done: boolean; proof: LineProof | null }[];
  note: string | null;
  /** The same note in the shape agents pass work on with. */
  handoff: { done: string; next: string } | null;
  unclear: string[];
}

const RUNNING: TaskStatus[] = [TaskStatus.IN_PROGRESS, TaskStatus.DEV_TEST, TaskStatus.QA_TEST];
const BEFORE_GOALS: LineProof = { text: 'Finished before goals', by: 'person' };
const BY_PERSON: LineProof = { text: 'Tested by a person', by: 'person' };
const PICK_UP = 'Read the old plan and comments, and look for a branch, before going on.';
const OBJECTIVE_MAX = 400;
const NOTE_MAX = 1000;
// Headings old cards use, lower case and without accents. The first name found wins.
const OVERVIEW = ['overview', 'visao geral', 'objective', 'objetivo', 'goal', 'summary', 'resumo'];
const ACCEPTANCE = [
  'acceptance criteria', 'acceptance', 'criterios de aceitacao', 'criterios de aceite',
  'criterio de aceitacao', 'criterio de aceite', 'done when', 'pronto quando', 'feito quando',
];
const SCOPE = ['scope', 'escopo'];
const EXCLUDED_HEADINGS = ['out of scope', 'fora do escopo', 'fora de escopo', 'nao inclui', 'excluded', 'excluido'];
const EXCLUDED_ITEM =
  /^(excluded|not included|out of scope|exclu[íi](d[oa]s?)?|n[ãa]o inclui|fora d[eo] escopo)(?!\p{L})/iu;

function stageOf(task: GoalSourceTask): GoalStage {
  if (task.archivedInCycleId || task.status === TaskStatus.DONE) return 'done';
  if (RUNNING.includes(task.status)) return 'running';
  return /^discuss\b/i.test(task.title.trim()) ? 'discuss' : 'backlog';
}

function plain(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|~~)(.+?)\1/g, '$2')
    .replace(/\*([^*\s](?:[^*]*[^*\s])?)\*/g, '$1')
    // underscores only around words, so task_id stays whole
    .replace(/(?<![\p{L}\p{N}])(_{1,2})(?=\S)(.+?)(?<=\S)\1(?![\p{L}\p{N}])/gu, '$2')
    .replace(/\s+/g, ' ')
    .trim();
}

function headingOf(line: string): { level: number; title: string } | null {
  const found = line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
  if (!found) return null;
  const title = found[2]
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\*\*|__/g, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/\s*:\s*$/, '')
    .toLowerCase();
  return { level: found[1].length, title };
}

/** Lines under the first known heading, up to the next one of the same or a higher level. */
function section(body: string, titles: string[]): string[] {
  const lines = body.split('\n');
  const headings = lines.map(headingOf);
  for (const title of titles) {
    const start = headings.findIndex((heading) => heading && heading.level <= 3 && heading.title === title);
    if (start < 0) continue;
    const level = Math.max(headings[start]!.level, 2);
    const end = headings.findIndex((heading, i) => i > start && heading !== null && heading.level <= level);
    return lines.slice(start + 1, end < 0 ? undefined : end);
  }
  return [];
}

/** Top-level list items, with their wrapped text. Nested items are left out. */
function bullets(lines: string[]): string[] {
  const items: string[] = [];
  let open = false;
  for (const line of lines) {
    const item = line.match(/^ ?(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?(.*)$/);
    if (item) {
      items.push(item[1]);
      open = true;
    } else if (open && /^\s+(?!\s|[-*+]\s|\d+[.)]\s)\S/.test(line)) {
      items[items.length - 1] += ` ${line.trim()}`;
    } else {
      open = false;
    }
  }
  return items.map(plain).filter(Boolean);
}

/** The first paragraph of prose before any heading: lists, tables, quotes and code are passed over. */
function firstPlainParagraph(body: string): string[] {
  const blocks = body.replace(/^ {0,3}(```|~~~)[\s\S]*?(^ {0,3}\1|(?![\s\S]))/gm, '\n').split(/\n[ \t]*\n/);
  for (const block of blocks) {
    const lines = block.split('\n').filter((line) => line.trim());
    if (!lines.length) continue;
    const heading = lines.findIndex((line) => headingOf(line));
    const before = heading < 0 ? lines : lines.slice(0, heading);
    const plainBlock = before.length && !/^(\s*([-*+]\s|\d+[.)]\s|[|>]|<)| {4}|\t)/.test(before[0]);
    if (plainBlock && plain(before.join(' '))) return before;
    if (heading >= 0) break;
  }
  return [];
}

function objectiveOf(body: string): string | null {
  const overview = section(body, OVERVIEW);
  const paragraph: string[] = [];
  for (const line of overview.length ? overview : firstPlainParagraph(body)) {
    if (/^#/.test(line) || !line.trim()) {
      if (paragraph.length || /^#/.test(line)) break;
      continue;
    }
    paragraph.push(line.replace(/^\s*(?:>|[-*+]\s|\d+[.)]\s)\s*/, ''));
  }
  const text = plain(paragraph.join(' '));
  if (text.length < OBJECTIVE_MAX) return text || null;
  const head = text.slice(0, OBJECTIVE_MAX);
  const sentence = head.match(/^.*[.!?](?=\s)/)?.[0];
  return sentence ?? head.slice(0, head.lastIndexOf(' ') > 0 ? head.lastIndexOf(' ') : OBJECTIVE_MAX - 1);
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

/** Job lines under a title that fit in `max` characters; the rest is counted, never silently lost. */
function jobList(title: string, jobs: GoalSourceTask[], max: number): string {
  if (!jobs.length) return '';
  let text = title;
  for (const [i, job] of jobs.entries()) {
    const running = stageOf(job) === 'running' ? ' (in progress)' : '';
    const line = `\n- #${job.taskNumber} ${job.title}${running}`;
    if (text.length + line.length > max - 30) return `${text}\n- and ${jobs.length - i} more jobs`;
    text += line;
  }
  return text;
}

/** What the next agent needs for a card left in the middle of work. Only what the card says. */
function handoffOf(children: GoalSourceTask[], bugReason: string | null): { done: string; next: string } {
  const done = jobList('Jobs done:', children.filter((job) => stageOf(job) === 'done'), NOTE_MAX);
  const bug = bugReason ? cut(`Bug: ${bugReason}`, 400) : '';
  const open = jobList(
    'Jobs still open:',
    children.filter((job) => stageOf(job) !== 'done'),
    NOTE_MAX - bug.length - PICK_UP.length - 2,
  );
  return { done, next: [open, bug, PICK_UP].filter(Boolean).join('\n') };
}

export function goalFromTask(task: GoalSourceTask, children: GoalSourceTask[] = []): GoalFill {
  const own = stageOf(task);
  // A card still in To Do with a job started or done is work to continue, not backlog.
  const jobStarted = children.some((job) => ['running', 'done'].includes(stageOf(job)));
  const stage = own === 'backlog' && jobStarted ? 'ready' : own;
  const unix = (text: string | null) => (text ?? '').replace(/\r\n?/g, '\n');
  const body = unix(task.businessDescription?.trim() ? task.businessDescription : task.description);
  const objective = objectiveOf(body);
  const criteria = bullets(section(body, ACCEPTANCE));
  const finished = stage === 'done' ? BEFORE_GOALS : null;

  let lines: GoalFill['lines'] = criteria.map((text) => ({ text, done: !!finished, proof: finished }));
  if (!lines.length) {
    const state = normalizeQaChecklistState(task.qaChecklistState);
    lines = parseQaChecklistItems(unix(task.testDescription)).map((item) => {
      const ticked =
        state.checkedItemIds.includes(item.id) && !state.buggedItemIds.includes(item.id);
      const proof = ticked ? BY_PERSON : finished;
      return { text: plain(item.label), done: !!proof, proof };
    });
  }

  let size: Size | null = null;
  let suggestion: GoalFill['suggestion'] = null;
  if (stage === 'backlog') {
    size = children.length <= 1 ? 'small' : children.length <= 4 ? 'medium' : 'large';
    const why = task.isBug
      ? 'It has an open bug.'
      : task.criticity === TaskCriticity.CRITICAL
        ? 'It is marked critical.'
        : task.planCodeDescription?.trim() && criteria.length
          ? 'It has a plan and acceptance criteria.'
          : null;
    suggestion = why
      ? { place: 'next', size, why }
      : { place: 'later', size, why: 'It has no bug, is not critical and is not fully planned.' };
  }

  const bugReason = (task.isBug && task.bugReason?.trim()) || null;
  const unclear: string[] = [];
  if (!objective) unclear.push('No objective');
  if (!lines.length) unclear.push('No finish line');
  if (stage === 'done' && children.some((job) => stageOf(job) !== 'done')) {
    unclear.push('Open job in a finished goal');
  }

  const started = stage === 'running' || (stage !== 'done' && jobStarted);
  const handoff = started
    ? handoffOf(children, bugReason)
    : bugReason
      ? { done: '', next: cut(`Bug: ${bugReason}`, NOTE_MAX) }
      : null;

  return {
    stage,
    stopped: stage === 'running',
    place: stage === 'backlog' ? 'new' : null,
    size,
    suggestion,
    objective,
    limits: [
      ...bullets(section(body, SCOPE)).filter((item) => EXCLUDED_ITEM.test(item)),
      ...bullets(section(body, EXCLUDED_HEADINGS)),
    ],
    lines,
    note: started
      ? [handoff!.done, handoff!.next].filter(Boolean).join('\n')
      : bugReason,
    handoff,
    unclear,
  };
}

// ponytail: runnable self-check via npm run test:goal-import
if (require.main === module) {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  const { TODO, IN_PROGRESS, DEV_TEST, QA_TEST, DONE } = TaskStatus;

  const card = (over: Partial<GoalSourceTask> = {}): GoalSourceTask => ({
    title: 'A card',
    status: TODO,
    archivedInCycleId: null,
    criticity: TaskCriticity.MEDIUM,
    taskNumber: 1,
    description: null,
    businessDescription: null,
    planCodeDescription: null,
    testDescription: null,
    qaChecklistState: {},
    isBug: false,
    bugReason: null,
    ...over,
  });
  const finished = { text: 'Finished before goals', by: 'person' };
  const tested = { text: 'Tested by a person', by: 'person' };
  const body = `## Overview
**Cards** become [goals](http://x) with \`task_id\` kept.
Second line.

Second paragraph.

## Scope
- Rows are filled.
- Not included: deleted pictures.
- **Excluded:** dates.
- out of scope: priority.

## Acceptance Criteria
- First
  - nested, ignored
- [ ] Second

## Notes
- not a line`;

  // stage table
  for (const [over, stage, place] of [
    [{ status: DONE }, 'done', null],
    [{ status: TODO, archivedInCycleId: 'c' }, 'done', null],
    [{ status: IN_PROGRESS, archivedInCycleId: 'c' }, 'done', null],
    [{ status: IN_PROGRESS }, 'running', null],
    [{ status: DEV_TEST }, 'running', null],
    [{ status: QA_TEST }, 'running', null],
    [{ title: 'Discuss the board' }, 'discuss', null],
    [{ title: 'DISCUSS: x' }, 'discuss', null],
    [{ title: 'Discussion page' }, 'backlog', 'new'],
    [{}, 'backlog', 'new'],
  ] as Array<[Partial<GoalSourceTask>, GoalStage, Place | null]>) {
    const fill = goalFromTask(card(over));
    assert.deepEqual(
      [fill.stage, fill.place, fill.stopped],
      [stage, place, stage === 'running'],
      JSON.stringify(over),
    );
    assert.equal(fill.suggestion !== null, stage === 'backlog');
    assert.equal(fill.size !== null, stage === 'backlog');
  }

  // suggestion and size
  const place = (over: Partial<GoalSourceTask>) => goalFromTask(card(over)).suggestion?.place;
  assert.equal(place({}), 'later');
  assert.equal(place({ isBug: true }), 'next');
  assert.equal(place({ criticity: TaskCriticity.CRITICAL }), 'next');
  assert.equal(place({ planCodeDescription: 'Plan', businessDescription: body }), 'next');
  assert.equal(place({ planCodeDescription: 'Plan' }), 'later');
  assert.equal(place({ businessDescription: body }), 'later');
  for (const [count, size] of [[0, 'small'], [1, 'small'], [2, 'medium'], [4, 'medium'], [5, 'large']] as const) {
    const fill = goalFromTask(card(), Array.from({ length: count }, () => card()));
    assert.deepEqual([fill.size, fill.suggestion?.size], [size, size], `${count} children`);
    assert.match(fill.suggestion?.why ?? '', /^[^.]+\.$/);
  }

  // objective, lines, limits; Windows line ends and lower case headings give the same
  const full = goalFromTask(card({ businessDescription: body }));
  assert.equal(full.objective, 'Cards become goals with task_id kept. Second line.');
  assert.deepEqual(full.lines, [
    { text: 'First', done: false, proof: null },
    { text: 'Second', done: false, proof: null },
  ]);
  assert.deepEqual(full.limits, [
    'Not included: deleted pictures.',
    'Excluded: dates.',
    'out of scope: priority.',
  ]);
  assert.deepEqual(full.unclear, []);
  assert.deepEqual(goalFromTask(card({ businessDescription: body.replace(/\n/g, '\r\n') })), full);
  assert.deepEqual(goalFromTask(card({ businessDescription: body.toLowerCase() })).lines.map((l) => l.text), ['first', 'second']);
  assert.deepEqual(goalFromTask(card({ businessDescription: '  ', description: body })), full);

  // Portuguese with accents
  const pt = goalFromTask(card({
    businessDescription: '## Overview\nNão perder informação: é só ação.\n## Acceptance Criteria\n- Número e opção aparecem.',
  }));
  assert.equal(pt.objective, 'Não perder informação: é só ação.');
  assert.equal(pt.lines[0].text, 'Número e opção aparecem.');

  // long objective is cut at a sentence end; one with no sentence end at a word
  const sentence = 'x'.repeat(99) + '. ';
  const long = goalFromTask(card({ description: `## Overview\n${sentence.repeat(6)}` })).objective!;
  assert.ok(long.length < 400 && long.endsWith('.') && long.length > 300);
  const words = goalFromTask(card({ description: `## Overview\n${'word '.repeat(200)}` })).objective!;
  assert.ok(words.length < 400 && words.endsWith('word'));

  // old and Portuguese headings
  const old = goalFromTask(card({
    businessDescription: [
      '## Visão geral', 'Guardar o recibo.', '## Escopo', '- Inclui: baixar.', '- Exclui: imprimir.',
      '- Excluído: enviar.', '- Não inclui: assinar.', '- Excluindo o resto.',
      '### Fora do escopo', '- Fax.', '## Critérios de aceitação:', '- O recibo abre.',
    ].join('\n'),
  }));
  assert.equal(old.objective, 'Guardar o recibo.');
  assert.deepEqual(old.lines.map((l) => l.text), ['O recibo abre.']);
  assert.deepEqual(old.limits, ['Exclui: imprimir.', 'Excluído: enviar.', 'Não inclui: assinar.', 'Fax.']);
  const headed = (text: string) => goalFromTask(card({ businessDescription: text }));
  assert.equal(headed('## Objetivo\nVender mais.').objective, 'Vender mais.');
  assert.equal(headed('# Overview\nTop.').objective, 'Top.');
  assert.equal(headed('## Done When\n- It opens.').lines[0].text, 'It opens.');
  assert.equal(headed('## Critérios de Aceite (v2)\n- Abre.').lines[0].text, 'Abre.');
  // checks and verification steps are never taken as the finish line
  assert.deepEqual(headed('## Checks\n- npm test\n## Verification\n- look').lines, []);

  // without headings, or before them, the first paragraph of prose is the objective
  assert.equal(headed('The list is slow.\nMake it fast.\n\nMore.').objective, 'The list is slow. Make it fast.');
  assert.equal(headed('- a list\n\n```\ncode\n\nmore\n```\n\nThe prose.').objective, 'The prose.');
  assert.equal(headed('Intro line.\n## Execution Plan\n- step').objective, 'Intro line.');
  assert.equal(headed('## Execution Plan\n\nNot an objective.').objective, null);
  assert.deepEqual(headed('Just a line\n- a bullet').unclear, ['No finish line']);

  // no headings, no text
  for (const text of ['- a bullet', '', null]) {
    const fill = goalFromTask(card({ businessDescription: text }));
    assert.equal(fill.objective, null);
    assert.deepEqual([fill.lines, fill.limits], [[], []]);
    assert.deepEqual(fill.unclear, ['No objective', 'No finish line']);
  }

  // test steps as the finish line, with ticks; bugged ticks do not count
  const steps = '## O que verificar\r\n- [ ] Abrir\r\n- [ ] Salvar\r\n- [ ] Sair';
  const ticks = { checkedItemIds: ['item-0', 'item-2'], buggedItemIds: ['item-2'] };
  const fromSteps = goalFromTask(card({ status: QA_TEST, testDescription: steps, qaChecklistState: ticks }));
  assert.deepEqual(fromSteps.lines, [
    { text: 'Abrir', done: true, proof: tested },
    { text: 'Salvar', done: false, proof: null },
    { text: 'Sair', done: false, proof: null },
  ]);
  const doneSteps = goalFromTask(card({ status: DONE, testDescription: steps, qaChecklistState: ticks }));
  assert.deepEqual(doneSteps.lines.map((l) => l.proof), [tested, finished, finished]);
  const doneBody = goalFromTask(card({ status: DONE, businessDescription: body, testDescription: steps, qaChecklistState: ticks }));
  assert.deepEqual(doneBody.lines, [
    { text: 'First', done: true, proof: finished },
    { text: 'Second', done: true, proof: finished },
  ]);

  // bug
  assert.equal(goalFromTask(card({ isBug: true, bugReason: 'It crashes' })).note, 'It crashes');
  assert.equal(goalFromTask(card({ isBug: false, bugReason: 'Old' })).note, null);

  // a finished goal with an open job
  const openJob = goalFromTask(card({ status: DONE, businessDescription: body }), [card({ status: DONE }), card()]);
  assert.deepEqual(openJob.unclear, ['Open job in a finished goal']);
  assert.deepEqual(goalFromTask(card({ status: DONE, businessDescription: body }), [card({ status: DONE })]).unclear, []);
  assert.equal(goalFromTask(card()).note, null);

  // a card in the middle of work: the next agent gets what the card says, nothing more
  const read = 'Read the old plan and comments, and look for a branch, before going on.';
  const jobs = [
    card({ title: 'Tables', taskNumber: 11, status: DONE }),
    card({ title: 'Rules', taskNumber: 12, status: IN_PROGRESS }),
    card({ title: 'Page', taskNumber: 13 }),
  ];
  assert.equal(
    goalFromTask(card({ status: IN_PROGRESS }), jobs).note,
    `Jobs done:\n- #11 Tables\nJobs still open:\n- #12 Rules (in progress)\n- #13 Page\n${read}`,
  );
  assert.equal(
    goalFromTask(card({ status: DEV_TEST, isBug: true, bugReason: 'It crashes' })).note,
    `Bug: It crashes\n${read}`,
  );
  assert.equal(goalFromTask(card({ status: QA_TEST })).note, read);
  assert.deepEqual(goalFromTask(card({ status: IN_PROGRESS }), jobs).handoff, {
    done: 'Jobs done:\n- #11 Tables',
    next: `Jobs still open:\n- #12 Rules (in progress)\n- #13 Page\n${read}`,
  });
  // a To Do card with a job started or done is ready to be continued
  for (const status of [IN_PROGRESS, DONE]) {
    const half = goalFromTask(card(), [card({ status, title: 'Rules', taskNumber: 12 }), card()]);
    assert.deepEqual([half.stage, half.place, half.stopped, half.suggestion], ['ready', null, false, null]);
    assert.match(`${half.handoff!.done}\n${half.handoff!.next}`, /#12 Rules/);
    assert.ok(half.unclear.includes('No finish line'));
  }
  assert.equal(goalFromTask(card({ title: 'Discuss x' }), jobs).stage, 'discuss');
  assert.equal(goalFromTask(card(), [card()]).stage, 'backlog');
  assert.deepEqual(goalFromTask(card({ isBug: true, bugReason: 'It crashes' })).handoff, {
    done: '',
    next: 'Bug: It crashes',
  });
  const many = goalFromTask(
    card({ status: IN_PROGRESS, isBug: true, bugReason: 'b'.repeat(3000) }),
    Array.from({ length: 200 }, (_, i) => card({ title: 'x'.repeat(50), taskNumber: i, status: i % 2 ? DONE : TODO })),
  ).handoff!;
  assert.ok(many.done.length <= 1000 && many.next.length <= 1000 && many.next.endsWith(read));
  assert.match(many.done, /more jobs$/);

  // no side effect
  const frozen = card({ status: DONE, testDescription: steps, qaChecklistState: Object.freeze({ ...ticks }) });
  Object.freeze(frozen);
  goalFromTask(frozen, Object.freeze([frozen]) as GoalSourceTask[]);

  console.log('goal import: ok');
}
