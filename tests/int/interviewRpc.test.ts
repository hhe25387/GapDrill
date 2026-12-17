import { randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { createUser, sql, closeSql, localStatus } from './helpers'

afterAll(closeSql)

type User = { client: SupabaseClient; userId: string }

const question = (text = 'Tell me about a project you are proud of.') =>
  ({ category: 'project', text, competency: 'ownership', topic: 'course planner', audience: 'tech', duplicateOf: null })
const prep = { focus: 'ownership', structure: ['context', 'action', 'result'], keywords: [], patterns: [], materials: [] }

async function rpc<T = any>(u: User, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await u.client.rpc(fn, args)
  if (error) throw Object.assign(new Error(`${fn}: ${error.message}`), { code: error.code })
  return data as T
}
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e) => e.code as string)

async function withSession() {
  const u = await createUser()
  const today = await rpc(u, 'interview_create', { p_question: question(), p_prep_card: prep })
  return { ...u, sessionId: today.session.id as string }
}

/** Uploads a recording object the way the client does, then returns confirm args. */
async function uploaded(u: User & { sessionId: string }, opts: { ext?: string; mime?: string; bytes?: number } = {}) {
  const id = randomUUID()
  const ext = opts.ext ?? 'webm'
  const mime = opts.mime ?? 'audio/webm'
  await u.client.storage.from('recordings').upload(`${u.userId}/${u.sessionId}/${id}.${ext}`,
    new Blob([new Uint8Array(opts.bytes ?? 512)], { type: mime.startsWith('audio') ? mime : 'audio/webm' }))
  return { p_session_id: u.sessionId, p_client_take_id: id, p_device_id: 'dev-a', p_duration_s: 12, p_mime: mime }
}

describe('interview_create', () => {
  test('is idempotent per day: one session, one question', async () => {
    const u = await createUser()
    const a = await rpc(u, 'interview_create', { p_question: question(), p_prep_card: prep })
    const b = await rpc(u, 'interview_create', { p_question: question('Another question entirely here'), p_prep_card: prep })
    expect(b.session.id).toBe(a.session.id)
    expect(b.session.question.text).toBe(a.session.question.text)
    const [n] = await sql(`select count(*)::int n from questions where user_id = $1`, [u.userId])
    expect(n).toEqual({ n: 1 })
    expect(a.session).toMatchObject({ mode: 'assisted', status: 'draft', swapUsed: false, takes: [], prepCard: prep })
  })

  test('concurrent creates make one session and one question', async () => {
    const u = await createUser()
    const [a, b] = await Promise.all([1, 2].map(() => rpc(u, 'interview_create', { p_question: question(), p_prep_card: prep })))
    expect(a.session.id).toBe(b.session.id)
    const [n] = await sql(`select (select count(*)::int from questions where user_id = $1) q,
                                  (select count(*)::int from interview_sessions where user_id = $1) s`, [u.userId])
    expect(n).toEqual({ q: 1, s: 1 })
  })
})

describe('interview_swap', () => {
  test('works once, discards the old question and hides it from recent texts', async () => {
    const u = await withSession()
    const s = await rpc(u, 'interview_swap', { p_session_id: u.sessionId, p_question: question('A brand new swapped question'), p_prep_card: prep })
    expect(s.session).toMatchObject({ id: u.sessionId, swapUsed: true, question: { text: 'A brand new swapped question' } })
    expect(await code(rpc(u, 'interview_swap', { p_session_id: u.sessionId, p_question: question('third'), p_prep_card: prep }))).toBe('HC409')
    const ctx = await rpc(u, 'interview_context')
    expect(ctx.recentTexts).toEqual(['A brand new swapped question'])
    const rows = await sql(`select status from questions where user_id = $1 order by id`, [u.userId])
    expect(rows).toEqual([{ status: 'discarded' }, { status: 'active' }])
  })

  test('is refused once a take is confirmed', async () => {
    const u = await withSession()
    await rpc(u, 'interview_confirm_take', await uploaded(u))
    expect(await code(rpc(u, 'interview_swap', { p_session_id: u.sessionId, p_question: question('x y z w'), p_prep_card: prep }))).toBe('HC409')
  })
})

