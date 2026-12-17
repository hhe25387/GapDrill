import { adviseTranscript } from '../../server/interview/coach'
import { fakeLlm } from '../../server/ai/fake'
import { AiError } from '../../server/ai/errors'
import { RULES } from '../../shared/rules'

const transcript = 'I made the app faster for students. In the end that was it, and we planned the launch together.'
const input = { question: 'Q?', transcript, scores: { relevance: 3, structure: 3, specificity: 3, language: 3 }, quotes: null, weaknesses: [], feedbackLang: 'zh' as const }
const A = [{ quote: 'In the end that', problem: 'first problem', fix: 'first fix' }]
const A2 = [{ quote: 'we planned the launch', problem: 'second problem', fix: 'second fix' }]
const badAdvice = [{ quote: 'I won a national award', problem: 'p', fix: 'f' }]
const X = { source: 'made the app faster', anchor: '', suggestion: 'sped up the app', note: '更准确。' }
const bad = { source: 'nothing like this at all', anchor: '', suggestion: 'b', note: 'w' }
const out = (advice: unknown, vocabulary: unknown[]) => ({ advice, vocabulary, memory_ids: [] as string[] })
const UNAVAILABLE = { status: 'unavailable', items: [] }
const run = (script: unknown[], step = {}) => {
  const llm = fakeLlm({ 'advice.v5': script as never })
  return { llm, result: adviseTranscript(llm, input, { sleep: async () => {}, ...step }) }
}
const problems = (a: unknown) => (a as { problem: string }[]).map((x) => x.problem)

test('advice and vocabulary on the first try: one call, complete', async () => {
  const { llm, result } = run([out(A, [X])])
  const r = await result
  if (!r.ok) throw new Error('expected ok')
  expect(r.vocabulary.status).toBe('complete')
  expect(r.vocabulary.items.map((x) => x.suggestion)).toEqual([X.suggestion])
  expect(r).toMatchObject({ dropped: 0, calls: 1 })
  expect(llm.calls).toBe(1)
})

test('none on purpose: no retry, complete and empty', async () => {
  const { llm, result } = run([out(A, [])])
  expect(await result).toMatchObject({ ok: true, vocabulary: { status: 'complete', items: [] }, dropped: 0, calls: 1 })
  expect(llm.calls).toBe(1)
})

test('some good: the bad ones go, no retry, partial', async () => {
  const { llm, result } = run([out(A, [X, bad])])
  const r = await result
  if (!r.ok) throw new Error('expected ok')
  expect(r.vocabulary.status).toBe('partial')
  expect(r.vocabulary.items).toHaveLength(1)
  expect(r).toMatchObject({ dropped: 1, calls: 1 })
  expect(r.rejected).toEqual([{ item: bad, reason: expect.stringMatching(/not copied exactly/) }])
  expect(llm.calls).toBe(1)
})

