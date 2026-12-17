import { randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { applicableTags } from '@shared/interview'
import { nextRepeat } from '@shared/repeatSchedule'
import { REPEAT_CASES } from '@shared/repeatScheduleCases'
import { createUser, sql, closeSql, localStatus } from './helpers'

afterAll(closeSql)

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
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e) => e.code as string)

async function confirmTake(u: User & { sessionId: string }) {
  const id = randomUUID()
  await u.client.storage.from('recordings').upload(`${u.userId}/${u.sessionId}/${id}.webm`,
    new Blob([new Uint8Array(512)], { type: 'audio/webm' }))
  return rpc(u, 'interview_confirm_take',
    { p_session_id: u.sessionId, p_client_take_id: id, p_device_id: 'dev-a', p_duration_s: 30, p_mime: 'audio/webm' })
}

/** A user with one submitted practice (take 1 of 2 selected) and its pending evaluation. */
async function submitted(u?: User): Promise<Sub> {
  u ??= await createUser()
  const today = await rpc(u, 'interview_create', { p_question: question, p_prep_card: prep })
  const s = { ...u, sessionId: today.session.id as string }
  await confirmTake(s)
  await confirmTake(s)
  const r = await rpc(s, 'interview_submit', { p_session_id: s.sessionId, p_take_no: 1, p_device_id: 'dev-a' })
  return { ...s, evaluationId: r.evaluationId }
}

const claim = (u: Sub, auto = false) => rpc(u, 'evaluation_claim', { p_evaluation_id: u.evaluationId, p_auto: auto })
const expireLease = (u: Sub) => sql(`update interview_evaluations set lease_until = now() - interval '1 second' where id = $1`, [u.evaluationId])

type Scores = [number, number, number, number]
function payload(scores: Scores = [4, 4, 3, 4], over: Record<string, unknown> = {}) {
  const [relevance, structure, specificity, language] = scores
  const q = (text: string) => ({ text, start: 0, end: text.length })
  return {
    scores: { relevance, structure, specificity, language },
    quotes: { relevance: q('I built a planner'), structure: q('first I set up'), specificity: q('cut planning time'), language: q('the scheduling engine') },
    weaknesses: applicableTags('project').map((tag) => tag === 'missing_result'
      ? { tag, state: 'present', evidence: 'and that was it', offsets: [10, 25] }
      : { tag, state: 'not_found' }),
    rubricVersion: 'r1', promptVersion: 'scoring.v1', modelId: 'fake',
    ...over,
  }
}
const finalize = (u: Sub, token: string, p: unknown = payload()) =>
  rpc(u, 'finalize_evaluation', { p_evaluation_id: u.evaluationId, p_token: token, p_payload: p })
const fail = (u: Sub, token: string, status: string, errorCode: string) => rpc(u, 'evaluation_fail',
  { p_evaluation_id: u.evaluationId, p_token: token, p_status: status, p_error_code: errorCode, p_user_message: 'x', p_raw_output: null })
const saveTranscript = (u: Sub, token: string, text = 'hello there') => rpc(u, 'evaluation_save_transcript',
  { p_evaluation_id: u.evaluationId, p_token: token, p_transcript: text, p_words: [], p_asr_quality: {}, p_transcriber_id: 'fake' })
const evalRow = async (u: Sub) => (await sql(`select * from interview_evaluations where id = $1`, [u.evaluationId]))[0] as any
const questionRow = async (u: Sub) => (await sql(
  `select q.repeat_state, q.repeat_stage, q.repeat_due_on::text due from questions q join interview_sessions s on s.question_id = q.id where s.id = $1`,
  [u.sessionId]))[0]

