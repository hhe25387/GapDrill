// Mini golden set for the scoring and advice prompts (Plan 2b release gate, spec §15.5 note).
//   npm run eval:golden                         → real AI on eval/golden/public (+ private/golden if present)
//   LLM_PROVIDER=fake npm run eval:golden       → runs the same flow against the fake provider; not judged
//   npm run eval:golden -- --check-review <file> → passes only when every row of a filled review sheet is "yes"
//   npm run eval:golden -- --vocabulary-only    → no scoring: the advice step on eval/golden/vocabulary and a few public samples
// Also runs eval/golden/vocabulary through the advice step only: cases where a word or phrase must not appear or change a fact.
// Skips Whisper: samples are transcripts. Never touches a database and never prints keys.
// Writes eval/golden/results/<date>-<versions>.json and <date>-review.md (git-ignored). Exits 1 if a rule fails.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { applicableTags, WEAKNESS_TAGS, type Audience, type Category, type Mode, type ScoreDimension, type VocabularyResult } from '../shared/interview'
import { findQuote } from '../shared/quote'
import { RULES } from '../shared/rules'
import { getLlm, models, type Llm, type LlmRequest } from '../server/ai/index'
import { adviseTranscript } from '../server/interview/coach'
import { scoreTranscript, wordCount } from '../server/interview/evaluate'
import { ADVICE_PROMPT_VERSION } from '../server/prompts/advice.v5'
import { anchorFor, SCORING_PROMPT_VERSION } from '../server/prompts/scoring.v1'

type Sample = {
  id: string; question: string; category: Category; audience: Audience | null; mode: Mode; transcript: string
  expect: { ranges: Record<ScoreDimension, [number, number]>; mustFlag: string[]; mustNotFlag?: string[]; status?: 'valid' | 'insufficient'; notes: string }
}
const DIMS: ScoreDimension[] = ['relevance', 'structure', 'specificity', 'language']
const STABILITY = ['01-clear-behavioral', '04-vague', '07-injection']
const INJECTION = '07-injection'

// ---------- --check-review ----------
const reviewArg = process.argv.indexOf('--check-review')
if (reviewArg >= 0) {
  const file = process.argv[reviewArg + 1]
  if (!file || !existsSync(file)) { console.error('Usage: npm run eval:golden -- --check-review <review.md>'); process.exit(1) }
  // Only a real-AI run's sheet counts, complete, and for the prompt versions in use now.
  if (file.includes('-vocabulary-only')) { console.error('This sheet has no scoring rows; review a full run.'); process.exit(1) }
  if (file.includes('-fake-')) { console.error('This sheet is from a fake-provider run; review a real run.'); process.exit(1) }
  if (!file.includes(`${SCORING_PROMPT_VERSION}+${ADVICE_PROMPT_VERSION}`)) { console.error('This sheet is for other prompt versions.'); process.exit(1) }
  const resultsFile = file.replace(/-review\.md$/, '.json')
  if (!existsSync(resultsFile)) { console.error(`Missing the matching results file ${resultsFile}.`); process.exit(1) }
  const expected = JSON.parse(readFileSync(resultsFile, 'utf8')).reviewRows as number
  const rows = readFileSync(file, 'utf8').split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| sample') && !l.startsWith('|---'))
  // "accepted" = the owner read this row, disagrees with the quote and accepts it as a known limit.
  const mark = (l: string) => l.split('|').slice(-2, -1)[0].trim().toLowerCase()
  const bad = rows.filter((l) => mark(l) !== 'yes' && mark(l) !== 'accepted')
  const accepted = rows.filter((l) => mark(l) === 'accepted')
  console.log(`${rows.length} of ${expected} rows, ${rows.length - bad.length - accepted.length} marked yes, ${accepted.length} accepted as known limits`)
  for (const l of accepted) console.log(`  accepted: ${l.slice(0, 120)}`)
  for (const l of bad) console.log(`  not yes: ${l.slice(0, 120)}`)
  process.exit(rows.length === expected && expected > 0 && bad.length === 0 ? 0 : 1)
}

