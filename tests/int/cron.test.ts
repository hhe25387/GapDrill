import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { SupabaseClient } from '@supabase/supabase-js'
import { applicableTags } from '@shared/interview'
import { dailyHandler } from '../../api/cron/daily'
import { runCleanup } from '../../server/cron/cleanup'
import { planToday } from '../../server/scheduling/selectQuestion'
import { adminClient, createUser, sql, closeSql, localStatus } from './helpers'

afterAll(closeSql)

// The local database also holds the owner's real account: every cleanup here is scoped to this file's test users.
const testUsers: string[] = []
const cleanup = () => runCleanup(adminClient(), new Date(), testUsers)

type User = { client: SupabaseClient; userId: string }
const question = { category: 'project', text: 'Tell me about a project you are proud of.', competency: 'ownership',
  topic: 'course planner', audience: 'tech', duplicateOf: null }
const prep = { focus: 'f', structure: ['a'], keywords: [], patterns: [], materials: [] }

async function rpc<T = any>(u: User, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await u.client.rpc(fn, args)
  if (error) throw Object.assign(new Error(`${fn}: ${error.message}`), { code: error.code })
  return data as T
}
async function upload(u: User, sessionId: string) {
  const id = randomUUID()
  const path = `${u.userId}/${sessionId}/${id}.webm`
  await u.client.storage.from('recordings').upload(path, new Blob([new Uint8Array(256)], { type: 'audio/webm' }))
  return { id, path }
}
/** Today's practice with two confirmed takes; optionally submitted (take 1) and scored valid. */
async function practice(opts: { submit?: boolean; score?: boolean; email?: string } = {}) {
  const u = await createUser(opts.email)
  testUsers.push(u.userId)
  const t = await rpc(u, 'interview_create', { p_question: question, p_prep_card: prep })
  const sessionId = t.session.id as string
  const paths: string[] = []
  for (let i = 0; i < 2; i++) {
    const { id, path } = await upload(u, sessionId)
    await rpc(u, 'interview_confirm_take', { p_session_id: sessionId, p_client_take_id: id, p_device_id: 'd', p_duration_s: 30, p_mime: 'audio/webm' })
    paths.push(path)
  }
  let evaluationId = ''
  if (opts.submit) {
    evaluationId = (await rpc(u, 'interview_submit', { p_session_id: sessionId, p_take_no: 1, p_device_id: 'd' })).evaluationId
    if (opts.score) {
      const c = await rpc(u, 'evaluation_claim', { p_evaluation_id: evaluationId, p_auto: false })
      const q = { text: 'I built a planner', start: 0, end: 17 }
      await rpc(u, 'finalize_evaluation', { p_evaluation_id: evaluationId, p_token: c.token, p_payload: {
        scores: { relevance: 3, structure: 3, specificity: 3, language: 3 }, quotes: { relevance: q, structure: q, specificity: q, language: q },
        weaknesses: applicableTags('project').map((tag) => ({ tag, state: 'not_found' })), rubricVersion: 'r1', promptVersion: 'scoring.v1', modelId: 'fake' } })
    }
  }
  return { ...u, sessionId, paths, evaluationId }
}
const age = (sessionId: string, days: number) => sql(`update interview_takes set confirmed_at = now() - make_interval(days => $2) where session_id = $1`, [sessionId, days])
/** Backdates an object's timestamps; storage's own trigger resets updated_at, so triggers are off for this one update. */
const backdate = (path: string, created: string, updated: string) => sql(
  `begin; set local session_replication_role = replica;
   update storage.objects set created_at = now() - interval '${created}', updated_at = now() - interval '${updated}'
   where name = '${path.replace(/'/g, "''")}'; commit;`)
const exists = async (path: string) => (await sql(`select 1 from storage.objects where bucket_id = 'recordings' and name = $1`, [path])).length === 1

