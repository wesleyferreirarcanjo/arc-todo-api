import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isUUID } from 'class-validator';

// Each row is a reviewed pilot observation backed by a separate masked artifact.
export const matrix = {
  1075: {
    journey: 'Guest checkout',
    importedRecordings: 1,
    personas: 1,
    approved: true,
    legacyBinding: true,
  },
  1076: {
    accountIsolated: true,
    productionSimulationOnly: true,
    cleanupAfterRestart: true,
    profileSequence: true,
  },
  1077: {
    prints: 1,
    totalWithShippingCents: 5300,
    validZip: true,
    shortZip: true,
    accepted: true,
    declined: true,
    purchases: 1,
    offlineModelCalls: 0,
    initiatorDisconnected: true,
    learnedReplay: true,
    strict: true,
    adaptive: true,
    exploratory: true,
    exportAllowed: true,
    exportBlocked: true,
  },
  1078: {
    clippedWarning: true,
    changedLocator: true,
    selectedClefCheckpoint: true,
    localDiagnosis: true,
    aiRequiredBlockedWithoutDecision: true,
  },
  1079: { liveSplit: true, player: true, reload: true, history: true, realInteractions: true },
  1080: {
    branchingMap: true,
    inspection: true,
    settings: true,
    coverage: true,
    keyboard: true,
    reflow320: true,
    reducedMotion: true,
  },
  1081: { catalogDiscovery: true, mcpAuthored: true, extraGoal: true, localGuidedRun: true },
  1082: { developmentImpact: true, deployedImpact: true, failedStepsRed: true },
  1083: {
    alertsMs: [120000],
    unrelatedBranchCompletedAfterAlert: true,
    humanLinkResumed: true,
    reports: 1,
    productDefect: true,
    workflowCorrection: true,
    improvement: true,
    environmentUnresolved: true,
    manualHistoryPreserved: true,
    developmentStatusChanges: 0,
  },
};

export const boards = Object.fromEntries(
  [1074, 1640, 1430, 1875, 1449, 1640, 1345, 1646, 830].flatMap((height, i) => [
    [`qa993_${i}_375`, [375, height]],
    [`qa993_${i}_1440`, [1440, 900]],
  ]),
) as Record<string, number[]>;

type Evidence = {
  organizationId: string;
  projectId: string;
  workflowId: string;
  revisionId: string;
  revision: number;
  environmentRef: string;
  runs: { guided: string; offline: string; clef: string };
  outcomes: Record<string, { runId: string; artifact: string; [key: string]: unknown }>;
  navigation: string[];
  comparisons: Record<
    string,
    {
      overlay: string;
      geometryError: number;
      contentMatches: boolean;
      cropsMatch: boolean;
      phaseMatches: boolean;
    }
  >;
};

export function checkJourney(e: Evidence, read: (path: string) => Buffer = readFileSync) {
  const runs = [e.runs.guided, e.runs.offline, e.runs.clef];
  for (const id of [e.organizationId, e.projectId, e.workflowId, e.revisionId, ...runs])
    assert(isUUID(id), 'Invalid pilot identity');
  assert.equal(new Set(runs).size, 3, 'Separate guided, offline and Clef runs required');
  assert(Number.isSafeInteger(e.revision) && e.revision > 0 && e.environmentRef?.trim());
  const seen = new Set<string>();
  function artifact(path: string) {
    const bytes = read(path);
    const hash = createHash('sha256').update(bytes).digest('hex');
    assert(bytes.length && !seen.has(hash), 'Empty or repeated evidence: ' + path);
    seen.add(hash);
    return bytes;
  }
  for (const [parent, expected] of Object.entries(matrix)) {
    const row = e.outcomes[parent];
    assert(row && runs.includes(row.runId), 'Missing pilot run for #arc-' + parent);
    for (const [key, value] of Object.entries(expected))
      assert.deepEqual(row[key], value, parent + ' ' + key);
    const record = JSON.parse(artifact(row.artifact).toString('utf8'));
    assert.equal(record.projectId, e.projectId, parent);
    assert.equal(record.revisionId, e.revisionId, parent);
    assert.equal(record.runId, row.runId, parent);
    assert.equal(record.parent, parent);
    assert.deepEqual(record.observations, expected, parent);
    assert(
      Array.isArray(record.evidenceRefs) &&
        record.evidenceRefs.length &&
        record.evidenceRefs.every((ref: unknown) => typeof ref === 'string' && ref.trim()),
      'Missing source references for ' + parent,
    );
  }
  for (const [board, [width, height]] of Object.entries(boards)) {
    const c = e.comparisons[board];
    assert(
      c && c.contentMatches === true && c.cropsMatch === true && c.phaseMatches === true,
      board,
    );
    assert(Number.isFinite(c.geometryError) && c.geometryError >= 0 && c.geometryError <= 1, board);
    const png = artifact(c.overlay);
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', board);
    assert.equal(png.readUInt32BE(16), width, board);
    assert.equal(png.readUInt32BE(20), height, board);
  }
  const views = new Set(['map', 'library', 'workflow', 'live', 'offline', 'findings', 'impact']);
  for (const path of e.navigation) {
    const url = new URL(path, 'https://pilot.invalid');
    assert.equal(url.origin, 'https://pilot.invalid', 'Expected project-relative navigation');
    const q = url.searchParams;
    assert.equal(
      url.pathname,
      `/organizations/${e.organizationId}/projects/${e.projectId}/workflows`,
    );
    assert.equal(q.get('workflow'), e.workflowId);
    assert.equal(q.get('revision'), String(e.revision));
    assert(runs.includes(q.get('run') ?? ''), 'Lost run selection');
    views.delete(q.get('view') ?? '');
  }
  assert.equal(views.size, 0, 'Missing destinations: ' + [...views].join(', '));
}

