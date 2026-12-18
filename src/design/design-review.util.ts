import { createHash, randomInt } from 'crypto';

/** Private review sessions for Arc Design (#arc-1025): pure helpers, checked by `npm run test:design`. */

export const REVIEW_STATE_MAX_BYTES = 2 * 1024 * 1024;
export const REVIEW_CONTEXT_MAX_BYTES = 256 * 1024;
export const PAIR_CODE_TTL_MS = 10 * 60 * 1000;
export const INBOX_KEEP = 50;

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface ReviewRequestItem {
  seq: number;
  request_id: string;
  context: unknown;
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

/** Appends unless the id was already delivered; keeps the newest INBOX_KEEP items. */
export function appendOnce<T extends { seq: number }>(
  items: T[],
  seq: number,
  matches: (item: T) => boolean,
  make: (seq: number) => T,
): { items: T[]; seq: number; item: T; duplicate: boolean } {
  const existing = items.find(matches);
  if (existing) return { items, seq, item: existing, duplicate: true };
  const item = make(seq + 1);
  return {
    items: [...items, item].slice(-INBOX_KEEP),
    seq: seq + 1,
    item,
    duplicate: false,
  };
}

export const after = <T extends { seq: number }>(
  items: T[],
  seq: number,
): T[] => items.filter((i) => i.seq > seq);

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
  console.log('design review self-check OK');
}