describe('evaluation_claim', () => {
  test('two concurrent claims: exactly one wins', async () => {
    const u = await submitted()
    const r = await Promise.all([claim(u), claim(u)])
    expect(r.filter((x) => x.claimed)).toHaveLength(1)
    expect(r.find((x) => !x.claimed)).toMatchObject({ claimed: false, status: 'processing', reason: 'held' })
  })

  test('the job carries the selected take, the question and the applicable tags', async () => {
    const u = await submitted()
    const r = await claim(u)
    expect(r.job).toMatchObject({
      evaluationId: u.evaluationId, sessionId: u.sessionId, mode: 'assisted', timeLimitS: 180,
      take: { takeNo: 1, mime: 'audio/webm', durationS: 30, transcript: null },
      question: { text: question.text, category: 'project', audience: 'tech' },
    })
    expect([...r.job.applicableTags].sort()).toEqual([...applicableTags('project')].sort())
  })

  test('an expired lease is claimable again with a new token', async () => {
    const u = await submitted()
    const a = await claim(u)
    await expireLease(u)
    const b = await claim(u, true)
    expect(b.claimed).toBe(true)
    expect(b.token).not.toBe(a.token)
    expect((await evalRow(u)).attempts).toBe(2)
  })

  test('a final evaluation is not claimed', async () => {
    const u = await submitted()
    await finalize(u, (await claim(u)).token)
    expect(await claim(u)).toMatchObject({ claimed: false, status: 'valid', reason: 'final' })
  })
})

describe('claim tokens', () => {
  test('a stale worker cannot write after a newer claim', async () => {
    const u = await submitted()
    const stale = await claim(u)
    await expireLease(u)
    const fresh = await claim(u)
    expect(await code(finalize(u, stale.token))).toBe('HC409')
    expect(await code(fail(u, stale.token, 'error', 'transient'))).toBe('HC409')
    expect(await code(saveTranscript(u, stale.token, 'stale text'))).toBe('HC409')
    expect((await sql(`select transcript from interview_takes where session_id = $1 and take_no = 1`, [u.sessionId]))[0])
      .toEqual({ transcript: null })
    const done = await finalize(u, fresh.token)
    expect(done).toMatchObject({ status: 'valid', overall: 3.8 })
  })

  test('the current token saves the transcript onto the claimed take', async () => {
    const u = await submitted()
    const c = await claim(u)
    await saveTranscript(u, c.token, 'cached words')
    await expireLease(u)
    const again = await claim(u)
    expect(again.job.take.transcript).toBe('cached words')
  })

  test('after reselecting a take, the old token is refused', async () => {
    const u = await submitted()
    const c = await claim(u)
    await fail(u, c.token, 'error', 'invalid_input')
    await rpc(u, 'interview_reselect_take', { p_session_id: u.sessionId, p_take_no: 2 })
    expect(await code(finalize(u, c.token))).toBe('HC409')
  })
})

describe('attempt budget', () => {
  test('six attempts at most; then claim says budget and retry is refused', async () => {
    const u = await submitted()
    for (let i = 0; i < 6; i++) {
      const c = await claim(u)
      expect(c.claimed, `attempt ${i + 1}`).toBe(true)
      await fail(u, c.token, 'error', 'transient')
    }
    expect(await claim(u)).toMatchObject({ claimed: false, reason: 'budget' })
    expect(await code(rpc(u, 'evaluation_retry', { p_evaluation_id: u.evaluationId }))).toBe('HC409')
  })

  test('automatic resume only after a temporary cause', async () => {
    const u = await submitted()
    await fail(u, (await claim(u)).token, 'error', 'quota')
    expect(await claim(u, true)).toMatchObject({ claimed: false, status: 'error', reason: 'needs_user' })
    const manual = await claim(u, false)
    expect(manual.claimed).toBe(true)
    await fail(u, manual.token, 'error', 'transient')
    expect((await claim(u, true)).claimed).toBe(true)
  })
})