describe('all candidates bad: one retry that cannot hurt the advice', () => {
  test('good retry: the first advice stays, the new items are used, the errors were sent', async () => {
    const { llm, result } = run([out(A, [bad]), out(A2, [X])])
    const r = await result
    if (!r.ok) throw new Error('expected ok')
    expect(problems(r.advice)).toEqual(['first problem'])
    expect(r.vocabulary).toMatchObject({ status: 'complete', items: [{ suggestion: X.suggestion }] })
    expect(r.calls).toBe(2)
    expect(llm.requests[1].prompt).toContain('<previous_errors>')
    expect(llm.requests[1].prompt).toMatch(/vocabulary item 1/)
  })

  test('the retry\'s advice is bad: still the first advice, with the new items', async () => {
    const r = await run([out(A, [bad]), out(badAdvice, [X])]).result
    if (!r.ok) throw new Error('expected ok')
    expect(problems(r.advice)).toEqual(['first problem'])
    expect(r.vocabulary).toMatchObject({ status: 'complete', items: [{ suggestion: X.suggestion }] })
  })

  test('still all bad: the first advice, marked unavailable', async () => {
    const { llm, result } = run([out(A, [bad]), out(A2, [bad])])
    const r = await result
    if (!r.ok) throw new Error('expected ok')
    expect(problems(r.advice)).toEqual(['first problem'])
    expect(r.vocabulary).toEqual(UNAVAILABLE)
    expect(llm.calls).toBe(2)
  })

  test('the retry returns none: the first advice, marked unavailable, so the page cannot say there was nothing to suggest', async () => {
    const r = await run([out(A, [bad]), out(A2, [])]).result
    if (!r.ok) throw new Error('expected ok')
    expect(problems(r.advice)).toEqual(['first problem'])
    expect(r.vocabulary).toEqual(UNAVAILABLE)
    expect(r.calls).toBe(2)
  })

  test.each([new AiError('quota'), new AiError('auth')])('the retry fails with $kind: the first advice is kept', async (e) => {
    const r = await run([out(A, [bad]), e]).result
    if (!r.ok) throw new Error('expected ok')
    expect(problems(r.advice)).toEqual(['first problem'])
    expect(r.vocabulary).toEqual(UNAVAILABLE)
  })

  test.each([new AiError('transient'), new AiError('rate_limited')])('a $kind failure is not waited out: one try, then the first advice', async (e) => {
    const sleep = vi.fn(async () => {})
    const { llm, result } = run([out(A, [bad]), e], { sleep })
    const r = await result
    if (!r.ok) throw new Error('expected ok')
    expect(problems(r.advice)).toEqual(['first problem'])
    expect(r.vocabulary).toEqual(UNAVAILABLE)
    expect(llm.calls).toBe(2)
    expect(sleep).not.toHaveBeenCalled()
  })

  test('the retry may wait at most VOCABULARY_RETRY_TIMEOUT_S, while advice keeps the normal limit', async () => {
    const { llm, result } = run([out(A, [bad]), out(A2, [X])])
    await result
    expect(llm.requests[0].timeoutMs).toBe(RULES.AI_ATTEMPT_TIMEOUT_S * 1000)
    expect(llm.requests[1].timeoutMs).toBe(RULES.VOCABULARY_RETRY_TIMEOUT_S * 1000)
  })

  test('the retry cannot run past the step budget', async () => {
    let clock = 0
    const inner = fakeLlm({ 'advice.v5': [out(A, [bad]), out(A2, [X])] as never })
    const llm = { ...inner, generate: async (req: never) => { const res = await inner.generate(req); clock = 92_000; return res } } as typeof inner
    await adviseTranscript(llm, input, { sleep: async () => {}, now: () => clock, deadlineMs: 100_000 })
    expect(inner.requests[1].timeoutMs).toBe(8_000)
  })

  test('no time left for a retry: the first advice, and no second call', async () => {
    let clock = 0
    const inner = fakeLlm({ 'advice.v5': [out(A, [bad])] as never })
    const llm = { ...inner, generate: async (req: never) => { const res = await inner.generate(req); clock = 97_000; return res } } as typeof inner
    const r = await adviseTranscript(llm, input, { sleep: async () => {}, now: () => clock, deadlineMs: 100_000 })
    if (!r.ok) throw new Error('expected ok')
    expect(problems(r.advice)).toEqual(['first problem'])
    expect(r.vocabulary).toEqual(UNAVAILABLE)
    expect(r.calls).toBe(1)
    expect(inner.calls).toBe(1)
  })
})

describe('bad advice keeps today\'s single corrective retry', () => {
  test('then good: advice and vocabulary from the second call', async () => {
    const { llm, result } = run([out(badAdvice, [X]), out(A, [X])])
    const r = await result
    if (!r.ok) throw new Error('expected ok')
    expect(problems(r.advice)).toEqual(['first problem'])
    expect(r.vocabulary).toMatchObject({ status: 'complete', items: [{ suggestion: X.suggestion }] })
    expect(llm.calls).toBe(2)
  })

  test('then good advice with all-bad expressions: no third call, marked unavailable', async () => {
    const { llm, result } = run([out(badAdvice, [X]), out(A, [bad])])
    const r = await result
    if (!r.ok) throw new Error('expected ok')
    expect(r.vocabulary).toEqual(UNAVAILABLE)
    expect(llm.calls).toBe(2)
  })

  test('bad twice: not ok', async () => {
    const { llm, result } = run([out(badAdvice, [X]), out(badAdvice, [X])])
    expect(await result).toMatchObject({ ok: false })
    expect(llm.calls).toBe(2)
  })
})

test('an AI error on the first call still throws', async () => {
  await expect(run([new AiError('quota')]).result).rejects.toMatchObject({ kind: 'quota' })
})

test('dropped candidates from both calls are kept for review, with their reasons', async () => {
  const r = await run([out(A, [bad]), out(A2, [{ ...bad, suggestion: 'c' }])]).result
  if (!r.ok) throw new Error('expected ok')
  expect(r.rejected.map((x) => x.item.suggestion)).toEqual(['b', 'c'])
  expect(r.rejected.every((x) => x.reason.length > 0)).toBe(true)
})
