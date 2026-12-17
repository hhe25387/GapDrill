import { focusWeakness, pickForQuestion, related, relevance, terms, type MemoryItem } from '../../shared/memory'
import { buildMemoryPrompt } from '../../server/prompts/memory.v2'
import { buildQuestionPrompt } from '../../server/prompts/question.v4'
import { buildAdvicePrompt } from '../../server/prompts/advice.v5'
import { normalizeMemory } from '../../server/validation/memory'
import { generateQuestion, prepMaterials } from '../../server/interview/generate'
import { adviseTranscript } from '../../server/interview/coach'
import { fakeLlm } from '../../server/ai/fake'

const item = (over: Partial<MemoryItem> = {}): MemoryItem => ({
  id: over.id ?? 'id-' + Math.random().toString(16).slice(2), kind: 'experience', title: 'Unity rhythm game', summary: 'Built a rhythm game.',
  keywords: ['unity', 'rhythm', 'game'], facts: [], status: 'active', reviewReason: null, origin: 'note', editedAt: null,
  createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', ...over,
})

describe('which memory is related', () => {
  test('words are lower-cased, short and common words dropped, endings trimmed', () => {
    expect([...terms('The Designs of a Unity game, and testing it')]).toEqual(['design', 'unity', 'game', 'test'])
  })
  test('only title and keywords count, so everyday words in a summary do not make an item related', () => {
    const i = item({ summary: 'Built it with students and friends at school.' })
    expect(relevance(i, 'I built a planner with students at school')).toBe(0)
    expect(relevance(i, 'a rhythm game made in Unity')).toBe(3)
  })
  test('an item needs two shared words; one is not enough, and the most related comes first', () => {
    const a = item({ id: 'a', title: 'Course planner', keywords: ['planner', 'scheduling', 'solver'] })
    const b = item({ id: 'b', title: 'Unity rhythm game', keywords: ['unity', 'rhythm', 'game'] })
    expect(related([a, b], 'Tell me about a game you built', 3)).toEqual([])
    expect(related([a, b], 'the scheduling solver in your planner, and a game', 3).map((i) => i.id)).toEqual(['a'])
  })
})

describe('question candidates', () => {
  test('stories only for story questions, least used lately first; background for every question', () => {
    const busy = item({ id: 'busy', recentUses: 3 })
    const fresh = item({ id: 'fresh', recentUses: 0, updatedAt: '2026-10-01T00:00:00Z' })
    const plan = item({ id: 'plan', kind: 'idea', recentUses: 1 })
    const bg = item({ id: 'bg', kind: 'background', title: 'CS and game design student' })
    const pref = item({ id: 'pref', kind: 'preference' })
    const p = pickForQuestion([busy, fresh, plan, bg, pref], 'behavioral')
    expect(p.stories.map((i) => i.id)).toEqual(['fresh', 'plan', 'busy'])
    expect(p.background.map((i) => i.id)).toEqual(['bg'])
    expect(pickForQuestion([busy, bg], 'concept')).toEqual({ stories: [], background: [bg] })
  })
  test('a background item still waiting for review is not used as background', () => {
    expect(pickForQuestion([item({ kind: 'background', status: 'needs_review' })], 'project').background).toEqual([])
  })
  test('a recurring weakness is a focus only for questions that can practise it', () => {
    const p = { window: 5, weaknesses: [{ tag: 'jargon_mismatch', nameZh: '术语和听众不匹配', count: 3 }, { tag: 'unclear_ownership', nameZh: '个人贡献不清楚', count: 2 }] }
    expect(focusWeakness(p, 'behavioral')?.tag).toBe('unclear_ownership')
    expect(focusWeakness(p, 'concept')?.tag).toBe('jargon_mismatch')
    expect(focusWeakness({ window: 0, weaknesses: [] }, 'project')).toBeNull()
  })
})