describe('finalize_evaluation', () => {
  test('writes scores, overall, weaknesses (non-applicable as not_applicable) and the schedule once', async () => {
    const u = await submitted()
    const c = await claim(u)
    const r = await finalize(u, c.token)
    expect(r).toMatchObject({
      status: 'valid', overall: 3.8, scores: { relevance: 4, structure: 4, specificity: 3, language: 4 },
      weaknesses: [{ tag: 'missing_result', nameZh: '缺少结果或收获', evidence: 'and that was it' }],
    })
    const rows = await sql(`select tag, state from evaluation_weaknesses where evaluation_id = $1`, [u.evaluationId])
    expect(rows).toHaveLength(11)
    const [{ d }] = await sql<{ d: string }>(`select (credited_day + 7)::text d from interview_sessions where id = $1`, [u.sessionId])
    expect(await questionRow(u)).toEqual({ repeat_state: 'scheduled', repeat_stage: 0, due: d })
    expect(await code(finalize(u, c.token))).toBe('HC409')
    expect(await questionRow(u)).toEqual({ repeat_state: 'scheduled', repeat_stage: 0, due: d })
  })

  test('behavioral questions store their non-applicable tags as not_applicable', async () => {
    const u = await submitted()
    await sql(`update questions set category = 'behavioral', audience = null
               where id = (select question_id from interview_sessions where id = $1)`, [u.sessionId])
    const c = await claim(u)
    await finalize(u, c.token, payload([3, 3, 3, 3], {
      weaknesses: applicableTags('behavioral').map((tag) => ({ tag, state: 'not_found' })),
    }))
    const na = await sql(`select tag from evaluation_weaknesses where evaluation_id = $1 and state = 'not_applicable' order by tag`, [u.evaluationId])
    expect(na.map((r: any) => r.tag)).toEqual(['jargon_mismatch', 'missing_tradeoff', 'shallow_explanation'])
  })

  test.each([
    ['a score of 6', payload([6, 4, 4, 4])],
    ['a non-integer score', payload([3.5, 4, 4, 4])],
    ['a missing applicable tag', payload(undefined, { weaknesses: applicableTags('project').slice(1).map((tag) => ({ tag, state: 'not_found' })) })],
    ['a duplicated tag', payload(undefined, { weaknesses: [...applicableTags('project'), 'off_topic'].map((tag) => ({ tag, state: 'not_found' })) })],
    ['present without evidence', payload(undefined, { weaknesses: applicableTags('project').map((tag) => ({ tag, state: tag === 'off_topic' ? 'present' : 'not_found' })) })],
    ['an unknown state', payload(undefined, { weaknesses: applicableTags('project').map((tag) => ({ tag, state: 'maybe' })) })],
  ])('%s → HC400 and nothing written', async (_name, p) => {
    const u = await submitted()
    const c = await claim(u)
    expect(await code(finalize(u, c.token, p))).toBe('HC400')
    expect(await evalRow(u)).toMatchObject({ status: 'processing', score_relevance: null })
    expect(await sql(`select 1 from evaluation_weaknesses where evaluation_id = $1`, [u.evaluationId])).toEqual([])
    expect(await questionRow(u)).toMatchObject({ repeat_state: 'none' })
  })
})

describe('repeat schedule: SQL matches nextRepeat', () => {
  test.each(REPEAT_CASES)('$name', async ({ prev, ev }) => {
    const [r] = await sql(
      `select r.state, r.stage, r.due_on::text "dueOn" from interview_next_repeat($1, $2, $3, $4, $5::int[], $6::date) r`,
      [prev.state, prev.stage, ev.isRepeat, ev.mode, ev.scores, ev.completedOn])
    const { why: _why, ...expected } = nextRepeat(prev, ev)
    expect(r).toEqual(expected)
  })

  test('finalize applies the rule to a repeat session (mock pass at stage 0 → stage 1, +21)', async () => {
    const u = await submitted()
    await sql(`update interview_sessions set is_repeat = true, mode = 'mock' where id = $1`, [u.sessionId])
    await sql(`update questions set repeat_state = 'scheduled', repeat_stage = 0, repeat_due_on = current_date
               where id = (select question_id from interview_sessions where id = $1)`, [u.sessionId])
    await finalize(u, (await claim(u)).token, payload([4, 4, 4, 4]))
    const [{ d }] = await sql<{ d: string }>(`select (credited_day + 21)::text d from interview_sessions where id = $1`, [u.sessionId])
    expect(await questionRow(u)).toEqual({ repeat_state: 'scheduled', repeat_stage: 1, due: d })
  })
})

