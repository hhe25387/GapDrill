import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { evaluateHandler } from '../../api/interview/evaluate'
import { coachHandler } from '../../api/interview/coach'
import evaluationHandler from '../../api/interview/evaluation'
import { fakeLlm } from '../../server/ai/fake'
import { fakeTranscriber } from '../../server/ai/transcriber'
import { AiError } from '../../server/ai/errors'
import { callApi, closeSql, createUser, sql, withAction } from './helpers'

const retryHandler = withAction(evaluationHandler, 'retry')

afterAll(closeSql)
vi.mock('../../server/ai/retry', async (orig) => {
  const m = await orig<typeof import('../../server/ai/retry')>()
  return { runStep: (a: any, o: any = {}) => m.runStep(a, { ...o, sleep: async () => {} }) }
})

type User = { client: SupabaseClient; userId: string }
type Sub = User & { sessionId: string; evaluationId: string }

const question = { category: 'project', text: 'Tell me about a project you are proud of.', competency: 'ownership',
  topic: 'course planner', audience: 'tech', duplicateOf: null }
const prep = { focus: 'ownership', structure: ['a'], keywords: [], patterns: [], materials: [] }

async function rpc<T = any>(u: User, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await u.client.rpc(fn, args)
  if (error) throw Object.assign(new Error(`${fn}: ${error.message}`), { code: error.code })
  return data as T
}

async function submitted(existing?: User, q = question): Promise<Sub> {
  const u = existing ?? await createUser()
  const t = await rpc(u, 'interview_create', { p_question: q, p_prep_card: prep })
  const sessionId = t.session.id as string
  const id = randomUUID()
  await u.client.storage.from('recordings').upload(`${u.userId}/${sessionId}/${id}.webm`, new Blob([new Uint8Array(512)], { type: 'audio/webm' }))
  await rpc(u, 'interview_confirm_take', { p_session_id: sessionId, p_client_take_id: id, p_device_id: 'dev-a', p_duration_s: 30, p_mime: 'audio/webm' })
  const { evaluationId } = await rpc(u, 'interview_submit', { p_session_id: sessionId, p_take_no: 1, p_device_id: 'dev-a' })
  return { ...u, sessionId, evaluationId }
}
/** Submitted and scored valid with the fake defaults. */
async function scored(): Promise<Sub> {
  const u = await submitted()
  const r = await callApi(evaluateHandler(() => fakeLlm(), () => fakeTranscriber()), u.client, { evaluationId: u.evaluationId })
  expect(r.body.status).toBe('valid')
  return u
}

// Quotes are from fakeTranscript()'s default answer.
const good = { advice: [
  { quote: 'Planning time went from about an hour', problem: '结果说得好，但没先给结论。', fix: '开头先说 "I cut planning time by 75%"。' },
  { quote: 'I owned the scheduling engine', problem: '没说具体做了什么决定。', fix: '可以补充你在引擎里做的一个取舍。' },
], vocabulary: [], memory_ids: [] as string[] }
const badQuote = { advice: [{ quote: 'I won a national award', problem: 'p', fix: 'f' }], vocabulary: [], memory_ids: [] }

const coach = (u: Sub, llm = fakeLlm()) => callApi(coachHandler(() => llm), u.client, { evaluationId: u.evaluationId })
const state = async (u: Sub) => (await sql(
  `select e.status, e.score_relevance, e.score_structure, e.score_specificity, e.score_language, e.overall::float,
          q.repeat_state, q.repeat_due_on::text due, (select json_agg(d order by d.day) from daily_log d where d.user_id = e.user_id) logs
   from interview_evaluations e join interview_sessions s on s.id = e.session_id join questions q on q.id = s.question_id
   where e.id = $1`, [u.evaluationId]))[0]

test('valid advice is saved; the scores and status do not change', async () => {
  const u = await scored()
  const before = await state(u)
  const llm = fakeLlm({ 'advice.v5': [good] })
  const r = await coach(u, llm)
  expect(r.status).toBe(200)
  expect(r.body).toMatchObject({ status: 'valid', coachingStatus: 'valid', advice: [{ quote: good.advice[0].quote, fix: good.advice[0].fix }, {}] })
  expect(r.body.advice[0].start).toBeGreaterThanOrEqual(0)
  expect(await state(u)).toEqual(before)
  expect(llm.requests[0].prompt).toContain('<transcript>')
  expect(llm.requests[0].system).toMatch(/Chinese/)
})

test('an AI error is stored on the advice only; scores, schedule and check-in unchanged', async () => {
  const u = await scored()
  const before = await state(u)
  const r = await coach(u, fakeLlm({ 'advice.v5': [new AiError('quota')] }))
  expect(r.body).toMatchObject({ status: 'valid', coachingStatus: 'error', coachErrorCode: 'quota' })
  expect(await state(u)).toEqual(before)
})

test('invalid twice → invalid; the second call carried the correction', async () => {
  const u = await scored()
  const llm = fakeLlm({ 'advice.v5': [badQuote, badQuote] })
  const r = await coach(u, llm)
  expect(r.body).toMatchObject({ status: 'valid', coachingStatus: 'invalid', advice: null })
  expect(llm.calls).toBe(2)
  expect(llm.requests[1].prompt).toMatch(/I won a national award/)
})

test('coach on an evaluation that is not valid → 409', async () => {
  const u = await submitted()
  expect((await coach(u)).status).toBe(409)
})

