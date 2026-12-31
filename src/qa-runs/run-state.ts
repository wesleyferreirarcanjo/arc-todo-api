import type { EvidencePolicy } from './evidence-policy';
import { randomUUID } from 'node:crypto';
import { QaRun } from './qa-run.entity';
import { cases, matrix, type Matrix } from './viewport-plan';
import type { Discovery, Viewport, ViewportPlan } from '../qa-worker/viewports';
import { BadRequestException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { Evaluation } from './clef';
import type { Comparison, Verdict, Diagnosis, TechnicalProof } from './diagnosis';
import type { Candidate } from './learn';
import type { Action } from '../qa-worker/dispatch';
import { type Human, requestHuman } from './exceptions';
import type { Control } from './control';
import type { DecisionRequest } from './decisions';
import type { Evidence } from './events';
import type { Operation, QaEnvironment } from './environment.entity';
import type { QaObservation, QaIntent } from './policy';
import type { WorkflowRevision as Revision } from '../workflows/workflow.entity';

type Step =
  | Revision['draft']['steps'][number]
  | {
      id: 'goal';
      action: 'goal';
      target?: string;
      requiresAi: true;
      checkpoint?: never;
      sideEffects?: never;
    };
export type LocalTarget = { runId?: string; workflowId: string; revision: number; stepIndex: number };
export type Authorization = {
  branchId: string;
  expectedSeq: number;
  worker: string;
  leaseId: string;
  operation: Operation;
  consequence: string;
  observation: QaObservation;
};
const defaults = { maxSteps: 100, timeoutMs: 900000, maxRetries: 2, maxNoProgress: 3, maxCost: 0 };
type Options = {
  strategy: 'strict' | 'adaptive' | 'exploratory';
  mode: 'offline' | 'assisted';
  supervision?: 'supervised' | 'autonomous';
  browser?: 'local' | 'remote';
  clef?: boolean;
  sourceBinding?: string;
};
export type Start = Options & {
  verification?: import('./verification-policy').Verification;
  viewportPlan?: ViewportPlan;
  projectId: string;
  userId: string;
  revisionRefs?: string[] | 'all';
  environmentRef: string;
  personas: string[];
  goal?: string;
  budgets?: Partial<typeof defaults>;
};
export type Observation = {
  discovery?: Discovery;
  recipe?: Action;
  tabId?: string;
  evidence?: Evidence;
  observation?: {
    comparison?: Comparison;
    roles?: string[];
    maskedFrameRef?: string;
    state: string;
    errors: string[];
    result: string;
  };
  worker: string;
  leaseId: string;
  result: string;
  nextStepId?: string;
  evidenceRef?: string;
  fixtureHandles?: string[];
  cost?: number;
  technicalProof?: TechnicalProof;
  equivalentProofRef?: string;
};
// A cursor is a selection, never authority to run a checkpoint.
export type ReviewCursor = {
  projectId: string; taskId: string; revision: string;
  decisions: { decisionId: string; fingerprint: string; exceptionId: string }[];
};

export type Branch = {
  // Installed only by a trusted, isolated fixture launcher.
  isolated?: import('./setup').FixtureProfile;
  reviewStarted?: boolean;
  reviewAssisted?: boolean;
  reviewReceipt?: import('./decisions').ReviewReceipt;
  reviewHandoff?: import('./decisions').ReviewHandoff;
  verdict?: Verdict;
  viewport?: Viewport;
  candidate?: Candidate;
  id: string;
  persona: string;
  stepId: string;
  seq: number;
  status:
    | 'reset'
    | 'ready'
    | 'manual'
    | 'decision'
    | 'pending-diagnosis'
    | 'ai'
    | 'leased'
    | 'passed'
    | 'failed'
    | 'uncertain'
    | 'reset-failed'
    | 'stopped'
    | 'budget';
  human?: Human[];
  page?: { tabId: string; state: string };
  resume?: { tabId: string; state: string };
  request?: DecisionRequest;
  decision?: { action: string; state: string; expiresAt: number };
  retries: number;
  stalled: number;
  fixtureHandles: string[];
  challenge?: { id: string; intent: QaIntent; page: QaObservation; approval?: string };
  lease?: {
    worker: string;
    id: string;
    until: number;
    refused?: boolean;
    writePermitted?: boolean;
    capture?: { origin: string; operation: Operation };
    manual?: boolean;
    tabId?: string;
    observed?: string;
  };
  attempts: {
    seq: number;
    stepId: string;
    action: string;
    at: number;
    worker: string;
    comparison?: Comparison;
    verdict?: Verdict;
    evaluation?: Evaluation;
    diagnosis?: Diagnosis;
    observation?: Observation['observation'];
    recipe?: Action;
    authorized?: boolean;
    result?: string;
    evidenceRef?: string;
    cost?: number;
    equivalentProofRef?: string;
    nextStepId?: string;
  }[];
  approvals: { seq: number; userId: string; at: number }[];
};
export type RunState = {
  verification?: import('./verification-policy').Verification;
  evidencePolicy?: EvidencePolicy;
  viewportPlan?: Matrix;
  replay?: Candidate;
  lastSeq?: number;
  control?: Control;
  revision: Revision | null;
  goal?: string;
  /** The finish line a passing run proves. */
  goalLine?: { goalId: string; lineId: string };
  environment: QaEnvironment;
  options: Required<Omit<Options, 'sourceBinding'>> & Pick<Options, 'sourceBinding'>;
  budgets: typeof defaults;
  cost: number;
  branches: Branch[];
  requiresAi: boolean;
};

export function ref(value: unknown): value is string {
  return typeof value === 'string' && /^[\w.:/-]{1,200}$/.test(value);
}

export function validate(request: Start, requestId: string) {
  const { revisionRefs, goal, personas, strategy, mode, budgets } = request;
  if (
    !ref(requestId) ||
    !ref(request.environmentRef) ||
    !['strict', 'adaptive', 'exploratory'].includes(strategy) ||
    !['offline', 'assisted'].includes(mode) ||
    !['supervised', 'autonomous', undefined].includes(request.supervision) ||
    !['remote', 'local', undefined].includes(request.browser) ||
    (request.clef !== undefined && typeof request.clef !== 'boolean') ||
    (request.sourceBinding !== undefined && !ref(request.sourceBinding)) ||
    !Array.isArray(personas) ||
    !personas.length ||
    personas.length > 50 ||
    !personas.every(ref) ||
    (goal !== undefined
      ? typeof goal !== 'string' ||
        !goal.trim() ||
        goal.length > 4000 ||
        !!revisionRefs ||
        strategy === 'strict' ||
        mode === 'offline'
      : revisionRefs !== 'all' &&
        (!Array.isArray(revisionRefs) ||
          !revisionRefs.length ||
          !revisionRefs.every((id) => isUUID(id)) ||
          new Set(revisionRefs).size !== revisionRefs.length))
  ) {
    throw new BadRequestException('Invalid run selection');
  }
  const limits = { ...defaults, ...budgets };
  for (const [name, limit] of Object.entries(limits)) {
    const max = {
      maxSteps: 1000,
      timeoutMs: 86400000,
      maxRetries: 10,
      maxNoProgress: 20,
      maxCost: 1000000,
    }[name];
    if (
      !max ||
      !Number.isSafeInteger(limit) ||
      limit > max ||
      limit < (['maxRetries', 'maxCost'].includes(name) ? 0 : 1)
    )
      throw new BadRequestException('Invalid run budget');
  }
  return limits;
}

export function current(branch: Branch, state: RunState): Step {
  return (
    state.revision?.draft.steps.find((step) => step.id === branch.stepId) ?? {
      id: 'goal',
      action: 'goal',
      target: state.goal,
      requiresAi: true,
    }
  );
}

export function ready(branch: Branch, state: RunState) {
  const step = current(branch, state);
  if (
    step.action === 'manual' ||
    step.checkpoint === 'manual' ||
    (state.options.supervision === 'supervised' && step.sideEffects?.length)
  ) {
    branch.status = 'manual';
    if (step.action === 'manual' || step.checkpoint === 'manual')
      requestHuman(state, branch, step.target || step.id);
  } else if (step.requiresAi && state.options.mode === 'offline') branch.status = 'ai';
  else branch.status = 'ready';
}

export function buildRuns(
  where: Pick<QaRun, 'userId' | 'projectId' | 'requestId'>,
  selected: (Revision | null)[],
  environment: QaEnvironment,
  options: RunState['options'],
  limits: RunState['budgets'],
  fingerprint: string,
  personas: string[],
  goal?: string,
  replay?: Candidate,
  plan?: ViewportPlan,
) {
  const { projectId } = where;
  const environmentRef = environment.id;
  const createdAt = new Date();
  return selected.map((revision, position) => {
    const draft = revision?.draft;
    if (
      revision &&
      (revision.projectId !== projectId || revision.draft.environmentRef !== environmentRef)
    )
      throw new BadRequestException('Workflow environment mismatch');
    const budgets = { ...limits };
    if (draft) {
      budgets.maxSteps = Math.min(budgets.maxSteps, draft.budgets.maxSteps);
      budgets.timeoutMs = Math.min(budgets.timeoutMs, draft.budgets.timeoutMs);
    }
    const viewportPlan = plan === undefined ? undefined : matrix(plan, draft, personas, budgets.maxSteps);
    const state: RunState = {
      viewportPlan,
      replay: replay && {
        id: replay.id,
        revisionId: replay.revisionId,
        setupRef: replay.setupRef,
        path: replay.path,
      },
      revision,
      goal,
      environment,
      options,
      budgets,
      cost: 0,
      requiresAi: !draft || draft.steps.some((step) => step.requiresAi),
      branches: cases(personas, draft?.entry ?? 'goal', viewportPlan),
    };
    return Object.assign(new QaRun(), where, {
      id: randomUUID(),
      position,
      createdAt,
      fingerprint,
      active: true,
      state,
    });
  });
}