describe('fail and retry', () => {
  test('insufficient stores no scores and leaves the schedule untouched; it cannot be retried', async () => {
    const u = await submitted()
    await fail(u, (await claim(u)).token, 'insufficient', 'insufficient')
    expect(await evalRow(u)).toMatchObject({ status: 'insufficient', score_relevance: null, overall: null, lease_until: null })
    expect(await questionRow(u)).toMatchObject({ repeat_state: 'none' })
    expect(await code(rpc(u, 'evaluation_retry', { p_evaluation_id: u.evaluationId }))).toBe('HC410')
  })

  test('retry from error → pending and counts a manual retry; a double click counts once', async () => {
    const u = await submitted()
    await fail(u, (await claim(u)).token, 'error', 'auth')
    await rpc(u, 'evaluation_retry', { p_evaluation_id: u.evaluationId })
    await rpc(u, 'evaluation_retry', { p_evaluation_id: u.evaluationId })
    expect(await evalRow(u)).toMatchObject({ status: 'pending', manual_retries: 1, attempts: 1 })
  })

  test('retry of a valid evaluation → HC410', async () => {
    const u = await submitted()
    await finalize(u, (await claim(u)).token)
    expect(await code(rpc(u, 'evaluation_retry', { p_evaluation_id: u.evaluationId }))).toBe('HC410')
  })

  test('fail rejects an unknown status', async () => {
    const u = await submitted()
    expect(await code(fail(u, (await claim(u)).token, 'valid', 'x'))).toBe('HC400')
  })
})

test('evaluation_get turns an expired processing row into error/lease_expired', async () => {
  const u = await submitted()
  await claim(u)
  expect(await rpc(u, 'evaluation_get', { p_evaluation_id: u.evaluationId })).toMatchObject({ status: 'processing' })
  await expireLease(u)
  expect(await rpc(u, 'evaluation_get', { p_evaluation_id: u.evaluationId }))
    .toMatchObject({ id: u.evaluationId, sessionId: u.sessionId, status: 'error', errorCode: 'lease_expired', attempts: 1 })
  expect((await evalRow(u)).last_error_kind).toBe('lease_expired')
})

describe('interview_reselect_take', () => {
  test('only after invalid_input; keeps the check-in and credited day; evaluation pending on the new take', async () => {
    const u = await submitted()
    expect(await code(rpc(u, 'interview_reselect_take', { p_session_id: u.sessionId, p_take_no: 2 }))).toBe('HC409')
    const c = await claim(u)
    await fail(u, c.token, 'error', 'transient')
    expect(await code(rpc(u, 'interview_reselect_take', { p_session_id: u.sessionId, p_take_no: 2 }))).toBe('HC409')
    await fail(u, (await claim(u)).token, 'error', 'invalid_input')
    const before = await sql(`select day, interview_done from daily_log where user_id = $1 order by day`, [u.userId])
    const [{ cd }] = await sql<{ cd: string }>(`select credited_day::text cd from interview_sessions where id = $1`, [u.sessionId])
    expect(await code(rpc(u, 'interview_reselect_take', { p_session_id: u.sessionId, p_take_no: 1 }))).toBe('HC409')
    expect(await code(rpc(u, 'interview_reselect_take', { p_session_id: u.sessionId, p_take_no: 3 }))).toBe('HC404')
    await rpc(u, 'interview_reselect_take', { p_session_id: u.sessionId, p_take_no: 2 })
    expect(await sql(`select day, interview_done from daily_log where user_id = $1 order by day`, [u.userId])).toEqual(before)
    expect((await sql(`select selected_take_no, credited_day::text cd from interview_sessions where id = $1`, [u.sessionId]))[0])
      .toEqual({ selected_take_no: 2, cd })
    expect(await evalRow(u)).toMatchObject({ status: 'pending', attempts: 2 })
    expect((await claim(u)).job.take.takeNo).toBe(2)
  })
})

