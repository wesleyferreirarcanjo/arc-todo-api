import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { captureRecord, validateCode } from './sources';
import { validateMedia } from './assets.service';

const frame = { stepId: 'edit', branchId: 'A', persona: 'demo', screenId: 'settings', action: 'click',
  sourceState: '0'.repeat(64), resultState: '1'.repeat(64), outcome: 'passed', errors: [],
  before: randomUUID(), after: randomUUID(), geometry: { width: 1024, height: 768 }, observation: 'secret' };
const first = captureRecord(frame, true);
assert.equal(first.masked, true);
assert.equal('observation' in first, false);
assert.notDeepEqual(first, captureRecord({ ...frame, resultState: '2'.repeat(64) }, true));
assert.equal(captureRecord(frame, false).masked, false);
for (const change of [{ errors: ['hidden'] }, { action: 'pass' }, { captureReason: 'interrupted' },
  { after: null }, { sourceState: null }, { outcome: 'failed' }]) {
  const blocked = captureRecord({ ...frame, ...change }, true);
  assert.ok(blocked.reason && !blocked.before && !blocked.after);
}
// Typing is a source only on a site that films itself, where the typed data is made up.
assert.equal(captureRecord({ ...frame, action: 'fill' }, true).reason, 'sensitive-or-unvisited');
assert.equal(captureRecord({ ...frame, action: 'fill' }, true, true).masked, true);
assert.equal(captureRecord({ ...frame, action: 'pass' }, true, true).masked, false);
for (const locator of ['C:/tmp/private', '/etc', '.env', '../secret', 'ok/../file']) {
  assert.throws(() => validateCode(locator, 'safe'));
}
validateCode('src/db.ts', 'function read() {}');
assert.throws(() => validateCode('src/db.ts', 'password=private'));
assert.throws(() => validateMedia({ purpose: 'footage', mime: 'video/webm', size: 45, complete: false }));
assert.throws(() => validateMedia({ purpose: 'screenshot', mime: 'image/png', size: 128, masked: false }));
