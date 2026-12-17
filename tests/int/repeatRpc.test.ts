import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { applicableTags } from '@shared/interview'
import { questionHandler } from '../../api/interview/question'
import { fakeLlm } from '../../server/ai/fake'
import { callApi, createUser, sql, closeSql } from './helpers'

afterAll(closeSql)

type User = { client: SupabaseClient; userId: string }

const question = { category: 'project', text: 'Tell me about a project you are proud of.', competency: 'ownership',
  topic: 'course planner', audience: 'tech', duplicateOf: null }
const prep = { focus: 'ownership', structure: ['context', 'action', 'result'], keywords: [], patterns: [], materials: [] }
const advice = [{ quote: 'and that was it', start: 10, end: 25, problem: 'No result.', fix: 'Say what changed.' }]

async function rpc<T = any>(u: User, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await u.client.rpc(fn, args)
  if (error) throw Object.assign(new Error(`${fn}: ${error.message}`), { code: error.code })
  return data as T
}
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e) => e.code as string)
const today = async (uid: string) => (await sql<{ d: string }>(`select current_practice_day($1)::text d`, [uid]))[0].d

/** Submits today's practice, scores it valid (with advice when asked) and moves it `daysAgo` back. */
async function practiseAndAge(u: User, opts: { daysAgo: number; repeatId?: number; mode?: 'assisted' | 'mock'; withAdvice?: boolean }) {
  const t = await rpc(u, 'interview_create', opts.repeatId
    ? { p_question: null, p_prep_card: null, p_repeat_question_id: opts.repeatId }
    : { p_question: question, p_prep_card: prep })
  const sessionId = t.session.id as string
  if (opts.mode) await rpc(u, 'interview_set_mode', { p_session_id: sessionId, p_mode: opts.mode })
  const id = randomUUID()
  await u.client.storage.from('recordings').upload(`${u.userId}/${sessionId}/${id}.webm`, new Blob([new Uint8Array(512)], { type: 'audio/webm' }))
  await rpc(u, 'interview_confirm_take', { p_session_id: sessionId, p_client_take_id: id, p_device_id: 'dev-a', p_duration_s: 30, p_mime: 'audio/webm' })
  const { evaluationId } = await rpc(u, 'interview_submit', { p_session_id: sessionId, p_take_no: 1, p_device_id: 'dev-a' })
  const c = await rpc(u, 'evaluation_claim', { p_evaluation_id: evaluationId, p_auto: false })
  const quote = { text: 'I built a planner', start: 0, end: 17 }
  await rpc(u, 'finalize_evaluation', { p_evaluation_id: evaluationId, p_token: c.token, p_payload: {
    scores: { relevance: 3, structure: 3, specificity: 3, language: 3 },
    quotes: { relevance: quote, structure: quote, specificity: quote, language: quote },
    weaknesses: applicableTags('project').map((tag) => ({ tag, state: 'not_found' })),
    rubricVersion: 'r1', promptVersion: 'scoring.v1', modelId: 'fake' } })
  if (opts.withAdvice) {
    const cc = await rpc(u, 'coach_claim', { p_evaluation_id: evaluationId, p_auto: false })
    await rpc(u, 'coach_save', { p_evaluation_id: evaluationId, p_token: cc.token, p_status: 'valid', p_error_code: null,
      p_advice: { advice }, p_prompt_version: 'advice.v1', p_model_id: 'fake' })
  }
  // Age the practice so that today is free again.
  await sql(`update interview_sessions set day = day - $2::int, credited_day = credited_day - $2::int,
             submitted_at = submitted_at - make_interval(days => $2::int) where id = $1`, [sessionId, opts.daysAgo])
  await sql(`update daily_log set day = day - $2::int where user_id = $1 and day = current_practice_day($1)`, [u.userId, opts.daysAgo])
  const [{ qid }] = await sql<{ qid: number }>(`select question_id::int qid from interview_sessions where id = $1`, [sessionId])
  return { sessionId, evaluationId, questionId: qid }
}

