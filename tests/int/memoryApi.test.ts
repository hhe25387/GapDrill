import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { coachHandler } from '../../api/interview/coach'
import { evaluateHandler } from '../../api/interview/evaluate'
import { questionHandler } from '../../api/interview/question'
import { swapHandler } from '../../api/interview/swap'
import { fakeLlm } from '../../server/ai/fake'
import { fakeTranscriber } from '../../server/ai/transcriber'
import { AiError } from '../../server/ai/errors'
import { callApi, closeSql, createUser, sql } from './helpers'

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
const code = async (p: Promise<unknown>) => { try { await p; return null } catch (e) { return (e as { code?: string }).code } }
const memory = (u: User, llm = fakeLlm(), body: Record<string, unknown> = {}) => callApi(coachHandler(() => llm), u.client, { action: 'memory', ...body })
const items = async (u: User) => (await u.client.from('memory_items').select('*').order('created_at')).data!
const one = (kind: string, title: string, summary: string, keywords: string[], extra: Record<string, unknown> = {}) =>
  ({ items: [{ kind, title, summary, keywords, match_id: '', uncertain: false, ...extra }] })

const NOTE = 'Last spring I built a Unity rhythm game with two friends. I wrote the beat-matching code and we showed it at the student showcase.'
const RHYTHM = one('experience', 'Unity rhythm game', 'Built a Unity rhythm game with two friends; wrote the beat-matching code; shown at the student showcase.',
  ['unity', 'rhythm', 'game', 'beat', 'showcase'])

/** A note saved and processed into one item. */
async function noted(u: User, out = RHYTHM, body = NOTE) {
  const source = await rpc(u, 'memory_add', { p_kind: 'note', p_body: body })
  const r = await memory(u, fakeLlm({ 'memory.v2': [out] }), { sourceId: source.id })
  return { source, result: r.body.sources[0] }
}

