// Which model and effort the helpers of each AI tool run on. No database access here.

export const AGENT_TOOLS = ['claude_code', 'codex'] as const;
export type AgentTool = (typeof AGENT_TOOLS)[number];

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

/** A model name ends up in text an AI reads, so nothing else gets through. */
export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export type ModelChoice = { model: string; effort: Effort };
export type AgentModels = Partial<Record<AgentTool, ModelChoice>>;

export const DEFAULT_AGENT_MODELS: Required<AgentModels> = {
  claude_code: { model: 'sonnet', effort: 'medium' },
  codex: { model: 'gpt-6.3-astra', effort: 'medium' },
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

/** Project, then person, then default, for each tool on its own. */
export function effectiveModels(person: unknown, project?: unknown): Required<AgentModels> {
  return { ...DEFAULT_AGENT_MODELS, ...readModels(person), ...readModels(project) };
}

// ponytail: runnable self-check via npm run test:goals
if (require.main === module) {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  const high = (model: string): ModelChoice => ({ model, effort: 'high' });
  assert.deepEqual(effectiveModels(null), DEFAULT_AGENT_MODELS);
  assert.deepEqual(effectiveModels({ claude_code: high('opus'), codex: high('mine') }, { claude_code: high('fable') }), {
    claude_code: high('fable'),
    codex: high('mine'),
  });
  for (const bad of ['x', 7, [], { claude_code: null }, { claude_code: 'opus' }, { claude_code: high('a b') },
    { claude_code: { model: 'opus', effort: 'huge' } }, { other: high('opus') }]) {
    assert.deepEqual(readModels(bad), {}, JSON.stringify(bad));
  }
  console.log('agent models: ok');
}