describe('interview_confirm_take', () => {
  test('rejects a missing object, a short take and an unknown mime', async () => {
    const u = await withSession()
    const missing = { ...(await uploaded(u)), p_client_take_id: randomUUID() }
    expect(await code(rpc(u, 'interview_confirm_take', missing))).toBe('HC400')
    expect(await code(rpc(u, 'interview_confirm_take', { ...(await uploaded(u)), p_duration_s: 4.9 }))).toBe('HC400')
    expect(await code(rpc(u, 'interview_confirm_take', { ...(await uploaded(u)), p_mime: 'video/mp4' }))).toBe('HC400')
  })

  test('replaying the same client_take_id returns the same take number', async () => {
    const u = await withSession()
    const args = await uploaded(u)
    const a = await rpc(u, 'interview_confirm_take', args)
    const b = await rpc(u, 'interview_confirm_take', args)
    expect(a).toMatchObject({ takeNo: 1, clientTakeId: args.p_client_take_id })
    expect(b).toEqual(a)
  })

  test('concurrent confirms of two takes get numbers 1 and 2; a 4th take is refused', async () => {
    const u = await withSession()
    const [x, y] = [await uploaded(u), await uploaded(u)]
    const r = await Promise.all([x, y].map((a) => rpc(u, 'interview_confirm_take', a)))
    expect(r.map((t) => t.takeNo).sort()).toEqual([1, 2])
    await rpc(u, 'interview_confirm_take', await uploaded(u))
    expect(await code(rpc(u, 'interview_confirm_take', await uploaded(u)))).toBe('HC429')
    const today = await rpc(u, 'interview_today')
    expect(today.session).toMatchObject({ status: 'recording', deviceId: 'dev-a' })
    expect(today.session.takes.map((t: any) => t.takeNo)).toEqual([1, 2, 3])
    expect(today.session.takes[0].storagePath).toMatch(new RegExp(`^${u.userId}/${u.sessionId}/`))
  })

  test('the first confirm binds the device; takeover moves it', async () => {
    const u = await withSession()
    await rpc(u, 'interview_confirm_take', await uploaded(u))
    expect(await code(rpc(u, 'interview_confirm_take', { ...(await uploaded(u)), p_device_id: 'dev-b' }))).toBe('HC423')
    await rpc(u, 'interview_takeover', { p_session_id: u.sessionId, p_device_id: 'dev-b' })
    expect(await code(rpc(u, 'interview_confirm_take', await uploaded(u)))).toBe('HC423')
    expect((await rpc(u, 'interview_confirm_take', { ...(await uploaded(u)), p_device_id: 'dev-b' })).takeNo).toBe(2)
  })

  test('another user cannot confirm into my session', async () => {
    const a = await withSession()
    const b = await createUser()
    expect(await code(rpc(b, 'interview_confirm_take', await uploaded(a)))).toBe('HC404')
  })
})