test('retry with step coach → pending, then coach succeeds; a second coach makes no AI call', async () => {
  const u = await scored()
  await coach(u, fakeLlm({ 'advice.v5': [new AiError('auth')] }))
  const r = await callApi(retryHandler, u.client, { evaluationId: u.evaluationId, step: 'coach' })
  expect(r.body).toMatchObject({ coachingStatus: 'pending' })
  expect((await coach(u, fakeLlm({ 'advice.v5': [good] }))).body.coachingStatus).toBe('valid')
  const idle = fakeLlm()
  expect((await coach(u, idle)).body).toMatchObject({ coachingStatus: 'valid', reason: 'final' })
  expect(idle.calls).toBe(0)
})

test('feedback language follows the profile; another user → 404', async () => {
  const u = await scored()
  await sql(`update profiles set feedback_lang = 'en' where user_id = $1`, [u.userId])
  const llm = fakeLlm({ 'advice.v5': [good] })
  await coach(u, llm)
  expect(llm.requests[0].system).toMatch(/in English/)
  const b = await createUser()
  expect((await callApi(coachHandler(() => fakeLlm()), b.client, { evaluationId: u.evaluationId })).status).toBe(404)
})

describe('vocabulary', () => {
  const x = { source: 'I owned the scheduling engine', anchor: '', suggestion: 'took charge of the scheduling engine', note: '更清楚。' }
  const bad = { source: 'I won a national award', anchor: '', suggestion: 'b', note: 'w' }

  test('a good one reaches the API and the database; the version is advice.v5', async () => {
    const u = await scored()
    const r = await coach(u, fakeLlm({ 'advice.v5': [{ ...good, vocabulary: [{ ...x, source: 'owned the scheduling engine', suggestion: 'took charge of the scheduling engine' }] }] }))
    expect(r.body.vocabulary).toMatchObject({ status: 'complete', items: [{ source: 'owned the scheduling engine', suggestion: 'took charge of the scheduling engine', note: x.note }] })
    expect(r.body.vocabulary.items[0].id).toMatch(/^[0-9a-f]{16}$/)
    expect(r.body.vocabulary.items[0]).not.toHaveProperty('sentence')
    const [row] = await sql<{ v: string; n: number }>(`select coaching_prompt_version v, jsonb_array_length(coaching->'vocabulary'->'items') n from interview_evaluations where id = $1`, [u.evaluationId])
    expect(row).toEqual({ v: 'advice.v5', n: 1 })
  })

  test('none on purpose is saved as complete and empty', async () => {
    const u = await scored()
    const r = await coach(u, fakeLlm({ 'advice.v5': [{ ...good, vocabulary: [] }] }))
    expect(r.body.vocabulary).toEqual({ status: 'complete', items: [] })
  })

  test('all bad twice: the advice is saved, marked unavailable; scores, schedule and check-in do not change', async () => {
    const u = await scored()
    const before = await state(u)
    const r = await coach(u, fakeLlm({ 'advice.v5': [{ ...good, vocabulary: [bad] }, { ...good, vocabulary: [bad] }] }))
    expect(r.body).toMatchObject({ status: 'valid', coachingStatus: 'valid', vocabulary: { status: 'unavailable', items: [] } })
    expect(r.body.advice).toHaveLength(2)
    expect(await state(u)).toEqual(before)
  })

  test('a temporary failure on the retry: one save, advice kept, and no more AI calls after it', async () => {
    const u = await scored()
    const before = await state(u)
    const llm = fakeLlm({ 'advice.v5': [{ ...good, vocabulary: [bad] }, new AiError('transient')] })
    const r = await coach(u, llm)
    expect(llm.calls).toBe(2)
    expect(r.body).toMatchObject({ coachingStatus: 'valid', vocabulary: { status: 'unavailable' }, coachAttempts: 1 })
    expect(r.body.advice).toHaveLength(2)
    expect(await state(u)).toEqual(before)
    const idle = fakeLlm()
    expect((await coach(u, idle)).body).toMatchObject({ coachingStatus: 'valid', reason: 'final' })
    expect(idle.calls).toBe(0)
  })

  test('once saved, another coach call makes no AI call and nothing is added or changed', async () => {
    const u = await scored()
    const first = await coach(u, fakeLlm({ 'advice.v5': [{ ...good, vocabulary: [{ ...x, source: 'owned the scheduling engine' }] }] }))
    const idle = fakeLlm()
    const again = await coach(u, idle)
    expect(idle.calls).toBe(0)
    expect(again.body.vocabulary).toEqual(first.body.vocabulary)
    expect(again.body.vocabulary.items).toHaveLength(1)
  })

  test('another user cannot read them', async () => {
    const u = await scored()
    await coach(u, fakeLlm({ 'advice.v5': [{ ...good, vocabulary: [{ ...x, source: 'owned the scheduling engine' }] }] }))
    const b = await createUser()
    expect((await callApi(evaluationHandler, b.client, { evaluationId: u.evaluationId })).status).toBe(404)
  })

  test('scoring a later answer never sees earlier vocabulary', async () => {
    const u = await scored()
    const marker = 'zebra crossing phrase'
    await coach(u, fakeLlm({ 'advice.v5': [{ ...good, vocabulary: [{ ...x, source: 'owned the scheduling engine', suggestion: marker }] }] }))
    await sql(`update interview_sessions set day = day - 8, credited_day = credited_day - 8, submitted_at = submitted_at - interval '8 days' where user_id = $1`, [u.userId])
    await sql(`update daily_log set day = day - 8 where user_id = $1`, [u.userId])
    const later = await submitted(u, { ...question, text: 'Tell me about a time you changed your mind.', topic: 'changed mind' })
    const llm = fakeLlm()
    const r = await callApi(evaluateHandler(() => llm, () => fakeTranscriber()), later.client, { evaluationId: later.evaluationId })
    expect(r.body.status).toBe('valid')
    expect(llm.requests.length).toBeGreaterThan(0)
    for (const q of llm.requests) expect(q.system + q.prompt).not.toContain(marker)
  })
})
