import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { evaluateHandler } from '../../api/interview/evaluate'
import evaluationHandler from '../../api/interview/evaluation'
import { fakeLlm } from '../../server/ai/fake'
import { fakeTranscriber, fakeTranscript } from '../../server/ai/transcriber'
import { AiError } from '../../server/ai/errors'
import { adminClient, callApi, closeSql, createUser, sql, withAction } from './helpers'

const retryHandler = withAction(evaluationHandler, 'retry')
const abandonHandler = withAction(evaluationHandler, 'abandon')
const reselectHandler = withAction(evaluationHandler, 'reselect')

afterAll(closeSql)
vi.mock('../../server/ai/retry', async (orig) => {
  const m = await orig<typeof import('../../server/ai/retry')>()
  return { runStep: (a: any, o: any = {}) => m.runStep(a, { ...o, sleep: async () => {} }) }
})

type User = { client: SupabaseClient; userId: string }
type Sub = User & { sessionId: string; evaluationId: string }

const question = { category: 'project', text: 'Tell me about a project you are proud of.', competency: 'ownership',
  topic: 'course planner', audience: 'tech', duplicateOf: null }
const prep = { focus: 'ownership', structure: ['context', 'action', 'result'], keywords: [], patterns: [], materials: [] }

async function rpc<T = any>(u: User, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await u.client.rpc(fn, args)
  if (error) throw Object.assign(new Error(`${fn}: ${error.message}`), { code: error.code })
  return data as T
}

/** One submitted practice with two confirmed takes (take 1 selected). */
async function submitted(): Promise<Sub> {
  const u = await createUser()
  const t = await rpc(u, 'interview_create', { p_question: question, p_prep_card: prep })
  const sessionId = t.session.id as string
  for (let i = 0; i < 2; i++) {
    const id = randomUUID()
    await u.client.storage.from('recordings').upload(`${u.userId}/${sessionId}/${id}.webm`, new Blob([new Uint8Array(512)], { type: 'audio/webm' }))
    await rpc(u, 'interview_confirm_take', { p_session_id: sessionId, p_client_take_id: id, p_device_id: 'dev-a', p_duration_s: 30, p_mime: 'audio/webm' })
  }
  const { evaluationId } = await rpc(u, 'interview_submit', { p_session_id: sessionId, p_take_no: 1, p_device_id: 'dev-a' })
  return { ...u, sessionId, evaluationId }
}

// Scores are 4,4,3,4; quotes come from fakeTranscript()'s default answer.
const scoring = (over: { structureQuote?: string } = {}) => (tags: string[]) => ({
  scores: {
    relevance: { score: 4, quote: 'I built a course planner' },
    structure: { score: 4, quote: over.structureQuote ?? 'First I listed the rules' },
    specificity: { score: 3, quote: 'We tested it with twelve students' },
    language: { score: 4, quote: 'I owned the scheduling engine' },
  },
  weaknesses: tags.map((tag) => ({ tag, state: 'not_found', evidence: '' })),
})
const ALL_TAGS = ['no_conclusion_first', 'off_topic', 'weak_structure', 'no_closing', 'limited_vocabulary', 'vague_no_example',
  'unclear_ownership', 'missing_result', 'jargon_mismatch', 'shallow_explanation', 'missing_tradeoff']
const good = scoring()(ALL_TAGS)
const badQuote = scoring({ structureQuote: 'I gave a great keynote talk' })(ALL_TAGS)

const evaluate = (u: Sub, llm = fakeLlm(), tr = fakeTranscriber(), body: Record<string, unknown> = {}) =>
  callApi(evaluateHandler(() => llm, () => tr), u.client, { evaluationId: u.evaluationId, ...body })
const row = async (u: Sub) => (await sql(`select * from interview_evaluations where id = $1`, [u.evaluationId]))[0] as any
const schedule = async (u: Sub) => (await sql(
  `select q.repeat_state, q.repeat_stage, (q.repeat_due_on - s.credited_day)::int days from questions q
   join interview_sessions s on s.question_id = q.id where s.id = $1`, [u.sessionId]))[0]
const takeTranscript = async (u: Sub, takeNo: number) =>
  (await sql<{ transcript: string | null }>(`select transcript from interview_takes where session_id = $1 and take_no = $2`, [u.sessionId, takeNo]))[0].transcript