describe('advice step', () => {
  const advice = { advice: [{ quote: 'and that was it', start: 10, end: 25, problem: 'No result.', fix: 'Say what changed.' }] }
  const coachSave = (u: Sub, token: string, status: string, a: unknown = advice, err: string | null = null) => rpc(u, 'coach_save',
    { p_evaluation_id: u.evaluationId, p_token: token, p_status: status, p_error_code: err, p_advice: a, p_prompt_version: 'advice.v1', p_model_id: 'fake' })
  const coachClaim = (u: Sub, auto = false) => rpc(u, 'coach_claim', { p_evaluation_id: u.evaluationId, p_auto: auto })

  async function valid() {
    const u = await submitted()
    await saveTranscript(u, (await claim(u)).token, 'the transcript')
    await expireLease(u)
    await finalize(u, (await claim(u)).token)
    return u
  }

  test('coach_claim needs a valid evaluation', async () => {
    const u = await submitted()
    expect(await code(coachClaim(u))).toBe('HC409')
  })

  test('the job has the transcript and the stored scores; save writes only the advice', async () => {
    const u = await valid()
    const c = await coachClaim(u)
    expect(c.job).toMatchObject({ transcript: 'the transcript', question: { text: question.text },
      scores: { relevance: 4, structure: 4, specificity: 3, language: 4 },
      weaknesses: [{ tag: 'missing_result', evidence: 'and that was it' }] })
    await coachSave(u, c.token, 'valid')
    const r = await rpc(u, 'evaluation_get', { p_evaluation_id: u.evaluationId })
    expect(r).toMatchObject({ status: 'valid', coachingStatus: 'valid', advice: advice.advice, overall: 3.8 })
    expect(await coachClaim(u)).toMatchObject({ claimed: false, reason: 'final' })
  })

  describe('vocabulary', () => {
    const x = { id: 'a1b2c3d4e5f60718', source: 'that was it', start: 10, end: 21, suggestion: 'wrapped up', note: '更自然。' }
    const vocab = (status: string, items: unknown[]) => ({ status, items })
    const get = (u: Sub) => rpc(u, 'evaluation_get', { p_evaluation_id: u.evaluationId })
    const stored = async (u: Sub) => (await sql<{ coaching: Record<string, unknown> | null }>(`select coaching from interview_evaluations where id = $1`, [u.evaluationId]))[0].coaching

    test.each<[string, unknown[]]>([['complete', [x]], ['complete', []], ['partial', [x]], ['unavailable', []]])('%s with %j: saved and returned unchanged, beside the advice', async (status, items) => {
      const u = await valid()
      await coachSave(u, (await coachClaim(u)).token, 'valid', { ...advice, vocabulary: vocab(status, items) })
      expect(await get(u)).toMatchObject({ advice: advice.advice, vocabulary: { status, items } })
    })

    test('not given (the older code): no key is stored and the view says null', async () => {
      const u = await valid()
      await coachSave(u, (await coachClaim(u)).token, 'valid')
      expect((await get(u)).vocabulary).toBeNull()
      expect(Object.keys((await stored(u))!)).toEqual(['advice'])
    })

    test('whole-sentence expressions are neither saved nor returned', async () => {
      const u = await valid()
      await coachSave(u, (await coachClaim(u)).token, 'valid', { ...advice, expressions: [{ id: 'a', sentence: 'x' }] })
      expect(Object.keys((await stored(u))!)).toEqual(['advice'])
      expect(await get(u)).not.toHaveProperty('expressions')
    })

    test('an older row with stored sentences still opens, keeps them, and does not show them', async () => {
      const u = await valid()
      await coachSave(u, (await coachClaim(u)).token, 'valid')
      const old = [{ id: 'old', quote: 'that was it', start: 10, end: 21, better: 'wrapped up', sentence: 'I wrapped up.', why: 'w' }]
      await sql(`update interview_evaluations set coaching = coaching || jsonb_build_object('expressions', $2::jsonb) where id = $1`, [u.evaluationId, JSON.stringify(old)])
      const view = await get(u)
      expect(view).toMatchObject({ advice: advice.advice, vocabulary: null })
      expect(view).not.toHaveProperty('expressions')
      expect((await stored(u))!.expressions).toEqual(old)
    })

    test.each<[string, unknown]>([
      ['not an object', [x]],
      ['no status', { items: [] }],
      ['an unknown status', vocab('fine', [])],
      ['items not an array', { status: 'complete', items: 'x' }],
      ['4 items', vocab('complete', [x, x, x, x])],
      ['partial with none', vocab('partial', [])],
      ['unavailable with items', vocab('unavailable', [x])],
      ['suggestion missing', vocab('complete', [{ ...x, suggestion: undefined }])],
      ['suggestion not a string', vocab('complete', [{ ...x, suggestion: 1 }])],
      ['id missing', vocab('complete', [{ ...x, id: undefined }])],
      ['start not a number', vocab('complete', [{ ...x, start: '10' }])],
    ])('rejected, and nothing saved: %s', async (_name, bad) => {
      const u = await valid()
      const c = await coachClaim(u)
      expect(await code(coachSave(u, c.token, 'valid', { ...advice, vocabulary: bad }))).toBe('HC400')
      expect((await get(u)).coachingStatus).toBe('processing')
    })

    test('an old token cannot change what was saved', async () => {
      const u = await valid()
      const c = await coachClaim(u)
      await coachSave(u, c.token, 'valid', { ...advice, vocabulary: vocab('complete', [x]) })
      expect(await code(coachSave(u, c.token, 'valid', { ...advice, vocabulary: vocab('complete', []) }))).toBe('HC409')
      expect((await get(u)).vocabulary.items).toEqual([x])
    })

    test('another user cannot read them', async () => {
      const u = await valid()
      await coachSave(u, (await coachClaim(u)).token, 'valid', { ...advice, vocabulary: vocab('complete', [x]) })
      const other = await createUser()
      await expect(rpc(other, 'evaluation_get', { p_evaluation_id: u.evaluationId })).rejects.toBeTruthy()
    })
  })

  test('an advice error leaves the scores, schedule and check-in untouched', async () => {
    const u = await valid()
    const before = { q: await questionRow(u), log: await sql(`select * from daily_log where user_id = $1`, [u.userId]) }
    await coachSave(u, (await coachClaim(u)).token, 'error', null, 'quota')
    expect(await evalRow(u)).toMatchObject({ status: 'valid', coaching_status: 'error', score_specificity: 3 })
    expect({ q: await questionRow(u), log: await sql(`select * from daily_log where user_id = $1`, [u.userId]) }).toEqual(before)
    expect(await coachClaim(u, true)).toMatchObject({ claimed: false, reason: 'needs_user' })
    await rpc(u, 'coach_retry', { p_evaluation_id: u.evaluationId })
    expect((await coachClaim(u, true)).claimed).toBe(true)
  })

  test('stale advice token is refused; more than two suggestions are refused', async () => {
    const u = await valid()
    const stale = await coachClaim(u)
    await sql(`update interview_evaluations set coach_lease_until = now() - interval '1 second' where id = $1`, [u.evaluationId])
    const fresh = await coachClaim(u)
    expect(await code(coachSave(u, stale.token, 'valid'))).toBe('HC409')
    const three = { advice: [advice.advice[0], advice.advice[0], advice.advice[0]] }
    expect(await code(coachSave(u, fresh.token, 'valid', three))).toBe('HC400')
    await coachSave(u, fresh.token, 'valid')
  })

  test('advice budget: six attempts, then budget and coach_retry refused', async () => {
    const u = await valid()
    for (let i = 0; i < 6; i++) await coachSave(u, (await coachClaim(u)).token, 'error', null, 'transient')
    expect(await coachClaim(u)).toMatchObject({ claimed: false, reason: 'budget' })
    expect(await code(rpc(u, 'coach_retry', { p_evaluation_id: u.evaluationId }))).toBe('HC409')
  })
})

