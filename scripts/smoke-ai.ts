// Real-AI smoke test for question generation (Plan 2a release acceptance, Task 13).
//   npm run smoke:ai            → 3 real calls (project, behavioral, concept) with an invented profile
//   LLM_PROVIDER=fake npm run smoke:ai   → same flow against the fake provider (no key, no cost)
// Reads ANTHROPIC_API_KEY / LLM_* from the environment, else from .env.local. Never touches a database
// and never prints the key. Exits 1 if any call fails, is invalid, or exceeds STEP_BUDGET_S.
import { existsSync, readFileSync } from 'node:fs'
import { RULES } from '../shared/rules'
import type { Category } from '../shared/interview'
import { getLlm, models, AiError, type Llm, type LlmRequest } from '../server/ai/index'
import { generateQuestion } from '../server/interview/generate'

if (!process.env.ANTHROPIC_API_KEY && existsSync('.env.local')) process.loadEnvFile('.env.local')
if (process.env.LLM_PROVIDER !== 'fake' && !process.env.ANTHROPIC_API_KEY) {
  console.error('Set ANTHROPIC_API_KEY in .env.local (or run with LLM_PROVIDER=fake).')
  process.exit(1)
}

const profile = JSON.parse(readFileSync('data/smoke-profile.json', 'utf8'))
const plans: { category: Category; audience: 'tech' | 'design' | 'general' | null }[] = [
  { category: 'project', audience: 'general' },
  { category: 'behavioral', audience: null },
  { category: 'concept', audience: null },
]

// Wrap the provider to record usage per call.
const base = getLlm()
let usage = { inputTokens: 0, outputTokens: 0, modelId: '', calls: 0 }
const llm: Llm = {
  async generate<T>(req: LlmRequest<T>) {
    const r = await base.generate(req)
    usage = { inputTokens: usage.inputTokens + (r.usage?.inputTokens ?? 0), outputTokens: usage.outputTokens + (r.usage?.outputTokens ?? 0), modelId: r.modelId, calls: usage.calls + 1 }
    return r
  },
}

console.log(`provider=${process.env.LLM_PROVIDER || 'anthropic'} model=${models().scoring}`)
let failed = 0
for (const plan of plans) {
  usage = { inputTokens: 0, outputTokens: 0, modelId: '', calls: 0 }
  const started = Date.now()
  try {
    const g = await generateQuestion(llm, { recent: [], recentTexts: [], dedupeKeys: [], profile }, plan)
    const s = (Date.now() - started) / 1000
    const ok = s <= RULES.STEP_BUDGET_S
    if (!ok) failed++
    console.log(`\n[${plan.category}] ${ok ? 'valid' : 'TOO SLOW'} ${s.toFixed(1)} s, model ${usage.modelId}, ${usage.calls} call(s) (more than 1 = a duplicate or invalid answer was regenerated), tokens in ${usage.inputTokens} / out ${usage.outputTokens}`)
    console.log(`  Q: ${g.question.text}`)
    console.log(`  competency=${g.question.competency} topic=${g.question.topic}`)
    const p = g.prepCard
    console.log(`  audience=${g.question.audience ?? '-'}`)
    console.log(`  focus: ${p.focus}`)
    p.structure.forEach((x, i) => console.log(`  structure ${i + 1}. ${x}`))
    p.keywords.forEach((k) => console.log(`  keyword: ${k.term} — ${k.meaning}`))
    p.patterns.forEach((x) => console.log(`  pattern: ${x}`))
  } catch (e) {
    failed++
    console.log(`\n[${plan.category}] FAILED after ${((Date.now() - started) / 1000).toFixed(1)} s: ${e instanceof AiError ? `${e.kind} — ${e.userMessage}` : String(e)}`)
  }
}
console.log(failed ? `\n${failed} of ${plans.length} failed` : `\nall ${plans.length} valid`)
process.exit(failed ? 1 : 0)
