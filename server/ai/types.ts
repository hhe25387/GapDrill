import type { z } from 'zod'

export type LlmRequest<T> = {
  model: string
  system: string
  prompt: string
  schema: z.ZodType<T>
  /** Names the output shape (also selects the fake provider's script/default). */
  schemaName: string
  timeoutMs: number
  maxTokens?: number
}

export type LlmResult<T> = { data: T; modelId: string; usage?: { inputTokens: number; outputTokens: number } }

/** The only way server code talks to a language model (spec §3.2). */
export interface Llm {
  generate<T>(req: LlmRequest<T>): Promise<LlmResult<T>>
}
