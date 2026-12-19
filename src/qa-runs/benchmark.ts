import { judge } from './clef';

type Label = 'pass' | 'product' | 'environment' | 'workflow' | 'unresolved';
type Input = {
  frame?: string;
  state: string;
  screen: NonNullable<Parameters<typeof judge>[2]>;
  step: Parameters<typeof judge>[3];
  reference?: string;
};
type Case = {
  id: string;
  width: number;
  truth: Label;
  baseline: Label;
  investigate: boolean;
  input: Input;
};
type Usage = {
  inputTokens: number | null;
  outputTokens: number | null;
  media: number;
  retries: number;
  costUsd: number | null;
  cached?: boolean;
};
type Mode = {
  allowPaid?: boolean;
  act?: (actorId: string, input: Input) => Promise<Usage & { label: Label }>;
};
function counts() {
  return { cases: 0, correct: 0, misses: 0, falsePositives: 0, disagreements: 0 };
}
function add(a: number | null, b: number | null) {
  return a === null || b === null ? null : a + b;
}

// The local MCP adapter receives only the checkpoint, never truth or judge output.
export async function benchmark(
  cases: readonly Case[],
  actorId: string | null,
  judgeId: string | null,
  mode: Mode,
) {
  if (actorId !== null && (!actorId || !mode.act || actorId === judgeId))
    throw new Error('Expected an independent local actor');
  if (
    judgeId !== null &&
    (!mode.allowPaid || judgeId !== '@cf/cloudflare/' + (process.env.QA_CLEF_MODEL ?? 'clef-flash'))
  )
    throw new Error('Explicitly enable the configured paid evaluator');
  const start = performance.now();
  const providers: {
    id: string;
    calls: number;
    cacheHits: number;
    elapsedMs: number;
    inputTokens: number | null;
    outputTokens: number | null;
    media: number;
    retries: number;
    costUsd: number | null;
  }[] = [];
  function record(id: string, began: number, u: Usage) {
    let p = providers.find((x) => x.id === id);
    if (!p) {
      p = {
        id,
        calls: 0,
        cacheHits: 0,
        elapsedMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        media: 0,
        retries: 0,
        costUsd: 0,
      };
      providers.push(p);
    }
    p.elapsedMs += performance.now() - began;
    if (u.cached) {
      p.cacheHits++;
      return;
    }
    p.calls += 1 + u.retries;
    p.retries += u.retries;
    p.media += u.media;
    p.inputTokens = add(p.inputTokens, u.inputTokens);
    p.outputTokens = add(p.outputTokens, u.outputTokens);
    p.costUsd = add(p.costUsd, u.costUsd);
  }
  const totals = counts(),
    byClass: Record<string, ReturnType<typeof counts>> = {},
    byWidth: Record<number, ReturnType<typeof counts>> = {};
  const results = [];
  let interventions = 0;
  for (const { id, width, truth, baseline, investigate, input } of cases) {
    const began = performance.now();
    let prediction = baseline;
    if (actorId && investigate && mode.act) {
      interventions++;
      const answer = await mode.act(actorId, structuredClone(input));
      record(actorId, began, answer);
      prediction = answer.label;
    }
    let label = prediction;
    let evaluation;
    if (judgeId && input.step.checkpoint === 'automatic') {
      const before = performance.now();
      evaluation = await judge(input.frame, input.state, input.screen, input.step, input.reference);
      // A missing hash means preflight rejected the request without a network call.
      if (evaluation.inputHash)
        record(judgeId, before, {
          cached: evaluation.cached,
          inputTokens: evaluation.tokens ?? null,
          outputTokens: null,
          media: input.screen.maskedImageRef ? 2 : 1,
          retries: 0,
          costUsd: null,
        });
      label =
        evaluation.band === 'high' ? 'product' : evaluation.band === 'low' ? 'pass' : 'unresolved';
    }
    const disagreement = !!evaluation && evaluation.status === 'available' && prediction !== label;
    for (const group of [totals, (byClass[truth] ??= counts()), (byWidth[width] ??= counts())]) {
      group.cases++;
      if (truth === label) group.correct++;
      if (truth === 'product' && label !== 'product') group.misses++;
      if (truth !== 'product' && label === 'product') group.falsePositives++;
      if (disagreement) group.disagreements++;
    }
    results.push({
      id,
      width,
      truth,
      baseline,
      prediction,
      label,
      disagreement,
      evaluation,
      elapsedMs: performance.now() - began,
    });
  }
  return {
    actorId,
    judgeId,
    ...totals,
    byClass,
    byWidth,
    interventions,
    providers,
    costUsd: providers.reduce<number | null>((sum, p) => add(sum, p.costUsd), 0),
    elapsedMs: performance.now() - start,
    results,
  };
}