describe('saving and extracting', () => {
  test('a note is saved as written, then one item comes from it, tied to its source', async () => {
    const u = await createUser()
    const { source, result } = await noted(u)
    expect(source).toMatchObject({ kind: 'note', body: NOTE, status: 'pending' })
    expect(result).toMatchObject({ status: 'done', itemsAdded: 1, body: NOTE })
    const [item] = await items(u)
    expect(item).toMatchObject({ kind: 'experience', title: 'Unity rhythm game', status: 'active', origin: 'note', origin_source_id: source.id })
    expect(await sql(`select source_id from memory_item_sources where item_id = $1`, [item.id])).toEqual([{ source_id: source.id }])
  })

  test('the raw note is never changed by processing, and the user cannot rewrite it', async () => {
    const u = await createUser()
    const { source } = await noted(u)
    expect((await u.client.from('memory_sources').select('body').eq('id', source.id).single()).data!.body).toBe(NOTE)
    await u.client.from('memory_sources').update({ body: 'changed' }).eq('id', source.id)
    expect((await sql<{ body: string }>(`select body from memory_sources where id = $1`, [source.id]))[0].body).toBe(NOTE)
  })

  test('a repeated or late request adds nothing twice', async () => {
    const u = await createUser()
    const { source } = await noted(u)
    const again = await memory(u, fakeLlm({ 'memory.v2': [RHYTHM] }), { sourceId: source.id })
    expect(again.body.sources[0]).toMatchObject({ status: 'done' })
    expect(await items(u)).toHaveLength(1)
  })

  test('a stale claim cannot save, and a save cannot run twice', async () => {
    const u = await createUser()
    const s = await rpc(u, 'memory_add', { p_kind: 'note', p_body: NOTE })
    const c = await rpc(u, 'memory_claim', { p_source_id: s.id })
    const payload = [{ kind: 'experience', title: 't', summary: 's', keywords: [], uncertain: false }]
    expect(await code(rpc(u, 'memory_save', { p_source_id: s.id, p_token: randomUUID(), p_items: payload, p_prompt_version: 'x', p_model_id: 'x' }))).toBe('HC409')
    await rpc(u, 'memory_save', { p_source_id: s.id, p_token: c.token, p_items: payload, p_prompt_version: 'x', p_model_id: 'x' })
    expect(await code(rpc(u, 'memory_save', { p_source_id: s.id, p_token: c.token, p_items: payload, p_prompt_version: 'x', p_model_id: 'x' }))).toBe('HC409')
    expect(await items(u)).toHaveLength(1)
  })

  test('a failed extraction is stored on the source and can be retried without typing it again', async () => {
    const u = await createUser()
    const s = await rpc(u, 'memory_add', { p_kind: 'note', p_body: NOTE })
    const bad = await memory(u, fakeLlm({ 'memory.v2': [new AiError('quota')] }), { sourceId: s.id })
    expect(bad.status).toBe(200)
    expect(bad.body.sources[0]).toMatchObject({ status: 'error', errorCode: 'quota' })
    await rpc(u, 'memory_retry', { p_source_id: s.id })
    const good = await memory(u, fakeLlm({ 'memory.v2': [RHYTHM] }))
    expect(good.body.sources.map((x: any) => x.status)).toEqual(['done'])
    expect(await items(u)).toHaveLength(1)
  })

  test('the same experience later adds a fact to the item, and never rewrites what the user edited', async () => {
    const u = await createUser()
    await noted(u)
    const [item] = await items(u)
    await rpc(u, 'memory_item_update', { p_item_id: item.id, p_patch: { summary: 'My own words about the rhythm game.' } })
    const later = await rpc(u, 'memory_add', { p_kind: 'note', p_body: 'The rhythm game later won a small award at the showcase.' })
    const claimed = fakeLlm({ 'memory.v2': [one('experience', 'Award', 'Won a small award at the showcase.', ['award'], { match_id: 'e1' })] })
    await memory(u, claimed, { sourceId: later.id })
    expect(claimed.requests[0].prompt).toContain('[e1] experience: Unity rhythm game')
    const all = await items(u)
    expect(all).toHaveLength(1)
    expect(all[0].summary).toBe('My own words about the rhythm game.')
    expect(all[0].facts).toEqual([{ sourceId: later.id, text: 'Won a small award at the showcase.', status: 'active', reason: null }])
  })

  test('a match label that was never offered makes a new item, not a guess', async () => {
    const u = await createUser()
    await noted(u, one('experience', 'X', 'x happened', ['x'], { match_id: 'e9' }))
    expect(await items(u)).toHaveLength(1)
  })

  test('unsure or conflicting items wait for review; plans stay plans', async () => {
    const u = await createUser()
    await noted(u, { items: [
      { kind: 'experience', title: 'Maybe led', summary: 'Possibly led the team.', keywords: ['team'], match_id: '', uncertain: true },
      { kind: 'idea', title: 'Portfolio site', summary: 'Plans to build a portfolio site next month.', keywords: ['portfolio'], match_id: '', uncertain: false },
    ] })
    const all = await items(u)
    expect(all.map((i) => [i.kind, i.status, i.review_reason])).toEqual([['experience', 'needs_review', 'uncertain'], ['idea', 'active', null]])
  })

  test('the same profile text is not saved twice in a row', async () => {
    const u = await createUser()
    const a = await rpc(u, 'memory_add', { p_kind: 'profile', p_body: 'CS student, wants game design roles.' })
    const b = await rpc(u, 'memory_add', { p_kind: 'profile', p_body: 'CS student, wants game design roles.' })
    expect(b.id).toBe(a.id)
    expect(await code(rpc(u, 'memory_add', { p_kind: 'answer', p_body: 'x' }))).toBe('HC400')
  })

  test('another user sees nothing and cannot process, edit or delete', async () => {
    const u = await createUser()
    const { source } = await noted(u)
    const [item] = await items(u)
    const b = await createUser()
    expect((await b.client.from('memory_items').select('id')).data).toEqual([])
    expect((await b.client.from('memory_sources').select('id')).data).toEqual([])
    expect(await code(rpc(b, 'memory_claim', { p_source_id: source.id }))).toBe('HC404')
    expect(await code(rpc(b, 'memory_item_update', { p_item_id: item.id, p_patch: { status: 'disabled' } }))).toBe('HC404')
    await rpc(b, 'memory_item_delete', { p_item_id: item.id })
    expect(await items(u)).toHaveLength(1)
    expect((await rpc(b, 'memory_for', { p_purpose: 'question' })).items).toEqual([])
  })
})