test('happy path: valid scores with quote offsets, transcript cached, first repeat in 7 days', async () => {
  const u = await submitted()
  const llm = fakeLlm({ 'scoring.v1': [good] })
  const r = await evaluate(u, llm)
  expect(r.status).toBe(200)
  expect(r.body).toMatchObject({ status: 'valid', overall: 3.8, scores: { relevance: 4, structure: 4, specificity: 3, language: 4 },
    coachingStatus: 'pending' })
  const text = fakeTranscript().text
  const q = r.body.quotes.specificity
  expect(text.slice(q.start, q.end)).toBe('We tested it with twelve students')
  expect(await takeTranscript(u, 1)).toBe(text)
  expect(await schedule(u)).toEqual({ repeat_state: 'scheduled', repeat_stage: 0, days: 7 })
  // The prompt carried the transcript as data and only the applicable tags.
  expect(llm.requests[0].prompt).toContain('<transcript>')
  expect(llm.requests[0].schemaName).toBe('scoring.v1')
})

test('a concurrent second call returns processing without an LLM call; after valid there is no LLM call', async () => {
  const u = await submitted()
  const slow = fakeLlm({ 'scoring.v1': [{ delayMs: 600 }, good] })
  const first = evaluate(u, slow)
  await vi.waitFor(async () => expect((await row(u)).status).toBe('processing'))
  const second = fakeLlm()
  const r2 = await evaluate(u, second)
  expect(r2.body).toMatchObject({ status: 'processing', reason: 'held' })
  expect(second.calls).toBe(0)
  expect((await first).body.status).toBe('valid')
  const third = fakeLlm()
  expect((await evaluate(u, third)).body).toMatchObject({ status: 'valid', reason: 'final' })
  expect(third.calls).toBe(0)
})

test('fewer than 30 words → insufficient, no LLM call, no schedule', async () => {
  const u = await submitted()
  const llm = fakeLlm()
  const r = await evaluate(u, llm, fakeTranscriber([fakeTranscript('This is a short answer of only about twenty words in total so it cannot be scored here at all.')]))
  expect(r.body).toMatchObject({ status: 'insufficient', errorCode: 'too_short', userMessage: '回答太短（少于 30 个词），这次不评分', scores: null })
  expect(llm.calls).toBe(0)
  expect(await schedule(u)).toMatchObject({ repeat_state: 'none' })
})

test('an invalid quote is corrected on the second call', async () => {
  const u = await submitted()
  const llm = fakeLlm({ 'scoring.v1': [badQuote, good] })
  const r = await evaluate(u, llm)
  expect(r.body.status).toBe('valid')
  expect(llm.calls).toBe(2)
  expect(llm.requests[1].prompt).toMatch(/structure: quote "I gave a great keynote talk"/)
  expect(llm.requests[0].prompt).not.toMatch(/previous attempt/)
})

test('invalid twice → invalid, raw output kept, no scores, no schedule', async () => {
  const u = await submitted()
  const r = await evaluate(u, fakeLlm({ 'scoring.v1': [badQuote, badQuote] }))
  expect(r.body).toMatchObject({ status: 'invalid', errorCode: 'invalid_output', userMessage: '评价无效，可以重试', scores: null })
  const e = await row(u)
  expect(e.raw_output).toMatchObject({ output: badQuote })
  expect(e.score_relevance).toBeNull()
  expect(await schedule(u)).toMatchObject({ repeat_state: 'none' })
})

test('a stale worker\'s late result is refused; the newer run stands and the schedule moved once', async () => {
  const u = await submitted()
  const staleScores = { ...good, scores: { ...good.scores, relevance: { score: 1, quote: 'I built a course planner' } } }
  const a = evaluate(u, fakeLlm({ 'scoring.v1': [{ delayMs: 800 }, staleScores] }))
  await vi.waitFor(async () => expect(await takeTranscript(u, 1)).not.toBeNull())
  await sql(`update interview_evaluations set lease_until = now() - interval '1 second' where id = $1`, [u.evaluationId])
  const b = await evaluate(u, fakeLlm({ 'scoring.v1': [good] }))
  expect(b.body).toMatchObject({ status: 'valid', scores: { relevance: 4 } })
  const late = await a
  expect(late.status).toBe(200)
  expect(late.body).toMatchObject({ status: 'valid', scores: { relevance: 4 } })
  expect((await row(u)).attempts).toBe(2)
  expect(await schedule(u)).toEqual({ repeat_state: 'scheduled', repeat_stage: 0, days: 7 })
})