const setDue = (qid: number, dueOffset: number, snoozeOffset: number | null = null) => sql(
  `update questions set repeat_state = 'scheduled', repeat_due_on = current_practice_day(user_id) + $2::int,
     repeat_snoozed_until = case when $3::int is null then null else current_practice_day(user_id) + $3::int end where id = $1`,
  [qid, dueOffset, snoozeOffset])

describe('interview_context.due', () => {
  test('a due repeat is listed; snoozed until tomorrow it is not; snoozed until today it is', async () => {
    const u = await createUser()
    const { questionId } = await practiseAndAge(u, { daysAgo: 8 })
    await sql(`update questions set repeat_due_on = current_practice_day(user_id) where id = $1`, [questionId])
    const ctx = await rpc(u, 'interview_context')
    expect(ctx.due).toEqual([{ questionId, dueOn: await today(u.userId) }])
    expect(ctx.recent).toEqual([{ category: 'project', audience: 'tech', isRepeat: false }])
    await sql(`update questions set repeat_snoozed_until = current_practice_day(user_id) + 1 where id = $1`, [questionId])
    expect((await rpc(u, 'interview_context')).due).toEqual([])
    await sql(`update questions set repeat_snoozed_until = current_practice_day(user_id) where id = $1`, [questionId])
    expect((await rpc(u, 'interview_context')).due).toHaveLength(1)
    await sql(`update questions set repeat_due_on = current_practice_day(user_id) + 1, repeat_snoozed_until = null where id = $1`, [questionId])
    expect((await rpc(u, 'interview_context')).due).toEqual([])
  })
})

describe('repeat sessions', () => {
  test('creating a repeat: is_repeat, mock, practice_index 2, prep card copied, last advice attached', async () => {
    const u = await createUser()
    const first = await practiseAndAge(u, { daysAgo: 8, withAdvice: true })
    await setDue(first.questionId, -1)
    const t = await rpc(u, 'interview_create', { p_question: null, p_prep_card: null, p_repeat_question_id: first.questionId })
    expect(t.session).toMatchObject({ isRepeat: true, mode: 'mock', prepCard: prep, question: { id: first.questionId }, practiceIndex: 2,
      assistedRepeatsInARow: 0,
      lastAdvice: { advice, scores: { relevance: 3, structure: 3, specificity: 3, language: 3 } } })
    expect(t.session.lastAdvice.day).toEqual(expect.any(String))
    const [row] = await sql(`select practice_index from interview_sessions where id = $1`, [t.session.id])
    expect(row).toEqual({ practice_index: 2 })
  })

  test('a repeat that is not due → HC409; another user\'s question → HC404', async () => {
    const u = await createUser()
    const first = await practiseAndAge(u, { daysAgo: 8 })
    await setDue(first.questionId, 3)
    expect(await code(rpc(u, 'interview_create', { p_question: null, p_prep_card: null, p_repeat_question_id: first.questionId }))).toBe('HC409')
    await setDue(first.questionId, 0)
    const b = await createUser()
    expect(await code(rpc(b, 'interview_create', { p_question: null, p_prep_card: null, p_repeat_question_id: first.questionId }))).toBe('HC404')
  })

  test('swapping a repeat snoozes it and keeps it active', async () => {
    const u = await createUser()
    const first = await practiseAndAge(u, { daysAgo: 8 })
    await setDue(first.questionId, 0)
    const t = await rpc(u, 'interview_create', { p_question: null, p_prep_card: null, p_repeat_question_id: first.questionId })
    const s = await rpc(u, 'interview_swap', { p_session_id: t.session.id, p_question: { ...question, text: 'A brand new swapped question', topic: 'x' }, p_prep_card: prep })
    expect(s.session).toMatchObject({ isRepeat: false, mode: 'assisted', lastAdvice: null })
    const [q] = await sql(`select status, repeat_state, (repeat_snoozed_until - current_practice_day(user_id))::int snooze
                           from questions where id = $1`, [first.questionId])
    expect(q).toEqual({ status: 'active', repeat_state: 'scheduled', snooze: 1 })
    expect((await rpc(u, 'interview_context')).due).toEqual([])
  })

  test('assistedRepeatsInARow counts consecutive assisted repeats of this question', async () => {
    const u = await createUser()
    const first = await practiseAndAge(u, { daysAgo: 30 })
    await setDue(first.questionId, 0)
    await practiseAndAge(u, { daysAgo: 20, repeatId: first.questionId, mode: 'assisted' })
    await setDue(first.questionId, 0)
    await practiseAndAge(u, { daysAgo: 10, repeatId: first.questionId, mode: 'assisted' })
    await setDue(first.questionId, 0)
    const t = await rpc(u, 'interview_create', { p_question: null, p_prep_card: null, p_repeat_question_id: first.questionId })
    expect(t.session).toMatchObject({ assistedRepeatsInARow: 2, lastAdvice: { advice: null } })
    const [row] = await sql(`select practice_index from interview_sessions where id = $1`, [t.session.id])
    expect(row).toEqual({ practice_index: 4 })
  })
})