test('interview_open_tasks lists what still needs a step; interview_today carries the evaluation id', async () => {
  const u = await submitted()
  expect(await rpc(u, 'interview_open_tasks')).toEqual([expect.objectContaining({ evaluationId: u.evaluationId, status: 'pending' })])
  expect((await rpc(u, 'interview_today')).session.evaluationId).toBe(u.evaluationId)
  await finalize(u, (await claim(u)).token)
  expect(await rpc(u, 'interview_open_tasks')).toEqual([expect.objectContaining({ status: 'valid', coachingStatus: 'pending' })])
  const c = await rpc(u, 'coach_claim', { p_evaluation_id: u.evaluationId, p_auto: false })
  await rpc(u, 'coach_save', { p_evaluation_id: u.evaluationId, p_token: c.token, p_status: 'invalid', p_error_code: 'invalid_output',
    p_advice: null, p_prompt_version: 'advice.v1', p_model_id: 'fake' })
  expect(await rpc(u, 'interview_open_tasks')).toEqual([])
})

test('another user gets HC404 on every evaluation RPC', async () => {
  const a = await submitted()
  const b = await createUser()
  const id = a.evaluationId
  const t = randomUUID()
  for (const [fn, args] of [
    ['evaluation_claim', { p_evaluation_id: id, p_auto: false }],
    ['evaluation_get', { p_evaluation_id: id }],
    ['evaluation_retry', { p_evaluation_id: id }],
    ['evaluation_save_transcript', { p_evaluation_id: id, p_token: t, p_transcript: 'x', p_words: [], p_asr_quality: {}, p_transcriber_id: 'x' }],
    ['evaluation_fail', { p_evaluation_id: id, p_token: t, p_status: 'error', p_error_code: 'x', p_user_message: 'x', p_raw_output: null }],
    ['finalize_evaluation', { p_evaluation_id: id, p_token: t, p_payload: payload() }],
    ['coach_claim', { p_evaluation_id: id, p_auto: false }],
    ['coach_save', { p_evaluation_id: id, p_token: t, p_status: 'error', p_error_code: 'x', p_advice: null, p_prompt_version: 'x', p_model_id: 'x' }],
    ['coach_retry', { p_evaluation_id: id }],
    ['interview_reselect_take', { p_session_id: a.sessionId, p_take_no: 2 }],
  ] as const) {
    expect(await code(rpc(b, fn, args)), fn).toBe('HC404')
  }
})