test('auto resume after a quota error is not claimed and calls no AI', async () => {
  const u = await submitted()
  const r1 = await evaluate(u, fakeLlm({ 'scoring.v1': [new AiError('quota')] }))
  expect(r1.body).toMatchObject({ status: 'error', errorCode: 'quota', userMessage: expect.stringContaining('先充值') })
  const llm = fakeLlm()
  const tr = fakeTranscriber()
  const r2 = await evaluate(u, llm, tr, { auto: true })
  expect(r2.body).toMatchObject({ status: 'error', reason: 'needs_user' })
  expect(llm.calls + tr.calls).toBe(0)
})

test('an unreadable take → invalid_input; reselecting take 2 evaluates it without a second check-in', async () => {
  const u = await submitted()
  const r = await evaluate(u, fakeLlm(), fakeTranscriber([new AiError('invalid_input')]))
  expect(r.body).toMatchObject({ status: 'error', errorCode: 'invalid_input', userMessage: '这段录音无法识别，可以改选另一段' })
  const logs = await sql(`select day, interview_done from daily_log where user_id = $1`, [u.userId])
  const sel = await callApi(reselectHandler, u.client, { sessionId: u.sessionId, takeNo: 2 })
  expect(sel.body).toMatchObject({ status: 'pending', takeNo: 2 })
  const r2 = await evaluate(u, fakeLlm({ 'scoring.v1': [good] }))
  expect(r2.body).toMatchObject({ status: 'valid', takeNo: 2 })
  expect(await takeTranscript(u, 2)).not.toBeNull()
  expect(await sql(`select day, interview_done from daily_log where user_id = $1`, [u.userId])).toEqual(logs)
})

test('scoring fails after the transcript was saved; retry reuses the cached transcript', async () => {
  const u = await submitted()
  const tr = fakeTranscriber()
  const r = await evaluate(u, fakeLlm({ 'scoring.v1': [new AiError('transient'), new AiError('transient'), new AiError('transient')] }), tr)
  expect(r.body).toMatchObject({ status: 'error', errorCode: 'transient' })
  const again = await callApi(retryHandler, u.client, { evaluationId: u.evaluationId, step: 'evaluate' })
  expect(again.body).toMatchObject({ status: 'pending', manualRetries: 1 })
  const r2 = await evaluate(u, fakeLlm({ 'scoring.v1': [good] }), tr)
  expect(r2.body.status).toBe('valid')
  expect(tr.calls).toBe(1)
})

test('an unexpected failure (the recording is gone) is stored as internal and can be retried', async () => {
  const u = await submitted()
  const [{ path }] = await sql<{ path: string }>(`select storage_path path from interview_takes where session_id = $1 and take_no = 1`, [u.sessionId])
  await adminClient().storage.from('recordings').remove([path])
  const tr = fakeTranscriber()
  const r = await evaluate(u, fakeLlm(), tr)
  expect(r.body).toMatchObject({ status: 'error', errorCode: 'internal', userMessage: '处理失败，可以重试' })
  expect(tr.calls).toBe(0)
  expect((await callApi(retryHandler, u.client, { evaluationId: u.evaluationId, step: 'evaluate' })).body.status).toBe('pending')
})

test('retry of a valid evaluation → 409 already_final; a bad step → 400', async () => {
  const u = await submitted()
  await evaluate(u, fakeLlm({ 'scoring.v1': [good] }))
  expect(await callApi(retryHandler, u.client, { evaluationId: u.evaluationId, step: 'evaluate' })).toEqual({ status: 409, body: { error: 'already_final' } })
  expect((await callApi(retryHandler, u.client, { evaluationId: u.evaluationId, step: 'other' })).status).toBe(400)
})

test('the status route turns an expired lease into error', async () => {
  const u = await submitted()
  await rpc(u, 'evaluation_claim', { p_evaluation_id: u.evaluationId, p_auto: false })
  await sql(`update interview_evaluations set lease_until = now() - interval '1 second' where id = $1`, [u.evaluationId])
  const r = await callApi(evaluationHandler, u.client, { evaluationId: u.evaluationId })
  expect(r.body).toMatchObject({ status: 'error', errorCode: 'lease_expired' })
})

