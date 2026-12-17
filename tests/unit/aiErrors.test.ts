import { APIConnectionError, APIConnectionTimeoutError, APIError } from '@anthropic-ai/sdk'
import { AiError, classify } from '../../server/ai/errors'
import { fakeLlm } from '../../server/ai/fake'
import { z } from 'zod'

const api = (status: number, type: string, headers: Record<string, string> = {}) =>
  APIError.generate(status, { type: 'error', error: { type, message: type } }, type, new Headers(headers))

test.each([
  ['connection error', new APIConnectionError({ message: 'down' }), 'transient'],
  ['timeout', new APIConnectionTimeoutError(), 'transient'],
  ['529 overloaded', api(529, 'overloaded_error'), 'transient'],
  ['500', api(500, 'api_error'), 'transient'],
  ['401', api(401, 'authentication_error'), 'auth'],
  ['403', api(403, 'permission_error'), 'auth'],
  ['402', api(402, 'billing_error'), 'quota'],
  ['404', api(404, 'not_found_error'), 'config'],
  ['400', api(400, 'invalid_request_error'), 'config'],
] as const)('%s → %s', (_, e, kind) => {
  expect(classify(e).kind).toBe(kind)
})

test('429 → rate_limited with retry-after', () => {
  const e = classify(api(429, 'rate_limit_error', { 'retry-after': '7' }))
  expect(e).toMatchObject({ kind: 'rate_limited', retryAfterS: 7, userMessage: 'AI 繁忙，稍后可以重试' })
})

test('AiError passes through; unknown errors are transient', () => {
  const own = new AiError('quota')
  expect(classify(own)).toBe(own)
  expect(classify(new Error('boom')).kind).toBe('transient')
})

test('fakeLlm returns scripted values in order and throws scripted errors', async () => {
  const llm = fakeLlm({ s: [{ a: 1 }, new AiError('auth'), { a: 2 }] })
  const req = { model: 'm', system: '', prompt: '', schema: z.object({ a: z.number() }), schemaName: 's', timeoutMs: 1000 }
  expect((await llm.generate(req)).data).toEqual({ a: 1 })
  await expect(llm.generate(req)).rejects.toMatchObject({ kind: 'auth' })
  expect((await llm.generate(req)).data).toEqual({ a: 2 })
  expect(llm.calls).toBe(3)
})

test('an invalid or unparsable model answer is invalid_output, not transient', async () => {
  const { AnthropicError } = await import('@anthropic-ai/sdk')
  expect(classify(new AnthropicError('Failed to parse structured output')).kind).toBe('invalid_output')
  expect(classify(z.object({ a: z.number() }).safeParse({ a: 'x' }).error).kind).toBe('invalid_output')
})

test('OpenAI out of credit (429 insufficient_quota) is quota, not a rate limit; a plain 429 stays rate_limited', async () => {
  const { APIError: OpenAIAPIError } = await import('openai')
  const quota = OpenAIAPIError.generate(429, { error: { code: 'insufficient_quota', type: 'insufficient_quota', message: 'x' } }, 'x', new Headers())
  expect(classify(quota).kind).toBe('quota')
  const busy = OpenAIAPIError.generate(429, { error: { code: 'rate_limit_exceeded', type: 'requests', message: 'x' } }, 'x', new Headers({ 'retry-after': '3' }))
  expect(classify(busy)).toMatchObject({ kind: 'rate_limited', retryAfterS: 3 })
})
