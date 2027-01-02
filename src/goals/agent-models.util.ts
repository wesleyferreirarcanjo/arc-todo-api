// Which model and effort the goal leads and the helpers of each AI tool run on. No database access here.

/** The plain keys are the helpers; `_lead` is the agent that leads one goal when several are started. */
export const AGENT_TOOLS = ['claude_code', 'codex', 'claude_code_lead', 'codex_lead'] as const;
export type AgentTool = (typeof AGENT_TOOLS)[number];

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

/** A model name ends up in text an AI reads, so nothing else gets through. */
export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export type ModelChoice = { model: string; effort: Effort };
export type AgentModels = Partial<Record<AgentTool, ModelChoice>>;

export const DEFAULT_AGENT_MODELS: Required<AgentModels> = {
  claude_code: { model: 'sonnet', effort: 'medium' },
  codex: { model: 'gpt-6.2-sol', effort: 'medium' },
  claude_code_lead: { model: 'opus', effort: 'medium' },
  codex_lead: { model: 'gpt-6.3-astra', effort: 'medium' },
};

/** What is usable of a stored value; anything else is left to the level above. */
export function readModels(stored: unknown): AgentModels {
  const models: AgentModels = {};
  for (const tool of AGENT_TOOLS) {
    const { model, effort } = ((stored as Record<string, unknown> | null | undefined)?.[tool] ?? {}) as Partial<ModelChoice>;
    if (typeof model === 'string' && MODEL_NAME.test(model) && EFFORTS.includes(effort as Effort)) {
      models[tool] = { model, effort: effort as Effort };
    }
  }
  return models;
}

/** Project, then person, then default, for each key on its own. */
export function effectiveModels(person: unknown, project?: unknown): Required<AgentModels> {
  return { ...DEFAULT_AGENT_MODELS, ...readModels(person), ...readModels(project) };
}

// ponytail: runnable self-check via npm run test:goals
if (require.main === module) {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  const high = (model: string): ModelChoice => ({ model, effort: 'high' });
  assert.deepEqual(effectiveModels(null), DEFAULT_AGENT_MODELS);
  assert.deepEqual(effectiveModels({ claude_code: high('opus'), codex: high('mine') }, { claude_code: high('fable') }), {
    ...DEFAULT_AGENT_MODELS,
    claude_code: high('fable'),
    codex: high('mine'),
  });
  // A value saved before the leads had their own key stays the helpers' model.
  assert.deepEqual(effectiveModels({ claude_code: high('mine') }), { ...DEFAULT_AGENT_MODELS, claude_code: high('mine') });
  assert.deepEqual(effectiveModels({ claude_code_lead: high('a') }, { codex_lead: high('b') }),
    { ...DEFAULT_AGENT_MODELS, claude_code_lead: high('a'), codex_lead: high('b') });
  for (const bad of ['x', 7, [], { claude_code: null }, { claude_code: 'opus' }, { claude_code: high('a b') },
    { claude_code: { model: 'opus', effort: 'huge' } }, { other: high('opus') }]) {
    assert.deepEqual(readModels(bad), {}, JSON.stringify(bad));
  }
  console.log('agent models: ok');
}
