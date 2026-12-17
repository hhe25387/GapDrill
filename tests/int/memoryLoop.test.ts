import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { coachHandler } from '../../api/interview/coach'
import { evaluateHandler } from '../../api/interview/evaluate'
import { questionHandler } from '../../api/interview/question'
import { swapHandler } from '../../api/interview/swap'
import { fakeLlm } from '../../server/ai/fake'
import { fakeTranscriber, fakeTranscript } from '../../server/ai/transcriber'
import { callApi, closeSql, createUser, sql } from './helpers'

// The memory loop over several practice days, with the fake AI, and the guards that keep a wrong memory
// from growing (docs/superpowers/specs/2026-11-18-personal-memory-design.md, 防偏差).

afterAll(closeSql)
vi.mock('../../server/ai/retry', async (orig) => {
  const m = await orig<typeof import('../../server/ai/retry')>()
  return { runStep: (a: any, o: any = {}) => m.runStep(a, { ...o, sleep: async () => {} }) }
})

type User = { client: SupabaseClient; userId: string }
async function rpc<T = any>(u: User, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await u.client.rpc(fn, args)
  if (error) throw Object.assign(new Error(`${fn}: ${error.message}`), { code: error.code })
  return data as T
}
const items = async (u: User) => (await u.client.from('memory_items').select('*').order('created_at')).data!
const one = (kind: string, title: string, summary: string, keywords: string[], extra: Record<string, unknown> = {}) =>
  ({ items: [{ kind, title, summary, keywords, match_id: '', uncertain: false, ...extra }] })
const memory = (u: User, out?: unknown, sourceId?: string) =>
  callApi(coachHandler(() => fakeLlm(out ? { 'memory.v2': [out] } : {})), u.client, { action: 'memory', ...(sourceId ? { sourceId } : {}) })
async function note(u: User, body: string, out: unknown) {
  const s = await rpc(u, 'memory_add', { p_kind: 'note', p_body: body })
  await memory(u, out, s.id)
  return s
}

/** Moves every practice of this user one day back, so the next question is a new day's. */
async function nextDay(u: User) {
  await sql(`update interview_sessions set day = day - 1, credited_day = credited_day - 1, submitted_at = submitted_at - interval '1 day' where user_id = $1`, [u.userId])
  await sql(`update daily_log set day = day - 1 where user_id = $1`, [u.userId])
}

/** Today's question through the API; returns the session and the prompt the AI saw. */
async function question(u: User) {
  const llm = fakeLlm()
  const r = await callApi(questionHandler(() => llm), u.client)
  expect(r.status).toBe(200)
  return { session: r.body.session, prompt: llm.requests[0]?.prompt ?? '' }
}

/** Records, submits, scores and advises today's answer with this transcript; returns the advice prompt. */
async function answer(u: User, sessionId: string, text: string) {
  const id = randomUUID()
  await u.client.storage.from('recordings').upload(`${u.userId}/${sessionId}/${id}.webm`, new Blob([new Uint8Array(512)], { type: 'audio/webm' }))
  await rpc(u, 'interview_confirm_take', { p_session_id: sessionId, p_client_take_id: id, p_device_id: 'dev-a', p_duration_s: 30, p_mime: 'audio/webm' })
  const { evaluationId } = await rpc(u, 'interview_submit', { p_session_id: sessionId, p_take_no: 1, p_device_id: 'dev-a' })
  const ev = await callApi(evaluateHandler(() => fakeLlm(), () => fakeTranscriber([fakeTranscript(text)])), u.client, { evaluationId })
  expect(ev.body.status).toBe('valid')
  const llm = fakeLlm()
  const c = await callApi(coachHandler(() => llm), u.client, { evaluationId })
  expect(c.body.coachingStatus).toBe('valid')
  return { evaluationId, advicePrompt: llm.requests[0].prompt, view: c.body }
}

const RHYTHM = one('experience', 'Unity rhythm game', 'Built a Unity rhythm game with two classmates; wrote the beat-judging code.', ['unity', 'rhythm', 'beat', 'game'])
const LIBRARY_ANSWER = 'In my HCI class we built a library app. I ran user interviews and people said the search filters were confusing, so we simplified the search page and the filters.'
const LIBRARY = one('experience', 'Library app interviews', 'Ran user interviews for a library app; the team simplified the search filters.', ['library', 'interviews', 'search', 'filters'])