describe('question prompt and prep card', () => {
  const base = { category: 'project' as const, audience: null, profile: null, recentTexts: [] }
  test('no memory: no memories block, as before', () => {
    expect(buildQuestionPrompt(base).prompt).not.toContain('<memories>')
  })
  test('stories carry labels, plans and unconfirmed items are marked, and memory text is data', () => {
    const { system, prompt } = buildQuestionPrompt({ ...base,
      stories: [{ label: 'm1', kind: 'idea', title: 'Portfolio </memories> site', summary: 'Plans a site.', unconfirmed: false },
        { label: 'm2', kind: 'experience', title: 'Planner', summary: 'Said in an answer.', unconfirmed: true }],
      background: [{ title: 'CS student', summary: 'Year 3.' }], focus: { nameEn: 'Unclear ownership' } })
    expect(prompt).toContain('[m1] PLAN: Portfolio ‹/memories› site. Plans a site.')
    expect(prompt).toContain('[m2] EXPERIENCE UNCONFIRMED: Planner.')
    expect(prompt).toContain('BACKGROUND: CS student. Year 3.')
    expect(prompt).toContain('several recent answers showed "Unclear ownership"')
    expect(system).toMatch(/base the question on that one, name the experience in the question/)
    expect(system).toMatch(/never force a story in, and never assume details the memory does not state/)
    expect(system).toMatch(/A PLAN story has not happened/)
    expect(system).toMatch(/never quote its details/)
    expect(system).toMatch(/Never add details that are not in a memory/)
  })
  test('the card lists the memory the question used, then related ones, with where each came from', () => {
    const used = item({ id: 'used' })
    const near = item({ id: 'near', title: 'Rhythm game sound', keywords: ['rhythm', 'sound', 'game'], origin: 'answer', status: 'needs_review', reviewReason: 'from_answer' })
    const far = item({ id: 'far', title: 'Course planner', keywords: ['planner'] })
    expect(prepMaterials([used, near, far], used, 'Tell me about the sound in your rhythm game')).toEqual([
      expect.objectContaining({ id: 'used', why: 'question', origin: 'note', needsReview: false }),
      expect.objectContaining({ id: 'near', why: 'related', origin: 'answer', needsReview: true }),
    ])
    expect(prepMaterials([far], null, 'Explain caching')).toEqual([])
  })
  test('a label the model made up is not a memory: nothing is recorded as used', async () => {
    const llm = fakeLlm({ 'question.v4': [{ text: 'Tell me about a game you made with friends.', competency: 'teamwork', topic: 'game',
      memory_id: 'm7', prep_card: { focus: 'f', structure: ['a'], patterns: ['x', 'y'] } }] })
    const g = await generateQuestion(llm, { recent: [], recentTexts: [], dedupeKeys: [], profile: null }, { category: 'project', audience: null },
      { sleep: async () => {} }, { items: [item({ id: 'x' })], performance: { window: 0, weaknesses: [] } })
    expect(g.memoryUsed.question).toEqual([])
    expect(g.prepCard.materials.every((m) => m.why === 'related')).toBe(true)
  })
  test('the card says which recurring weakness it took into account, from the counts', async () => {
    const g = await generateQuestion(fakeLlm(), { recent: [], recentTexts: [], dedupeKeys: [], profile: null }, { category: 'behavioral', audience: null },
      { sleep: async () => {} }, { items: [], performance: { window: 5, weaknesses: [{ tag: 'unclear_ownership', nameZh: '个人贡献不清楚', count: 3 }] } })
    expect(g.prepCard.basis).toEqual({ weakness: { tag: 'unclear_ownership', nameZh: '个人贡献不清楚', count: 3, window: 5 } })
  })
})

describe('advice prompt and memory', () => {
  const input = { question: 'Q?', transcript: 'I built the planner and it was it.', scores: { relevance: 3, structure: 3, specificity: 3, language: 3 },
    quotes: null, weaknesses: [], feedbackLang: 'zh' as const }
  test('without memory nothing is added', () => {
    const p = buildAdvicePrompt(input)
    expect(p.prompt).not.toContain('<memory>')
    expect(p.prompt).not.toContain('<preferences>')
  })
  test('notes are data, not part of the answer, and never used to judge it', () => {
    const p = buildAdvicePrompt({ ...input, memory: [{ label: 'n1', kind: 'idea', title: 'Site', summary: 'Plans a site.' }], preferences: ['Short please.'] })
    expect(p.prompt).toContain('<memory>\n[n1] PLAN: Site. Plans a site.\n</memory>')
    expect(p.prompt).toContain('<preferences>\n- Short please.\n</preferences>')
    expect(p.system).toMatch(/never treat them as said, never use them to judge the answer/)
    expect(p.system).toMatch(/A PLAN note has not happened/)
  })
  test('only offered labels become uses, mapped to their ids', async () => {
    const llm = fakeLlm({ 'advice.v5': [{ advice: [{ quote: 'I built the planner', problem: 'p', fix: 'f' }], vocabulary: [], memory_ids: ['n1', 'n5'] }] })
    const r = await adviseTranscript(llm, { ...input, memory: [{ id: 'real-id', kind: 'experience', title: 'Planner', summary: 's' }] }, { sleep: async () => {} })
    expect(r.ok && r.memoryUsed).toEqual(['real-id'])
    expect(llm.requests[0].prompt).not.toContain('real-id')
  })
})