test('another user → 404; no token → 401; a bad id → 400', async () => {
  const u = await submitted()
  const b = await createUser()
  const tr = fakeTranscriber()
  expect((await callApi(evaluateHandler(() => fakeLlm(), () => tr), b.client, { evaluationId: u.evaluationId })).status).toBe(404)
  expect((await callApi(evaluationHandler, b.client, { evaluationId: u.evaluationId })).status).toBe(404)
  expect((await callApi(reselectHandler, b.client, { sessionId: u.sessionId, takeNo: 2 })).status).toBe(404)
  expect((await callApi(evaluateHandler(() => fakeLlm(), () => tr), null, { evaluationId: u.evaluationId })).status).toBe(401)
  expect((await callApi(evaluationHandler, u.client, { evaluationId: 'nope' })).status).toBe(400)
  expect((await callApi(reselectHandler, u.client, { sessionId: u.sessionId, takeNo: 9 })).status).toBe(400)
  expect(tr.calls).toBe(0)
})

describe('checkpoint B fixes', () => {
  test.each([
    ['an empty transcript', ''],
    ['a short hallucination over silence', 'Thank you.'],
  ])('%s → invalid_input, so another take can be chosen', async (_n, text) => {
    const u = await submitted()
    const silent = { ...fakeTranscript(text), noSpeechProb: 0.95 }
    const r = await evaluate(u, fakeLlm(), fakeTranscriber([silent]))
    expect(r.body).toMatchObject({ status: 'error', errorCode: 'invalid_input' })
    await callApi(reselectHandler, u.client, { sessionId: u.sessionId, takeNo: 2 })
    expect((await evaluate(u, fakeLlm({ 'scoring.v1': [good] }))).body.status).toBe('valid')
  })

  test('a short answer that was really spoken is still insufficient', async () => {
    const u = await submitted()
    const r = await evaluate(u, fakeLlm(), fakeTranscriber([fakeTranscript('I made a small club website with events and photos and people liked it.')]))
    expect(r.body.status).toBe('insufficient')
  })

  test('our own payload refused by the database waits for the user instead of auto-resuming', async () => {
    const u = await submitted()
    const r = await evaluate(u, fakeLlm(), fakeTranscriber([fakeTranscript('word '.repeat(5000))]))
    expect(r.body).toMatchObject({ status: 'error', errorCode: 'bad_payload' })
    const again = await evaluate(u, fakeLlm(), fakeTranscriber(), { auto: true })
    expect(again.body.reason).toBe('needs_user')
  })

  test('an unparseable model output twice ends invalid, not error', async () => {
    const u = await submitted()
    const r = await evaluate(u, fakeLlm({ 'scoring.v1': [new AiError('invalid_output'), new AiError('invalid_output')] }))
    expect(r.body).toMatchObject({ status: 'invalid', errorCode: 'invalid_output' })
  })

  test('open tasks list only what may resume by itself', async () => {
    const u = await submitted()
    await evaluate(u, fakeLlm({ 'scoring.v1': [new AiError('quota')] }))
    expect(await rpc(u, 'interview_open_tasks')).toEqual([])
    await sql(`update interview_evaluations set last_error_kind = 'transient', attempts = 6 where id = $1`, [u.evaluationId])
    expect(await rpc(u, 'interview_open_tasks')).toEqual([])
    await sql(`update interview_evaluations set attempts = 2 where id = $1`, [u.evaluationId])
    expect(await rpc(u, 'interview_open_tasks')).toHaveLength(1)
  })
})

test('the end route finishes a failed evaluation; bad input → 400; running → 409', async () => {
  const u = await submitted()
  expect((await callApi(abandonHandler, u.client, { evaluationId: u.evaluationId, step: 'evaluate' })).status).toBe(409)
  expect((await callApi(abandonHandler, u.client, { evaluationId: u.evaluationId, step: 'x' })).status).toBe(400)
  await evaluate(u, fakeLlm({ 'scoring.v1': [new AiError('quota')] }))
  const r = await callApi(abandonHandler, u.client, { evaluationId: u.evaluationId, step: 'evaluate' })
  expect(r).toMatchObject({ status: 200, body: { status: 'abandoned' } })
  const llm = fakeLlm()
  expect((await evaluate(u, llm)).body).toMatchObject({ status: 'abandoned', reason: 'final' })
  expect(llm.calls).toBe(0)
})

test('an unknown action → 400', async () => {
  const u = await submitted()
  expect((await callApi(evaluationHandler, u.client, { action: 'other', evaluationId: u.evaluationId })).status).toBe(400)
})
