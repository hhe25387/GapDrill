import { createClient } from '@supabase/supabase-js'
import { adminClient, createUser, sql, closeSql, localStatus } from './helpers'

afterAll(async () => {
  await sql(`delete from gre_words where word = 'rls-probe'`)
  await closeSql()
})

/** A user with one row in every counting table, created through the real RPCs. */
async function userWithActivity() {
  const u = await createUser()
  const { data: word } = await adminClient().from('gre_words').upsert({ word: 'rls-probe', pos: 'n', def_en: 'probe', rank: 999999 }, { onConflict: 'word' }).select('id').single()
  await sql(`insert into gre_progress (user_id, word_id, step, due_on, introduced_on, last_reviewed_on) values ($1, $2, 0, current_date - 1, current_date - 5, current_date - 5)`, [u.userId, word!.id])
  await u.client.rpc('open_day')
  const r = await u.client.rpc('gre_rate', { p_word_id: word!.id, p_kind: 'review', p_grade: 2, p_client_attempt_id: crypto.randomUUID(), p_group_id: crypto.randomUUID(), p_reveal_ms: 1, p_rate_ms: 1 })
  if (r.error) throw r.error
  return { ...u, wordId: word!.id as number }
}

const counting = ['daily_log', 'daily_log_view', 'gre_progress', 'gre_attempts'] as const

test('no user can see another user\'s counting rows (tables and view)', async () => {
  const a = await userWithActivity()
  const b = await createUser()
  for (const table of counting) {
    expect((await a.client.from(table).select('*')).data!.length, `${table} own`).toBeGreaterThan(0)
    expect((await b.client.from(table).select('*')).data, `${table} other`).toEqual([])
  }
})

test('owners cannot insert, update or delete their own counting rows', async () => {
  const a = await userWithActivity()
  const snapshot = async () => ({
    log: await sql(`select * from daily_log where user_id = $1`, [a.userId]),
    progress: await sql(`select * from gre_progress where user_id = $1`, [a.userId]),
    attempts: await sql(`select * from gre_attempts where user_id = $1`, [a.userId]),
  })
  const before = await snapshot()
  expect(before.log[0]).toMatchObject({ interview_done: false })
  await a.client.from('daily_log').update({ gre_quiz_done: true, interview_done: true }).eq('user_id', a.userId)
  await a.client.from('gre_progress').update({ step: 5 }).eq('user_id', a.userId)
  await a.client.from('gre_attempts').update({ correct: false }).eq('user_id', a.userId)
  await a.client.from('gre_attempts').delete().eq('user_id', a.userId)
  await a.client.from('gre_progress').delete().eq('user_id', a.userId)
  expect((await a.client.from('daily_log').insert({ day: '2030-01-01', goal_interview: 1, goal_gre_new: 0, goal_gre_review: 0 })).error).not.toBeNull()
  expect((await a.client.from('gre_attempts').insert({ word_id: a.wordId, kind: 'review', correct: true, is_first_attempt_today: true, credited_day: '2030-01-01' })).error).not.toBeNull()

  expect(await snapshot()).toEqual(before)
})

test('profiles are created on signup and isolated', async () => {
  const a = await createUser()
  const b = await createUser()
  expect((await a.client.from('profiles').select('user_id')).data).toEqual([{ user_id: a.userId }])
  const upd = await b.client.from('profiles').update({ background: 'x' }).eq('user_id', a.userId).select()
  expect(upd.data ?? []).toHaveLength(0)
})

test('gre_words: readable by signed-in users only, writable by nobody', async () => {
  await adminClient().from('gre_words').upsert({ word: 'rls-probe', pos: 'n', def_en: 'probe', rank: 999999 }, { onConflict: 'word' })
  const a = await createUser()
  expect((await a.client.from('gre_words').select('word').eq('word', 'rls-probe')).data).toHaveLength(1)
  expect((await a.client.from('gre_words').insert({ word: 'hack', pos: 'n', def_en: 'x', rank: 1 })).error).not.toBeNull()
  const anon = createClient(localStatus().API_URL, localStatus().ANON_KEY)
  expect((await anon.from('gre_words').select('word')).data ?? []).toEqual([])
})

test('internal and counting functions are not callable by the wrong roles', async () => {
  const a = await createUser()
  expect((await a.client.rpc('gre_count_card', { uid: a.userId, d: '2026-01-01' })).error).not.toBeNull()
  expect((await a.client.rpc('current_practice_day', { uid: a.userId })).error).not.toBeNull()
  const anon = createClient(localStatus().API_URL, localStatus().ANON_KEY)
  for (const fn of ['gre_why', 'gre_learn_inner'])
    expect((await a.client.rpc(fn, fn === 'gre_why' ? { grade: 0, step: 0 } : { p_word_id: 1, p_client_attempt_id: crypto.randomUUID(), p_group_id: crypto.randomUUID() })).error, fn).not.toBeNull()
  for (const fn of ['open_day', 'gre_next_group', 'gre_stats'])
    expect((await anon.rpc(fn)).error, fn).not.toBeNull()
  expect((await anon.rpc('gre_learn', { p_word_id: 1, p_client_attempt_id: crypto.randomUUID(), p_group_id: crypto.randomUUID() })).error).not.toBeNull()
  expect((await anon.rpc('gre_rate', { p_word_id: 1, p_kind: 'review', p_grade: 2, p_client_attempt_id: crypto.randomUUID(), p_group_id: crypto.randomUUID(), p_reveal_ms: 1, p_rate_ms: 1 })).error).not.toBeNull()
})
