import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { WorkflowScreen, WorkflowDraft } from '../workflows/workflow.entity';

const defects = {
  visibility: 'Is the expected target missing or hidden?',
  readability: 'Is the required text unreadable?',
  obstruction: 'Is another element covering the target?',
  clipping: 'Is the target cut off?',
  result: 'Does the visible result violate an expectation or show a forbidden result?',
};
const questions = {
  ...Object.fromEntries(
    Object.entries(defects).map(([key, instructions]) => [key, { type: 'noul', instructions }]),
  ),
  page: {
    type: 'choice',
    instructions: 'Does the first image match the pinned page and optional second reference image?',
    criteria: { match: 'Same page', mismatch: 'Different page', unknown: 'Cannot determine' },
  },
  layout: {
    type: 'score',
    instructions: 'Rate the layout of the first image.',
    criteria: ['Unusable', 'Major defects', 'Minor defects', 'Intact'],
  },
};
type Answers = {
  probabilities: Record<string, number>;
  page: { choice: string; probabilities: Record<string, number> };
  layout: number;
};
export type Evaluation = {
  modelId: string;
  inputHash?: string;
  status: 'unavailable' | 'available';
  band?: 'low' | 'review' | 'high';
  answers?: Answers;
  tokens?: number;
  cached?: boolean;
};
const cache = new Map<string, Evaluation>();
type Account = { accountId: string; token: string };
let nextAccount = 0;
const exhausted = new Map<string, number>();

function accounts(): Account[] {
  const config = process.env.QA_CLEF_FREE_ACCOUNTS;
  let entries: Account[];
  try {
    entries = config
      ? JSON.parse(config)
      : [{ accountId: process.env.QA_CLEF_ACCOUNT_ID ?? '', token: process.env.QA_CLEF_TOKEN ?? '' }];
  } catch {
    Logger.warn('Invalid QA_CLEF_FREE_ACCOUNTS JSON', 'Clef');
    return [];
  }
  if (!Array.isArray(entries) || entries.some(a =>
    typeof a?.accountId !== 'string' || !/^[a-f0-9]{32}$/i.test(a.accountId) ||
    typeof a.token !== 'string' || !/^\S+$/.test(a.token)
  ) || new Set(entries.map(a => a.accountId.toLowerCase())).size !== entries.length) return [];
  return entries;
}
const probability = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1;
function parse(raw: Record<string, any>): Answers | undefined {
  const probabilities: Record<string, number> = {};
  for (const id of Object.keys(defects)) {
    const answer = raw?.[id];
    if (answer?.type !== 'noul' || !probability(answer.noul)) return;
    probabilities[id] = answer.noul;
  }
  const { page, layout } = raw;
  const p = page?.probabilities;
  const keys = Object.keys(questions.page.criteria);
  if (
    page?.type !== 'choice' ||
    !keys.includes(page.choice) ||
    !p ||
    Object.keys(p).length !== keys.length ||
    !keys.every((k) => probability(p[k])) ||
    Math.abs(p.match + p.mismatch + p.unknown - 1) > 0.001 ||
    layout?.type !== 'score' ||
    !Number.isFinite(layout.score) ||
    layout.score < 0 ||
    layout.score > 3
  )
    return;
  return { probabilities, page: { choice: page.choice, probabilities: p }, layout: layout.score };
}
function png(value?: string) {
  if (typeof value !== 'string' || value.length > 900000 || !value.startsWith('iVBORw0KGgo'))
    return false;
  const bytes = Buffer.from(value, 'base64');
  return (
    bytes.length >= 45 &&
    bytes.toString('base64') === value &&
    bytes.readUInt32BE(16) <= 4096 &&
    bytes.readUInt32BE(20) <= 4096 &&
    bytes.subarray(-8).toString('hex') === '49454e44ae426082'
  );
}

export async function judge(
  frame: string | undefined,
  state: string | undefined,
  screen: WorkflowScreen | undefined,
  step: WorkflowDraft['steps'][number],
  reference?: string,
): Promise<Evaluation> {
  const {
    QA_CLEF_MODEL: model = 'clef-flash',
    QA_CLEF_VERSION: version = '',
  } = process.env;
  const modelId = '@cf/cloudflare/' + model;
  const unavailable: Evaluation = { modelId, status: 'unavailable' };
  const pool = accounts();
  if (
    !pool.length ||
    !['clef', 'clef-flash'].includes(model) ||
    !screen ||
    !state ||
    !/^[a-f0-9]{64}$/.test(state) ||
    !png(frame) ||
    (screen.maskedImageRef && !png(reference))
  )
    return unavailable;
  const body = JSON.stringify({
    model,
    images: [frame, ...(screen.maskedImageRef ? [reference] : [])].map(
      (data) => 'data:image/png;base64,' + data,
    ),
    state: {
      state,
      version: screen.version,
      description: screen.description,
      target: step.target,
      expected: step.outcome.expected,
      forbidden: step.outcome.forbidden,
    },
    questions,
  });
  const low = Number(process.env.QA_CLEF_LOW ?? 0.4),
    high = Number(process.env.QA_CLEF_HIGH ?? 0.7);
  if (!probability(low) || !probability(high) || low >= high) return unavailable;
  const inputHash = createHash('sha256')
    .update(JSON.stringify([version, low, high, body]))
    .digest('hex');
  unavailable.inputHash = inputHash;
  const hit = cache.get(inputHash);
  if (hit) return { ...hit, cached: true, tokens: 0 };
  // Only rotate between independent evaluations. Never replay a rejected request.
  const day = Math.floor(Date.now() / 86400000);
  let selected: Account | undefined;
  for (let i = 0; i < pool.length; i++) {
    const candidate = pool[nextAccount++ % pool.length];
    if (exhausted.get(candidate.accountId) !== day) {
      selected = candidate;
      break;
    }
  }
  if (!selected) return unavailable;
  const { accountId: account, token } = selected;
  try {
    const response = await fetch(
      'https://api.cloudflare.com/client/v4/accounts/' + account + '/ai/run/' + modelId,
      {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(5000),
      },
    );
    if (response.status === 429 || response.status === 402) exhausted.set(account, day);
    if (!response.ok) return unavailable;
    const { success, result } = await response.json();
    if (!success || ![modelId, model].includes(result?.model)) return unavailable;
    const answers = parse(result.answers);
    if (!answers) return unavailable;
    const tokens = result.usage?.input_tokens;
    const risk = Math.max(
      ...Object.values(answers.probabilities),
      answers.page.probabilities.mismatch,
    );
    const evaluation: Evaluation = {
      status: 'available',
      modelId,
      inputHash,
      answers,
      tokens: Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : undefined,
      band:
        risk > high
          ? 'high'
          : risk < low && answers.page.choice === 'match' && answers.layout >= 2
            ? 'low'
            : 'review',
    };
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    cache.set(inputHash, evaluation);
    return evaluation;
  } catch {
    Logger.warn('Independent checkpoint evaluation unavailable', 'Clef');
    return unavailable;
  }
}
