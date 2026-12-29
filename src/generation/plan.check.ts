import assert from 'node:assert/strict';
import { buildPlan, PlanInput } from './plan';

const input: PlanInput = {
  product: 'arc',
  scope: { units: [
    { unitId: 'A', inputRefs: ['product:a'], outputContract: 'draft' },
    { unitId: 'B', dependsOn: ['A'], inputRefs: [], outputContract: 'draft' },
    { unitId: 'C', inputRefs: ['product:c'], outputContract: 'draft' },
  ] },
  sourceRefs: ['product:a', 'product:c'],
};
const refs = new Map([['product:a', '1'], ['product:c', '2'], ['product:out', '3']]);
const saved = buildPlan(input, refs, []).map(u => ({
  ...u, resultHashes: { 'product:out': '3' }, state: 'succeeded',
}));
const reasons = () => buildPlan(input, refs, saved).map(u => u.reason);
assert.deepEqual(reasons(), ['reusable', 'reusable', 'reusable']);
refs.set('product:a', '4');
assert.deepEqual(reasons(), ['changed', 'changed', 'reusable']);
refs.delete('product:a');
assert.deepEqual(reasons(), ['blocked', 'blocked', 'reusable']);
refs.set('product:a', '1');
refs.delete('product:out');
assert.deepEqual(reasons(), ['changed', 'changed', 'changed']);
input.scope.units[0].dependsOn = ['B'];
assert.deepEqual(reasons(), ['blocked', 'blocked', 'changed']);
input.scope.units[0].dependsOn = ['missing'];
assert.equal(reasons()[0], 'blocked');
input.scope.units[0].dependsOn = [];
input.scope.units[0].approval = 'stale';
assert.equal(reasons()[0], 'blocked');
const many = Array.from({ length: 1000 }, (_, n) => ({ unitId: 'unit-' + n, outputContract: 'draft' }));
assert.equal(buildPlan({ ...input, scope: { units: many } }, refs, []).length, 1000);
