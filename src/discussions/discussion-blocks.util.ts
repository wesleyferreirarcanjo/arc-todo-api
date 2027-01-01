/**
 * The closed list of discussion blocks: validation, answers, and the text a person copies.
 * Self-check: `npm run test:discussions`.
 */

export const MAX_BLOCKS = 60;
export const MAX_BLOCKS_BYTES = 256 * 1024;
export const MAX_SKETCH_BYTES = 60 * 1024;
export const MAX_COPY_CHARS = 16000;
const MAX_ANSWER_CHARS = 4000;
/** What would make the whole page better. No block can have this id. */
export const PAGE_KEY = '$page';

export interface Option {
  id: string;
  label: string;
  what?: string;
  recommended?: boolean;
  good?: string[];
  bad?: string[];
  /** What the option looks like: a page of the design, or a small drawing. */
  design_page_id?: string;
  design_board_id?: string;
  html?: string;
}
export interface Step { id: string; title: string; what?: string; gets?: string; built?: boolean }

/** A part shows while every named choice has one of the listed options. */
type When = Record<string, string[]>;

export interface Block {
  id: string;
  kind: string;
  title?: string;
  question?: string;
  options?: Option[];
  steps?: Step[];
  [field: string]: unknown;
}

const REACTIONS = { good: 'good', change: 'change it', later: 'later' } as const;

export interface StepsValue {
  order?: string[];
  reactions?: Record<string, keyof typeof REACTIONS>;
  comments?: Record<string, string>;
}

export interface Answer {
  value?: string | StepsValue;
  comment?: string;
  /** The person does not understand this part. Any block can have it. */
  unclear?: true;
  revision: number;
  stale?: boolean;
  /** The old answer in words, kept when the question changed. */
  was?: string;
}
export type Answers = Record<string, Answer>;

export interface DiscussionContent {
  title: string;
  blocks: Block[];
  answers: Answers;
}

type Check = (value: unknown, at: string) => void;

/** Why a block list or an answer was refused; the service turns it into an API error. */
export class BlockError extends Error {}

function fail(message: string): never {
  throw new BlockError(message);
}

const has = (row: object, key: string) => Object.prototype.hasOwnProperty.call(row, key);

