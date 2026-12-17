import { createUser, sql, closeSql, adminClient, cleanupTestWords } from './helpers'
import { practiceDay, addDays } from '@shared/practiceDay'

afterAll(async () => {
  await cleanupTestWords()
  await closeSql()
})

async function seedWords(n: number, prefix: string): Promise<number[]> {
  const rows = Array.from({ length: n }, (_, i) => ({ word: `${prefix}-${i}`, pos: 'n', def_en: `def ${i}`, rank: 100000 + i }))
  const { data, error } = await adminClient().from('gre_words').upsert(rows, { onConflict: 'word' }).select('id')
  if (error) throw error
  return data!.map((r) => r.id as number)
}

async function makeDue(userId: string, wordIds: number[]) {
  for (const id of wordIds)
    await sql(`insert into gre_progress (user_id, word_id, step, due_on, introduced_on, last_reviewed_on) values ($1, $2, 0, current_date - 1, current_date - 2, current_date - 2)`, [userId, id])
}

test('first call snapshots the recall goal: 5 new by default, due count, one group', async () => {
  const u = await createUser()
  const ids = await seedWords(70, `od60-${u.userId}`)
  await makeDue(u.userId, ids.slice(0, 2))
  const { data, error } = await u.client.rpc('open_day')
  expect(error).toBeNull()
  expect(data).toMatchObject({ goal_interview: 1, goal_gre_new: 5, due_at_open: 2, goal_cards: 5, cards_done: 0, gre_done: false,
    day: practiceDay(new Date(), 'UTC') })
})

test('goal is smaller than a group when little is available', async () => {
  const u = await createUser()
  const ids = await seedWords(1, `od1-${u.userId}`)
  await makeDue(u.userId, ids)
  await sql(`update profiles set gre_new_per_day = 0 where user_id = $1`, [u.userId])
  expect((await u.client.rpc('open_day')).data).toMatchObject({ goal_gre_new: 0, due_at_open: 1, goal_cards: 1 })
})

test('snapshot is frozen for the rest of the day, including the new-words setting', async () => {
  const u = await createUser()
  await makeDue(u.userId, await seedWords(2, `odf-${u.userId}`))
  const first = (await u.client.rpc('open_day')).data
  await makeDue(u.userId, await seedWords(5, `odf2-${u.userId}`))
  await u.client.from('profiles').update({ gre_new_per_day: 15 }).eq('user_id', u.userId)
  expect((await u.client.rpc('open_day')).data).toMatchObject({ due_at_open: first.due_at_open, goal_gre_new: 5, goal_cards: first.goal_cards })
  expect(await sql(`select 1 from daily_log where user_id = $1`, [u.userId])).toHaveLength(1)
})

test('new words per day must be between 0 and 30', async () => {
  const u = await createUser()
  expect((await u.client.from('profiles').update({ gre_new_per_day: 31 }).eq('user_id', u.userId)).error).not.toBeNull()
  expect((await u.client.from('profiles').update({ gre_new_per_day: 30 }).eq('user_id', u.userId)).error).toBeNull()
})

test("today's row created before the migration gets the recall snapshot; past rows are untouched", async () => {
  const u = await createUser()
  const today = practiceDay(new Date(), 'UTC')
  await sql(`insert into daily_log (user_id, day, goal_interview, goal_gre_new, goal_gre_review, gre_new_done) values
             ($1, $2::date - 1, 1, 10, 0, true), ($1, $2::date, 1, 10, 0, true)`, [u.userId, today])
  const row = (await u.client.rpc('open_day')).data
  expect(row.goal_cards).not.toBeNull()
  const [past] = await sql<{ goal_cards: number | null }>(`select goal_cards from daily_log where user_id = $1 and day = $2::date - 1`, [u.userId, today])
  expect(past.goal_cards).toBeNull()
})

test('the practice day never moves backwards (e.g. after a westward timezone change)', async () => {
  const u = await createUser()
  const today = (await u.client.rpc('open_day')).data.day as string
  // Simulate a day already opened "ahead" (as an eastern zone would have) — the server must stay on it.
  await sql(`insert into daily_log (user_id, day, goal_interview, goal_gre_new, goal_gre_review) values ($1, $2::date + 1, 1, 10, 0)`, [u.userId, today])
  const again = (await u.client.rpc('open_day')).data
  expect(again.day).toBe(addDays(today, 1))
  expect(await sql(`select day::text from daily_log where user_id = $1 order by day`, [u.userId])).toHaveLength(2)
})

test('invalid timezones are rejected on write and names are normalized', async () => {
  const u = await createUser()
  expect((await u.client.from('profiles').update({ timezone: 'bad/zone' }).eq('user_id', u.userId)).error).not.toBeNull()
  await u.client.from('profiles').update({ timezone: 'america/los_angeles' }).eq('user_id', u.userId)
  const [p] = await sql<{ timezone: string }>(`select timezone from profiles where user_id = $1`, [u.userId])
  expect(p.timezone).toBe('America/Los_Angeles')
})

test('two racing first calls create exactly one row', async () => {
  const u = await createUser()
  const [a, b] = await Promise.all([u.client.rpc('open_day'), u.client.rpc('open_day')])
  expect([a.error, b.error]).toEqual([null, null])
  expect(a.data.day).toBe(b.data.day)
  expect(await sql(`select 1 from daily_log where user_id = $1`, [u.userId])).toHaveLength(1)
})

test('nothing to review and nothing to learn → goal 0, not done', async () => {
  const u = await createUser()
  await sql(`insert into gre_progress (user_id, word_id, step, due_on, introduced_on, last_reviewed_on)
             select $1, id, 5, current_date + 60, current_date - 60, current_date - 60 from gre_words`, [u.userId])
  expect((await u.client.rpc('open_day')).data).toMatchObject({ goal_cards: 0, gre_done: false })
})

test('anonymous callers are rejected', async () => {
  const { createClient } = await import('@supabase/supabase-js')
  const { localStatus } = await import('./helpers')
  const anon = createClient(localStatus().API_URL, localStatus().ANON_KEY)
  expect((await anon.rpc('open_day')).error).not.toBeNull()
})
