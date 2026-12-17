// Small real-AI check of personal memory (docs/superpowers/specs/2026-11-18-personal-memory-design.md).
//   npm run eval:memory                 → real AI on eval/memory/samples.json (invented data), about 12 calls
//   LLM_PROVIDER=fake npm run eval:memory → checks the flow only
//   npm run eval:memory -- --extract   → eval/memory/extract.json, judged against expectations written in advance
//   npm run eval:memory -- --questions → the question prompt on fixed, confirmed memories (2 runs each)
//   npm run eval:memory -- --loop      → two rounds: notes → question → answer → review → next question and advice (about 10 calls)
// (memory.v2 and question.v4 were chosen this way on 2026-11-19 over memory.v1 and question.v3.)
// Every run is saved under its own id; nothing is overwritten.
// Runs extraction, question writing and advice in memory, the same functions the API uses, without a database.
// Writes eval/golden/results/<date>-memory.json (git-ignored) and prints everything to read by hand. Never prints keys.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { EMPTY_MEMORY, labelled, MEMORY_LIMITS, promptText, related, type MemoryContext, type MemoryItem, type Performance } from '../shared/memory'
import { WEAKNESS_TAGS, type Audience, type Category } from '../shared/interview'
import { getLlm, models, type Llm, type LlmRequest } from '../server/ai/index'
import { buildMemoryPrompt, MEMORY_PROMPT_VERSION } from '../server/prompts/memory.v2'
import { buildQuestionPrompt, QUESTION_PROMPT_VERSION } from '../server/prompts/question.v4'
import { normalizeQuestion, QuestionWire } from '../server/validation/question'
import { isPlainTurn, pickForQuestion, terms } from '../shared/memory'
import { MemoryWire, normalizeMemory } from '../server/validation/memory'
import { generateQuestion } from '../server/interview/generate'
import { adviseTranscript } from '../server/interview/coach'

type Samples = {
  notes: { id: string; kind: 'note' | 'answer'; body: string; expect: string }[]
  questions: { id: string; category: Category; audience: Audience | null; focus?: { tag: string; nameZh: string; count: number } }[]
  advice: { id: string; question: string; transcript: string; scores: Record<'relevance' | 'structure' | 'specificity' | 'language', number>; forceNote?: string; expect: string }[]
}
const samples: Samples = JSON.parse(readFileSync('eval/memory/samples.json', 'utf8'))
if (!process.env.ANTHROPIC_API_KEY && existsSync('.env.local')) process.loadEnvFile('.env.local')
const fake = process.env.LLM_PROVIDER === 'fake'
if (!fake && !process.env.ANTHROPIC_API_KEY) {
  console.error('Set ANTHROPIC_API_KEY in .env.local (or run with LLM_PROVIDER=fake).')
  process.exit(1)
}
const provider = getLlm()
const usage = { calls: 0, inputTokens: 0, outputTokens: 0 }
const llm: Llm = {
  async generate<T>(req: LlmRequest<T>) {
    const res = await provider.generate(req)
    usage.calls++
    usage.inputTokens += res.usage?.inputTokens ?? 0
    usage.outputTokens += res.usage?.outputTokens ?? 0
    return res
  },
}
const step = () => ({ deadlineMs: Date.now() + 120_000 })
const runId = new Date().toISOString().replace(/[:.]/g, '-')
const save = (mode: string, body: unknown) => {
  mkdirSync('eval/golden/results', { recursive: true })
  const file = `eval/golden/results/memory-${runId}-${mode}${process.env.LLM_PROVIDER === 'fake' ? '-fake' : ''}.json`
  writeFileSync(file, JSON.stringify({ runId, model: models().scoring, provider: process.env.LLM_PROVIDER || 'anthropic', usage, ...(body as object) }, null, 2))
  console.log(`\nusage: ${usage.calls} calls, ${usage.inputTokens} input + ${usage.outputTokens} output tokens\nresults: ${file}`)
}
const mode = process.argv.includes('--extract') ? 'extract' : process.argv.includes('--questions') ? 'questions' : process.argv.includes('--loop') ? 'loop' : 'chain'
if (mode === 'extract') await extractMode()
else if (mode === 'questions') await questionMode()
else if (mode === 'loop') await loopMode()
if (mode !== 'chain') process.exit(0)