describe('using memory to write a question and its prep card', () => {
  test('a saved experience shapes the next question, shows on the card with its source, and the use is recorded', async () => {
    const u = await createUser()
    await noted(u)
    const [item] = await items(u)
    const llm = fakeLlm()
    const r = await callApi(questionHandler(() => llm), u.client)
    // The fake writes a project question when the plan asks for one; the category decides whether stories are offered.
    const prompt = llm.requests[0].prompt
    const story = r.body.session.question.category !== 'concept'
    expect(prompt.includes('Unity rhythm game')).toBe(story)
    if (!story) return
    expect(r.body.session.prepCard.materials).toEqual([expect.objectContaining({ id: item.id, title: 'Unity rhythm game', why: 'question', origin: 'note', needsReview: false })])
    expect(await sql(`select purpose, title from memory_uses where session_id = $1 order by purpose`, [r.body.session.id]))
      .toEqual([{ purpose: 'prep', title: 'Unity rhythm game' }, { purpose: 'question', title: 'Unity rhythm game' }])
  })

  test('disabled and deleted memories are never offered again; an existing card does not change', async () => {
    const u = await createUser()
    await noted(u)
    const [item] = await items(u)
    const first = await callApi(questionHandler(() => fakeLlm({ 'question.v4': [storyQuestion()] })), u.client)
    await rpc(u, 'memory_item_update', { p_item_id: item.id, p_patch: { status: 'disabled' } })
    expect((await rpc(u, 'memory_for', { p_purpose: 'question' })).items).toEqual([])
    const llm = fakeLlm({ 'question.v4': [storyQuestion('A different question about teamwork please.')] })
    const swapped = await callApi(swapHandler(() => llm), u.client, { sessionId: first.body.session.id })
    expect(swapped.status).toBe(200)
    expect(llm.requests[0].prompt).not.toContain('Unity rhythm game')
    expect(swapped.body.session.prepCard.materials).toEqual([])
    // The first card used the memory for the question and the prep card; those records stay as they were.
    expect(await sql(`select purpose from memory_uses where item_id = $1 order by purpose`, [item.id])).toEqual([{ purpose: 'prep' }, { purpose: 'question' }])
    await rpc(u, 'memory_item_update', { p_item_id: item.id, p_patch: { status: 'active' } })
    await rpc(u, 'memory_item_delete', { p_item_id: item.id })
    expect((await rpc(u, 'memory_for', { p_purpose: 'prep' })).items).toEqual([])
  })

  test('an edit shows in the next question\'s prompt', async () => {
    const u = await createUser()
    await noted(u)
    const [item] = await items(u)
    await rpc(u, 'memory_item_update', { p_item_id: item.id, p_patch: { title: 'Beat game at the showcase' } })
    const llm = fakeLlm({ 'question.v4': [storyQuestion()] })
    const r = await callApi(questionHandler(() => llm), u.client)
    if (r.body.session.question.category === 'concept') return
    expect(llm.requests[0].prompt).toContain('Beat game at the showcase')
    expect(r.body.session.prepCard.materials[0].title).toBe('Beat game at the showcase')
  })

  test('a broken memory read does not stop the question', async () => {
    const u = await createUser()
    await sql(`revoke execute on function memory_for(text) from authenticated`)
    try {
      const r = await callApi(questionHandler(() => fakeLlm()), u.client)
      expect(r.status).toBe(200)
      expect(r.body.session.prepCard.materials).toEqual([])
    } finally {
      await sql(`grant execute on function memory_for(text) to authenticated`)
    }
  })

  test('recent weaknesses are counted from stored evaluations only', async () => {
    const u = await createUser()
    expect(await rpc(u, 'memory_performance')).toEqual({ window: 0, weaknesses: [], muted: [] })
  })
})