describe('interview_submit', () => {
  async function confirmed() {
    const u = await withSession()
    await rpc(u, 'interview_confirm_take', await uploaded(u))
    await rpc(u, 'interview_confirm_take', await uploaded(u))
    return u
  }
  const state = async (u: User) => (await sql(
    `select (select count(*)::int from interview_evaluations where user_id = $1) evals,
            (select bool_or(interview_done) from daily_log where user_id = $1 and day = (select day from interview_sessions where user_id = $1 order by day desc limit 1)) done`,
    [u.userId]))[0]

  test('replaying the same take returns the same result; one check-in, one evaluation', async () => {
    const u = await confirmed()
    const a = await rpc(u, 'interview_submit', { p_session_id: u.sessionId, p_take_no: 2, p_device_id: 'dev-a' })
    const b = await rpc(u, 'interview_submit', { p_session_id: u.sessionId, p_take_no: 2, p_device_id: 'dev-a' })
    expect(a).toMatchObject({ replay: false })
    expect(b).toEqual({ ...a, replay: true })
    expect(await state(u)).toEqual({ evals: 1, done: true })
    const today = await rpc(u, 'interview_today')
    expect(today.session).toMatchObject({ status: 'submitted', selectedTakeNo: 2, evaluationStatus: 'pending', creditedDay: a.creditedDay })
  })

  test('concurrent double submit makes one evaluation', async () => {
    const u = await confirmed()
    const r = await Promise.all([1, 2].map(() => rpc(u, 'interview_submit', { p_session_id: u.sessionId, p_take_no: 1, p_device_id: 'dev-a' })))
    expect(r.map((x) => x.replay).sort()).toEqual([false, true])
    expect(await state(u)).toEqual({ evals: 1, done: true })
  })

  test('a different take after submit, an unconfirmed take, another user', async () => {
    const u = await confirmed()
    expect(await code(rpc(u, 'interview_submit', { p_session_id: u.sessionId, p_take_no: 3, p_device_id: 'dev-a' }))).toBe('HC404')
    await rpc(u, 'interview_submit', { p_session_id: u.sessionId, p_take_no: 1, p_device_id: 'dev-a' })
    expect(await code(rpc(u, 'interview_submit', { p_session_id: u.sessionId, p_take_no: 2, p_device_id: 'dev-a' }))).toBe('HC409')
    expect(await code(rpc(u, 'interview_confirm_take', await uploaded(u)))).toBe('HC409')
    expect(await code(rpc(u, 'interview_set_mode', { p_session_id: u.sessionId, p_mode: 'mock' }))).toBe('HC409')
    const b = await createUser()
    expect(await code(rpc(b, 'interview_submit', { p_session_id: u.sessionId, p_take_no: 1, p_device_id: 'dev-a' }))).toBe('HC404')
  })

  test('an earlier day\'s session is credited to the day of submit', async () => {
    const u = await confirmed()
    const [{ d }] = await sql<{ d: string }>(`select day::text d from interview_sessions where id = $1`, [u.sessionId])
    await sql(`update daily_log set day = day - 1 where user_id = $1`, [u.userId])
    await sql(`update interview_sessions set day = day - 1 where id = $1`, [u.sessionId])
    const before = await rpc(u, 'interview_today')
    expect(before.session).toBeNull()
    expect(before.pendingEarlier).toMatchObject({ id: u.sessionId })
    const r = await rpc(u, 'interview_submit', { p_session_id: u.sessionId, p_take_no: 1, p_device_id: 'dev-a' })
    expect(r.creditedDay).toBe(d)
    const logs = await sql(`select day::text, interview_done from daily_log where user_id = $1 order by day`, [u.userId])
    expect(logs).toEqual([{ day: expect.any(String), interview_done: false }, { day: d, interview_done: true }])
    expect((await rpc(u, 'interview_today')).pendingEarlier).toBeNull()
  })
})

test('mode can change until submit', async () => {
  const u = await withSession()
  expect((await rpc(u, 'interview_set_mode', { p_session_id: u.sessionId, p_mode: 'mock' })).session.mode).toBe('mock')
  expect(await code(rpc(u, 'interview_set_mode', { p_session_id: u.sessionId, p_mode: 'other' }))).toBe('HC400')
})

test('interview_context counts submitted sessions only and carries the profile', async () => {
  const u = await withSession()
  await sql(`update profiles set resume_text = 'Invented resume', background = 'GDIM student' where user_id = $1`, [u.userId])
  let ctx = await rpc(u, 'interview_context')
  expect(ctx.recent).toEqual([])
  expect(ctx.profile).toEqual({ resume: 'Invented resume', background: 'GDIM student', targetRoles: '' })
  await rpc(u, 'interview_confirm_take', await uploaded(u))
  await rpc(u, 'interview_submit', { p_session_id: u.sessionId, p_take_no: 1, p_device_id: 'dev-a' })
  ctx = await rpc(u, 'interview_context')
  expect(ctx.recent).toEqual([{ category: 'project', audience: 'tech', isRepeat: false }])
  expect(ctx.dedupeKeys).toEqual([expect.objectContaining({ category: 'project', competency: 'ownership', topic: 'course planner', audience: 'tech' })])
})

test('anon cannot execute any interview RPC', async () => {
  const s = localStatus()
  const anon = createClient(s.API_URL, s.ANON_KEY, { auth: { persistSession: false } })
  for (const fn of ['interview_today', 'interview_context', 'interview_create', 'interview_swap', 'interview_set_mode',
    'interview_confirm_take', 'interview_takeover', 'interview_submit']) {
    const { error } = await anon.rpc(fn, {})
    expect(error, fn).not.toBeNull()
  }
  const [r] = await sql(`select bool_or(has_function_privilege('anon', p.oid, 'execute')) any_anon
                         from pg_proc p where p.proname like 'interview\\_%' and p.pronamespace = 'public'::regnamespace`)
  expect(r).toEqual({ any_anon: false })
})