test('anon cannot execute any new function; helpers are not callable by users', async () => {
  const s = localStatus()
  const anon = createClient(s.API_URL, s.ANON_KEY, { auth: { persistSession: false } })
  const fns = ['evaluation_claim', 'evaluation_get', 'evaluation_retry', 'evaluation_save_transcript', 'evaluation_fail',
    'finalize_evaluation', 'coach_claim', 'coach_save', 'coach_retry', 'interview_reselect_take', 'interview_open_tasks']
  for (const fn of fns) expect((await anon.rpc(fn, {})).error, fn).not.toBeNull()
  const [r] = await sql(`select bool_or(has_function_privilege('anon', p.oid, 'execute')) anon_any,
                                bool_or(has_function_privilege('authenticated', p.oid, 'execute')
                                        and p.proname in ('interview_next_repeat', 'evaluation_lock_claimed', 'evaluation_json')) helper_any
                         from pg_proc p where p.pronamespace = 'public'::regnamespace
                           and (p.proname = any($1) or p.proname in ('interview_next_repeat', 'evaluation_lock_claimed', 'evaluation_json'))`, [fns])
  expect(r).toEqual({ anon_any: false, helper_any: false })
})

describe('checkpoint A fixes (0015)', () => {
  test('reselect is refused once the attempt budget is used up', async () => {
    const u = await submitted()
    for (let i = 0; i < 6; i++) await fail(u, (await claim(u)).token, 'error', 'invalid_input')
    expect(await code(rpc(u, 'interview_reselect_take', { p_session_id: u.sessionId, p_take_no: 2 }))).toBe('HC409')
    expect(await evalRow(u)).toMatchObject({ status: 'error' })
  })

  test('an expired lease is ended under the locks: claim at the budget reports error, retry works', async () => {
    const u = await submitted()
    for (let i = 0; i < 5; i++) await fail(u, (await claim(u)).token, 'error', 'transient')
    await claim(u)
    await expireLease(u)
    expect(await claim(u)).toMatchObject({ claimed: false, status: 'error', reason: 'budget' })
    const v = await submitted()
    await claim(v)
    await expireLease(v)
    expect(await rpc(v, 'evaluation_retry', { p_evaluation_id: v.evaluationId })).toMatchObject({ status: 'pending', manualRetries: 1 })
  })

  test('malformed weakness offsets → HC400, not a cast error', async () => {
    const u = await submitted()
    const c = await claim(u)
    const bad = payload(undefined, { weaknesses: applicableTags('project').map((tag) => tag === 'missing_result'
      ? { tag, state: 'present', evidence: 'and that was it', offsets: ['abc', 1.5] } : { tag, state: 'not_found' }) })
    expect(await code(finalize(u, c.token, bad))).toBe('HC400')
  })

  test('anon cannot execute the Plan 2b rule mirrors', async () => {
    const [r] = await sql(`select bool_or(has_function_privilege('anon', p.oid, 'execute')) anon_any,
                                  bool_and(has_function_privilege('authenticated', p.oid, 'execute')) auth_all
                           from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
                           ('rules_lease_minutes', 'rules_eval_manual_retry_max', 'rules_min_words_for_scoring', 'rules_repeat_intervals',
                            'rules_low_score_retry_days', 'rules_pass_overall_min', 'rules_pass_dimension_min', 'rules_low_overall_max',
                            'rules_advice_min', 'rules_advice_max', 'rules_vocabulary_max', 'rules_repeat_snooze_days', 'rules_dedupe_window_days')`)
    expect(r).toEqual({ anon_any: false, auth_all: true })
  })
})