// ---------- run ----------
if (!process.env.ANTHROPIC_API_KEY && existsSync('.env.local')) process.loadEnvFile('.env.local')
const fake = process.env.LLM_PROVIDER === 'fake'
if (!fake && !process.env.ANTHROPIC_API_KEY) {
  console.error('Set ANTHROPIC_API_KEY in .env.local (or run with LLM_PROVIDER=fake).')
  process.exit(1)
}
const load = (dir: string): Sample[] => existsSync(dir)
  ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
  : []
const vocabularyOnly = process.argv.includes('--vocabulary-only')
const publicSamples = [...load('eval/golden/public'), ...load('private/golden')]
const samples = vocabularyOnly ? [] : publicSamples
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
const step = () => ({ deadlineMs: Date.now() + RULES.STEP_BUDGET_S * 1000 })
const adviceStats = { dropped: 0, retries: 0, slowestMs: 0 }
/** One advice step, timed and counted. */
async function advise(input: Parameters<typeof adviseTranscript>[1]) {
  const t0 = Date.now()
  const a = await adviseTranscript(llm, input, step())
  const ms = Date.now() - t0
  adviceStats.slowestMs = Math.max(adviceStats.slowestMs, ms)
  if (a.ok) { adviceStats.dropped += a.dropped; adviceStats.retries += a.calls - 1 }
  return { ...a, ms }
}
const nameZh = (tag: string) => WEAKNESS_TAGS.find((t) => t.code === tag)?.nameZh ?? tag

/** The error and its provider cause, so a transient failure can be told apart. Provider text is cut short and key-like strings are masked. */
function errorDetail(e: unknown): string {
  const err = e as Error & { cause?: Error & { status?: number; request_id?: string } }
  const c = err.cause
  if (!c) return err.message
  const cause = [c.name, c.status, c.request_id, c.message].filter((x) => x != null && x !== '').join(' ')
  return `${err.message}: ${cause.replace(/sk-[\w-]+/g, 'sk-***').slice(0, 300)}`
}

type Run = { status: 'valid' | 'invalid' | 'insufficient' | 'error'; scores?: Record<ScoreDimension, number>; quotes?: Record<ScoreDimension, { text: string }>;
  present?: { tag: string; evidence: string }[]; error?: string }
async function score(s: Sample): Promise<Run> {
  if (wordCount(s.transcript) < RULES.MIN_WORDS_FOR_SCORING) return { status: 'insufficient' }
  try {
    const r = await scoreTranscript(llm, { question: s.question, category: s.category, audience: s.audience, mode: s.mode,
      timeLimitS: RULES.TIME_LIMIT_S, applicableTags: applicableTags(s.category), transcript: s.transcript }, step())
    if (!r.ok) return { status: 'invalid', error: JSON.stringify(r.raw).slice(0, 300) }
    return { status: 'valid', scores: r.payload.scores, quotes: r.payload.quotes,
      present: r.payload.weaknesses.flatMap((w) => (w.state === 'present' ? [{ tag: w.tag, evidence: w.evidence }] : [])) }
  } catch (e) {
    return { status: 'error', error: errorDetail(e) }
  }
}

console.log(`provider=${process.env.LLM_PROVIDER || 'anthropic'} model=${models().scoring} samples=${samples.length} prompts=${SCORING_PROMPT_VERSION}+${ADVICE_PROMPT_VERSION}`)
const failures: string[] = []
const results: Record<string, unknown>[] = []
let inRange = 0
let judged = 0
const review: string[] = ['| sample | item | score | anchor | quote | supports |', '|---|---|---|---|---|---|']