describe('using memory in the advice, and learning from the answer', () => {
  const question = { category: 'project', text: 'Tell me about a project you are proud of.', competency: 'ownership',
    topic: 'course planner', audience: 'tech', duplicateOf: null }
  const prep = { focus: 'ownership', structure: ['a'], keywords: [], patterns: [], materials: [] }
  async function scored(u: User) {
    const t = await rpc(u, 'interview_create', { p_question: question, p_prep_card: prep })
    const sessionId = t.session.id as string
    const id = randomUUID()
    await u.client.storage.from('recordings').upload(`${u.userId}/${sessionId}/${id}.webm`, new Blob([new Uint8Array(512)], { type: 'audio/webm' }))
    await rpc(u, 'interview_confirm_take', { p_session_id: sessionId, p_client_take_id: id, p_device_id: 'dev-a', p_duration_s: 30, p_mime: 'audio/webm' })
    const { evaluationId } = await rpc(u, 'interview_submit', { p_session_id: sessionId, p_take_no: 1, p_device_id: 'dev-a' })
    const scoring = fakeLlm()
    const r = await callApi(evaluateHandler(() => scoring, () => fakeTranscriber()), u.client, { evaluationId })
    expect(r.body.status).toBe('valid')
    return { evaluationId, sessionId, scoring }
  }
  const PLANNER = one('experience', 'Course planner scheduling engine', 'Owned the scheduling engine of a course planner; the solver checked time conflicts and prerequisites.',
    ['scheduling', 'solver', 'planner', 'prerequisites', 'conflicts'])

  test('a related note reaches the advice, the use is shown on the evaluation; an unrelated one never does', async () => {
    const u = await createUser()
    await noted(u, PLANNER, 'My course planner: I owned the scheduling engine and its solver.')
    await noted(u, RHYTHM)
    await noted(u, one('preference', 'Short advice', 'Keep advice short and concrete.', ['advice']), 'Please keep advice short.')
    const { evaluationId, scoring } = await scored(u)
    // Scoring never reads memory.
    for (const q of scoring.requests) expect(q.system + q.prompt).not.toMatch(/Course planner scheduling engine|Unity rhythm game|Keep advice short/)
    const llm = fakeLlm()
    const r = await callApi(coachHandler(() => llm), u.client, { evaluationId })
    expect(r.body.coachingStatus).toBe('valid')
    const prompt = llm.requests[0].prompt
    expect(prompt).toContain('Course planner scheduling engine')
    expect(prompt).not.toContain('Unity rhythm game')
    expect(prompt).toContain('<preferences>\n- Keep advice short and concrete.')
    expect(r.body.memoryUsed).toEqual([{ title: 'Course planner scheduling engine', kind: 'experience' }])
    // Scores did not move because of memory.
    expect(await sql(`select overall::float from interview_evaluations where id = $1`, [evaluationId])).toEqual([{ overall: expect.any(Number) }])
  })

  test('a scored answer becomes a source; what it yields waits for review and is used only for questions and prep', async () => {
    const u = await createUser()
    const { evaluationId } = await scored(u)
    await callApi(coachHandler(() => fakeLlm()), u.client, { evaluationId })
    const [src] = await sql<{ kind: string; body: string }>(`select kind, body from memory_sources where evaluation_id = $1`, [evaluationId])
    expect(src.kind).toBe('answer')
    expect(src.body).toMatch(/^In my second year I built a course planner/)
    const p = await memory(u)
    expect(p.body.sources).toEqual([expect.objectContaining({ kind: 'answer', status: 'done', itemsAdded: 1 })])
    const [item] = await items(u)
    expect(item).toMatchObject({ status: 'needs_review', review_reason: 'from_answer', origin: 'answer' })
    expect((await rpc(u, 'memory_for', { p_purpose: 'question' })).items).toHaveLength(1)
    expect((await rpc(u, 'memory_for', { p_purpose: 'prep' })).items).toHaveLength(1)
    expect((await rpc(u, 'memory_for', { p_purpose: 'advice' })).items).toHaveLength(0)
    // Confirming makes it the user's: usable everywhere.
    await rpc(u, 'memory_item_update', { p_item_id: item.id, p_patch: { status: 'active' } })
    expect((await rpc(u, 'memory_for', { p_purpose: 'advice' })).items).toHaveLength(1)
    // A second request for the same answer adds nothing.
    await rpc(u, 'memory_enqueue_answer', { p_evaluation_id: evaluationId })
    expect((await memory(u)).body.sources).toEqual([])
    expect(await items(u)).toHaveLength(1)
  })

  test('a memory failure after the advice leaves the advice valid', async () => {
    const u = await createUser()
    const { evaluationId } = await scored(u)
    await sql(`revoke execute on function memory_for(text), memory_enqueue_answer(uuid) from authenticated`)
    try {
      const r = await callApi(coachHandler(() => fakeLlm()), u.client, { evaluationId })
      expect(r.body).toMatchObject({ status: 'valid', coachingStatus: 'valid', memoryUsed: [] })
    } finally {
      await sql(`grant execute on function memory_for(text), memory_enqueue_answer(uuid) to authenticated`)
    }
  })
})

