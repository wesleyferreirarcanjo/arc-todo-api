import { createHash, randomInt } from 'crypto';

/** Private review sessions for Arc Design (#arc-1025, #arc-1061): pure helpers, checked by `npm run test:design`. */

export const REVIEW_STATE_MAX_BYTES = 2 * 1024 * 1024;
export const REVIEW_CONTEXT_MAX_BYTES = 256 * 1024;
export const PAIR_CODE_TTL_MS = 10 * 60 * 1000;
export const INBOX_KEEP = 50;
export const EVENTS_KEEP = 200;
export const AGENT_MESSAGE_MAX = 280;
export const PULL_WAIT_MAX_S = 20;

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface ReviewRequestItem {
  seq: number;
  request_id: string;
  page_id: string;
  context: unknown;
  created_at: string;
}

export type ReviewOutcomeKind = 'accepted' | 'rejected';
export type ReviewAgentState = 'working' | 'idle';

/** Accept/Reject of an agent proposal, reported back to the agent on its next pull (#arc-1061). */
export interface ReviewEventItem {
  seq: number;
  kind: ReviewOutcomeKind;
  proposal_id: string;
  page_id: string;
  created_at: string;
}

export interface ReviewProposalItem {
  seq: number;
  proposal_id: string;
  request_id: string | null;
  label: string;
  agent: string | null;
  base_version: number;
  ops: unknown[];
  created_at: string;
}

/** 8 unambiguous characters shown as XXXX-XXXX; single use, stored only as a hash. */
export function newPairCode(): string {
  let code = '';
  for (let i = 0; i < 8; i += 1)
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function hashPairCode(code: string): string {
  const normalized = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return createHash('sha256').update(normalized).digest('hex');
}

/** Appends unless the id was already delivered; keeps the newest `keep` items. */
export function appendOnce<T extends { seq: number }>(
  items: T[],
  seq: number,
  matches: (item: T) => boolean,
  make: (seq: number) => T,
  keep = INBOX_KEEP,
): { items: T[]; seq: number; item: T; duplicate: boolean } {
  const existing = items.find(matches);
  if (existing) return { items, seq, item: existing, duplicate: true };
  const item = make(seq + 1);
  return {
    items: [...items, item].slice(-keep),
    seq: seq + 1,
    item,
    duplicate: false,
  };
}

export const after = <T extends { seq: number }>(
  items: T[],
  seq: number,
): T[] => items.filter((i) => i.seq > seq);

/** `wait` query in seconds, clamped to 0..PULL_WAIT_MAX_S; anything unparsable is 0. */
export function clampWait(raw: unknown): number {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) ? Math.min(Math.max(n, 0), PULL_WAIT_MAX_S) : 0;
}

/** The page a proposal targets: explicit page_id, else the page of its request, else null. */
export function proposalPageId(
  pageId: string | undefined,
  requestId: string | undefined,
  requests: ReviewRequestItem[],
): string | null {
  if (pageId) return pageId;
  if (!requestId) return null;
  return requests.find((r) => r.request_id === requestId)?.page_id ?? null;
}

if (require.main === module) {
  const assert = (cond: boolean, msg: string) => {
    if (!cond) throw new Error(`design review self-check failed: ${msg}`);
  };
  const code = newPairCode();
  assert(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code), 'code shape');
  assert(
    hashPairCode(code) === hashPairCode(code.toLowerCase().replace('-', ' ')),
    'hash normalizes',
  );
  assert(hashPairCode(code) !== hashPairCode(newPairCode()), 'codes differ');

  const make = (id: string) => (seq: number) => ({
    seq,
    request_id: id,
    page_id: 'p',
    context: {},
    created_at: '',
  });
  let r = appendOnce<ReviewRequestItem>(
    [],
    0,
    (i) => i.request_id === 'a',
    make('a'),
  );
  assert(r.seq === 1 && !r.duplicate, 'first delivery');
  const again = appendOnce(
    r.items,
    r.seq,
    (i) => i.request_id === 'a',
    make('a'),
  );
  assert(
    again.duplicate && again.items.length === 1 && again.seq === 1,
    'repeat request delivered once',
  );
  let items = r.items;
  let seq = r.seq;
  for (let i = 0; i < INBOX_KEEP + 5; i += 1) {
    r = appendOnce(items, seq, () => false, make(`x${i}`));
    items = r.items;
    seq = r.seq;
  }
  assert(
    items.length === INBOX_KEEP && items[items.length - 1].seq === seq,
    'inbox pruned to newest',
  );
  assert(after(items, seq - 2).length === 2, 'pull after cursor');

  const reqs: ReviewRequestItem[] = [
    { seq: 1, request_id: 'rb', page_id: 'B', context: {}, created_at: '' },
  ];
  assert(proposalPageId('A', 'rb', reqs) === 'A', 'explicit page wins');
  assert(proposalPageId(undefined, 'rb', reqs) === 'B', 'page from request');
  assert(proposalPageId(undefined, undefined, reqs) === null, 'no page');
  assert(proposalPageId(undefined, 'nope', reqs) === null, 'unknown request');
  assert(
    clampWait('5') === 5 &&
      clampWait(99) === PULL_WAIT_MAX_S &&
      clampWait(-3) === 0 &&
      clampWait(undefined) === 0 &&
      clampWait('x') === 0,
    'wait clamped',
  );

  const outcome =
    (kind: ReviewOutcomeKind, id: string) =>
    (seq: number): ReviewEventItem => ({
      seq,
      kind,
      proposal_id: id,
      page_id: 'B',
      created_at: '',
    });
  const sameOutcome =
    (kind: ReviewOutcomeKind, id: string) => (e: ReviewEventItem) =>
      e.proposal_id === id && e.kind === kind;
  let ev = appendOnce<ReviewEventItem>(
    [],
    3,
    sameOutcome('accepted', 'p1'),
    outcome('accepted', 'p1'),
    EVENTS_KEEP,
  );
  const evAgain = appendOnce(
    ev.items,
    ev.seq,
    sameOutcome('accepted', 'p1'),
    outcome('accepted', 'p1'),
    EVENTS_KEEP,
  );
  assert(
    !ev.duplicate && evAgain.duplicate && evAgain.items.length === 1,
    'outcome stored once',
  );
  assert(after(evAgain.items, 3).length === 1, 'pull returns one event');
  for (let i = 0; i < EVENTS_KEEP + 3; i += 1) {
    ev = appendOnce(
      ev.items,
      ev.seq,
      () => false,
      outcome('rejected', `e${i}`),
      EVENTS_KEEP,
    );
  }
  assert(ev.items.length === EVENTS_KEEP, 'events keep newest 200');
  console.log('design review self-check OK');
}
