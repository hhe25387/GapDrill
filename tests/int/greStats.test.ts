import { randomUUID } from 'node:crypto'
import { createUser, sql, closeSql, adminClient, cleanupTestWords } from './helpers'
import { practiceDay } from '@shared/practiceDay'

afterAll(async () => {
  await cleanupTestWords()
  await closeSql()
})
const today = () => practiceDay(new Date(), 'UTC')

async function seed(prefix: string, n: number) {
  const rows = Array.from({ length: n }, (_, i) => ({ word: `${prefix}-${i}`, pos: 'n', def_en: `${prefix} ${i}`, rank: 300000 + i }))
  const { data } = await adminClient().from('gre_words').upsert(rows, { onConflict: 'word' }).select('id')
  return data!.map((r) => r.id as number)
}

test('only legacy multiple-choice history → empty recall stats, legacy counted separately', async () => {
  const u = await createUser()
  const [id] = await seed(`leg-${u.userId}`, 1)
  await sql(`insert into gre_progress (user_id, word_id, step, due_on, introduced_on, last_reviewed_on) values ($1, $2, 1, current_date + 3, current_date - 9, current_date - 9)`, [u.userId, id])
  await sql(`insert into gre_attempts (user_id, word_id, kind, correct, is_first_attempt_today, credited_day) values
             ($1, $2, 'mc_legacy', true, true, current_date - 9), ($1, $2, 'mc_legacy', false, true, current_date - 8)`, [u.userId, id])
  const { data, error } = await u.client.rpc('gre_stats')
  expect(error).toBeNull()
  expect(data).toMatchObject({ learned: 1, recallByStep: [], groupMedianSec: null, legacyMc: { correct: 1, attempts: 2 } })
})

test('recall by step separates on-time and overdue; group time is the median; backlog lists due_at_open', async () => {
  const u = await createUser()
  const [a, b, c] = await seed(`rs-${u.userId}`, 3)
  const d = today()
  await sql(`insert into gre_progress (user_id, word_id, step, due_on, introduced_on, last_reviewed_on) values
             ($1, $2, 1, $5::date, $5::date - 10, $5::date - 3), ($1, $3, 1, $5::date - 4, $5::date - 10, $5::date - 7),
             ($1, $4, 2, $5::date, $5::date - 20, $5::date - 7)`, [u.userId, a, b, c, d])
  await u.client.rpc('open_day')
  const g1 = randomUUID(), g2 = randomUUID()
  const r = (word: number, grade: number, group: string) => u.client.rpc('gre_rate', { p_word_id: word, p_kind: 'review', p_grade: grade, p_client_attempt_id: randomUUID(), p_group_id: group, p_reveal_ms: 1, p_rate_ms: 1 })
  await r(a, 2, g1); await r(b, 0, g1); await r(c, 1, g2)
  // Make group durations 60 s and 120 s.
  await sql(`update gre_attempts set created_at = now() - interval '60 seconds' where user_id = $1 and word_id = $2`, [u.userId, a])
  await sql(`insert into gre_attempts (user_id, word_id, kind, grade, correct, is_first_attempt_today, credited_day, group_id, created_at)
             values ($1, $2, 'relearn', 1, true, true, $4, $3, now() - interval '120 seconds')`, [u.userId, c, g2, d])
  const { data } = await u.client.rpc('gre_stats')
  expect(data.recallByStep).toEqual([
    { step: 1, onTime: [0, 0, 1], overdue: [1, 0, 0] },
    { step: 2, onTime: [0, 1, 0], overdue: [0, 0, 0] },
  ])
  expect(data.groupMedianSec).toBeCloseTo(90, 0)
  expect(data.backlog).toEqual([{ day: d, dueAtOpen: 3 }])
})
