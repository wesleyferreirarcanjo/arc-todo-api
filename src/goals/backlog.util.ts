// Order of the Next list and the rule of Undo. No database access here.
import type { Place, Size } from './goal-stage.util';

/** Below this gap the whole list is numbered again. */
const MIN_GAP = 1e-6;

export type Ordered = { id: string; position: number | null };

export function positionBetween(a: number | null, b: number | null): number {
  if (a === null) return b === null ? 1 : b - 1;
  return b === null ? a + 1 : (a + b) / 2;
}

/**
 * New positions that put `ids` before `beforeId` (null: at the end) of `list`, which is in order and
 * holds none of them. Normally only the moved ids get one; the whole list when it has no room left.
 */
export function insertBefore(list: Ordered[], ids: string[], beforeId: string | null): Map<string, number> {
  const found = beforeId === null ? -1 : list.findIndex((row) => row.id === beforeId);
  const at = found < 0 ? list.length : found;
  const next = list[at]?.position ?? null;
  const positions = new Map<string, number>();
  let previous = list[at - 1]?.position ?? null;
  let room = list.every((row) => row.position !== null);
  for (const id of ids) {
    const position = positionBetween(previous, next);
    if ((previous !== null && position - previous < MIN_GAP) || (next !== null && next - position < MIN_GAP)) room = false;
    positions.set(id, position);
    previous = position;
  }
  if (room) return positions;
  const all = [...list.slice(0, at).map((row) => row.id), ...ids, ...list.slice(at).map((row) => row.id)];
  return new Map(all.map((id, index) => [id, index + 1]));
}

/** Undo only an item nobody changed since the change it undoes. */
export function mayRestore(before: { updatedAt: string }, current: { updatedAt: Date } | undefined): boolean {
  return !!current && current.updatedAt.toISOString() === before.updatedAt;
}

/**
 * What `id` waits for among the items `stop` names, walking through the others: the order that stays
 * when cards become steps.
 */
export function reached(after: Map<string, string[]>, id: string, stop: (id: string) => boolean): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const queue = [...(after.get(id) ?? [])];
  for (const next of queue) {
    if (seen.has(next)) continue;
    seen.add(next);
    if (stop(next)) found.push(next);
    else queue.push(...(after.get(next) ?? []));
  }
  return found;
}

export type BulkAction =
  | { place: Place }
  | { size: Size }
  | { before: string | null }
  | 'accept'
  | 'plan'
  | 'restore';

export function parseAction(value: unknown): BulkAction | null {
  if (value === 'accept' || value === 'plan' || value === 'restore') return value;
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 1) return null;
  const [key, given] = Object.entries(value)[0] as [string, unknown];
  const ok =
    (key === 'place' && ['new', 'next', 'later', 'dropped'].includes(given as string)) ||
    (key === 'size' && ['small', 'medium', 'large'].includes(given as string)) ||
    (key === 'before' && (given === null || typeof given === 'string'));
  return ok ? (value as BulkAction) : null;
}

if (require.main === module) {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  assert.equal(positionBetween(null, null), 1);
  assert.equal(positionBetween(null, 1), 0);
  assert.equal(positionBetween(3, null), 4);
  assert.equal(positionBetween(1, 2), 1.5);

  const list = [{ id: 'a', position: 1 }, { id: 'b', position: 2 }];
  assert.deepEqual([...insertBefore(list, ['x'], 'b')], [['x', 1.5]]);
  assert.deepEqual([...insertBefore(list, ['x', 'y'], null)], [['x', 3], ['y', 4]]);
  assert.deepEqual([...insertBefore(list, ['x'], 'a')], [['x', 0]]);
  // No room, or a row that was never numbered: everything is numbered again.
  const tight = [{ id: 'a', position: 1 }, { id: 'b', position: 1 + 1e-6 }];
  assert.deepEqual([...insertBefore(tight, ['x'], 'b')], [['a', 1], ['x', 2], ['b', 3]]);
  assert.deepEqual([...insertBefore([{ id: 'a', position: null }], ['x'], null)], [['a', 1], ['x', 2]]);

  const at = new Date('2026-01-01T10:00:00.000Z');
  assert.equal(mayRestore({ updatedAt: at.toISOString() }, { updatedAt: at }), true);
  assert.equal(mayRestore({ updatedAt: at.toISOString() }, { updatedAt: new Date(at.getTime() + 1) }), false);
  assert.equal(mayRestore({ updatedAt: at.toISOString() }, undefined), false);

  assert.equal(parseAction('accept'), 'accept');
  assert.deepEqual(parseAction({ before: null }), { before: null });
  for (const bad of ['drop', null, {}, { place: 'done' }, { size: 'huge' }, { place: 'next', size: 'small' }]) {
    assert.equal(parseAction(bad), null, JSON.stringify(bad));
  }
  const after = new Map([['a', ['x']], ['x', ['b']], ['b', ['c']]]);
  assert.deepEqual(reached(after, 'a', (id) => id === 'b' || id === 'c'), ['b']);
  assert.deepEqual(reached(after, 'a', (id) => id === 'c'), ['c']);
  assert.deepEqual(reached(after, 'c', () => true), []);
  console.log('backlog order and undo: ok');
}