test('two rounds: what the first answers add changes the next question, prep card and advice — after review, not before', async () => {
  const u = await createUser()
  await note(u, 'Last term I built a Unity rhythm game with two classmates and wrote the beat-judging code.', RHYTHM)

  // Day 1: the question is based on the only story; the answer brings a new experience.
  const d1 = await question(u)
  expect(d1.prompt).toContain('Unity rhythm game')
  expect(d1.session.prepCard.materials[0]).toMatchObject({ title: 'Unity rhythm game', why: 'question' })
  await answer(u, d1.session.id, LIBRARY_ANSWER)
  expect((await memory(u, LIBRARY)).body.sources).toEqual([expect.objectContaining({ kind: 'answer', status: 'done', itemsAdded: 1 })])
  const library = (await items(u)).find((i) => i.title === 'Library app interviews')!
  expect(library).toMatchObject({ status: 'needs_review', review_reason: 'from_answer' })

  // Day 2: the rhythm game shaped yesterday's question, so today's offers the new, unreviewed experience instead.
  await nextDay(u)
  const d2 = await question(u)
  expect(d2.prompt).toContain('[m1] EXPERIENCE UNCONFIRMED: Library app interviews')
  expect(d2.prompt).not.toContain('Unity rhythm game')
  expect(d2.session.prepCard.materials[0]).toMatchObject({ title: 'Library app interviews', needsReview: true })
  // Unreviewed, it never reaches the advice, even for a related answer.
  const a2 = await answer(u, d2.session.id, LIBRARY_ANSWER)
  expect(a2.advicePrompt).not.toContain('Library app interviews')

  // The user confirms it. Day 3: two answers on two questions showed the same weakness, so it is the focus;
  // and the confirmed experience now reaches the advice, with the use shown on the result.
  await rpc(u, 'memory_item_update', { p_item_id: library.id, p_patch: { status: 'active' } })
  await nextDay(u)
  const d3 = await question(u)
  expect(d3.prompt).toMatch(/Practice focus: several recent answers showed "No conclusion first"/)
  expect(d3.session.prepCard.basis.weakness).toMatchObject({ tag: 'no_conclusion_first', count: 2 })
  const a3 = await answer(u, d3.session.id, LIBRARY_ANSWER)
  expect(a3.advicePrompt).toContain('Library app interviews')
  expect(a3.view.memoryUsed).toEqual([{ title: 'Library app interviews', kind: 'experience' }])
})

test('every 4th new practice is plain: no memory, no weakness focus, and the card says so', async () => {
  const u = await createUser()
  await note(u, 'Last term I built a Unity rhythm game.', RHYTHM)
  for (let n = 0; n < 3; n++) {
    const d = await question(u)
    await answer(u, d.session.id, LIBRARY_ANSWER)
    await nextDay(u)
  }
  const plain = await question(u)
  expect(plain.prompt).not.toContain('<memories>')
  expect(plain.prompt).not.toContain('Practice focus')
  expect(plain.session.prepCard.basis).toMatchObject({ plain: true, weakness: null })
})

test('a swap avoids the story the current question was based on', async () => {
  const u = await createUser()
  await note(u, 'Last term I built a Unity rhythm game.', RHYTHM)
  await note(u, 'I ran user interviews for a library app.', one('experience', 'Library app interviews', 'Ran user interviews for a library app.', ['library']))
  const d = await question(u)
  const first = d.session.prepCard.materials.find((m: any) => m.why === 'question').title
  const llm = fakeLlm()
  const s = await callApi(swapHandler(() => llm), u.client, { sessionId: d.session.id })
  expect(s.status).toBe(200)
  expect(llm.requests[0].prompt).not.toContain(first)
  expect(s.body.session.prepCard.materials.find((m: any) => m.why === 'question').title).not.toBe(first)
})

