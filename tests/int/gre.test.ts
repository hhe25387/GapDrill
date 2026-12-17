import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createUser, sql, closeSql, adminClient, cleanupTestWords } from './helpers'
import { practiceDay, addDays } from '@shared/practiceDay'
import { SCHEDULE_CASES } from '@shared/greScheduleCases'
import { schedule } from '@shared/greSchedule'

afterAll(async () => {
  await cleanupTestWords()
  await closeSql()
})

const today = () => practiceDay(new Date(), 'UTC')
type Card = { type: 'review' | 'new'; step: number; word: { id: number; word: string } }

async function seedWords(n: number, prefix: string, rankBase = 200000): Promise<number[]> {
  const rows = Array.from({ length: n }, (_, i) => ({ word: `${prefix}-${i}`, pos: 'n', def_en: `${prefix} def ${i}`, rank: rankBase + i }))
  const { data, error } = await adminClient().from('gre_words').upsert(rows, { onConflict: 'word' }).select('id')
  if (error) throw error
  return data!.map((r) => r.id as number)
}

/** Every existing word is "learned long ago, not due", so only the words a test seeds afterwards matter. */
async function isolate(userId: string) {
  await sql(`insert into gre_progress (user_id, word_id, step, due_on, introduced_on, last_reviewed_on)
             select $1, id, 5, current_date + 400, current_date - 400, current_date - 400 from gre_words
             on conflict do nothing`, [userId])
}

async function due(userId: string, ids: number[], step = 0, opts: { dueOn?: string; last?: string } = {}) {
  const d = today()
  for (const id of ids)
    await sql(`insert into gre_progress (user_id, word_id, step, due_on, introduced_on, last_reviewed_on)
               values ($1, $2, $3, $4::date, $5::date - 400, $5::date) on conflict (user_id, word_id) do update
               set step = excluded.step, due_on = excluded.due_on, introduced_on = excluded.introduced_on, last_reviewed_on = excluded.last_reviewed_on`,
      [userId, id, step, opts.dueOn ?? d, opts.last ?? addDays(d, -1)])
}

const rate = (c: SupabaseClient, wordId: number, grade: number, kind = 'review', attemptId = randomUUID()) =>
  c.rpc('gre_rate', { p_word_id: wordId, p_kind: kind, p_grade: grade, p_client_attempt_id: attemptId, p_group_id: randomUUID(), p_reveal_ms: 900, p_rate_ms: 400 })
const learn = (c: SupabaseClient, wordId: number, attemptId = randomUUID()) =>
  c.rpc('gre_learn', { p_word_id: wordId, p_client_attempt_id: attemptId, p_group_id: randomUUID() })

async function progress(userId: string, wordId: number) {
  const [p] = await sql<{ step: number; due_on: string; lapses: number; reviews: number; last_reviewed_on: string }>(
    `select step, due_on::text, lapses, reviews, last_reviewed_on::text from gre_progress where user_id = $1 and word_id = $2`, [userId, wordId])
  return p
}
const log = async (userId: string) =>
  (await sql<{ cards_done: number; goal_cards: number; gre_done: boolean }>(`select cards_done, goal_cards, gre_done from daily_log where user_id = $1 and day = $2`, [userId, today()]))[0]

describe('schedule parity with shared/greSchedule.ts', () => {
  // Cases are dated; shift each to "today" while keeping the gap since the last review.
  test.each(SCHEDULE_CASES)('$name', async (c) => {
    const u = await createUser()
    await isolate(u.userId)
    const [id] = await seedWords(1, `par-${u.userId}`)
    const gap = (Date.parse(c.today) - Date.parse(c.lastReviewedOn)) / 86_400_000
    const last = addDays(today(), -gap)
    await due(u.userId, [id], c.step, { last })
    const { data, error } = await rate(u.client, id, c.grade)
    expect(error).toBeNull()
    const expected = schedule(c.step, last, c.grade, today())
    expect(data).toMatchObject({ first: true, step: expected.step, due_on: expected.dueOn, why: expected.why })
    expect(expected.step).toBe(c.step_after) // TS and the shared case agree too
  })
})

