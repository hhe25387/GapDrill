import { randomUUID } from 'node:crypto'
import { RULES } from '@shared/rules'
import { WEAKNESS_TAGS } from '@shared/interview'
import { createUser, sql, closeSql } from './helpers'

afterAll(closeSql)

/** A user with a question, a session, a take row and an evaluation, inserted as superuser. */
async function seeded() {
  const u = await createUser()
  const [q] = await sql<{ id: number }>(
    `insert into questions (user_id, category, text, competency, topic) values ($1, 'behavioral', 'Tell me about a time…', 'teamwork', 'group project') returning id`, [u.userId])
  const [s] = await sql<{ id: string }>(
    `insert into interview_sessions (user_id, day, question_id, mode) values ($1, current_date, $2, 'assisted') returning id`, [u.userId, q.id])
  await sql(`insert into interview_takes (user_id, session_id, client_take_id, take_no, storage_path, mime, duration_s)
             values ($1, $2, $3, 1, $4, 'audio/webm', 12)`, [u.userId, s.id, randomUUID(), `${u.userId}/${s.id}/x.webm`])
  await sql(`insert into interview_evaluations (user_id, session_id) values ($1, $2)`, [u.userId, s.id])
  return { ...u, questionId: q.id, sessionId: s.id }
}

const tables = ['questions', 'interview_sessions', 'interview_takes', 'interview_evaluations'] as const

test('owners see their interview rows; other users see none', async () => {
  const a = await seeded()
  const b = await createUser()
  for (const t of tables) {
    expect((await a.client.from(t).select('*')).data, `${t} own`).toHaveLength(1)
    expect((await b.client.from(t).select('*')).data, `${t} other`).toEqual([])
  }
})

test('clients cannot write interview rows directly', async () => {
  const a = await seeded()
  await a.client.from('interview_sessions').insert({ day: '2001-01-01', question_id: a.questionId, mode: 'mock' })
  await a.client.from('interview_sessions').update({ status: 'submitted' }).eq('id', a.sessionId)
  await a.client.from('interview_evaluations').delete().eq('session_id', a.sessionId)
  const [s] = await sql(`select status, (select count(*)::int from interview_sessions where user_id = $1) n,
                                (select count(*)::int from interview_evaluations where session_id = $2) e
                         from interview_sessions where id = $2`, [a.userId, a.sessionId])
  expect(s).toEqual({ status: 'draft', n: 1, e: 1 })
})

test('weakness_tags equals shared WEAKNESS_TAGS', async () => {
  const u = await createUser()
  const { data } = await u.client.from('weakness_tags').select('code, name_zh, applies_to').order('sort')
  expect(data).toEqual(WEAKNESS_TAGS.map((t) => ({ code: t.code, name_zh: t.nameZh, applies_to: t.appliesTo })))
})

test('a user has at most one session per day; take numbers are 1–3', async () => {
  const a = await seeded()
  await expect(sql(`insert into interview_sessions (user_id, day, question_id, mode) values ($1, current_date, $2, 'mock')`, [a.userId, a.questionId])).rejects.toThrow(/duplicate/)
  await expect(sql(`insert into interview_takes (user_id, session_id, client_take_id, take_no, storage_path, mime, duration_s) values ($1, $2, $3, 4, 'p4', 'audio/webm', 9)`, [a.userId, a.sessionId, randomUUID()])).rejects.toThrow(/check/)
})

describe('recordings bucket', () => {
  const blob = () => new Blob([new Uint8Array(256)], { type: 'audio/webm' })

  test('is private', async () => {
    const [b] = await sql(`select public from storage.buckets where id = 'recordings'`)
    expect(b).toEqual({ public: false })
  })

  test('owners upload and read under their own folder only; others cannot', async () => {
    const a = await createUser()
    const b = await createUser()
    const path = `${a.userId}/${randomUUID()}/${randomUUID()}.webm`
    expect((await a.client.storage.from('recordings').upload(path, blob())).error).toBeNull()
    expect((await a.client.storage.from('recordings').download(path)).error).toBeNull()

    expect((await b.client.storage.from('recordings').upload(`${a.userId}/${randomUUID()}/y.webm`, blob())).error).not.toBeNull()
    expect((await b.client.storage.from('recordings').download(path)).data).toBeNull()
    expect((await b.client.storage.from('recordings').createSignedUrl(path, 60)).data).toBeNull()
    expect((await a.client.storage.from('recordings').remove([path])).data).toEqual([])
  })
})

test('rule mirrors for recording limits', async () => {
  const [r] = await sql(`select rules_max_takes() m, rules_min_take_seconds() s, rules_time_limit_s() t`)
  expect(r).toEqual({ m: RULES.MAX_TAKES, s: RULES.MIN_TAKE_SECONDS, t: RULES.TIME_LIMIT_S })
})