function object(value: unknown, at: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${at} must be an object.`);
  return value as Record<string, unknown>;
}

/** A trailing `?` marks an optional field. Unknown fields are refused. */
function shape(fields: Record<string, Check>): Check {
  const known = new Map(
    Object.entries(fields).map(([key, check]) => [
      key.replace(/\?$/, ''),
      { check, optional: key.endsWith('?') },
    ]),
  );
  return (value, at) => {
    const row = object(value, at);
    for (const key of Object.keys(row)) {
      if (!known.has(key)) fail(`${at}: unknown field "${key}".`);
    }
    for (const [key, { check, optional }] of known) {
      if (row[key] !== undefined) check(row[key], `${at}.${key}`);
      else if (!optional) fail(`${at}.${key} is required.`);
    }
  };
}

const str: Check = (value, at) => {
  if (typeof value !== 'string') fail(`${at} must be text.`);
};
const text: Check = (value, at) => {
  if (typeof value !== 'string' || !value.trim()) fail(`${at} must be non-empty text.`);
};
const id: Check = (value, at) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    fail(`${at} must be 1-64 letters, digits, "-" or "_".`);
  }
};
const bool: Check = (value, at) => {
  if (typeof value !== 'boolean') fail(`${at} must be true or false.`);
};

function oneOf(...allowed: string[]): Check {
  return (value, at) => {
    if (!allowed.includes(value as string)) fail(`${at} must be one of: ${allowed.join(', ')}.`);
  };
}

function list(item: Check, min = 0): Check {
  return (value, at) => {
    if (!Array.isArray(value) || value.length < min) {
      fail(`${at} must be a list${min ? ` with at least ${min}` : ''}.`);
    }
    value.forEach((entry, i) => item(entry, `${at}[${i}]`));
  };
}

/** A list of rows with ids that do not repeat. */
function rows(fields: Record<string, Check>, min = 1): Check {
  const each = list(shape({ id, ...fields }), min);
  return (value, at) => {
    each(value, at);
    const ids = (value as { id: string }[]).map((r) => r.id);
    if (new Set(ids).size !== ids.length) fail(`${at}: ids must not repeat.`);
  };
}

const sketch: Check = (value, at) => {
  text(value, at);
  if (Buffer.byteLength(value as string) > MAX_SKETCH_BYTES) fail(`${at} is over 60 KB.`);
};

function options(extra: Record<string, Check>): Check {
  const each = rows({
    label: text, 'what?': str, 'recommended?': bool,
    'design_page_id?': text, 'design_board_id?': text, 'html?': sketch, ...extra,
  });
  return (value, at) => {
    each(value, at);
    (value as Option[]).forEach((o, i) => {
      if (o.html && o.design_page_id) fail(`${at}[${i}] shows one picture: html or design_page_id, not both.`);
      if (o.design_board_id && !o.design_page_id) fail(`${at}[${i}].design_board_id needs its design_page_id.`);
    });
    if ((value as Option[]).filter((o) => o.recommended).length > 1) {
      fail(`${at}: only one option may be recommended.`);
    }
  };
}

const when: Check = (value, at) => {
  for (const [blockId, chosen] of Object.entries(object(value, at))) {
    list(id, 1)(chosen, `${at}.${blockId}`);
  }
};

const KINDS: Record<string, Record<string, Check>> = {
  text: { text },
  steps: { steps: rows({ title: text, 'what?': str, 'gets?': str, 'built?': bool }) },
  choice: { question: text, 'why?': str, options: options({}) },
  compare: { 'question?': str, options: options({ good: list(str), bad: list(str) }) },
  flow: {
    nodes: rows({ label: text, 'when?': when }),
    edges: list(shape({ from: id, to: id, 'label?': str, 'when?': when })),
  },
  lanes: {
    lanes: rows({
      label: text,
      items: rows({ label: text, 'state?': oneOf('working', 'waits', 'needs_you', 'done'), 'when?': when }, 0),
      'when?': when,
    }),
    'summary?': list(shape({ text, 'when?': when })),
  },
  table: { columns: list(str, 1), rows: list(list(str)) },
  picture: { 'evidence_id?': text, 'design_page_id?': text, 'design_board_id?': text },
  sketch: { html: sketch },
  note: {},
};

const isQuestion = (b: Block) => b.kind === 'choice' || b.kind === 'compare';

/** Every part of a drawing that may carry `when`. */
function parts(block: Block): { when?: When }[] {
  if (block.kind === 'flow') {
    return [...(block.nodes as []), ...(block.edges as [])];
  }
  if (block.kind !== 'lanes') return [];
  const lanes = block.lanes as { when?: When; items: { when?: When }[] }[];
  return [...lanes, ...lanes.flatMap((l) => l.items), ...((block.summary ?? []) as { when?: When }[])];
}

/** Throws BlockError on the first thing wrong. */
export function assertBlocks(value: unknown): asserts value is Block[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_BLOCKS) {
    fail(`blocks must be a list of 1 to ${MAX_BLOCKS} blocks.`);
  }
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_BLOCKS_BYTES) fail('blocks are over 256 KB.');
  const seen = new Map<string, Block>();
  value.forEach((raw, i) => {
    const block = object(raw, `blocks[${i}]`) as Block;
    if (!has(KINDS, block.kind)) fail(`blocks[${i}]: unknown kind "${String(block.kind)}".`);
    const at = `blocks[${i}] (${block.kind})`;
    shape({ id, kind: str, 'title?': str, ...KINDS[block.kind] })(block, at);
    if (seen.has(block.id)) fail(`${at}: id "${block.id}" is used twice.`);
    seen.set(block.id, block);
    if (block.kind === 'picture' && !block.evidence_id === !block.design_page_id) {
      fail(`${at}: give exactly one of evidence_id or design_page_id.`);
    }
    if (block.kind === 'picture' && block.design_board_id && !block.design_page_id) {
      fail(`${at}: design_board_id needs its design_page_id.`);
    }
    if (block.kind === 'table') {
      const width = (block.columns as string[]).length;
      if ((block.rows as string[][]).some((r) => r.length !== width)) {
        fail(`${at}: every row needs ${width} cells.`);
      }
    }
    if (block.kind === 'flow') {
      const nodes = new Set((block.nodes as { id: string }[]).map((n) => n.id));
      for (const e of block.edges as { from: string; to: string }[]) {
        if (!nodes.has(e.from) || !nodes.has(e.to)) fail(`${at}: an edge names an unknown node.`);
      }
    }
  });
  // A drawing may follow a choice that comes later on the page, so this runs after all ids are known.
  for (const block of seen.values()) {
    const at = `block "${block.id}"`;
    for (const [blockId, chosen] of parts(block).flatMap((p) => Object.entries(p.when ?? {}))) {
      const source = seen.get(blockId);
      if (!source || !isQuestion(source)) {
        fail(`${at}: "when" names "${blockId}", which is not a choice or compare block of this page.`);
      }
      const unknown = chosen.find((c) => !source.options!.some((o) => o.id === c));
      if (unknown) fail(`${at}: "when" names the unknown option "${unknown}" of "${blockId}".`);
    }
  }
}

/** What an answer was given to. When it changes, the answer is stale. */
function asked(block: Block): string {
  return JSON.stringify([
    block.kind,
    isQuestion(block) ? (block.question ?? '') : '',
    (block.options ?? []).map((o) => [o.id, o.label, o.what ?? '', o.good ?? [], o.bad ?? []]),
    (block.steps ?? []).map((s) => [s.id, s.title, s.what ?? '', s.gets ?? '']),
  ]);
}

/**
 * Answers of blocks that still exist stay; a changed question marks its answer stale.
 * A part that changed is no longer "not clear": the person looks at it anew. A wish for the page ends with its version.
 */
export function carryAnswers(before: Block[], after: Block[], answers: Answers): Answers {
  const old = new Map(before.map((b) => [b.id, b]));
  const kept: Answers = {};
  for (const block of after) {
    if (!has(answers, block.id)) continue;
    const previous = old.get(block.id);
    let answer = answers[block.id];
    if (answer.unclear && JSON.stringify(previous) !== JSON.stringify(block)) {
      const { unclear: _, ...rest } = answer;
      // What was not clear about a part that takes no answer is settled with it.
      if (rest.value === undefined && !isQuestion(block)) continue;
      answer = rest;
    }
    kept[block.id] =
      previous && !answer.stale && asked(previous) !== asked(block)
        ? { ...answer, stale: true, was: said(previous, answer) }
        : answer;
  }
  return kept;
}

function short(value: unknown, at: string): string {
  if (typeof value !== 'string' || value.length > MAX_ANSWER_CHARS) {
    fail(`${at} must be text of at most ${MAX_ANSWER_CHARS} characters.`);
  }
  return value;
}

const stepsValue = shape({
  'order?': list(id),
  'reactions?': (value, at) => {
    for (const reaction of Object.values(object(value, at))) {
      oneOf(...Object.keys(REACTIONS))(reaction, at);
    }
  },
  'comments?': (value, at) => {
    for (const comment of Object.values(object(value, at))) short(comment, at);
  },
});

/**
 * Merge a `{ blockId: { value, comment } | null }` patch. An option or step the page no longer has
 * is kept and marked stale: the person answered an older revision, and answers are never lost.
 */
export function patchAnswers(
  blocks: Block[],
  answers: Answers,
  patch: unknown,
  revision: number,
): Answers {
  const next: Answers = { ...answers };
  const byId = new Map(blocks.map((b) => [b.id, b]));
  for (const [blockId, raw] of Object.entries(object(patch, 'answers'))) {
    if (raw === null) {
      delete next[blockId];
      continue;
    }
    const at = `answers.${blockId}`;
    shape({
      'value?': () => {},
      'comment?': (v, where) => void short(v, where),
      'unclear?': bool,
    })(raw, at);
    const { value, comment, unclear } = raw as { value?: unknown; comment?: string; unclear?: boolean };
    if (blockId === PAGE_KEY) {
      if (value !== undefined || unclear) fail(`${at} takes only a comment.`);
      if (comment) next[PAGE_KEY] = { comment, revision };
      else delete next[PAGE_KEY];
      continue;
    }
    const block = byId.get(blockId);
    const answerable = block && ['choice', 'compare', 'steps', 'note'].includes(block.kind);
    if (!block || (!answerable && (value !== undefined || !unclear))) {
      fail(`Block "${blockId}" takes no answer on this page.`);
    }
    let outdated = false;
    if (value !== undefined && block.kind === 'steps') {
      stepsValue(value, `${at}.value`);
      const known = new Set(block.steps!.map((s) => s.id));
      outdated = ((value as StepsValue).order ?? []).some((s) => !known.has(s));
    } else if (value !== undefined) {
      const given = short(value, `${at}.value`);
      outdated = isQuestion(block) && !block.options!.some((o) => o.id === given);
    }
    if (value === undefined && !comment && !unclear) {
      delete next[blockId];
      continue;
    }
    next[blockId] = {
      ...(value === undefined ? {} : { value: value as Answer['value'] }),
      ...(comment ? { comment } : {}),
      ...(unclear ? { unclear: true as const } : {}),
      revision,
      ...(outdated ? { stale: true } : {}),
    };
  }
  if (Buffer.byteLength(JSON.stringify(next)) > MAX_BLOCKS_BYTES) fail('answers are over 256 KB.');
  return next;
}

function said(block: Block, answer: Answer): string {
  const value = answer.value;
  if (value === undefined) return '';
  if (typeof value === 'string') {
    return block.options?.find((o) => o.id === value)?.label ?? value;
  }
  const steps = new Map((block.steps ?? []).map((s) => [s.id, s.title]));
  const name = (stepId: string) => steps.get(stepId) ?? stepId;
  const out: string[] = [];
  if (value.order?.length) {
    out.push(`Order: ${value.order.map((s, i) => `${i + 1}. ${name(s)}`).join('; ')}`);
  }
  for (const [stepId, reaction] of Object.entries(value.reactions ?? {})) {
    out.push(`${name(stepId)}: ${REACTIONS[reaction]}`);
  }
  for (const [stepId, comment] of Object.entries(value.comments ?? {})) {
    if (comment) out.push(`Comment on ${name(stepId)}: ${comment}`);
  }
  return out.join('. ');
}

const questionOf = (b: Block) =>
  b.question || b.title || (typeof b.text === 'string' && oneLine(b.text).slice(0, 80)) || (b.kind === 'steps' ? 'The plan' : b.kind === 'note' ? 'Note' : b.id);

export interface Summary {
  answers: {
    block_id: string; question: string; answer: string; comment?: string;
    /** Only for a chosen option: which one, what it gives, and what the person passed over. */
    option_id?: string; means?: string; recommended?: boolean; not_chosen?: string[];
  }[];
  open: { block_id: string; question: string; options: string[]; comment?: string }[];
  stale: { block_id: string; question: string; earlier: string; comment?: string }[];
  /** Parts the person does not understand. Make them clearer before asking again. */
  unclear: { block_id: string; kind: string; question: string; comment?: string }[];
  /** What would make the whole page better, in the person's words. */
  improve?: string;
}

/** An option as the person read it, so a label such as "Big message" does not have to be guessed. */
function meaning(option: Option): string {
  return [
    option.what,
    option.good?.length && `Good: ${option.good.join(', ')}`,
    option.bad?.length && `Bad: ${option.bad.join(', ')}`,
  ].filter(Boolean).join('. ');
}

function chosen(block: Block, answer: Answer) {
  const option = isQuestion(block) ? block.options!.find((o) => o.id === answer.value) : undefined;
  if (!option) return {};
  const means = meaning(option);
  return {
    option_id: option.id,
    ...(means ? { means } : {}),
    recommended: !!option.recommended,
    not_chosen: block.options!.filter((o) => o !== option).map((o) => o.label),
  };
}

/** The answers in words, in page order. A stale question is also open. */
export function summarize({ blocks, answers }: Pick<DiscussionContent, 'blocks' | 'answers'>): Summary {
  const out: Summary = { answers: [], open: [], stale: [], unclear: [] };
  if (has(answers, PAGE_KEY)) out.improve = answers[PAGE_KEY].comment;
  for (const block of blocks) {
    const answer = has(answers, block.id) ? answers[block.id] : undefined;
    const row = { block_id: block.id, question: questionOf(block) };
    const comment = answer?.comment ? { comment: answer.comment } : {};
    if (answer?.stale) {
      out.stale.push({ ...row, earlier: answer.was ?? said(block, answer), ...comment });
    } else if (answer?.value !== undefined) {
      out.answers.push({ ...row, answer: said(block, answer), ...chosen(block, answer), ...comment });
    }
    if (answer?.unclear) out.unclear.push({ ...row, kind: block.kind, ...comment });
    if (isQuestion(block) && (answer?.stale || answer?.value === undefined)) {
      // A comment without a choice stays with the open question.
      const open = answer?.stale ? {} : comment;
      out.open.push({ ...row, options: block.options!.map((o) => o.label), ...open });
    }
  }
  return out;
}

export function stateOf(blocks: Block[], answers: Answers): 'open' | 'answered' {
  const questions = blocks.filter(isQuestion);
  const done = (b: Block) =>
    answers[b.id]?.value !== undefined && !answers[b.id].stale && !answers[b.id].unclear;
  return questions.length && questions.every(done) ? 'answered' : 'open';
}

/** Where the page belongs. A pasted text arrives in a chat that knows nothing about it. */
export interface CopySource {
  id: string;
  revision: number;
  /** All pages of the discussion, this one included. `changed`: after the newest page was written. */
  pages?: { id: string; title: string; changed?: boolean }[];
  project: { name: string; acronym: string };
  system?: string;
  goals: { displayId: string; title: string }[];
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Plain text any AI can continue from, without a connection to Arc Todo and without guessing. */
export function copyText(discussion: DiscussionContent, source: CopySource): string {
  const { answers, open, stale, unclear, improve } = summarize(discussion);
  const { id, revision, pages = [], project, system, goals } = source;
  const changed = pages.filter((p) => p.changed && p.id !== id);
  const questions = discussion.blocks.filter(isQuestion).length;
  const lines = [
    'My answers to an Arc Todo discussion page',
    '',
    `Page: ${oneLine(discussion.title)}`,
    `Page id: ${id} (version ${revision})`,
    ...(pages.length > 1 ? [`Page ${pages.findIndex((p) => p.id === id) + 1} of ${pages.length} of this discussion`] : []),
    ...changed.map((p) => `I changed an earlier page after the newest one was written, read it again: ${oneLine(p.title)} (${p.id})`),
    `Project: ${oneLine(project.name)} (${project.acronym})`,
    ...(system ? [`System: ${oneLine(system)}`] : []),
    ...(goals.length ? ['Goals:', ...goals.map((g) => `- ${g.displayId} ${oneLine(g.title)}`)] : []),
    ...(questions ? [`Decided: ${questions - open.length} of ${questions}`] : []),
  ];
  const comment = (c?: string) => (c ? [`  My comment: ${c}`] : []);
  if (unclear.length) {
    lines.push('', 'Not clear to me');
    for (const u of unclear) lines.push(`- ${u.question} [${u.block_id}]`, ...comment(u.comment));
  }
  if (improve) lines.push('', 'What would make the page better', improve);
  if (answers.length) {
    lines.push('', 'Answers');
    for (const a of answers) {
      lines.push(`- ${a.question} [${a.block_id}]`);
      if (a.option_id) {
        lines.push(`  I chose: ${a.answer} [${a.option_id}]${a.recommended ? ' (recommended)' : ''}`);
        if (a.means) lines.push(`  It means: ${a.means}`);
        if (a.not_chosen?.length) lines.push(`  Not chosen: ${a.not_chosen.join(' | ')}`);
      } else if (a.answer) lines.push(`  ${a.answer}`);
      lines.push(...comment(a.comment));
    }
  }
  if (stale.length) {
    lines.push('', 'Changed since I answered, ask me again');
    for (const s of stale) {
      lines.push(`- ${s.question} [${s.block_id}]${s.earlier ? ` (earlier answer: ${s.earlier})` : ''}`, ...comment(s.comment));
    }
  }
  if (open.length) {
    lines.push('', 'Still open');
    for (const q of open) {
      lines.push(`- ${q.question} [${q.block_id}] (options: ${q.options.join(' | ')})`, ...comment(q.comment));
    }
  }
  const body = lines.join('\n');
  const again = unclear.length || improve;
  const end = (again
    ? '\n\nMake the page clearer before anything else: change the parts named above, show them with a scene, an ' +
      'animation or a picture, and save it as a new version of the same page with the same ids. Then give me the ' +
      'address and wait. Do not decide for me what I did not understand. '
    : '\n\nContinue from these answers. ') + 'Use the arc-todo-discussion skill and ' +
    `get_discussion(discussion_id="${id}") for the newest version; without Arc Todo, this text is enough. ` +
    'What I answered is decided: do not ask it again.';
  if (body.length + end.length <= MAX_COPY_CHARS) return body + end;
  const cut = '\n[Text cut: too long]';
  return body.slice(0, MAX_COPY_CHARS - end.length - cut.length) + cut + end;
}

function demo() {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  const two = [
    { id: 'a', label: 'Send it', what: 'Late', recommended: true },
    { id: 'b', label: 'Skip it' },
  ];
  const good: Record<string, Block> = {
    text: { id: 't', kind: 'text', text: 'Posts repeat.' },
    steps: { id: 's', kind: 'steps', title: 'Plan', steps: [{ id: 's1', title: 'Calendar', built: false }, { id: 's2', title: 'Repeat', what: 'Once', gets: 'A rule' }] },
    choice: { id: 'c', kind: 'choice', question: 'Missed?', why: 'Because', options: two },
    compare: { id: 'm', kind: 'compare', options: [{ id: 'g', label: 'Grid', good: ['x'], bad: [], recommended: true }] },
    flow: { id: 'f', kind: 'flow', nodes: [{ id: 'n1', label: 'A' }, { id: 'n2', label: 'B', when: { c: ['a'] } }], edges: [{ from: 'n1', to: 'n2', label: 'x', when: { c: ['a'], m: ['g'] } }] },
    lanes: {
      id: 'l',
      kind: 'lanes',
      lanes: [
        { id: 'one', label: 'First', items: [{ id: 'x', label: 'X', state: 'working' }, { id: 'y', label: 'Y', when: { c: ['a'] } }] },
        { id: 'two', label: 'Second', when: { c: ['b'] }, items: [{ id: 'y', label: 'Y', state: 'needs_you', when: { c: ['b'] } }] },
      ],
      summary: [{ text: 'One lane', when: { c: ['a'] } }],
    },
    table: { id: 'tb', kind: 'table', columns: ['A', 'B'], rows: [['1', '2']] },
    picture: { id: 'p', kind: 'picture', evidence_id: 'e1' },
    sketch: { id: 'k', kind: 'sketch', html: '<p>x</p>' },
    note: { id: 'o', kind: 'note', title: 'Anything else?' },
  };
  const page = Object.values(good);
  assertBlocks(page);
  const refused = (blocks: unknown, why: RegExp) => assert.throws(() => assertBlocks(blocks), why);

  const bad: Record<string, [Record<string, unknown>, RegExp]> = {
    text: [{ text: ' ' }, /non-empty/],
    steps: [{ steps: [{ id: 's1', title: 'A' }, { id: 's1', title: 'B' }] }, /repeat/],
    choice: [{ options: two.map((o) => ({ ...o, recommended: true })) }, /only one/],
    compare: [{ options: [{ id: 'g', label: 'Grid' }] }, /good is required/],
    flow: [{ edges: [{ from: 'n1', to: 'zz' }] }, /unknown node/],
    lanes: [{ lanes: [{ id: 'one', label: 'First', items: ['x'] }] }, /must be an object/],
    table: [{ rows: [['1']] }, /2 cells/],
    picture: [{ design_board_id: 'b1' }, /needs its design_page_id/],
    sketch: [{ html: 'x'.repeat(MAX_SKETCH_BYTES + 1) }, /60 KB/],
    note: [{ text: 'no' }, /unknown field "text"/],
  };
  for (const [kind, [change, why]] of Object.entries(bad)) {
    refused(page.map((b) => (b.kind === kind ? { ...b, ...change } : b)), why);
  }
  refused([{ ...good.picture, design_page_id: 'd1' }], /exactly one/);
  const drawn = (...more: Record<string, unknown>[]) => [{ ...good.choice, options: two.map((o, i) => ({ ...o, ...more[i] })) }];
  assertBlocks(drawn({ design_page_id: 'd1', design_board_id: 'b1' }, { html: '<p>x</p>' }));
  refused(drawn({ design_page_id: 'd1', html: 'x' }), /one picture/);
  refused(drawn({ design_board_id: 'b1' }), /needs its design_page_id/);
  refused([{ ...good.text, extra: 1 }], /unknown field "extra"/);
  refused([good.choice, good.compare, { ...good.flow, choice_id: 'c' }], /unknown field "choice_id"/);
  refused([{ ...good.choice, options: [{ id: 'a', label: 'A', good: [] }] }], /unknown field "good"/);
  refused([{ id: 'x', kind: 'constructor' }], /unknown kind/);
  refused([good.text, good.text], /used twice/);
  refused([], /1 to 60/);
  refused(Array.from({ length: 61 }, (_, i) => ({ ...good.text, id: `t${i}` })), /1 to 60/);
  refused(Array.from({ length: 6 }, (_, i) => ({ ...good.text, id: `t${i}`, text: 'x'.repeat(50000) })), /256 KB/);
  refused([good.flow], /not a choice or compare/);
  const node = (w: unknown) => ({ id: 'f', kind: 'flow', nodes: [{ id: 'n1', label: 'A', when: w }], edges: [] });
  refused([good.choice, node({ c: ['zz'] })], /unknown option/);
  refused([good.choice, node(['a'])], /must be an object/);
  refused([good.text, node({ t: ['a'] })], /not a choice or compare/);
  refused([good.choice, { ...good.lanes, summary: [{ text: 'x', when: { c: ['zz'] } }] }], /unknown option/);

  const patch = (answers: Answers, change: unknown) => patchAnswers(page, answers, change, 1);
  assert.throws(() => patch({}, { t: { value: 'x' } }), /takes no answer/);
  assert.throws(() => patch({}, { nope: { value: 'x' } }), /takes no answer/);
  assert.throws(() => patch({}, { c: { value: 'a', revision: 9 } }), /unknown field/);
  assert.throws(() => patch({}, { s: { value: { reactions: { s1: 'meh' } } } }), /good, change, later/);
  assert.equal(patch({}, { c: { value: 'gone' } }).c.stale, true);

  // Answered, open and stale.
  const answers = patch({}, {
    c: { value: 'a', comment: 'Please' },
    s: { value: { order: ['s2', 's1'], reactions: { s1: 'change', s2: 'later' }, comments: { s1: 'Smaller' } } },
    o: { value: 'And dark mode' },
    m: { comment: 'Not sure' },
  });
  assert.equal(stateOf(page, answers), 'open');
  const source = {
    id: 'd-1', revision: 3, project: { name: 'Post', acronym: 'pos' }, system: 'Calendar',
    goals: [{ displayId: '#pos-4', title: 'Repeat\nposts' }],
  };
  const open = copyText({ title: 'Repeat', blocks: page, answers }, source);
  assert.ok(open.startsWith([
    'My answers to an Arc Todo discussion page', '', 'Page: Repeat', 'Page id: d-1 (version 3)',
    'Project: Post (pos)', 'System: Calendar', 'Goals:', '- #pos-4 Repeat posts', 'Decided: 1 of 2', '',
  ].join('\n')));
  assert.ok(open.includes('- Missed? [c]\n  I chose: Send it [a] (recommended)\n  It means: Late\n  Not chosen: Skip it\n  My comment: Please'));
  assert.ok(open.includes('get_discussion(discussion_id="d-1")'));
  const compared = copyText({ title: 'Repeat', blocks: page, answers: patch({}, { m: { value: 'g' } }) }, source);
  assert.ok(compared.includes('- m [m]\n  I chose: Grid [g] (recommended)\n  It means: Good: x\n'));
  assert.ok(open.includes('Order: 1. Repeat; 2. Calendar. Calendar: change it. Repeat: later. Comment on Calendar: Smaller'));
  assert.ok(open.includes('- Anything else? [o]\n  And dark mode'));
  assert.ok(open.includes('Still open\n- m [m] (options: Grid)\n  My comment: Not sure'));
  assert.ok(open.endsWith('do not ask it again.'));
  assert.equal(stateOf(page, patch(answers, { m: { value: 'g' } })), 'answered');

  const next = page.map((b) => (b.id === 'c' ? { ...b, question: 'Late post?' } : b)).filter((b) => b.id !== 'o');
  const carried = carryAnswers(page, next, answers);
  assert.equal(carried.c.stale, true);
  assert.equal(carried.c.value, 'a');
  assert.equal(carried.s.stale, undefined);
  assert.equal(carried.o, undefined);
  const stale = copyText({ title: 'Repeat', blocks: next, answers: carried }, source);
  assert.ok(stale.includes('ask me again\n- Late post? [c] (earlier answer: Send it)\n  My comment: Please'));
  assert.ok(stale.includes('- Late post? [c] (options: Send it | Skip it)'));
  assert.equal(patchAnswers(next, carried, { c: { value: 'b' } }, 2).c.stale, undefined);
  assert.equal(patch(answers, { c: null }).c, undefined);

  // Not clear: any part can be marked, and the mark goes when the part changes.
  assert.throws(() => patch({}, { t: { comment: 'x' } }), /takes no answer/);
  assert.throws(() => patch({}, { $page: { value: 'x' } }), /only a comment/);
  const lost = patch({}, {
    t: { unclear: true, comment: 'Which posts?' }, c: { value: 'a', unclear: true }, m: { value: 'g' },
    $page: { comment: 'Show a real day' },
  });
  assert.equal(stateOf(page, lost), 'open');
  const asks = copyText({ title: 'Repeat', blocks: page, answers: lost }, source);
  assert.ok(asks.includes('Not clear to me\n- Posts repeat. [t]\n  My comment: Which posts?\n- Missed? [c]\n'));
  assert.ok(asks.includes('What would make the page better\nShow a real day\n'));
  assert.ok(asks.includes('Make the page clearer before anything else') && !asks.includes('Continue from these'));
  assert.deepEqual(carryAnswers(page, page, lost).t, lost.t);
  const clearer = carryAnswers(page, page.map((b) => (
    b.id === 't' ? { ...b, text: 'Weekly posts.' } : b.id === 'c' ? { ...b, why: 'Shown better' } : b
  )), lost);
  assert.deepEqual(clearer, { c: { value: 'a', revision: 1 }, m: { value: 'g', revision: 1 } });

  const long = copyText({ title: 'x'.repeat(MAX_COPY_CHARS), blocks: page, answers }, source);
  assert.equal(long.length, MAX_COPY_CHARS);
  assert.ok(long.endsWith('do not ask it again.'));
  console.log('discussion-blocks self-check ok');
}

if (require.main === module) demo();