describe('groups', () => {
  test('reviews ordered by step, then due date; new words only after every due review', async () => {
    const u = await createUser()
    await isolate(u.userId)
    const [a, b, c] = await seedWords(3, `ord-${u.userId}`)
    await due(u.userId, [a], 3)
    await due(u.userId, [b], 0)
    await due(u.userId, [c], 0, { dueOn: addDays(today(), -2) })
    const fresh = await seedWords(6, `ordnew-${u.userId}`, 199000)
    const g = (await u.client.rpc('gre_next_group')).data
    expect(g.cards.map((x: Card) => x.word.id)).toEqual([c, b, a, fresh[0], fresh[1]])
    expect(g.cards.map((x: Card) => x.type)).toEqual(['review', 'review', 'review', 'new', 'new'])
    expect(g).toMatchObject({ dueRemaining: 3, newRemaining: 5, cardsDone: 0, goalCards: 5 })
  })

  test('with more than a group of reviews due, no new words appear', async () => {
    const u = await createUser()
    await isolate(u.userId)
    await due(u.userId, await seedWords(7, `many-${u.userId}`), 1)
    await seedWords(3, `manynew-${u.userId}`, 199000)
    const g = (await u.client.rpc('gre_next_group')).data
    expect(g.cards).toHaveLength(5)
    expect(g.cards.every((x: Card) => x.type === 'review')).toBe(true)
  })

  test('nothing scheduled → empty group, goal 0', async () => {
    const u = await createUser()
    await isolate(u.userId)
    const g = (await u.client.rpc('gre_next_group')).data
    expect(g).toMatchObject({ cards: [], goalCards: 0, dueRemaining: 0 })
  })
})

describe('learning and the daily goal', () => {
  test('learning 5 words completes the goal; the 6th is beyond the allowance', async () => {
    const u = await createUser()
    await isolate(u.userId)
    const ids = await seedWords(6, `learn-${u.userId}`, 199000)
    for (const id of ids.slice(0, 4)) expect((await learn(u.client, id)).error).toBeNull()
    expect(await log(u.userId)).toMatchObject({ cards_done: 4, gre_done: false }) // not one card early
    expect((await learn(u.client, ids[4])).error).toBeNull()
    expect(await progress(u.userId, ids[0])).toMatchObject({ step: 0, due_on: addDays(today(), 1), last_reviewed_on: today() })
    expect(await log(u.userId)).toMatchObject({ cards_done: 5, goal_cards: 5, gre_done: true })
    expect((await learn(u.client, ids[5])).error?.code).toBe('22023')
  })

  test('learn_check and relearn are logged but never move the schedule or count as cards', async () => {
    const u = await createUser()
    await isolate(u.userId)
    const [n, r] = await seedWords(2, `chk-${u.userId}`, 199000)
    await learn(u.client, n)
    await due(u.userId, [r], 3)
    await rate(u.client, r, 0)
    const before = [await progress(u.userId, n), await progress(u.userId, r), (await log(u.userId)).cards_done]
    expect((await rate(u.client, n, 2, 'learn_check')).error).toBeNull()
    expect((await rate(u.client, r, 2, 'relearn')).error).toBeNull()
    expect([await progress(u.userId, n), await progress(u.userId, r), (await log(u.userId)).cards_done]).toEqual(before)
    // goal is 2 (one learned, one reviewed); end-of-group practice must not tip it over
    for (let i = 0; i < 3; i++) await rate(u.client, n, 2, 'learn_check')
    expect((await log(u.userId)).gre_done).toBe(true)
    expect((await log(u.userId)).cards_done).toBe(2)
  })

  test('a day with only end-of-group practice is not done', async () => {
    const u = await createUser()
    await isolate(u.userId)
    const ids = await seedWords(2, `onlychk-${u.userId}`, 199000)
    await learn(u.client, ids[0])
    for (let i = 0; i < 4; i++) await rate(u.client, ids[0], 2, 'learn_check')
    expect(await log(u.userId)).toMatchObject({ cards_done: 1, gre_done: false })
  })

  test('only words learned today can be recall-checked; only words forgotten today can be relearned', async () => {
    const u = await createUser()
    await isolate(u.userId)
    const [w] = await seedWords(1, `bad-${u.userId}`)
    await due(u.userId, [w], 2)
    expect((await rate(u.client, w, 2, 'learn_check')).error?.code).toBe('22023')
    expect((await rate(u.client, w, 2, 'relearn')).error?.code).toBe('22023')
  })
})