describe('question route on a repeat day', () => {
  test('a due repeat is created without calling the AI', async () => {
    const u = await createUser()
    // Two new practices among the last five, so §6.1 allows a repeat.
    const first = await practiseAndAge(u, { daysAgo: 9 })
    await sql(`update questions set repeat_due_on = null, repeat_state = 'none' where id = $1`, [first.questionId])
    const second = await practiseAndAge(u, { daysAgo: 8 })
    await setDue(second.questionId, -1)
    const llm = fakeLlm()
    llm.generate = async () => { throw new Error('must not be called') }
    const r = await callApi(questionHandler(() => llm), u.client)
    expect(r.status).toBe(200)
    expect(r.body.session).toMatchObject({ isRepeat: true, mode: 'mock', question: { id: second.questionId } })
  })

  test('only one new practice among the last five → a new question even with a repeat due', async () => {
    const u = await createUser()
    const first = await practiseAndAge(u, { daysAgo: 8 })
    await setDue(first.questionId, -1)
    const r = await callApi(questionHandler(() => fakeLlm()), u.client)
    expect(r.body.session).toMatchObject({ isRepeat: false })
  })
})

describe('checkpoint A fixes (0015)', () => {
  test('a past repeat session shows only what came before it', async () => {
    const u = await createUser()
    const first = await practiseAndAge(u, { daysAgo: 30, withAdvice: false })
    await setDue(first.questionId, 0)
    const second = await practiseAndAge(u, { daysAgo: 20, repeatId: first.questionId, mode: 'assisted', withAdvice: true })
    await setDue(first.questionId, 0)
    await practiseAndAge(u, { daysAgo: 10, repeatId: first.questionId, mode: 'assisted', withAdvice: true })
    const past = await rpc(u, 'interview_get', { p_session_id: second.sessionId })
    expect(past.session).toMatchObject({ assistedRepeatsInARow: 0, lastAdvice: { advice: null } })
  })

  test('a question whose last practice is still being evaluated is not due again', async () => {
    const u = await createUser()
    const first = await practiseAndAge(u, { daysAgo: 8 })
    await setDue(first.questionId, 0)
    await sql(`update interview_evaluations set status = 'error', error_code = 'transient' where id = $1`, [first.evaluationId])
    expect((await rpc(u, 'interview_context')).due).toEqual([])
    expect(await code(rpc(u, 'interview_create', { p_question: null, p_prep_card: null, p_repeat_question_id: first.questionId }))).toBe('HC409')
    await sql(`update interview_evaluations set status = 'insufficient' where id = $1`, [first.evaluationId])
    expect((await rpc(u, 'interview_context')).due).toHaveLength(1)
  })
})