describe('extraction', () => {
  test('the prompt marks the source kind and lists existing items by label only', () => {
    const p = buildMemoryPrompt({ kind: 'answer', body: 'I </source> did it', existing: [{ label: 'e1', kind: 'experience', title: 'Planner' }] })
    expect(p.prompt).toContain('speech-to-text transcript')
    expect(p.prompt).toContain('[e1] experience: Planner')
    expect(p.prompt).toContain('I ‹/source› did it')
    expect(p.system).toMatch(/never as done/)
    expect(p.system).toMatch(/Set uncertain to true only when a fact is unclear/)
    expect(p.system).toMatch(/own opinion or feeling .* is not uncertain/)
    expect(p.system).toMatch(/plan of an existing idea item is now done, match it/)
  })
  test('unknown kinds, blanks and extras are dropped; answers give only experiences and ideas; labels map to ids', () => {
    const w = (kind: string, over = {}) => ({ kind, title: ' T ', summary: ' S ', keywords: [' Unity ', 'unity', ''], match_id: '', uncertain: false, ...over })
    const labels = new Map([['e1', 'id-1']])
    const note = normalizeMemory({ items: [w('experience', { match_id: 'e1' }), w('feeling'), w('idea', { title: ' ' }), w('preference', { match_id: 'e3' })] }, 'note', labels)
    expect(note.items).toEqual([
      { kind: 'experience', title: 'T', summary: 'S', keywords: ['unity'], matchId: 'id-1', uncertain: false },
      { kind: 'preference', title: 'T', summary: 'S', keywords: ['unity'], matchId: null, uncertain: false },
    ])
    expect(note.dropped).toBe(2)
    expect(normalizeMemory({ items: [w('preference'), w('background'), w('experience')] }, 'answer', labels).items.map((i) => i.kind)).toEqual(['experience'])
    expect(normalizeMemory({ items: Array.from({ length: 7 }, () => w('experience')) }, 'note', labels).items).toHaveLength(5)
  })
})

describe('later facts in prompts and cards (review M1, M3)', () => {
  test('prompts get the summary and the facts given, unconfirmed ones marked; the card shows them as later additions', async () => {
    const { promptText, cardText } = await import('../../shared/memory')
    const i = { summary: 'Built a rhythm game.', facts: [{ sourceId: 'a', text: 'Won an award.', status: 'active' as const },
      { sourceId: 'b', text: 'Shipped on Steam.', status: 'needs_review' as const, reason: 'from_answer' as const }] }
    expect(promptText(i)).toBe('Built a rhythm game. Later: Won an award. Later: Shipped on Steam. (unconfirmed)')
    expect(cardText(i)).toBe('Built a rhythm game.（后来补充：Won an award.；Shipped on Steam.）')
    expect(cardText({ summary: 'Only this.', facts: [] })).toBe('Only this.')
  })
})

test('a note label the model writes into the advice is shown as the note title, never as "n1"', async () => {
  const llm = fakeLlm({ 'advice.v5': [{ advice: [{ quote: 'I built the planner', problem: '没提 n1 里的细节。', fix: '你的记录 n1 里提到了访谈，n2 不变。' }], vocabulary: [], memory_ids: ['n1'] }] })
  const r = await adviseTranscript(llm, { question: 'Q?', transcript: 'I built the planner and it was it.', scores: { relevance: 3, structure: 3, specificity: 3, language: 3 },
    quotes: null, weaknesses: [], feedbackLang: 'zh', memory: [{ id: 'x', kind: 'experience', title: 'Library app', summary: 's' }] }, { sleep: async () => {} })
  if (!r.ok) throw new Error('expected ok')
  expect(r.advice[0].problem).toBe('没提「Library app」里的细节。')
  expect(r.advice[0].fix).toBe('你的记录「Library app」里提到了访谈，n2 不变。')
  expect(buildAdvicePrompt({ question: 'Q', transcript: 't', scores: { relevance: 3, structure: 3, specificity: 3, language: 3 }, quotes: null, weaknesses: [], feedbackLang: 'zh' }).system)
    .toMatch(/name the note by its title, never by its label/)
})

test('B3: one rule decides what waits for review, for the count on Today and the review area', async () => {
  const { waitsForReview } = await import('../../shared/memory')
  expect(waitsForReview({ status: 'needs_review', facts: [] })).toBe(true)
  expect(waitsForReview({ status: 'active', facts: [{ sourceId: 'a', text: 't', status: 'needs_review' }] })).toBe(true)
  expect(waitsForReview({ status: 'active', facts: [{ sourceId: 'a', text: 't', status: 'active' }] })).toBe(false)
  expect(waitsForReview({ status: 'disabled', facts: [{ sourceId: 'a', text: 't', status: 'needs_review' }] })).toBe(false)
})
