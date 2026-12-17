import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { AiError, classify } from './errors.js'
import type { Llm, LlmRequest, LlmResult } from './types.js'

/** Anthropic provider. SDK retries are off: server/ai/retry.ts owns the whole budget. */
export function anthropicLlm(client = new Anthropic({ maxRetries: 0 })): Llm {
  return {
    async generate<T>(req: LlmRequest<T>): Promise<LlmResult<T>> {
      let res
      try {
        res = await client.messages.parse({
          model: req.model,
          max_tokens: req.maxTokens ?? 4000,
          system: req.system,
          messages: [{ role: 'user', content: req.prompt }],
          output_config: { format: zodOutputFormat(req.schema), effort: 'medium' },
        }, { timeout: req.timeoutMs })
      } catch (e) {
        throw classify(e)
      }
      // No server-side fallbacks: a refused question is a bug to see, surfaced as invalid output.
      if (res.stop_reason === 'refusal' || res.parsed_output == null) throw new AiError('invalid_output')
      return {
        data: res.parsed_output as T,
        modelId: res.model,
        usage: { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens },
      }
    },
  }
}