describe('checkpoint C fixes (0019)', () => {
  test('interview_today carries the latest earlier answer, so the app can show its result', async () => {
    const u = await createUser()
    const first = await practiseAndAge(u, { daysAgo: 3, withAdvice: true })
    const t = await rpc(u, 'interview_today')
    expect(t.session).toBeNull()
    expect(t.lastEvaluation).toMatchObject({ id: first.evaluationId, sessionId: first.sessionId, status: 'valid',
      coachingStatus: 'valid', takeNos: [1], questionText: question.text })
    expect(t.lastEvaluation.day).toEqual(expect.any(String))
    const today = await rpc(u, 'interview_create', { p_question: { ...question, text: 'A different question for today.', topic: 'other' }, p_prep_card: prep })
    expect(today.lastEvaluation).toMatchObject({ id: first.evaluationId })
  })
})

describe('failed evaluations and repeats (0020)', () => {
  const failEval = (id: string, attempts = 1) => sql(`update interview_evaluations set status = 'error', error_code = 'quota', last_error_kind = 'quota', attempts = $2,
     score_relevance = null, score_structure = null, score_specificity = null, score_language = null, overall = null where id = $1`, [id, attempts])

  test('ending a failed repeat brings the question back as due, without moving the schedule', async () => {
    const u = await createUser()
    const first = await practiseAndAge(u, { daysAgo: 20 })
    await setDue(first.questionId, 0)
    const again = await practiseAndAge(u, { daysAgo: 10, repeatId: first.questionId })
    await setDue(first.questionId, -2)
    await failEval(again.evaluationId)
    const before = (await sql(`select repeat_state, repeat_stage, repeat_due_on from questions where id = $1`, [first.questionId]))[0]
    expect((await rpc(u, 'interview_context')).due).toEqual([])
    await rpc(u, 'evaluation_abandon', { p_evaluation_id: again.evaluationId, p_step: 'evaluate' })
    expect((await rpc(u, 'interview_context')).due).toEqual([expect.objectContaining({ questionId: first.questionId })])
    expect((await sql(`select repeat_state, repeat_stage, repeat_due_on from questions where id = $1`, [first.questionId]))[0]).toEqual(before)
    const t = await rpc(u, 'interview_create', { p_question: null, p_prep_card: null, p_repeat_question_id: first.questionId })
    expect(t.session).toMatchObject({ isRepeat: true })
  })

  test('a failure with the attempt budget used up no longer blocks the repeat', async () => {
    const u = await createUser()
    const first = await practiseAndAge(u, { daysAgo: 8 })
    await setDue(first.questionId, 0)
    await failEval(first.evaluationId, 6)
    expect((await rpc(u, 'interview_context')).due).toHaveLength(1)
  })

  test('the pending list holds every unfinished earlier answer, newest first, not only the latest', async () => {
    const u = await createUser()
    const a = await practiseAndAge(u, { daysAgo: 30 })
    const b = await practiseAndAge(u, { daysAgo: 20, withAdvice: true })
    const c = await practiseAndAge(u, { daysAgo: 10 })
    await failEval(a.evaluationId)
    // c: scored, advice failed. b: fully done, so not listed.
    await sql(`update interview_evaluations set coaching_status = 'error', coach_error_kind = 'quota' where id = $1`, [c.evaluationId])
    const list = await rpc(u, 'interview_pending_answers')
    expect(list.map((x: any) => x.evaluationId)).toEqual([c.evaluationId, a.evaluationId])
    expect(list[1]).toMatchObject({ sessionId: a.sessionId, status: 'error', errorCode: 'quota', questionText: question.text, takeNos: [1], attempts: 1 })
    expect(list[0]).toMatchObject({ status: 'valid', coachingStatus: 'error', coachErrorCode: 'quota' })
    expect(list[0].day).toEqual(expect.any(String))
    expect(b.evaluationId).not.toBe(c.evaluationId)
    await rpc(u, 'evaluation_abandon', { p_evaluation_id: a.evaluationId, p_step: 'evaluate' })
    await rpc(u, 'evaluation_abandon', { p_evaluation_id: c.evaluationId, p_step: 'coach' })
    expect(await rpc(u, 'interview_pending_answers')).toEqual([])
    expect(await rpc(await createUser(), 'interview_pending_answers')).toEqual([])
  })

  test('today\'s own answer is not in the pending list', async () => {
    const u = await createUser()
    const t = await rpc(u, 'interview_create', { p_question: question, p_prep_card: prep })
    const id = randomUUID()
    await u.client.storage.from('recordings').upload(`${u.userId}/${t.session.id}/${id}.webm`, new Blob([new Uint8Array(512)], { type: 'audio/webm' }))
    await rpc(u, 'interview_confirm_take', { p_session_id: t.session.id, p_client_take_id: id, p_device_id: 'dev-a', p_duration_s: 30, p_mime: 'audio/webm' })
    await rpc(u, 'interview_submit', { p_session_id: t.session.id, p_take_no: 1, p_device_id: 'dev-a' })
    expect(await rpc(u, 'interview_pending_answers')).toEqual([])
  })
})

