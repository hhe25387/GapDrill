import { AnthropicError, APIConnectionError, APIError } from '@anthropic-ai/sdk'
import { APIConnectionError as OpenAIConnectionError, APIError as OpenAIAPIError, OpenAIError } from 'openai'
import { ZodError } from 'zod'

/** Error classes of spec §12.1. Every AI failure is mapped to exactly one. */
export type AiErrorKind = 'transient' | 'rate_limited' | 'auth' | 'quota' | 'config' | 'invalid_input' | 'invalid_output'

const USER_MESSAGES: Record<AiErrorKind, string> = {
  transient: 'AI 暂时不可用，可以重试',
  rate_limited: 'AI 繁忙，稍后可以重试',
  auth: 'AI 配置有误，请检查密钥',
  quota: 'AI 额度已用完。请先充值，再点重试；充值前重试不会成功，还会占用尝试次数',
  config: 'AI 模型配置有误',
  invalid_input: '这段录音无法识别',
  invalid_output: '生成结果无效，可以重试',
}

export class AiError extends Error {
  readonly kind: AiErrorKind
  readonly retryAfterS?: number
  readonly userMessage: string
  constructor(kind: AiErrorKind, opts: { retryAfterS?: number; cause?: unknown } = {}) {
    super(`ai ${kind}`, { cause: opts.cause })
    this.kind = kind
    this.retryAfterS = opts.retryAfterS
    this.userMessage = USER_MESSAGES[kind]
  }
}

function retryAfter(headers: Headers | undefined): number | undefined {
  const v = headers?.get('retry-after')
  const n = v == null ? NaN : Number(v)
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

function fromStatus(e: { status?: number; headers?: Headers }, billing: boolean): AiError {
  const s = e.status ?? 0
  // Out of credit can arrive as a 429 (OpenAI insufficient_quota): it never clears by waiting.
  if (billing) return new AiError('quota', { cause: e })
  if (s === 429) return new AiError('rate_limited', { retryAfterS: retryAfter(e.headers), cause: e })
  if (s === 401 || s === 403) return new AiError('auth', { cause: e })
  if (s === 402) return new AiError('quota', { cause: e })
  if (s === 400 || s === 404) return new AiError('config', { cause: e })
  return new AiError('transient', { cause: e })
}

/** Maps any thrown value from a provider call to an AiError. */
export function classify(e: unknown): AiError {
  if (e instanceof AiError) return e
  // Connection errors (incl. timeouts) are subclasses of APIError in both TS SDKs: check them first.
  if (e instanceof APIConnectionError || e instanceof OpenAIConnectionError) return new AiError('transient', { cause: e })
  if (e instanceof APIError) return fromStatus(e, e.type === 'billing_error')
  // OpenAI (transcription): a 400 is the transcriber's own invalid_input, mapped before this.
  if (e instanceof OpenAIAPIError) return fromStatus(e, (e as { code?: unknown }).code === 'insufficient_quota' || (e as { type?: unknown }).type === 'insufficient_quota')
  // Any other OpenAI SDK error is raised before a request is sent (e.g. a missing API key).
  if (e instanceof OpenAIError) return new AiError('config', { cause: e })
  // Not an HTTP error: the SDK could not parse or validate the model's structured output
  // (bad JSON, schema mismatch, cut off at max_tokens), or our own zod check failed.
  if (e instanceof AnthropicError || e instanceof ZodError) return new AiError('invalid_output', { cause: e })
  return new AiError('transient', { cause: e })
}
