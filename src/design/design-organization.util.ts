import { BadRequestException } from '@nestjs/common';
import assert from 'node:assert/strict';

export interface Folder {
  id: string;
  parent_id: string | null;
}

export function validateParent(
  folders: Folder[],
  parent: string | null,
  moving?: string,
) {
  const parents = new Map(folders.map((f) => [f.id, f.parent_id]));
  const seen = new Set([moving]);
  while (parent !== null) {
    if (seen.has(parent) || !parents.has(parent)) {
      throw new BadRequestException('Invalid destination folder');
    }
    seen.add(parent);
    parent = parents.get(parent)!;
  }
}

export function promote(folders: Folder[], removed: Folder) {
  const children = folders
    .filter((f) => f.parent_id === removed.id)
    .map((f) => f.id);
  return folders
    .filter((f) => f.parent_id === removed.parent_id)
    .flatMap((f) => (f.id === removed.id ? children : [f.id]));
}

export function moveOrder(
  order: string[],
  ids: string[],
  before?: string | null,
) {
  const selected = new Set(ids);
  const moving = order.filter((id) => selected.has(id));
  const rest = order.filter((id) => !selected.has(id));
  const at = before == null ? rest.length : rest.indexOf(before);
  if (!moving.length || moving.length !== selected.size || at < 0) {
    throw new BadRequestException('Invalid selection or position');
  }
  return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
}

if (require.main === module) {
  const folders = [
    { id: 'a', parent_id: null },
    { id: 'b', parent_id: 'a' },
    { id: 'c', parent_id: 'b' },
    { id: 'd', parent_id: null },
  ];
  assert.throws(() => validateParent(folders, 'c', 'a'));
  assert.deepEqual(promote(folders, folders[0]), ['b', 'd']);
  const order = ['a', 'b'];
  assert.throws(() => moveOrder(order, ['a', 'foreign']));
  assert.deepEqual(order, ['a', 'b']);
  assert.throws(() => moveOrder(order, ['a'], 'a'));
  assert.throws(() => validateParent(folders, 'foreign'));
  assert.deepEqual(moveOrder(order, ['a']), ['b', 'a']);
  assert.deepEqual(moveOrder(['a', 'b', 'c'], ['c', 'b'], 'a'), [
    'b',
    'c',
    'a',
  ]);
}