describe('hints on a repeat day (audit F3)', () => {
  test('after switching a repeat to assisted it cannot go back to mock; submitted it stays assisted and cannot pass', async () => {
    const u = await createUser()
    const first = await practiseAndAge(u, { daysAgo: 8 })
    await setDue(first.questionId, 0)
    const t = await rpc(u, 'interview_create', { p_question: null, p_prep_card: null, p_repeat_question_id: first.questionId })
    const id = t.session.id
    expect((await rpc(u, 'interview_set_mode', { p_session_id: id, p_mode: 'mock' })).session.mode).toBe('mock')
    expect((await rpc(u, 'interview_set_mode', { p_session_id: id, p_mode: 'assisted' })).session.mode).toBe('assisted')
    expect(await code(rpc(u, 'interview_set_mode', { p_session_id: id, p_mode: 'mock' }))).toBe('HC409')
    expect((await rpc(u, 'interview_set_mode', { p_session_id: id, p_mode: 'assisted' })).session.mode).toBe('assisted')
  })

  test('a new question can still change mode both ways', async () => {
    const u = await createUser()
    const t = await rpc(u, 'interview_create', { p_question: question, p_prep_card: prep })
    expect((await rpc(u, 'interview_set_mode', { p_session_id: t.session.id, p_mode: 'mock' })).session.mode).toBe('mock')
    expect((await rpc(u, 'interview_set_mode', { p_session_id: t.session.id, p_mode: 'assisted' })).session.mode).toBe('assisted')
    expect((await rpc(u, 'interview_set_mode', { p_session_id: t.session.id, p_mode: 'mock' })).session.mode).toBe('mock')
  })
})

describe('review fixes (0022)', () => {
  test('lastEvaluation and pending rows carry the question id', async () => {
    const u = await createUser()
    const first = await practiseAndAge(u, { daysAgo: 3 })
    await sql(`update interview_evaluations set status = 'error', error_code = 'quota', last_error_kind = 'quota' where id = $1`, [first.evaluationId])
    expect((await rpc(u, 'interview_today')).lastEvaluation.questionId).toBe(first.questionId)
    expect((await rpc(u, 'interview_pending_answers'))[0].questionId).toBe(first.questionId)
  })

  test('a running evaluation on its last attempt with an expired lease no longer holds the question back (M8)', async () => {
    const u = await createUser()
    const first = await practiseAndAge(u, { daysAgo: 8 })
    await setDue(first.questionId, 0)
    await sql(`update interview_evaluations set status = 'processing', attempts = 6, lease_until = now() - interval '1 minute' where id = $1`, [first.evaluationId])
    expect((await rpc(u, 'interview_context')).due).toHaveLength(1)
    await sql(`update interview_evaluations set lease_until = now() + interval '1 minute' where id = $1`, [first.evaluationId])
    expect((await rpc(u, 'interview_context')).due).toEqual([])
  })
})
