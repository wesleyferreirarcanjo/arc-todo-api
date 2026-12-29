import assert from 'node:assert/strict';
import { buildPlan, PlanInput } from './plan';

const input: PlanInput = {
  product: 'board',
  options: { persona: 'guest', locale: 'en', theme: 'light', modelPolicy: 'normal' },
  sourceRefs: ['product:script', 'product:token', 'product:stack'],
  scope: { units: [
    { unitId: 'script', inputRefs: ['product:script'], outputContract: 'text' },
    { unitId: 'voice', inputRefs: [], dependsOn: ['script'], outputContract: 'audio' },
    { unitId: 'lesson', inputRefs: [], dependsOn: ['voice'], outputContract: 'video' },
    { unitId: 'audit', inputRefs: ['product:token'], outputContract: 'findings' },
    { unitId: 'review', inputRefs: [], dependsOn: ['audit'], outputContract: 'investigation' },
    { unitId: 'diagram', inputRefs: ['product:stack'], outputContract: 'image' },
    { unitId: 'architecture', inputRefs: [], dependsOn: ['diagram'], outputContract: 'video' },
    { unitId: 'manual', inputRefs: [], dependsOn: ['diagram'], outputContract: 'pdf' },
  ] },
};
const refs = new Map(input.sourceRefs.map(ref => [ref, 'v1']));
const baseline = buildPlan(input, refs, []).map(unit => {
  assert.equal(unit.reason, 'new');
  const output = 'product:out-' + unit.unitId;
  refs.set(output, unit.fingerprint);
  return { ...unit, resultHashes: { [output]: unit.fingerprint }, state: 'succeeded' };
});

for (const [source, affected] of Object.entries({
  unchanged: [],
  script: ['script', 'voice', 'lesson'],
  token: ['audit', 'review'],
  stack: ['diagram', 'architecture', 'manual'],
})) {
  const current = new Map(refs);
  if (source !== 'unchanged') current.set('product:' + source, 'v2');
  const incremental = buildPlan(input, current, baseline);
  const clean = buildPlan(input, current, []);
  assert.equal(incremental.length, baseline.length);
  incremental.forEach((unit, i) => {
    const changed = (affected as string[]).includes(unit.unitId);
    assert.equal(unit.reason, changed ? 'changed' : 'reusable', source + '/' + unit.unitId);
    assert.equal(unit.fingerprint, clean[i].fingerprint);
    assert.deepEqual(unit.resultHashes, changed ? {} : baseline[i].resultHashes);
  });
}

// Run the existing disposable PostgreSQL race, stale completion and retry assertions.
require('../../scripts/generation.self-check');