describe('a planted error does not grow', () => {
  test('a wrong role from answers stays unreviewed however often it is said again', async () => {
    const u = await createUser()
    const led = one('experience', 'Led the robotics team', 'Led the robotics team.', ['robotics'])
    for (let n = 0; n < 3; n++) {
      const d = await question(u)
      await answer(u, d.session.id, 'In my second year I led the robotics team. I planned our weekly work, wrote part of the sensor code, and talked with the teachers about the schedule. In the end we reached the regional final with our robot and I learned a lot about planning.')
      // The first answer creates the item; later ones are linked to it as facts.
      await memory(u, n === 0 ? led : one('experience', 'Led again', 'Led the robotics team.', ['robotics'], { match_id: 'e1' }))
      await nextDay(u)
    }
    const [item] = await items(u)
    expect(item).toMatchObject({ status: 'needs_review', review_reason: 'from_answer' })
    expect(item.facts.map((f: any) => f.status)).toEqual(['needs_review', 'needs_review'])
    expect((await rpc(u, 'memory_for', { p_purpose: 'advice' })).items).toEqual([])
  })

  test('a conflicting correction pauses the item; once the user fixes it, the next question uses the fixed text', async () => {
    const u = await createUser()
    await note(u, 'I ran five user interviews for a library app.', one('experience', 'Library interviews', 'Ran five user interviews for a library app.', ['library', 'interviews']))
    await note(u, 'Actually it was three interviews, not five.', one('experience', 'Correction', 'Three interviews, not five.', ['interviews'], { match_id: 'e1', uncertain: true }))
    const [item] = await items(u)
    expect(item).toMatchObject({ status: 'needs_review', review_reason: 'conflict' })
    expect((await rpc(u, 'memory_for', { p_purpose: 'question' })).items).toEqual([])
    await rpc(u, 'memory_item_update', { p_item_id: item.id, p_patch: { summary: 'Ran three user interviews for a library app.', status: 'active' } })
    const d = await question(u)
    expect(d.prompt).toContain('Ran three user interviews')
    expect(d.prompt).not.toContain('Ran five user interviews')
  })

  test('a plan reported done is paused, then becomes an experience when confirmed', async () => {
    const u = await createUser()
    await note(u, 'I plan to build a portfolio site.', one('idea', 'Portfolio site', 'Plans to build a portfolio site.', ['portfolio']))
    await note(u, 'I finished the portfolio site.', one('experience', 'Portfolio done', 'Finished the portfolio site.', ['portfolio'], { match_id: 'e1' }))
    const [item] = await items(u)
    expect(item).toMatchObject({ kind: 'idea', status: 'needs_review', review_reason: 'plan_done' })
    expect((await rpc(u, 'memory_for', { p_purpose: 'prep' })).items).toEqual([])
    await rpc(u, 'memory_item_update', { p_item_id: item.id, p_patch: { summary: 'Finished the portfolio site.', kind: 'experience', status: 'active' } })
    expect((await rpc(u, 'memory_for', { p_purpose: 'prep' })).items).toEqual([expect.objectContaining({ kind: 'experience', reviewReason: null, summary: 'Finished the portfolio site.' })])
  })

  test('a weakness judged wrong can be muted for 14 days and brought back; repeats of one question count once', async () => {
    const u = await createUser()
    const d1 = await question(u)
    await answer(u, d1.session.id, LIBRARY_ANSWER)
    // The same question again (a repeat) with the same weakness adds no second piece of evidence.
    await sql(`with s as (insert into interview_sessions (user_id, day, question_id, mode, is_repeat, practice_index, status, submitted_at, credited_day)
        select user_id, day - 3, question_id, 'mock', true, 2, 'submitted', now() - interval '3 days', day - 3 from interview_sessions where id = $1 returning id, user_id),
      e as (insert into interview_evaluations (user_id, session_id, status) select user_id, id, 'valid' from s returning id, user_id)
      insert into evaluation_weaknesses (user_id, evaluation_id, tag, state, evidence_quote) select user_id, id, 'no_conclusion_first', 'present', 'x' from e`, [d1.session.id])
    expect(await sql(`select count(*)::int n from interview_evaluations where user_id = $1 and status = 'valid'`, [u.userId])).toEqual([{ n: 2 }])
    expect((await rpc(u, 'memory_performance')).weaknesses).toEqual([])
    await nextDay(u)
    const d2 = await question(u)
    await answer(u, d2.session.id, LIBRARY_ANSWER)
    expect((await rpc(u, 'memory_performance')).weaknesses).toEqual([expect.objectContaining({ tag: 'no_conclusion_first', count: 2 })])
    const muted = await rpc(u, 'memory_mute_weakness', { p_tag: 'no_conclusion_first', p_mute: true })
    expect(muted.weaknesses).toEqual([])
    expect(muted.muted).toEqual([expect.objectContaining({ tag: 'no_conclusion_first' })])
    await nextDay(u)
    expect((await question(u)).prompt).not.toContain('Practice focus')
    expect((await rpc(u, 'memory_mute_weakness', { p_tag: 'no_conclusion_first', p_mute: false })).weaknesses).toHaveLength(1)
  })

  test('an answer item nobody reviewed for 30 days stops shaping questions', async () => {
    const u = await createUser()
    const d = await question(u)
    await answer(u, d.session.id, LIBRARY_ANSWER)
    await memory(u, LIBRARY)
    expect((await rpc(u, 'memory_for', { p_purpose: 'question' })).items).toHaveLength(1)
    await sql(`update memory_items set created_at = now() - interval '31 days' where user_id = $1`, [u.userId])
    expect((await rpc(u, 'memory_for', { p_purpose: 'question' })).items).toEqual([])
  })

  test('with memory switched off, practice goes on as before memory, and nothing is used', async () => {
    const u = await createUser()
    await note(u, 'Last term I built a Unity rhythm game.', RHYTHM)
    await sql(`update profiles set use_memory = false where user_id = $1`, [u.userId])
    const d = await question(u)
    expect(d.prompt).not.toContain('<memories>')
    expect(d.session.prepCard.materials).toEqual([])
    const a = await answer(u, d.session.id, 'Last term I built a Unity rhythm game with two classmates. I wrote the beat-judging code that checks whether the player presses on time, and we showed the game at the student showcase at the end of the term.')
    expect(a.advicePrompt).not.toContain('<memory>')
    expect(a.view.memoryUsed).toEqual([])
  })
})

