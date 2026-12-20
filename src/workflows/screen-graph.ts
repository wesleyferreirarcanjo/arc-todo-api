import { createHash } from 'node:crypto';
import { WorkflowRevision } from './workflow.entity';
import { combine, coverage, Coverage, Visit } from './coverage';

export interface State {
  id: string;
  screenId: string;
  members: { workflowId: string; screenId: string; stepIds: string[] }[];
  title: string;
  coverage: Coverage;
  stepIds: string[];
  actions: string[];
  assertions: string[];
  visits: Visit[];
  resultVisit?: Visit;
  approvedPage?: string;
}
type Edge = {
  workflowIds: string[];
  from: string;
  to: string;
  label: string;
  count: number;
  authored: boolean;
  error?: string;
};

export function buildGraph(
  projectId: string,
  revisions: WorkflowRevision[],
  events: Visit[],
  build?: string,
) {
  const states = new Map<string, State>();
  const edges = new Map<string, Edge>();
  const groups = [];
  const steps = [];
  const visits: Visit[] = [];
  const byRevision = new Map<string, Visit[]>();
  for (const event of events) {
    if (
      event.projectId !== projectId ||
      ['started', 'reset', 'stopped', 'budget', 'expired'].includes(
        event.outcome,
      ) ||
      event.action === 'reset'
    )
      continue;
    if (!byRevision.has(event.revisionId)) byRevision.set(event.revisionId, []);
    byRevision.get(event.revisionId)!.push(event);
  }
  for (const {
    projectId: scope,
    workflowId,
    revision,
    id,
    draft,
  } of revisions) {
    if (scope !== projectId) continue;
    const screens = new Map(draft.screens.map((s) => [s.id, s]));
    const authored = new Map(draft.steps.map((s) => [s.id, s]));
    const first = new Map<string, string>();
    const totals = new Map<string, Coverage>();
    const previous = new Map<string, { node: State; visit: Visit }>();
    function nodeFor(stepId: string, signature?: string) {
      const step = authored.get(stepId)!;
      const screen = screens.get(step.screenId)!;
      const key = createHash('sha256')
        .update(JSON.stringify([projectId, screen.description, signature]))
        .digest('hex');
      if (!states.has(key))
        states.set(key, {
          id: key,
          screenId: screen.id,
          members: [],
          title: screen.description,
          coverage: 'untested',
          stepIds: [],
          actions: [],
          assertions: [],
          visits: [],
        });
      const node = states.get(key)!;
      let member = node.members.find((m) => m.workflowId === workflowId);
      if (!member) {
        member = { workflowId, screenId: screen.id, stepIds: [] };
        node.members.push(member);
      }
      if (!member.stepIds.includes(stepId)) member.stepIds.push(stepId);
      if (!node.stepIds.includes(stepId)) node.stepIds.push(stepId);
      const action = step.action + ' ' + step.target;
      if (!node.actions.includes(action)) node.actions.push(action);
      node.assertions = [
        ...new Set([...node.assertions, ...step.outcome.expected]),
      ];
      return node;
    }
    function observe(from: State, to: State, v: Visit) {
      const key = JSON.stringify([from.id, to.id, v.action, v.outcome]);
      const edge = edges.get(key) ?? {
        from: from.id,
        to: to.id,
        label: v.action,
        count: 0,
        authored: false,
        workflowIds: [],
      };
      if (!edge.workflowIds.includes(workflowId)) edge.workflowIds.push(workflowId);
      edge.count++;
      if (coverage(v) === 'failed') edge.error = v.outcome;
      edges.set(key, edge);
    }
    for (const event of byRevision.get(id) ?? []) {
      if (!authored.has(event.stepId)) continue;
      const node = nodeFor(event.stepId, event.sourceState);
      if (!first.has(event.stepId)) first.set(event.stepId, node.id);
      const v = { ...event, workflowId, revision, stateId: node.id };
      const key = JSON.stringify([v.runId, v.branchId]);
      const prev = previous.get(key);
      if (prev) {
        const digest = prev.visit.resultState;
        if (digest && event.sourceState && digest !== event.sourceState) {
          const intermediate = nodeFor(prev.visit.stepId, digest);
          if (prev.visit.after) intermediate.resultVisit = prev.visit;
          intermediate.coverage = combine(
            intermediate.coverage,
            coverage(prev.visit, build),
          );
          observe(prev.node, intermediate, prev.visit);
        } else observe(prev.node, node, prev.visit);
      }
      previous.set(key, { node, visit: v });
      visits.push(v);
      node.visits.push(v);
      const result = coverage(v, build);
      node.coverage = combine(node.coverage, result);
      totals.set(v.stepId, combine(totals.get(v.stepId) ?? 'untested', result));
    }
    for (const { node, visit } of previous.values()) {
      if (visit.resultState) {
        const result = nodeFor(visit.stepId, visit.resultState);
        if (visit.after) result.resultVisit = visit;
        result.coverage = combine(result.coverage, coverage(visit, build));
        observe(node, result, visit);
      }
    }
    for (const step of draft.steps) {
      if (!first.has(step.id)) first.set(step.id, nodeFor(step.id).id);
      steps.push({
        workflowId,
        revision,
        stepId: step.id,
        coverage: totals.get(step.id) ?? 'untested',
      });
    }
    for (const e of draft.edges) {
      const from = first.get(e.from)!;
      const to = first.get(e.to)!;
      const key = JSON.stringify([from, to, e.condition]);
      const edge = edges.get(key) ?? {
        from,
        to,
        label: e.condition,
        count: 0,
        authored: true,
        workflowIds: [],
      };
      if (!edge.workflowIds.includes(workflowId)) edge.workflowIds.push(workflowId);
      edges.set(key, edge);
    }
    groups.push({
      workflowId,
      revision,
      title: draft.journey,
      module: draft.module,
      entryId: first.get(draft.entry)!,
    });
  }
  return {
    groups,
    states: [...states.values()],
    edges: [...edges.values()],
    steps,
    visits,
  };
}