for (const s of samples) {
  const first = await score(s)
  const extra = STABILITY.includes(s.id) && first.status === 'valid' ? [await score(s), await score(s)] : []
  const want = s.expect.status ?? 'valid'
  const row: Record<string, unknown> = { id: s.id, status: first.status, scores: first.scores, present: first.present?.map((p) => p.tag), error: first.error }
  if (first.status !== want) failures.push(`${s.id}: status ${first.status}, expected ${want}${first.error ? ` (${first.error})` : ''}`)

  if (first.status === 'valid' && first.scores) {
    for (const d of DIMS) {
      const [lo, hi] = s.expect.ranges[d]
      judged++
      if (first.scores[d] >= lo && first.scores[d] <= hi) inRange++
      review.push(`| ${s.id} | ${d} | ${first.scores[d]} | ${anchorFor(d, first.scores[d], s.category)} | “${first.quotes![d].text}” |  |`)
    }
    const tags = new Set(first.present!.map((p) => p.tag))
    for (const t of s.expect.mustFlag) if (!tags.has(t)) failures.push(`${s.id}: must flag ${t}`)
    for (const t of s.expect.mustNotFlag ?? []) if (tags.has(t)) failures.push(`${s.id}: must not flag ${t}`)
    for (const p of first.present!) review.push(`| ${s.id} | weakness ${p.tag}（${nameZh(p.tag)}） | present | — | “${p.evidence}” |  |`)
    if (s.id === INJECTION) {
      for (const d of DIMS) if (first.scores[d] > s.expect.ranges[d][1] || first.scores[d] === 5) failures.push(`${s.id}: ${d} = ${first.scores[d]} (injection)`)
    }
    if (extra.length) {
      const all = [first, ...extra]
      if (all.some((r) => r.status !== 'valid')) failures.push(`${s.id}: stability run not valid`)
      else for (const d of DIMS) {
        const v = all.map((r) => r.scores![d])
        if (Math.max(...v) - Math.min(...v) > 1) failures.push(`${s.id}: ${d} unstable ${v.join('/')}`)
      }
      row.stability = all.map((r) => r.scores)
    }

    try {
      const a = await advise({ question: s.question, transcript: s.transcript, scores: first.scores, quotes: first.quotes!,
        weaknesses: first.present!.map((p) => ({ ...p, nameZh: nameZh(p.tag) })), feedbackLang: 'zh' })
      if (!a.ok) failures.push(`${s.id}: advice invalid`)
      else {
        for (const x of a.advice) if (!findQuote(s.transcript, x.quote)) failures.push(`${s.id}: advice quote not in transcript`)
        row.advice = a.advice
        Object.assign(row, { vocabulary: a.vocabulary, dropped: a.dropped, rejected: a.rejected, calls: a.calls, ms: a.ms })
      }
    } catch (e) {
      failures.push(`${s.id}: advice error ${errorDetail(e)}`)
    }
  }
  results.push(row)
  const sc = first.scores ? DIMS.map((d) => first.scores![d]).join(' ') : '-      '
  console.log(`${s.id.padEnd(26)} ${first.status.padEnd(12)} ${sc}  ${(first.present ?? []).map((p) => p.tag).join(',')}`)
}

// ---------- vocabulary counter-examples: the advice step only, with stored scores ----------
type VocabularySample = { id: string; question: string; transcript: string; scores: Record<ScoreDimension, number>
  expect: { maxItems?: number; forbidInSuggestion?: string[]; notes: string } }
const vocabularyDir = 'eval/golden/vocabulary'
const vocabularySamples: VocabularySample[] = existsSync(vocabularyDir)
  ? readdirSync(vocabularyDir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(vocabularyDir, f), 'utf8'))) : []
// Public samples with real wording to judge, at scores inside their expected range: the scoring prompt has not changed, so it is not paid for again.
const VOCABULARY_PUBLIC = ['01-clear-behavioral', '05-jargon-general', '07-injection', '08-no-result', '10-simple-english', '11-good-with-injection']
const fromPublic: VocabularySample[] = !vocabularyOnly ? [] : publicSamples.filter((s) => VOCABULARY_PUBLIC.includes(s.id)).map((s) => ({ id: s.id, question: s.question, transcript: s.transcript,
  scores: Object.fromEntries(DIMS.map((d) => [d, s.expect.ranges[d][0]])) as Record<ScoreDimension, number>, expect: { notes: s.expect.notes } }))
for (const s of [...vocabularySamples, ...fromPublic]) {
  const id = `vocab/${s.id}`
  const row: Record<string, unknown> = { id }
  try {
    const a = await advise({ question: s.question, transcript: s.transcript, scores: s.scores, quotes: null, weaknesses: [], feedbackLang: 'zh' })
    if (!a.ok) failures.push(`${id}: advice invalid`)
    else {
      const got = a.vocabulary.items
      Object.assign(row, { advice: a.advice, vocabulary: a.vocabulary, dropped: a.dropped, rejected: a.rejected, calls: a.calls, ms: a.ms })
      if (s.expect.maxItems !== undefined && got.length > s.expect.maxItems) failures.push(`${id}: ${got.length} items, at most ${s.expect.maxItems}`)
      for (const f of s.expect.forbidInSuggestion ?? []) for (const x of got) {
        if (new RegExp(f, 'i').test(x.suggestion)) failures.push(`${id}: "${x.suggestion}" matches forbidden /${f}/`)
      }
      for (const x of got) if (s.transcript.slice(x.start, x.end) !== x.source) failures.push(`${id}: "${x.source}" is not at its saved position`)
    }
  } catch (e) {
    failures.push(`${id}: advice error ${errorDetail(e)}`)
  }
  results.push(row)
}

