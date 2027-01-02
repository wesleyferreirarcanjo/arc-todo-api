/**
 * Which flows of one Product map its workflows cover. A flow is one case of a feature;
 * a feature without cases is one flow. Only a passed latest run of a linked workflow covers it.
 */
export interface FlowRef {
  featureId: string;
  /** Empty for a feature without cases. */
  caseId: string;
}
export interface CoverageRecord {
  id: string;
  kind: string;
  parentId: string | null;
  title: string;
  body?: { cases?: { id: string; label: string }[] };
}
export interface CoverageWorkflow {
  workflowId: string;
  revision: number;
  name: string;
  lastResult?: string | null;
  lastRunId?: string | null;
}
type FlowState =
  'passed' | 'failed' | 'blocked' | 'running' | 'none' | 'missing' | 'skipped';
interface Counts {
  total: number;
  covered: number;
  skipped: number;
}
interface Flow {
  caseId: string;
  label: string;
  state: FlowState;
  reason?: string;
  workflows: CoverageWorkflow[];
}
export interface ModuleCoverage extends Counts {
  id: string;
  title: string;
  features: { id: string; title: string; flows: Flow[] }[];
}

const WORST_FIRST = ['failed', 'blocked', 'running', 'none'] as const;
const flowKey = (f: FlowRef) => JSON.stringify([f.featureId, f.caseId]);

/** The flows of one feature, in map order. */
export function flowsOf(feature: CoverageRecord) {
  const cases = feature.body?.cases ?? [];
  return cases.length
    ? cases.map(({ id, label }) => ({ caseId: id, label }))
    : [{ caseId: '', label: feature.title }];
}

function stateOf(workflows: CoverageWorkflow[]): FlowState {
  if (!workflows.length) return 'missing';
  const results = workflows.map((w) => w.lastResult ?? 'none');
  if (results.includes('passed')) return 'passed';
  return WORST_FIRST.find((state) => results.includes(state)) ?? 'none';
}

export function buildCoverage(
  records: CoverageRecord[],
  links: (FlowRef & { workflowId: string })[],
  skips: (FlowRef & { reason: string })[],
  workflows: CoverageWorkflow[],
) {
  const byId = new Map(records.map((r) => [r.id, r]));
  const known = new Map(workflows.map((w) => [w.workflowId, w]));
  const reasons = new Map(skips.map((s) => [flowKey(s), s.reason]));
  const linked = new Map<string, CoverageWorkflow[]>();
  for (const link of links) {
    const workflow = known.get(link.workflowId);
    if (!workflow) continue; // No longer linked to the project.
    const key = flowKey(link);
    linked.set(key, [...(linked.get(key) ?? []), workflow]);
  }

  const moduleOf = (feature: CoverageRecord) => {
    const seen = new Set<string>();
    let parent = feature.parentId;
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      const record = byId.get(parent);
      if (record?.kind === 'module') return record;
      parent = record?.parentId ?? null;
    }
    return { id: '', title: 'Other' };
  };

  const live = new Set<string>();
  const modules = new Map<string, ModuleCoverage>();
  const sum: Counts = { total: 0, covered: 0, skipped: 0 };
  for (const feature of records) {
    if (feature.kind !== 'feature') continue;
    const { id, title } = moduleOf(feature);
    const module = modules.get(id) ?? {
      id, title, total: 0, covered: 0, skipped: 0, features: [],
    };
    modules.set(id, module);
    const flows = flowsOf(feature).map(({ caseId, label }): Flow => {
      const key = flowKey({ featureId: feature.id, caseId });
      live.add(key);
      const reason = reasons.get(key);
      const covering = linked.get(key) ?? [];
      const state = reason === undefined ? stateOf(covering) : 'skipped';
      for (const counts of [sum, module]) {
        if (state === 'skipped') counts.skipped++;
        else counts.total++;
        if (state === 'passed') counts.covered++;
      }
      return {
        caseId,
        label,
        state,
        ...(reason === undefined ? {} : { reason }),
        workflows: covering.map(({ workflowId, revision, name, lastResult, lastRunId }) => ({
          workflowId, revision, name, lastResult: lastResult ?? null, lastRunId: lastRunId ?? null,
        })),
      };
    });
    module.features.push({ id: feature.id, title: feature.title, flows });
  }

  // A module with nothing below it has no flows to count, but it is a gap the page must show.
  const filled = new Set<string>();
  for (const feature of records) {
    if (feature.kind !== 'feature') continue;
    let parent = feature.parentId;
    while (parent && !filled.has(parent)) {
      filled.add(parent);
      parent = byId.get(parent)?.parentId ?? null;
    }
  }
  for (const { id, kind, title } of records)
    if (kind === 'module' && !filled.has(id))
      modules.set(id, { id, title, total: 0, covered: 0, skipped: 0, features: [] });

  const used = new Set(
    links.filter((l) => live.has(flowKey(l))).map((l) => l.workflowId),
  );
  return {
    ...sum,
    percent: sum.total ? Math.floor((sum.covered * 100) / sum.total) : null,
    modules: [...modules.values()],
    unlinked: workflows
      .filter((w) => !used.has(w.workflowId))
      .map(({ workflowId, revision, name }) => ({ workflowId, revision, name })),
    stale: links
      .filter((l) => known.has(l.workflowId) && !live.has(flowKey(l)))
      .map(({ featureId, caseId, workflowId }) => ({ featureId, caseId, workflowId })),
  };
}