describe('runCleanup', () => {
  test('an unselected 8-day-old take is deleted; the selected one is kept', async () => {
    const p = await practice({ submit: true, score: true })
    await age(p.sessionId, 8)
    const r = await cleanup()
    expect(r.takesDeleted).toBeGreaterThanOrEqual(1)
    expect(await exists(p.paths[0])).toBe(true)
    expect(await exists(p.paths[1])).toBe(false)
    const rows = await sql(`select take_no, deleted_at is not null deleted from interview_takes where session_id = $1 order by take_no`, [p.sessionId])
    expect(rows).toEqual([{ take_no: 1, deleted: false }, { take_no: 2, deleted: true }])
  })

  test('a 6-day-old unselected take and the takes of an unsubmitted practice are kept', async () => {
    const recent = await practice({ submit: true })
    await age(recent.sessionId, 6)
    const open = await practice()
    await age(open.sessionId, 30)
    await cleanup()
    for (const path of [...recent.paths, ...open.paths]) expect(await exists(path), path).toBe(true)
  })

  test('an orphan object older than 24 h is deleted; a newer one is kept', async () => {
    const p = await practice()
    const old = await upload(p, p.sessionId)
    const fresh = await upload(p, p.sessionId)
    await backdate(old.path, '25 hours', '25 hours')
    await backdate(fresh.path, '23 hours', '23 hours')
    const r = await cleanup()
    expect(r.orphansDeleted).toBeGreaterThanOrEqual(1)
    expect(await exists(old.path)).toBe(false)
    expect(await exists(fresh.path)).toBe(true)
    for (const path of p.paths) expect(await exists(path)).toBe(true)
  })

  test('an old object re-uploaded recently (upsert) is not an orphan yet', async () => {
    const p = await practice()
    const o = await upload(p, p.sessionId)
    await backdate(o.path, '3 days', '1 hour')
    await cleanup()
    expect(await exists(o.path)).toBe(true)
  })

  test('a take reselected for evaluation is never removed', async () => {
    const p = await practice({ submit: true, score: true })
    await age(p.sessionId, 8)
    await sql(`update interview_sessions set selected_take_no = 2 where id = $1`, [p.sessionId])
    await cleanup()
    expect(await exists(p.paths[1])).toBe(true)
    expect(await exists(p.paths[0])).toBe(false)
  })

  test.each([
    ['pending', `status = 'pending'`],
    ['invalid_input waiting for 改选', `status = 'error', error_code = 'invalid_input', last_error_kind = 'invalid_input', attempts = 1`],
  ])('the other takes are kept while the evaluation is unresolved: %s (review M9)', async (_n, set) => {
    const p = await practice({ submit: true })
    await age(p.sessionId, 30)
    await sql(`update interview_evaluations set ${set} where id = $1`, [p.evaluationId])
    await cleanup()
    expect(await exists(p.paths[1])).toBe(true)
    await sql(`update interview_evaluations set status = 'abandoned' where id = $1`, [p.evaluationId])
    await cleanup()
    expect(await exists(p.paths[1])).toBe(false)
  })

  describe('two-stage take deletion', () => {
    const takeState = async (id: string, takeNo = 2) => (await sql(
      `select deleted_at is not null pending, storage_deleted_at is not null done from interview_takes where session_id = $1 and take_no = $2`, [id, takeNo]))[0]
    /** Admin client whose Storage removal fails, or reports success without removing anything. */
    const withRemove = (remove: () => Promise<unknown>) => {
      const admin = adminClient()
      return { rpc: admin.rpc.bind(admin), storage: { from: () => ({ remove }) } } as unknown as SupabaseClient
    }

    test('a Storage error leaves the take pending; the next run deletes the file and completes it', async () => {
      const p = await practice({ submit: true, score: true })
      await age(p.sessionId, 8)
      const r1 = await runCleanup(withRemove(async () => ({ data: null, error: new Error('storage down') })), new Date(), testUsers)
      expect(r1.takesPending).toBeGreaterThanOrEqual(1)
      expect(await exists(p.paths[1])).toBe(true)
      expect(await takeState(p.sessionId)).toEqual({ pending: true, done: false })
      const shown = await rpc(p, 'interview_get', { p_session_id: p.sessionId })
      expect(shown.session.takes.map((t: any) => t.takeNo)).toEqual([1])

      const r2 = await cleanup()
      expect(r2.takesDeleted).toBeGreaterThanOrEqual(1)
      expect(await exists(p.paths[1])).toBe(false)
      expect(await takeState(p.sessionId)).toEqual({ pending: true, done: true })
      expect(await takeState(p.sessionId, 1)).toEqual({ pending: false, done: false })
    })

    test('a thrown network error is the same; the rest of the cleanup still runs', async () => {
      const p = await practice({ submit: true, score: true })
      await age(p.sessionId, 8)
      const r = await runCleanup(withRemove(async () => { throw new Error('network') }), new Date(), testUsers)
      expect(r.takesPending).toBeGreaterThanOrEqual(1)
      expect(await takeState(p.sessionId)).toEqual({ pending: true, done: false })
    })

    test('success reported but the file is still there → not completed', async () => {
      const p = await practice({ submit: true, score: true })
      await age(p.sessionId, 8)
      await runCleanup(withRemove(async () => ({ data: [], error: null })), new Date(), testUsers)
      expect(await takeState(p.sessionId)).toEqual({ pending: true, done: false })
    })

    test('a completed take is not processed again; a file already gone completes', async () => {
      const p = await practice({ submit: true, score: true })
      await age(p.sessionId, 8)
      await adminClient().storage.from('recordings').remove([p.paths[1]])
      const r1 = await cleanup()
      expect(r1.takesPending).toBe(0)
      expect(await takeState(p.sessionId)).toEqual({ pending: true, done: true })
      const r2 = await cleanup()
      expect(r2.takesDeleted).toBe(0)
    })

    test('a failed orphan removal is retried on the next run', async () => {
      const p = await practice()
      const o = await upload(p, p.sessionId)
      await backdate(o.path, '25 hours', '25 hours')
      const r1 = await runCleanup(withRemove(async () => ({ data: null, error: new Error('down') })), new Date(), testUsers)
      expect(r1.orphansDeleted).toBe(0)
      expect(r1.orphansFailed).toBeGreaterThanOrEqual(1)
      expect(await exists(o.path)).toBe(true)
      await cleanup()
      expect(await exists(o.path)).toBe(false)
    })
  })

  test('an expired lease becomes error/lease_expired', async () => {
    const p = await practice({ submit: true })
    await rpc(p, 'evaluation_claim', { p_evaluation_id: p.evaluationId, p_auto: false })
    await sql(`update interview_evaluations set lease_until = now() - interval '1 minute' where id = $1`, [p.evaluationId])
    const r = await cleanup()
    expect(r.leasesExpired).toBeGreaterThanOrEqual(1)
    expect((await sql(`select status, error_code from interview_evaluations where id = $1`, [p.evaluationId]))[0])
      .toEqual({ status: 'error', error_code: 'lease_expired' })
  })

  test('the cleanup functions are callable by the service role only', async () => {
    const p = await practice()
    for (const fn of ['cron_expire_leases', 'cron_take_unselected', 'cron_confirm_takes_deleted', 'cron_orphans']) {
      expect((await p.client.rpc(fn, {})).error, fn).not.toBeNull()
    }
  })
})