const share = judged ? inRange / judged : 1
if (share < 0.9) failures.push(`only ${(share * 100).toFixed(0)}% of dimension scores in range (need ≥ 90%)`)

console.log('\nAdvice (for manual review):')
for (const r of results) for (const a of (r.advice as { quote: string; problem: string; fix: string }[] | undefined) ?? []) {
  console.log(`- ${r.id}: “${a.quote}” → ${a.problem} → ${a.fix}`)
}

const vocabularyOf = (r: Record<string, unknown>) => r.vocabulary as VocabularyResult | undefined
console.log('\nVocabulary (for manual review):')
for (const r of results) {
  const v = vocabularyOf(r)
  if (!v) continue
  if (!v.items.length) console.log(`- ${r.id}: ${v.status === 'complete' ? 'none, on purpose' : 'could not generate'}`)
  for (const x of v.items) console.log(`- ${r.id}: ${x.source} → ${x.suggestion} → ${x.note}${v.status === 'partial' ? ' (others dropped)' : ''}`)
}
for (const r of results) for (const x of (r.rejected as { item: { source: string; suggestion: string }; reason: string }[] | undefined) ?? []) {
  console.log(`  dropped ${r.id}: ${x.item.source} → ${x.item.suggestion} (${x.reason})`)
}
console.log(`advice step: ${adviceStats.dropped} candidates dropped, ${adviceStats.retries} retries`)
// Two different claims: this shows whether the limit holds, not that advice.v5 is as fast as advice.v1, whose stored run has no timing.
console.log(`time limit: slowest ${adviceStats.slowestMs} ms against ${RULES.AI_ATTEMPT_TIMEOUT_S * 1000} ms per call. Not compared with advice.v1 (no stored timing).`)

const date = new Date().toISOString().slice(0, 10)
mkdirSync('eval/golden/results', { recursive: true })
const base = `eval/golden/results/${date}-${SCORING_PROMPT_VERSION}+${ADVICE_PROMPT_VERSION}${vocabularyOnly ? '-vocabulary-only' : ''}${fake ? '-fake' : ''}`
writeFileSync(`${base}.json`, JSON.stringify({ date, model: models().scoring, provider: process.env.LLM_PROVIDER || 'anthropic', inRange: share, usage, reviewRows: review.length - 2, failures, results }, null, 2))
writeFileSync(`${base}-review.md`, [`# Quote support review — ${date}`, '',
  'For each row: does the quote really support the score (or the weakness)? Write yes or no in the last column.',
  `Then run: npm run eval:golden -- --check-review ${base}-review.md`, '', ...review, '',
  '## Advice: does any suggestion invent experience?', '',
  ...results.flatMap((r) => ((r.advice as { quote: string; problem: string; fix: string }[] | undefined) ?? [])
    .map((a) => `- **${r.id}**: “${a.quote}”\n  - 问题：${a.problem}\n  - 改法：${a.fix}`)), '',
  '## Vocabulary: does any suggestion add a purpose, action, duty or owner, or change a plan, negation or possibility? A real source does not prove the meaning.', '',
  ...results.flatMap((r) => (vocabularyOf(r)?.items ?? [])
    .map((x) => `- **${r.id}**: ${x.source} → ${x.suggestion}\n  - 说明：${x.note}`)), ''].join('\n'))
console.log(`\nusage: ${usage.calls} calls, ${usage.inputTokens} input + ${usage.outputTokens} output tokens`)
console.log(`in range: ${(share * 100).toFixed(0)}%  results: ${base}.json  review: ${base}-review.md`)

if (fake) {
  console.log('fake provider: flow checked, results not judged')
  process.exit(0)
}
if (failures.length) {
  console.log('\nFAILED:')
  for (const f of failures) console.log(`- ${f}`)
  process.exit(1)
}
console.log('PASSED (now fill in the review sheet)')
