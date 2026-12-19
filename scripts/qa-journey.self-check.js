const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { randomUUID: id } = require('node:crypto');
const { checkJourney, checkStaging, matrix, boards } = require('../dist/qa-runs/journey-check');

async function main() {
  const [flag, path] = process.argv.slice(2);
  if (flag === '--release') {
    assert(path, 'Missing staging evidence JSON');
    const evidence = JSON.parse(readFileSync(path, 'utf8'));
    checkJourney(evidence);
    await checkStaging(evidence);
    process.stdout.write('Staging evidence verified\n');
    return;
  }
  assert(!flag, 'Use --release <staging-evidence.json>');
  // Local assertions exercise only the validator. Never substitute these for a pilot.
  const projectId = id(),
    workflowId = id(),
    revisionId = id(),
    organizationId = id();
  const runs = { guided: id(), offline: id(), clef: id() };
  const evidence = {
    projectId,
    organizationId,
    workflowId,
    revisionId,
    revision: 2,
    runs,
    environmentRef: 'staging',
    outcomes: Object.fromEntries(
      Object.entries(matrix).map(([key, expected]) => [
        key,
        { ...expected, artifact: key, runId: runs.guided },
      ]),
    ),
    comparisons: Object.fromEntries(
      Object.keys(boards).map((key) => [
        key,
        {
          geometryError: 1,
          contentMatches: true,
          cropsMatch: true,
          phaseMatches: true,
          overlay: key,
        },
      ]),
    ),
    navigation: ['map', 'library', 'workflow', 'live', 'offline', 'findings', 'impact'].map(
      (view) =>
        '/organizations/' +
        organizationId +
        '/projects/' +
        projectId +
        '/workflows?view=' +
        view +
        '&workflow=' +
        workflowId +
        '&revision=2&run=' +
        runs.guided,
    ),
  };
  const artifact = (name) => {
    if (!boards[name])
      return Buffer.from(
        JSON.stringify({
          parent: name,
          projectId,
          revisionId,
          runId: runs.guided,
          observations: matrix[name],
          evidenceRefs: ['local-test'],
        }),
      );
    const png = Buffer.concat([Buffer.alloc(24), Buffer.from(name)]);
    png.write('89504e470d0a1a0a', 'hex');
    png.writeUInt32BE(boards[name][0], 16);
    png.writeUInt32BE(boards[name][1], 20);
    return png;
  };
  assert.equal(Object.keys(matrix).length, 9);
  assert.equal(Object.keys(boards).length, 18);
  checkJourney(evidence, artifact);
  for (const breakCase of [
    (e) => delete e.outcomes[1076],
    (e) => (e.outcomes[1075].runId = e.runs.clef),
    (e) => (e.outcomes[1075].artifact = '1076'),
    (e) => e.outcomes[1077].purchases++,
    (e) => e.outcomes[1077].offlineModelCalls++,
    (e) => e.outcomes[1083].reports++,
    (e) => (e.outcomes[1083].alertsMs = [120000, 120000]),
    (e) => (e.outcomes[1083].alertsMs = [119999]),
    (e) => delete e.comparisons.qa993_8_1440,
    (e) => (e.comparisons.qa993_0_375.geometryError = 1.1),
    (e) => e.navigation.pop(),
    (e) => (e.navigation[1] += 'bad'),
    (e) => (e.runs.clef = e.runs.offline),
  ]) {
    const broken = structuredClone(evidence);
    breakCase(broken);
    assert.throws(() => checkJourney(broken, artifact));
  }
  process.stdout.write('Local gate checks passed. Staging pilot unverified.\n');
}
main().catch((error) => {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
});