describe('checkpoint A fixes (0011)', () => {
  test('submit from a device that no longer holds the session is refused; replay still works', async () => {
    const u = await withSession()
    await rpc(u, 'interview_confirm_take', await uploaded(u))
    await rpc(u, 'interview_takeover', { p_session_id: u.sessionId, p_device_id: 'dev-b' })
    expect(await code(rpc(u, 'interview_submit', { p_session_id: u.sessionId, p_take_no: 1, p_device_id: 'dev-a' }))).toBe('HC423')
    const ok = await rpc(u, 'interview_submit', { p_session_id: u.sessionId, p_take_no: 1, p_device_id: 'dev-b' })
    // A lost response replayed from the old device still returns the original result.
    expect(await rpc(u, 'interview_submit', { p_session_id: u.sessionId, p_take_no: 1, p_device_id: 'dev-a' })).toEqual({ ...ok, replay: true })
  })

  test('a confirmed recording cannot be overwritten', async () => {
    const u = await withSession()
    const args = await uploaded(u)
    await rpc(u, 'interview_confirm_take', args)
    const path = `${u.userId}/${u.sessionId}/${args.p_client_take_id}.webm`
    const r = await u.client.storage.from('recordings').upload(path, new Blob([new Uint8Array(9)], { type: 'audio/webm' }), { upsert: true })
    expect(r.error).not.toBeNull()
  })

  test('the uploaded object must have the confirmed mime type', async () => {
    const u = await withSession()
    const id = randomUUID()
    await u.client.storage.from('recordings').upload(`${u.userId}/${u.sessionId}/${id}.m4a`, new Blob([new Uint8Array(64)], { type: 'audio/webm' }))
    expect(await code(rpc(u, 'interview_confirm_take', { p_session_id: u.sessionId, p_client_take_id: id, p_device_id: 'dev-a', p_duration_s: 12, p_mime: 'audio/mp4' }))).toBe('HC400')
  })

  test('question input is validated and duplicate_of must be my own question', async () => {
    const other = await withSession()
    const [{ id: foreign }] = await sql<{ id: number }>(`select question_id id from interview_sessions where id = $1`, [other.sessionId])
    const u = await createUser()
    expect(await code(rpc(u, 'interview_create', { p_question: { ...question(), category: 'trivia' }, p_prep_card: prep }))).toBe('HC400')
    expect(await code(rpc(u, 'interview_create', { p_question: { ...question(), duplicateOf: foreign }, p_prep_card: prep }))).toBe('HC400')
    expect(await code(rpc(u, 'interview_create', { p_question: { ...question(), duplicateOf: 'abc' }, p_prep_card: prep }))).toBe('HC400')
    expect(await code(rpc(u, 'interview_create', { p_question: question('x'.repeat(401)), p_prep_card: prep }))).toBe('HC400')
  })

  test('device id and mime have a length bound', async () => {
    const u = await withSession()
    expect(await code(rpc(u, 'interview_confirm_take', { ...(await uploaded(u)), p_device_id: 'd'.repeat(129) }))).toBe('HC400')
    expect(await code(rpc(u, 'interview_takeover', { p_session_id: u.sessionId, p_device_id: 'd'.repeat(129) }))).toBe('HC400')
  })

  test('a take or evaluation row cannot point at another user\'s session', async () => {
    const a = await withSession()
    const b = await createUser()
    await expect(sql(`insert into interview_takes (user_id, session_id, client_take_id, take_no, storage_path, mime, duration_s)
                      values ($1, $2, $3, 1, 'p-x', 'audio/webm', 9)`, [b.userId, a.sessionId, randomUUID()])).rejects.toThrow(/foreign key/)
    await expect(sql(`insert into interview_evaluations (user_id, session_id) values ($1, $2)`, [b.userId, a.sessionId])).rejects.toThrow(/foreign key/)
  })

  test('the dedupe window mirrors DEDUPE_WINDOW_DAYS', async () => {
    const { RULES } = await import('@shared/rules')
    const [r] = await sql(`select rules_dedupe_window_days() d`)
    expect(r).toEqual({ d: RULES.DEDUPE_WINDOW_DAYS })
  })
})