describe('ending a failed evaluation (0020)', () => {
  const abandon = (u: Sub, step = 'evaluate') => rpc(u, 'evaluation_abandon', { p_evaluation_id: u.evaluationId, p_step: step })

  test('from error: final, no scores, check-in kept; a repeat click is a no-op; nothing can restart it', async () => {
    const u = await submitted()
    await fail(u, (await claim(u)).token, 'error', 'quota')
    const logs = await sql(`select day, interview_done from daily_log where user_id = $1`, [u.userId])
    expect(await abandon(u)).toMatchObject({ status: 'abandoned', scores: null, overall: null })
    expect(await abandon(u)).toMatchObject({ status: 'abandoned' })
    expect(await claim(u)).toMatchObject({ claimed: false, status: 'abandoned', reason: 'final' })
    expect(await code(rpc(u, 'evaluation_retry', { p_evaluation_id: u.evaluationId }))).toBe('HC410')
    expect(await code(rpc(u, 'interview_reselect_take', { p_session_id: u.sessionId, p_take_no: 2 }))).toBe('HC409')
    expect(await sql(`select day, interview_done from daily_log where user_id = $1`, [u.userId])).toEqual(logs)
    expect(await rpc(u, 'interview_open_tasks')).toEqual([])
  })

  test('allowed from invalid and with the budget used up; refused while pending, running or valid', async () => {
    const a = await submitted()
    await fail(a, (await claim(a)).token, 'invalid', 'invalid_output')
    expect((await abandon(a)).status).toBe('abandoned')
    const b = await submitted()
    for (let i = 0; i < 6; i++) await fail(b, (await claim(b)).token, 'error', 'transient')
    expect((await abandon(b)).status).toBe('abandoned')
    const c = await submitted()
    expect(await code(abandon(c))).toBe('HC409')
    const t = await claim(c)
    expect(await code(abandon(c))).toBe('HC409')
    await finalize(c, t.token)
    expect(await code(abandon(c))).toBe('HC409')
  })

  test('a running worker whose lease expired can be ended, and its late write is refused', async () => {
    const u = await submitted()
    const c = await claim(u)
    await expireLease(u)
    expect((await abandon(u)).status).toBe('abandoned')
    expect(await code(finalize(u, c.token))).toBe('HC409')
  })

  test('the advice step ends on its own: scores stay, advice cannot restart', async () => {
    const u = await submitted()
    await finalize(u, (await claim(u)).token)
    expect(await code(abandon(u, 'coach'))).toBe('HC409')
    const c = await rpc(u, 'coach_claim', { p_evaluation_id: u.evaluationId, p_auto: false })
    await rpc(u, 'coach_save', { p_evaluation_id: u.evaluationId, p_token: c.token, p_status: 'error', p_error_code: 'quota', p_advice: null, p_prompt_version: 'advice.v1', p_model_id: 'fake' })
    expect(await abandon(u, 'coach')).toMatchObject({ status: 'valid', coachingStatus: 'abandoned', overall: 3.8 })
    expect(await rpc(u, 'coach_claim', { p_evaluation_id: u.evaluationId, p_auto: false })).toMatchObject({ claimed: false, reason: 'final' })
    expect(await code(rpc(u, 'coach_retry', { p_evaluation_id: u.evaluationId }))).toBe('HC410')
  })

  test('bad step → HC400; another user → HC404; anon cannot call it', async () => {
    const u = await submitted()
    expect(await code(abandon(u, 'other'))).toBe('HC400')
    expect(await code(rpc(await createUser(), 'evaluation_abandon', { p_evaluation_id: u.evaluationId, p_step: 'evaluate' }))).toBe('HC404')
    const [r] = await sql(`select bool_or(has_function_privilege('anon', p.oid, 'execute')) a from pg_proc p
      where p.proname in ('evaluation_abandon', 'interview_pending_answers') and p.pronamespace = 'public'::regnamespace`)
    expect(r).toEqual({ a: false })
  })
})