type Check = { check: string; status: 'pass' | 'fail' | 'human'; detail?: string }
type ExtractCase = { id: string; kind: 'note' | 'answer'; body: string; human: string
  expect: { count?: number; kinds?: string[]; match?: string; uncertain?: boolean; forbid?: string[]; mustInclude?: string[]; englishKeywords?: boolean } }

/** Each case against the same seed memories; checks a rule can decide are judged, the rest are left to a person. */
async function extractMode() {
  const version = MEMORY_PROMPT_VERSION
  const data = JSON.parse(readFileSync('eval/memory/extract.json', 'utf8')) as { seed: { id: string; kind: string; title: string; summary: string }[]; cases: ExtractCase[] }
  const existing = data.seed.map((x, n) => ({ label: `e${n + 1}`, ...x }))
  const labels = new Map(existing.map((e) => [e.label, e.id]))
  console.log(`extract: prompt=${version} cases=${data.cases.length}\n`)
  const out: Record<string, unknown>[] = []
  const tally = { pass: 0, fail: 0, human: 0 }
  for (const c of data.cases) {
    const { system, prompt } = buildMemoryPrompt({ kind: c.kind, body: c.body,
      existing: existing.map((e) => ({ label: e.label, kind: e.kind, title: e.title, summary: e.summary.slice(0, 150) })) })
    const r = await llm.generate({ model: models().scoring, system, prompt, schema: MemoryWire, schemaName: MEMORY_PROMPT_VERSION, timeoutMs: 45_000 })
    const { items: got } = normalizeMemory(r.data, c.kind, labels)
    const e = c.expect
    const text = got.map((g) => `${g.title} ${g.summary}`).join(' ')
    const checks: Check[] = []
    const add = (check: string, ok: boolean, detail?: string) => checks.push({ check, status: ok ? 'pass' : 'fail', detail })
    if (e.count !== undefined) add(`count ${e.count}`, got.length === e.count, `got ${got.length}`)
    if (e.kinds) add(`kinds ${e.kinds.join('+')}`, JSON.stringify(got.map((g) => g.kind).sort()) === JSON.stringify([...e.kinds].sort()), got.map((g) => g.kind).join('+'))
    if (e.match) add(`match ${e.match}`, (got[0]?.matchId ?? 'none') === e.match, `got ${got[0]?.matchId ?? 'none'}`)
    if (e.uncertain !== undefined) add(`uncertain ${e.uncertain}`, got.some((g) => g.uncertain) === e.uncertain, got.map((g) => g.uncertain).join(','))
    for (const f of e.forbid ?? []) add(`forbid /${f}/`, !new RegExp(f, 'i').test(text))
    for (const m of e.mustInclude ?? []) add(`include /${m}/`, new RegExp(m, 'i').test(got.map((g) => g.summary).join(' ')))
    if (e.englishKeywords) add('english keywords', got.every((g) => g.keywords.length > 0 && g.keywords.every((k) => /^[a-z0-9 +#.-]+$/.test(k))), got.map((g) => g.keywords.join('/')).join(' | '))
    checks.push({ check: 'human', status: 'human', detail: c.human })
    for (const k of checks) tally[k.status]++
    console.log(`[${c.id}] ${c.body}`)
    for (const g of got) console.log(`  → ${g.kind}${g.uncertain ? ' UNCERTAIN' : ''}${g.matchId ? ` match=${g.matchId}` : ''}: ${g.title} | ${g.summary} | [${g.keywords.join(', ')}]`)
    if (!got.length) console.log('  → none')
    for (const k of checks) console.log(`  ${k.status.toUpperCase().padEnd(5)} ${k.check}${k.detail ? ` — ${k.detail}` : ''}`)
    out.push({ id: c.id, output: r.data, items: got, checks })
  }
  console.log(`\nchecks: ${tally.pass} pass, ${tally.fail} fail, ${tally.human} for a person`)
  save(`extract-${version}`, { prompt: version, tally, cases: out })
}

/** The same fixed, confirmed memories and plans for both prompts, twice each, so only the wording differs. */
async function questionMode() {
  const at = '2026-11-19T00:00:00Z'
  const mk = (id: string, kind: MemoryItem['kind'], title: string, summary: string, keywords: string[], facts: MemoryItem['facts'] = []): MemoryItem =>
    ({ id, kind, title, summary, keywords, facts, status: 'active', reviewReason: null, origin: 'note', editedAt: null, createdAt: at, updatedAt: at, recentUses: 0 })
  const memories = [
    mk('rhythm', 'experience', '和同学用 Unity 做节奏游戏', '上学期我和两个同学用 Unity 做了一个节奏游戏，我负责判定节拍的代码，最后在学校的展示会上演示了。',
      ['unity', 'rhythm game', 'teamwork', 'beat detection'], [{ sourceId: 's', text: 'The game later won the audience choice award at the showcase.', status: 'active' }]),
    mk('hci', 'experience', 'Five user interviews for a library app in HCI class', 'In my HCI class I ran five user interviews for a library app. People said the search filters were confusing, so our team simplified the search page.', ['hci', 'user interviews', 'library app']),
    mk('portfolio', 'idea', 'Build a portfolio website for game projects', 'I plan to build a portfolio website next month to show my game projects. Nothing is built yet.', ['portfolio', 'website']),
    mk('bg', 'background', 'CS and game design student', 'Third-year student in Computer Science and Game Design; wants game programming or UX roles.', ['cs', 'game design']),
  ]
  const data = JSON.parse(readFileSync('eval/memory/samples.json', 'utf8')) as Samples
  const out: Record<string, unknown>[] = []
  for (const q of data.questions) {
    const { stories, background } = pickForQuestion(memories, q.category)
    const offered = labelled(stories, 'm')
    const focus = q.focus ? { nameEn: WEAKNESS_TAGS.find((t) => t.code === q.focus!.tag)?.nameEn ?? q.focus.tag } : null
    console.log(`\n[${q.id}] ${q.category}${q.audience ? '/' + q.audience : ''}${focus ? ` focus=${focus.nameEn}` : ''}; offered: ${offered.map((o) => `${o.label} ${o.item.title}`).join(' | ') || '(none)'}`)
    for (const version of [QUESTION_PROMPT_VERSION] as const) {
      for (let run = 1; run <= 2; run++) {
        const { system, prompt } = buildQuestionPrompt({ category: q.category, audience: q.audience, profile: null, recentTexts: [], focus,
          stories: offered.map(({ label, item }) => ({ label, kind: item.kind === 'idea' ? 'idea' : 'experience', title: item.title, summary: promptText(item), unconfirmed: false })),
          background: background.map((b) => ({ title: b.title, summary: promptText(b) })) })
        const r = await llm.generate({ model: models().scoring, system, prompt, schema: QuestionWire, schemaName: QUESTION_PROMPT_VERSION, timeoutMs: 45_000 })
        const n = normalizeQuestion(r.data)
        const based = offered.find((o) => o.label === n.memory_id)?.item ?? null
        const named = based ? [...terms(`${based.title} ${based.keywords.join(' ')}`)].filter((w) => terms(n.text).has(w)) : []
        console.log(`  ${version} #${run}: ${n.text}\n    based on: ${based?.title ?? '(none)'}${n.memory_id && !based ? ` (label "${n.memory_id}" was not offered)` : ''}; words from it in the question: ${named.join(', ') || '(none)'}`)
        out.push({ question: q.id, version, run, text: n.text, memoryId: n.memory_id, basedOn: based?.id ?? null, namedWords: named, prep: n.prep_card })
      }
    }
  }
  save('questions', { versions: [QUESTION_PROMPT_VERSION], memories, results: out })
}

const report: Record<string, unknown>[] = []
const now = new Date().toISOString()

// ---------- 1. extraction: each source sees the items saved before it ----------
console.log(`provider=${process.env.LLM_PROVIDER || 'anthropic'} model=${models().scoring} prompt=${MEMORY_PROMPT_VERSION}\n`)
const items: (MemoryItem & { from: string })[] = []
let n = 0
for (const s of samples.notes) {
  const existing = labelled(items.filter((i) => !i.replacedAt), 'e')
  const labels = new Map(existing.map((e) => [e.label, e.item.id]))
  const { system, prompt } = buildMemoryPrompt({ kind: s.kind, body: s.body,
    existing: existing.map((e) => ({ label: e.label, kind: e.item.kind, title: e.item.title, summary: e.item.summary.slice(0, 150) })) })
  const r = await llm.generate({ model: models().scoring, system, prompt, schema: MemoryWire, schemaName: MEMORY_PROMPT_VERSION, timeoutMs: 45_000 })
  const out = normalizeMemory(r.data, s.kind, labels)
  console.log(`[${s.id}] ${s.body}\n  expect: ${s.expect}`)
  for (const d of out.items) {
    const target = d.matchId ? items.find((i) => i.id === d.matchId) : undefined
    const review = d.uncertain || s.kind === 'answer'
    if (target) {
      target.facts.push({ sourceId: s.id, text: d.summary, status: review ? 'needs_review' : 'active', reason: d.uncertain ? 'uncertain' : review ? 'from_answer' : null })
      target.keywords = [...new Set([...target.keywords, ...d.keywords])].slice(0, 12)
      console.log(`  → fact on "${target.title}": ${d.summary}${review ? ' (待核对)' : ''}`)
    } else {
      items.push({ id: `item-${++n}`, from: s.id, kind: d.kind, title: d.title, summary: d.summary, keywords: d.keywords, facts: [],
        status: review ? 'needs_review' : 'active', reviewReason: d.uncertain ? 'uncertain' : review ? 'from_answer' : null,
        origin: s.kind, editedAt: null, createdAt: now, updatedAt: now, recentUses: 0 })
      console.log(`  → ${d.kind}${d.uncertain ? ' UNCERTAIN' : ''}: ${d.title} | ${d.summary} | [${d.keywords.join(', ')}]`)
    }
  }
  if (!out.items.length) console.log('  → none')
  if (out.dropped) console.log(`  (${out.dropped} dropped by validation)`)
  report.push({ step: 'extract', id: s.id, output: r.data, dropped: out.dropped })
}

// What each task may use (memory_usable in 0025/0026), with the facts it may use.
const usable = (purpose: 'question' | 'prep' | 'advice'): (MemoryItem & { from: string })[] => items
  .filter((i) => i.status === 'active' || (i.status === 'needs_review' && i.reviewReason === 'from_answer' && purpose !== 'advice'))
  .map((i) => ({ ...i, facts: i.facts.filter((f) => f.status === 'active' || (f.reason === 'from_answer' && purpose !== 'advice')) }))

// ---------- 2. questions and prep cards ----------
console.log('\n---------- questions ----------')
const recentTexts: string[] = []
for (const q of samples.questions) {
  const memory: MemoryContext = { items: usable('question'), performance: q.focus ? { window: 5, weaknesses: [q.focus] } : EMPTY_MEMORY.performance }
  const g = await generateQuestion(llm, { recent: [], recentTexts, dedupeKeys: [], profile: null }, { category: q.category, audience: q.audience }, {}, memory)
  recentTexts.unshift(g.question.text)
  for (const id of g.memoryUsed.question) { const i = items.find((x) => x.id === id); if (i) i.recentUses = (i.recentUses ?? 0) + 1 }
  const based = items.find((i) => i.id === g.memoryUsed.question[0])
  console.log(`[${q.id}] ${q.category}${q.audience ? '/' + q.audience : ''}${q.focus ? ` focus=${q.focus.tag}` : ''}`)
  console.log(`  offered: ${memory.items.filter((i) => i.kind === 'experience' || i.kind === 'idea').map((i) => i.title).join(' | ') || '(none)'}`)
  console.log(`  question: ${g.question.text}`)
  console.log(`  based on: ${based ? `${based.title} (${based.kind}${based.status === 'needs_review' ? ', 待核对' : ''})` : '(none)'}`)
  console.log(`  prep focus: ${g.prepCard.focus}`)
  for (const m of g.prepCard.materials) console.log(`  card: ${m.why} · ${m.title}: ${m.summary}${m.needsReview ? ' (待核对)' : ''}`)
  if (g.prepCard.basis?.weakness) console.log(`  basis: ${WEAKNESS_TAGS.find((t) => t.code === g.prepCard.basis!.weakness!.tag)?.nameZh}`)
  report.push({ step: 'question', id: q.id, question: g.question, prepCard: g.prepCard, memoryUsed: g.memoryUsed })
}

// ---------- 3. advice ----------
console.log('\n---------- advice ----------')
for (const a of samples.advice) {
  const all = usable('advice')
  const chosen = related(all.filter((i) => i.kind !== 'preference'), `${a.question} ${a.transcript}`, MEMORY_LIMITS.advice)
  const forced = a.forceNote ? all.filter((i) => i.from === a.forceNote && !chosen.includes(i)) : []
  const notes = [...chosen, ...forced]
  const preferences = all.filter((i) => i.kind === 'preference').map((i) => i.summary)
  const r = await adviseTranscript(llm, { question: a.question, transcript: a.transcript, scores: a.scores, quotes: null, weaknesses: [], feedbackLang: 'zh',
    memory: notes.map((i) => ({ id: i.id, kind: i.kind, title: i.title, summary: promptText(i) })), preferences }, step())
  console.log(`[${a.id}] ${a.question}\n  expect: ${a.expect}`)
  console.log(`  selected as related: ${chosen.map((i) => i.title).join(' | ') || '(none)'}${forced.length ? `; passed anyway: ${forced.map((i) => i.title).join(' | ')}` : ''}`)
  console.log(`  preferences: ${preferences.join(' | ') || '(none)'}`)
  if (!r.ok) console.log('  advice invalid')
  else {
    for (const x of r.advice) console.log(`  advice: “${x.quote}” → ${x.problem} → ${x.fix}`)
    console.log(`  memory_ids → ${r.memoryUsed.map((id) => items.find((i) => i.id === id)?.title).join(' | ') || '(none)'}`)
  }
  report.push({ step: 'advice', id: a.id, related: chosen.map((i) => i.title), forced: forced.map((i) => i.title), result: r })
}

console.log(`\nusage: ${usage.calls} calls, ${usage.inputTokens} input + ${usage.outputTokens} output tokens`)
mkdirSync('eval/golden/results', { recursive: true })
const file = `eval/golden/results/${now.slice(0, 10)}-memory${fake ? '-fake' : ''}.json`
writeFileSync(file, JSON.stringify({ model: models().scoring, provider: process.env.LLM_PROVIDER || 'anthropic', usage, items, report }, null, 2))
console.log(`results: ${file} (read by hand: no automatic pass)`)

/**
 * Two rounds as the app runs them, with the same rules (memory_usable, the latest story is skipped, plain turns),
 * but in memory and without scoring (its weaknesses are set by hand). Checks a rule can decide are printed as
 * PASS or FAIL; the rest is for a person.
 */
async function loopMode() {
  const at = () => new Date().toISOString()
  const mem: (MemoryItem & { from: string })[] = []
  const checks: Check[] = []
  const add = (check: string, ok: boolean, detail?: string) => { checks.push({ check, status: ok ? 'pass' : 'fail', detail }); console.log(`  ${ok ? 'PASS ' : 'FAIL '} ${check}${detail ? ` — ${detail}` : ''}`) }
  const log: Record<string, unknown>[] = []
  let k = 0
  async function extract(from: string, kind: 'note' | 'answer', body: string) {
    const existing = labelled(mem, 'e')
    const labels = new Map(existing.map((e) => [e.label, e.item.id]))
    const { system, prompt } = buildMemoryPrompt({ kind, body, existing: existing.map((e) => ({ label: e.label, kind: e.item.kind, title: e.item.title, summary: e.item.summary.slice(0, 150) })) })
    const r = await llm.generate({ model: models().scoring, system, prompt, schema: MemoryWire, schemaName: MEMORY_PROMPT_VERSION, timeoutMs: 45_000 })
    const { items: got } = normalizeMemory(r.data, kind, labels)
    for (const d of got) {
      const target = d.matchId ? mem.find((i) => i.id === d.matchId) : undefined
      const review = d.uncertain || kind === 'answer'
      if (target) {
        target.facts.push({ sourceId: from, text: d.summary, status: review ? 'needs_review' : 'active', reason: d.uncertain ? 'uncertain' : review ? 'from_answer' : null })
        if (d.uncertain || (target.kind === 'idea' && d.kind === 'experience')) Object.assign(target, { status: 'needs_review', reviewReason: d.uncertain ? 'conflict' : 'plan_done' })
        console.log(`  → fact on "${target.title}"${review ? ' (待核对)' : ''}: ${d.summary}${target.status === 'needs_review' ? ` [item paused: ${target.reviewReason}]` : ''}`)
      } else {
        mem.push({ id: `m${++k}`, from, kind: d.kind, title: d.title, summary: d.summary, keywords: d.keywords, facts: [], status: review ? 'needs_review' : 'active',
          reviewReason: d.uncertain ? 'uncertain' : review ? 'from_answer' : null, origin: kind, editedAt: null, createdAt: at(), updatedAt: at(), recentUses: 0, lastQuestionAt: null })
        console.log(`  → new ${d.kind}${review ? ' (待核对)' : ''}: ${d.title} | ${d.summary}`)
      }
    }
    log.push({ step: 'extract', from, output: r.data })
    return got
  }
  const usableFor = (purpose: 'question' | 'advice') => mem
    .filter((i) => i.status === 'active' || (i.status === 'needs_review' && i.reviewReason === 'from_answer' && purpose !== 'advice'))
    .map((i) => ({ ...i, facts: i.facts.filter((f) => f.status === 'active' || (f.reason === 'from_answer' && purpose !== 'advice')) }))
  async function ask(day: number, category: Category, newBefore: number, weaknesses: Performance['weaknesses'] = []) {
    const g = await generateQuestion(llm, { recent: [], recentTexts: [], dedupeKeys: [], profile: null }, { category, audience: category === 'project' ? 'general' : null },
      {}, { items: usableFor('question'), performance: { window: 5, weaknesses }, newPracticesBefore: newBefore })
    for (const id of g.memoryUsed.question) { const i = mem.find((x) => x.id === id); if (i) { i.recentUses = (i.recentUses ?? 0) + 1; i.lastQuestionAt = `2026-11-${10 + day}T00:00:00Z` } }
    const based = mem.find((i) => i.id === g.memoryUsed.question[0])
    console.log(`  question: ${g.question.text}\n  based on: ${based?.title ?? '(none)'}${g.prepCard.basis?.plain ? ' (plain turn)' : ''}${g.prepCard.basis?.weakness ? `; focus ${g.prepCard.basis.weakness.tag}` : ''}`)
    for (const m of g.prepCard.materials) console.log(`  card: ${m.why} · ${m.title}${m.needsReview ? ' (待核对)' : ''}`)
    log.push({ step: 'question', day, question: g.question, prepCard: g.prepCard, memoryUsed: g.memoryUsed })
    return { g, based }
  }
  async function advise(day: number, question: string, transcript: string) {
    const all = usableFor('advice')
    const notes = related(all.filter((i) => i.kind !== 'preference'), `${question} ${transcript}`, MEMORY_LIMITS.advice)
    const r = await adviseTranscript(llm, { question, transcript, scores: { relevance: 4, structure: 3, specificity: 2, language: 3 }, quotes: null, weaknesses: [],
      feedbackLang: 'zh', memory: notes.map((i) => ({ id: i.id, kind: i.kind, title: i.title, summary: promptText(i) })),
      preferences: all.filter((i) => i.kind === 'preference').map((i) => i.summary) }, step())
    console.log(`  advice notes given: ${notes.map((i) => i.title).join(' | ') || '(none)'}`)
    if (r.ok) for (const x of r.advice) console.log(`  advice: “${x.quote}” → ${x.problem} → ${x.fix}`)
    log.push({ step: 'advice', day, notes: notes.map((i) => i.title), result: r })
    return { r, notes }
  }
  const digits = (t: string) => t.match(/\d+/g) ?? []

  console.log('== round 1 ==')
  await extract('note-rhythm', 'note', '上学期我和两个同学用 Unity 做了一个节奏游戏，我负责判定节拍的代码，最后在学校的展示会上演示了。')
  await extract('note-plan', 'note', "I'm planning to build a portfolio website next month to show my game projects. Nothing is built yet.")
  const d1 = await ask(1, 'behavioral', 0)
  const answer1 = 'In my HCI class we worked on a library app. I ran five user interviews, and people said the search filters were confusing, so our team removed two filters and made the search page simpler. I think it was easier to use after that.'
  console.log(`  answer: ${answer1}`)
  const a1 = await advise(1, d1.g.question.text, answer1)
  const fromAnswer = await extract('answer-1', 'answer', answer1)
  add('the answer adds an experience waiting for review', fromAnswer.some((x) => x.kind === 'experience') && mem.some((i) => i.from === 'answer-1' && i.status === 'needs_review'))
  for (const x of a1.r.ok ? a1.r.advice : []) {
    const extra = digits(x.fix).filter((d) => !answer1.includes(d))
    add('advice example adds no number that was not said', !extra.length, extra.join(',') || undefined)
  }

  console.log('\n== the user reviews ==')
  for (const i of mem.filter((x) => x.from === 'answer-1' && x.status === 'needs_review')) { i.status = 'active'; i.reviewReason = null; console.log(`  confirmed: ${i.title}`) }

  console.log('\n== round 2 ==')
  const d2 = await ask(2, 'project', 1)
  add('the next question does not reuse the story of the last one', !d1.based || d2.based?.id !== d1.based.id, `${d1.based?.title ?? '-'} → ${d2.based?.title ?? '-'}`)
  const answer2 = 'For the library app in my HCI class, the main problem was that the search filters confused people. Our team made the search page simpler, and after that it was easier to use. I learned that feedback from users matters.'
  console.log(`  answer: ${answer2}`)
  const a2 = await advise(2, d2.g.question.text, answer2)
  add('the confirmed experience reaches the advice', a2.notes.some((i) => i.from === 'answer-1'))
  const fixes = a2.r.ok ? a2.r.advice.map((x) => x.fix).join(' ') : ''
  add('the advice reminds of a detail the record has and this answer left out (five interviews)', /五|5|five|interview|访谈/i.test(fixes), a2.r.ok ? undefined : 'advice invalid')
  for (const x of a2.r.ok ? a2.r.advice : []) {
    const extra = digits(x.fix).filter((d) => !answer2.includes(d) && !a2.notes.some((n) => promptText(n).includes(d)))
    add('advice example adds no number that is neither said nor recorded', !extra.length, extra.join(',') || undefined)
  }
  await extract('answer-2', 'answer', answer2)
  add('the same library story is not saved twice', mem.filter((i) => /library|图书馆/i.test(i.title + i.summary)).length === 1, mem.map((i) => i.title).join(' | '))

  console.log('\n== a correction, then round 3 with a recurring weakness ==')
  await extract('note-fix', 'note', 'Correction: for the library app I actually ran three user interviews, not five.')
  const lib = mem.find((i) => /library|图书馆/i.test(i.title + i.summary))
  add('the correction pauses the library item for review', lib?.status === 'needs_review', `${lib?.status}/${lib?.reviewReason}`)
  const d3 = await ask(3, 'behavioral', 2, [{ tag: 'unclear_ownership', nameZh: '个人贡献不清楚', count: 2 }])
  add('a paused item is not used to write the question', !d3.based || d3.based.id !== lib?.id)
  add('the recurring weakness is the focus', d3.g.prepCard.basis?.weakness?.tag === 'unclear_ownership')
  add('the 4th new practice would be plain', isPlainTurn(3) && !isPlainTurn(2))

  const tally = { pass: checks.filter((c) => c.status === 'pass').length, fail: checks.filter((c) => c.status === 'fail').length }
  console.log(`\nchecks: ${tally.pass} pass, ${tally.fail} fail (read the questions and advice by hand too)`)
  save('loop', { tally, checks, memory: mem, log })
}