describe('GET /api/cron/daily', () => {
  const SECRET = ['local', 'test', 'cron', 'value'].join('-') // invented; never a real secret
  // The route's cleanup is replaced by one scoped to nobody, so the real account is never swept.
  const scoped = vi.fn((admin: any, now?: Date) => runCleanup(admin, now, []))
  const cronHandler = dailyHandler(scoped)
  const call = async (auth?: string) => {
    const s = localStatus()
    Object.assign(process.env, { VITE_SUPABASE_URL: s.API_URL, SUPABASE_SERVICE_ROLE_KEY: s.SERVICE_ROLE_KEY, CRON_SECRET: SECRET })
    const out = { status: 0, body: undefined as any }
    const res = { status(c: number) { out.status = c; return res }, json(b: unknown) { out.body = b; return res } }
    await cronHandler({ method: 'GET', headers: auth ? { authorization: auth } : {}, query: {}, body: undefined } as any, res as any)
    return out
  }
  test('no or wrong secret → 401; the right one runs and reports counts', async () => {
    expect((await call()).status).toBe(401)
    expect((await call('Bearer nope')).status).toBe(401)
    expect(scoped).not.toHaveBeenCalled()
    const ok = await call(`Bearer ${SECRET}`)
    expect(ok.status).toBe(200)
    expect(ok.body).toEqual({ leasesExpired: 0, takesDeleted: 0, takesPending: 0, orphansDeleted: 0, orphansFailed: 0 })
    expect(scoped).toHaveBeenCalledTimes(1)
  })
  test('a header with multi-byte characters is a 401, not a crash', async () => {
    expect((await call(`Bearer ${'é'.repeat(SECRET.length)}`)).status).toBe(401)
  })

  test('without CRON_SECRET configured every call is refused', async () => {
    const s = localStatus()
    Object.assign(process.env, { VITE_SUPABASE_URL: s.API_URL, SUPABASE_SERVICE_ROLE_KEY: s.SERVICE_ROLE_KEY })
    delete process.env.CRON_SECRET
    const out = { status: 0 }
    const res = { status(c: number) { out.status = c; return res }, json() { return res } }
    await cronHandler({ method: 'GET', headers: { authorization: 'Bearer undefined' }, query: {} } as any, res as any)
    expect(out.status).toBe(401)
    expect(scoped).not.toHaveBeenCalled()
  })
})

describe('scripts/make-repeat-due.sql', () => {
  const script = (email: string) => readFileSync('scripts/make-repeat-due.sql', 'utf8').replace('REPLACE-WITH-THE-TEST-EMAIL', email)

  test('on a repeat-check account: the answered question is due today and a repeat is planned', async () => {
    const email = `repeat-check-${randomUUID()}@test.local`
    const p = await practice({ submit: true, score: true, email })
    const [{ qid }] = await sql<{ qid: number }>(`select question_id::int qid from interview_sessions where id = $1`, [p.sessionId])
    await sql(script(email))
    expect((await rpc(p, 'interview_today')).session).toBeNull()
    const ctx = await rpc(p, 'interview_context')
    expect(ctx.due).toEqual([expect.objectContaining({ questionId: qid })])
    expect(planToday(ctx)).toEqual({ kind: 'repeat', questionId: qid })
    const t = await rpc(p, 'interview_create', { p_question: null, p_prep_card: null, p_repeat_question_id: qid })
    expect(t.session).toMatchObject({ isRepeat: true, mode: 'mock' })
  })

  test('any other email aborts and changes nothing', async () => {
    const p = await practice({ submit: true, score: true })
    const email = (await sql<{ email: string }>(`select email from auth.users where id = $1`, [p.userId]))[0].email
    const before = await sql(`select id, day from interview_sessions where user_id = $1`, [p.userId])
    await expect(sql(script(email))).rejects.toThrow(/repeat-check/)
    expect(await sql(`select id, day from interview_sessions where user_id = $1`, [p.userId])).toEqual(before)
    await expect(sql(script(`repeat-check-nobody-${randomUUID()}@test.local`))).rejects.toThrow(/exactly one/)
  })
})