// Read-only probes. Keep service origins and credentials outside the evidence bundle.
export async function checkStaging(e: Evidence) {
  const { QA_PILOT_API: api, QA_PILOT_MCP: mcp, QA_PILOT_TOKEN: token } = process.env;
  assert(
    api && mcp && token && new URL(api).protocol === 'https:' && new URL(mcp).protocol === 'https:',
    'Set HTTPS QA_PILOT_API, QA_PILOT_MCP and QA_PILOT_TOKEN',
  );
  const headers = { Authorization: 'Bearer ' + token };
  const options = () => ({ redirect: 'error' as const, signal: AbortSignal.timeout(15000) });
  async function get(path: string) {
    const response = await fetch(`${api}/projects/${e.projectId}/${path}`, {
      ...options(),
      headers,
    });
    assert(response.ok, path + ' ' + response.status);
    return response.json();
  }
  const revision = `workflows/${e.workflowId}/revisions/${e.revision}`;
  const detail = await get(revision);
  assert.equal(detail.id, e.revisionId);
  assert.equal(detail.draft.journey, 'Guest checkout');
  const list = await get('workflows?query=Guest%20checkout');
  assert(list.summaries.some((s: { workflowId: string }) => s.workflowId === e.workflowId));
  await get('workflows/map');
  await get(revision + '/impact?environmentRef=' + encodeURIComponent(e.environmentRef));
  await get('qa-runs/exceptions');
  for (const [key, id] of Object.entries(e.runs)) {
    const run = await get('qa-runs/' + id);
    assert.equal(run.runId, id);
    assert.equal(run.revisionId, e.revisionId);
    assert.equal(run.environmentRef, e.environmentRef);
    assert(run.branches.length > 0);
    if (key === 'guided') assert.equal(run.browser, 'local');
    if (key === 'clef') assert.equal(run.clef, true);
    if (key === 'offline') {
      assert.equal(run.mode, 'offline');
      assert.equal(run.browser, 'remote');
      assert(!run.clef && run.branches.every((b: { status: string }) => b.status === 'passed'));
    }
  }

  const rpcHeaders: Record<string, string> = {
    ...headers,
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
  };
  async function rpc(method: string, params: object, id?: number) {
    const response = await fetch(String(mcp), {
      ...options(),
      headers: rpcHeaders,
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    assert(response.ok, method + ' ' + response.status);
    const session = response.headers.get('mcp-session-id');
    if (session) rpcHeaders['Mcp-Session-Id'] = session;
    if (!id) return;
    const body = await response.text();
    const messages = body.startsWith('{')
      ? [body]
      : body
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .filter(Boolean);
    const reply = messages.map((line) => JSON.parse(line)).find((msg) => msg.id === id);
    assert(reply?.result && !reply.result.isError, method + ' failed');
    return reply.result;
  }
  const init = await rpc(
    'initialize',
    {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'qa-journey', version: '1' },
    },
    1,
  );
  rpcHeaders['MCP-Protocol-Version'] = init.protocolVersion;
  await rpc('notifications/initialized', {});
  const result = await rpc(
    'tools/call',
    {
      name: 'workflow_get',
      arguments: {
        project_id: e.projectId,
        organization_id: e.organizationId,
        id: e.workflowId,
        revision: e.revision,
      },
    },
    2,
  );
  const row = JSON.parse(result.content[0].text);
  assert.equal(row.id, e.revisionId);
  assert.equal(row.draft.journey, detail.draft.journey);
}