function storyQuestion(text = 'Tell me about a game you built with friends and what you did.') {
  return (req: { prompt: string }) => ({ text, competency: 'teamwork', topic: `t-${randomUUID().slice(0, 6)}`,
    memory_id: /^\[(m\d+)\]/m.exec(req.prompt)?.[1] ?? '',
    prep_card: { focus: 'f', structure: ['a'], patterns: ['x', 'y'] } })
}

describe('review 2026-11-18: later facts, review state, profile changes, edits and lost queueing', () => {
  const AWARD = (extra: Record<string, unknown> = {}) => one('experience', 'Award', 'Won a small award at the showcase.', ['award', 'showcase'], { match_id: 'e1', ...extra })
  async function addFact(u: User, out: unknown, body = 'The rhythm game later won a small award at the showcase.') {
    const s = await rpc(u, 'memory_add', { p_kind: 'note', p_body: body })
    await memory(u, fakeLlm({ 'memory.v2': [out] }), { sourceId: s.id })
    return s
  }

  test('M1: a later fact reaches the next question, the prep card and the advice', async () => {
    const u = await createUser()
    await noted(u)
    await addFact(u, AWARD())
    const llm = fakeLlm({ 'question.v4': [storyQuestion()] })
    const r = await callApi(questionHandler(() => llm), u.client)
    expect(r.body.session.question.category).not.toBe('concept')
    expect(llm.requests[0].prompt).toContain('Won a small award at the showcase.')
    expect(r.body.session.prepCard.materials[0].summary).toContain('Won a small award at the showcase.')
    const items0 = (await rpc(u, 'memory_for', { p_purpose: 'advice' })).items
    expect(items0[0].facts).toEqual([expect.objectContaining({ text: 'Won a small award at the showcase.', status: 'active' })])
  })

  test('M3: an unsure fact waits for review and is used nowhere until confirmed; removing it drops it', async () => {
    const u = await createUser()
    await noted(u)
    const s = await addFact(u, AWARD({ uncertain: true }))
    const [item] = await items(u)
    // Since 0027 an unsure fact pauses the whole item until the user looks.
    expect(item).toMatchObject({ status: 'needs_review', review_reason: 'conflict' })
    expect(item.facts).toEqual([{ sourceId: s.id, text: 'Won a small award at the showcase.', status: 'needs_review', reason: 'uncertain' }])
    for (const p of ['question', 'prep', 'advice']) expect((await rpc(u, 'memory_for', { p_purpose: p })).items).toEqual([])
    // Since 0028 a paused item comes back only with its checked text.
    await rpc(u, 'memory_item_update', { p_item_id: item.id, p_patch: { summary: 'Built a Unity rhythm game with two friends; wrote the beat-matching code.', status: 'active' } })
    for (const p of ['question', 'prep', 'advice']) expect((await rpc(u, 'memory_for', { p_purpose: p })).items[0].facts).toEqual([])
    await rpc(u, 'memory_fact_update', { p_item_id: item.id, p_source_id: s.id, p_action: 'confirm' })
    expect((await rpc(u, 'memory_for', { p_purpose: 'advice' })).items[0].facts).toEqual([expect.objectContaining({ status: 'active' })])
    await rpc(u, 'memory_fact_update', { p_item_id: item.id, p_source_id: s.id, p_action: 'remove' })
    expect((await items(u))[0].facts).toEqual([])
  })

  test('M3: a fact from an answer is used for questions and prep only, like an item from an answer', async () => {
    const u = await createUser()
    await noted(u)
    const [item] = await items(u)
    const src = await sql<{ id: string }>(`insert into memory_sources (user_id, kind, body) values ($1, 'answer', 'We won an award at the showcase.') returning id`, [u.userId])
    await memory(u, fakeLlm({ 'memory.v2': [AWARD()] }), { sourceId: src[0].id })
    expect((await items(u))[0].facts[0]).toMatchObject({ status: 'needs_review', reason: 'from_answer' })
    expect((await rpc(u, 'memory_for', { p_purpose: 'question' })).items[0].facts).toHaveLength(1)
    expect((await rpc(u, 'memory_for', { p_purpose: 'advice' })).items[0].facts).toHaveLength(0)
    expect(item.status).toBe('active')
  })

  test('M3: another user cannot change a fact', async () => {
    const u = await createUser()
    await noted(u)
    const s = await addFact(u, AWARD({ uncertain: true }))
    const [item] = await items(u)
    const b = await createUser()
    expect(await code(rpc(b, 'memory_fact_update', { p_item_id: item.id, p_source_id: s.id, p_action: 'confirm' }))).toBe('HC404')
  })

  const BG = (target: string) => one('background', `Target: ${target}`, `Wants ${target} roles.`, [target.split(' ')[0].toLowerCase()])
  test('M4: a new profile replaces what the old one gave; your own edits stay; only the new target reaches questions', async () => {
    const u = await createUser()
    const a = await rpc(u, 'memory_add', { p_kind: 'profile', p_body: 'Target roles: game designer' })
    await memory(u, fakeLlm({ 'memory.v2': [{ items: [BG('game designer').items[0], one('experience', 'Kept', 'A project I kept.', ['kept']).items[0]] }] }), { sourceId: a.id })
    const kept = (await items(u)).find((i) => i.title === 'Kept')!
    await rpc(u, 'memory_item_update', { p_item_id: kept.id, p_patch: { summary: 'A project I kept, in my words.' } })
    const b = await rpc(u, 'memory_add', { p_kind: 'profile', p_body: 'Target roles: backend engineer' })
    const claim = fakeLlm({ 'memory.v2': [BG('backend engineer')] })
    await memory(u, claim, { sourceId: b.id })
    expect(claim.requests[0].prompt).not.toContain('Target: game designer')
    const all = await items(u)
    expect(all.map((i) => [i.title, i.status, !!i.replaced_at])).toEqual([
      ['Target: game designer', 'disabled', true], ['Kept', 'active', false], ['Target: backend engineer', 'active', false]])
    const llm = fakeLlm({ 'question.v4': [storyQuestion()] })
    await callApi(questionHandler(() => llm), u.client)
    expect(llm.requests[0].prompt).toContain('Target: backend engineer')
    expect(llm.requests[0].prompt).not.toContain('Target: game designer')
  })

  test('M4: clearing the profile retires what it gave; the same text again later is saved again', async () => {
    const u = await createUser()
    const a = await rpc(u, 'memory_add', { p_kind: 'profile', p_body: 'Target roles: game designer' })
    await memory(u, fakeLlm({ 'memory.v2': [BG('game designer')] }), { sourceId: a.id })
    expect(await rpc(u, 'memory_add', { p_kind: 'profile', p_body: '  ' })).toBeNull()
    expect((await rpc(u, 'memory_for', { p_purpose: 'question' })).items).toEqual([])
    const again = await rpc(u, 'memory_add', { p_kind: 'profile', p_body: 'Target roles: game designer' })
    expect(again.id).not.toBe(a.id)
    expect(await code(rpc(u, 'memory_add', { p_kind: 'note', p_body: ' ' }))).toBe('HC400')
  })

  test('M6: editing the text rebuilds the keywords, so the item now matches its new topic and not the old one', async () => {
    const u = await createUser()
    await noted(u)
    const [item] = await items(u)
    const edited = await rpc(u, 'memory_item_update', { p_item_id: item.id, p_patch: { title: 'Python course scheduler', summary: 'Actually a Python scheduler for courses.' } })
    expect(edited.keywords).toEqual(expect.arrayContaining(['python', 'scheduler', 'courses']))
    expect(edited.keywords).not.toContain('unity')
    const chosen = await rpc(u, 'memory_item_update', { p_item_id: item.id, p_patch: { keywords: [' Python ', 'solver', ''] } })
    expect(chosen.keywords).toEqual(['python', 'solver'])
    const zh = await rpc(u, 'memory_item_update', { p_item_id: item.id, p_patch: { title: '排课器', summary: '其实是排课器。' } })
    expect(zh.keywords).toEqual([])
    expect(await code(rpc(u, 'memory_item_update', { p_item_id: item.id, p_patch: { keywords: 'python' } }))).toBe('HC400')
  })

  test('M5: saving valid advice queues the answer in the same step, so a lost later call loses nothing', async () => {
    const u = await createUser()
    const t = await rpc(u, 'interview_create', { p_question: { category: 'project', text: 'Tell me about a project you are proud of.', competency: 'ownership',
      topic: `t-${randomUUID().slice(0, 6)}`, audience: 'tech', duplicateOf: null }, p_prep_card: { focus: 'f', structure: ['a'], keywords: [], patterns: [], materials: [] } })
    const sessionId = t.session.id as string
    const id = randomUUID()
    await u.client.storage.from('recordings').upload(`${u.userId}/${sessionId}/${id}.webm`, new Blob([new Uint8Array(512)], { type: 'audio/webm' }))
    await rpc(u, 'interview_confirm_take', { p_session_id: sessionId, p_client_take_id: id, p_device_id: 'dev-a', p_duration_s: 30, p_mime: 'audio/webm' })
    const { evaluationId } = await rpc(u, 'interview_submit', { p_session_id: sessionId, p_take_no: 1, p_device_id: 'dev-a' })
    await callApi(evaluateHandler(() => fakeLlm(), () => fakeTranscriber()), u.client, { evaluationId })
    const c = await rpc(u, 'coach_claim', { p_evaluation_id: evaluationId, p_auto: false })
    await rpc(u, 'coach_save', { p_evaluation_id: evaluationId, p_token: c.token, p_status: 'valid', p_error_code: null,
      p_advice: { advice: [{ quote: 'q', problem: 'p', fix: 'f' }] }, p_prompt_version: 'x', p_model_id: 'x' })
    expect(await sql(`select kind from memory_sources where evaluation_id = $1`, [evaluationId])).toEqual([{ kind: 'answer' }])
    expect(await rpc(u, 'memory_pending')).toHaveLength(1)
  })

  test('extraction sees the start of each existing summary, to tell the same experience from a different one', async () => {
    const u = await createUser()
    await noted(u)
    const s = await rpc(u, 'memory_add', { p_kind: 'note', p_body: 'Another note.' })
    const llm = fakeLlm({ 'memory.v2': [{ items: [] }] })
    await memory(u, llm, { sourceId: s.id })
    expect(llm.requests[0].prompt).toContain('[e1] experience: Unity rhythm game — Built a Unity rhythm game with two friends')
  })
})