describe('first rating of the day, retries and devices', () => {
  test('a second review the same day only logs and returns the unchanged schedule', async () => {
    const u = await createUser()
    await isolate(u.userId)
    const [id] = await seedWords(1, `again-${u.userId}`)
    await due(u.userId, [id], 2)
    const first = (await rate(u.client, id, 1)).data
    const again = (await rate(u.client, id, 0)).data
    expect(again).toMatchObject({ first: false, step: first.step, due_on: first.due_on, why: null })
    expect(await progress(u.userId, id)).toMatchObject({ step: 2, reviews: 1, lapses: 0 })
    expect((await log(u.userId)).cards_done).toBe(1)
  })

  test('resubmitting the same attempt id (sequential and concurrent) is a no-op returning the same result', async () => {
    const u = await createUser()
    await isolate(u.userId)
    const [a, b] = await seedWords(2, `idem-${u.userId}`)
    await due(u.userId, [a, b], 1)
    const id1 = randomUUID()
    const r1 = (await rate(u.client, a, 2, 'review', id1)).data
    expect((await rate(u.client, a, 2, 'review', id1)).data).toEqual(r1)
    const id2 = randomUUID()
    const [x, y] = await Promise.all([rate(u.client, b, 0, 'review', id2), rate(u.client, b, 0, 'review', id2)])
    expect(x.data).toEqual(y.data)
    expect(await sql(`select 1 from gre_attempts where user_id = $1`, [u.userId])).toHaveLength(2)
    expect((await log(u.userId)).cards_done).toBe(2)
    const nid = randomUUID()
    const [w] = await seedWords(1, `idemlearn-${u.userId}`, 199000)
    const [l1, l2] = await Promise.all([learn(u.client, w, nid), learn(u.client, w, nid)])
    expect([l1.error, l2.error]).toEqual([null, null])
    expect(l1.data).toEqual(l2.data)
  })

  test('two devices rating the same word concurrently: one ladder move, both see the same schedule', async () => {
    const u = await createUser()
    await isolate(u.userId)
    const [id] = await seedWords(1, `dev-${u.userId}`)
    await due(u.userId, [id], 2)
    const [x, y] = await Promise.all([rate(u.client, id, 2), rate(u.client, id, 0)])
    expect([x.data.first, y.data.first].sort()).toEqual([false, true])
    expect(x.data.step).toBe(y.data.step)
    expect(x.data.due_on).toBe(y.data.due_on)
    expect((await progress(u.userId, id)).reviews).toBe(1)
  })

  test('a word that is no longer due (stale group) is rejected without writing anything', async () => {
    const u = await createUser()
    await isolate(u.userId)
    const [id] = await seedWords(1, `stale-${u.userId}`)
    await due(u.userId, [id], 2, { dueOn: addDays(today(), 3) })
    expect((await rate(u.client, id, 2)).error?.code).toBe('22023')
    expect(await sql(`select 1 from gre_attempts where user_id = $1`, [u.userId])).toHaveLength(0)
  })

  test('forgetting records lapses and the before/after schedule on the attempt', async () => {
    const u = await createUser()
    await isolate(u.userId)
    const [id] = await seedWords(1, `lapse-${u.userId}`)
    await due(u.userId, [id], 4, { dueOn: addDays(today(), -3) })
    await rate(u.client, id, 0)
    expect(await progress(u.userId, id)).toMatchObject({ step: 2, lapses: 1, due_on: addDays(today(), 1), last_reviewed_on: today() })
    const [a] = await sql(`select grade, correct, step_before, due_on_before::text, step_after, due_on_after::text, reveal_ms, rate_ms from gre_attempts where user_id = $1`, [u.userId])
    expect(a).toEqual({ grade: 0, correct: false, step_before: 4, due_on_before: addDays(today(), -3), step_after: 2, due_on_after: addDays(today(), 1), reveal_ms: 900, rate_ms: 400 })
  })
})

describe('attempt ids', () => {
  test('a missing attempt id is rejected', async () => {
    const u = await createUser()
    await isolate(u.userId)
    const [id] = await seedWords(1, `noid-${u.userId}`)
    await due(u.userId, [id], 1)
    const r = await u.client.rpc('gre_rate', { p_word_id: id, p_kind: 'review', p_grade: 2, p_client_attempt_id: null, p_group_id: randomUUID(), p_reveal_ms: 1, p_rate_ms: 1 })
    expect(r.error?.code).toBe('22023')
  })

  test('reusing an attempt id for a different word or kind is rejected, not replayed', async () => {
    const u = await createUser()
    await isolate(u.userId)
    const [a, b] = await seedWords(2, `reuse-${u.userId}`)
    await due(u.userId, [a, b], 1)
    const id = randomUUID()
    await rate(u.client, a, 2, 'review', id)
    expect((await rate(u.client, b, 2, 'review', id)).error?.code).toBe('22023')
    expect((await progress(u.userId, b)).reviews).toBe(0)
  })

  test('two concurrent learns past the allowance never exceed it', async () => {
    const u = await createUser()
    await isolate(u.userId)
    await sql(`update profiles set gre_new_per_day = 1 where user_id = $1`, [u.userId])
    const [x, y] = await seedWords(2, `race1-${u.userId}`, 199000)
    await Promise.all([learn(u.client, x), learn(u.client, y)])
    expect(await sql(`select 1 from gre_progress where user_id = $1 and introduced_on = $2`, [u.userId, today()])).toHaveLength(1)
  })
})

test('gre_rate returns the grade the server recorded, also on a replay with another grade (audit F5)', async () => {
  const u = await createUser()
  await isolate(u.userId)
  const [id] = await seedWords(1, `grade-${u.userId}`)
  await due(u.userId, [id], 2)
  const attempt = randomUUID()
  expect((await rate(u.client, id, 0, 'review', attempt)).data).toMatchObject({ first: true, grade: 0 })
  expect((await rate(u.client, id, 2, 'review', attempt)).data).toMatchObject({ first: true, grade: 0 })
})
