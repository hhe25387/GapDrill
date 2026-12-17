import { anthropicLlm } from './anthropic.js'
import { fakeLlm } from './fake.js'
import type { Llm } from './types.js'

export { AiError, classify } from './errors.js'
export { runStep, type StepOpts } from './retry.js'
export type { Llm, LlmRequest, LlmResult } from './types.js'

/** Provider chosen by LLM_PROVIDER (anthropic | fake). */
export function getLlm(): Llm {
  return process.env.LLM_PROVIDER === 'fake' ? fakeLlm() : anthropicLlm()
}

export function models() {
  return {
    scoring: process.env.LLM_MODEL_SCORING || 'claude-sonnet-5-5',
    light: process.env.LLM_MODEL_LIGHT || 'claude-haiku-5-5',
  }
}