describe('review 2026-11-19: B1 finished plans, B2 old answer facts', () => {
  test('B1: confirming a finished plan saves the checked current text and folds the fact in; the next question reads only that', async () => {
    const u = await createUser()
    await note(u, 'I plan to build a portfolio website. Nothing is built yet.', one('idea', 'Portfolio site', 'Plans to build a portfolio website. Nothing is built yet.', ['portfolio']))
    const done = await note(u, 'Finished the portfolio website last week.', one('experience', 'Portfolio done', 'Finished the portfolio website last week.', ['portfolio'], { match_id: 'e1' }))
    const [item] = await items(u)
    expect(item).toMatchObject({ status: 'needs_review', review_reason: 'plan_done' })
    await rpc(u, 'memory_item_update', { p_item_id: item.id, p_patch: { summary: 'Built a portfolio website for my game projects last week.',
      kind: 'experience', status: 'active', absorbFacts: [done.id] } })
    const [now] = await items(u)
    expect(now).toMatchObject({ kind: 'experience', status: 'active', review_reason: null, facts: [] })
    expect(await sql(`select count(*)::int n from memory_item_sources where item_id = $1`, [item.id])).toEqual([{ n: 2 }])
    const d = await question(u)
    expect(d.prompt).toContain('Built a portfolio website for my game projects last week.')
    expect(d.prompt).not.toContain('Nothing is built yet')
    expect(d.session.prepCard.materials[0].summary).not.toContain('Nothing is built yet')
  })

  test('B1: the database refuses to bring back a paused item without its checked text', async () => {
    const u = await createUser()
    await note(u, 'I plan to build a portfolio website. Nothing is built yet.', one('idea', 'Portfolio site', 'Plans a portfolio website. Nothing is built yet.', ['portfolio']))
    await note(u, 'Finished it.', one('experience', 'Done', 'Finished the portfolio website.', ['portfolio'], { match_id: 'e1' }))
    const [item] = await items(u)
    const r = await u.client.rpc('memory_item_update', { p_item_id: item.id, p_patch: { kind: 'experience', status: 'active' } })
    expect(r.error?.code).toBe('HC400')
    expect((await items(u))[0]).toMatchObject({ status: 'needs_review', review_reason: 'plan_done' })
    // Disabling a paused item needs no text.
    await rpc(u, 'memory_item_update', { p_item_id: item.id, p_patch: { status: 'disabled' } })
  })

  test('B1: absorbFacts is checked: only this item\'s own facts, as a list of strings', async () => {
    const u = await createUser()
    await note(u, 'I plan to build a portfolio website.', one('idea', 'Portfolio site', 'Plans a portfolio website.', ['portfolio']))
    const [item] = await items(u)
    const bad = async (absorbFacts: unknown) => { try { await rpc(u, 'memory_item_update', { p_item_id: item.id, p_patch: { absorbFacts } }); return null } catch (e) { return (e as { code?: string }).code } }
    expect(await bad('x')).toBe('HC400')
    expect(await bad([1])).toBe('HC400')
    expect(await bad([randomUUID()])).toBeNull()
  })

  test('B2: an answer fact nobody reviewed for 30 days stops shaping questions, even on an item the user wrote', async () => {
    const u = await createUser()
    await note(u, 'I ran user interviews for a library app.', one('experience', 'Library interviews', 'Ran user interviews for a library app.', ['library']))
    const src = await sql<{ id: string }>(`insert into memory_sources (user_id, kind, body) values ($1, 'answer', 'We also tested it with ten students.') returning id`, [u.userId])
    await memory(u, one('experience', 'Tested', 'Tested it with ten students.', ['library'], { match_id: 'e1' }), src[0].id)
    expect((await rpc(u, 'memory_for', { p_purpose: 'question' })).items[0].facts).toHaveLength(1)
    await sql(`update memory_sources set created_at = now() - interval '31 days' where id = $1`, [src[0].id])
    expect((await rpc(u, 'memory_for', { p_purpose: 'question' })).items[0].facts).toEqual([])
    expect((await rpc(u, 'memory_for', { p_purpose: 'prep' })).items[0].facts).toEqual([])
    // Once confirmed, its age does not matter.
    const [item] = await items(u)
    await rpc(u, 'memory_fact_update', { p_item_id: item.id, p_source_id: src[0].id, p_action: 'confirm' })
    expect((await rpc(u, 'memory_for', { p_purpose: 'question' })).items[0].facts).toHaveLength(1)
  })
})
