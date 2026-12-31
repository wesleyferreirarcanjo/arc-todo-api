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
  unclear: string[];
}

const RUNNING: TaskStatus[] = [TaskStatus.IN_PROGRESS, TaskStatus.DEV_TEST, TaskStatus.QA_TEST];
const BEFORE_GOALS: LineProof = { text: 'Finished before goals', by: 'person' };
const BY_PERSON: LineProof = { text: 'Tested by a person', by: 'person' };
const PICK_UP = 'Read the old plan and comments, and look for a branch, before going on.';
const OBJECTIVE_MAX = 400;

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

/** Lines under `## <title>`, up to the next heading of level one or two. */
function section(body: string, title: string): string[] {
  const lines = body.split('\n');
  const start = lines.findIndex((line) => {
    const heading = line.match(/^##\s+(.+?)\s*#*\s*$/);
    return heading?.[1].toLowerCase() === title.toLowerCase();
  });
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,2}\s/.test(line));
  return end < 0 ? rest : rest.slice(0, end);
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

function objectiveOf(body: string): string | null {
  const paragraph: string[] = [];
  for (const line of section(body, 'Overview')) {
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

/** What the next agent needs for a card left in the middle of work. Only what the card says. */
function handoff(children: GoalSourceTask[], bugReason: string | null): string {
  const list = (title: string, jobs: GoalSourceTask[]) =>
    jobs.length
      ? [
          title,
          ...jobs.map(
            (job) => `- #${job.taskNumber} ${job.title}${stageOf(job) === 'running' ? ' (in progress)' : ''}`,
          ),
        ]
      : [];
  return [
    ...list('Jobs done:', children.filter((job) => stageOf(job) === 'done')),
    ...list('Jobs still open:', children.filter((job) => stageOf(job) !== 'done')),
    ...(bugReason ? [`Bug: ${bugReason}`] : []),
    PICK_UP,
  ].join('\n');
}

export function goalFromTask(task: GoalSourceTask, children: GoalSourceTask[] = []): GoalFill {
  const stage = stageOf(task);
  const unix = (text: string | null) => (text ?? '').replace(/\r\n?/g, '\n');
  const body = unix(task.businessDescription?.trim() ? task.businessDescription : task.description);
  const objective = objectiveOf(body);
  const criteria = bullets(section(body, 'Acceptance Criteria'));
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

  return {
    stage,
    stopped: stage === 'running',
    place: stage === 'backlog' ? 'new' : null,
    size,
    suggestion,
    objective,
    limits: bullets(section(body, 'Scope')).filter((item) =>
      /^(excluded|not included|out of scope)\b/i.test(item),
    ),
    lines,
    note: stage === 'running' ? handoff(children, bugReason) : bugReason,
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

  // no headings, no text
  for (const text of ['Just a line\n- a bullet', '', null]) {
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

  // no side effect
  const frozen = card({ status: DONE, testDescription: steps, qaChecklistState: Object.freeze({ ...ticks }) });
  Object.freeze(frozen);
  goalFromTask(frozen, Object.freeze([frozen]) as GoalSourceTask[]);

  console.log('goal import: ok');
}
