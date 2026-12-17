import type { Category, PrepCard, PrepMaterial } from '../../shared/interview.js'
import { cardText, EMPTY_MEMORY, focusWeakness, isPlainTurn, labelled, MEMORY_LIMITS, pickForQuestion, promptText, related, type MemoryContext, type MemoryItem } from '../../shared/memory.js'
import { WEAKNESS_TAGS } from '../../shared/interview.js'
import { RULES } from '../../shared/rules.js'
import { models, runStep, type Llm, type StepOpts } from '../ai/index.js'
import { buildQuestionPrompt, QUESTION_PROMPT_VERSION } from '../prompts/question.v4.js'
import { isDuplicate, type Context, type NewPlan } from '../scheduling/selectQuestion.js'
import { normalizeQuestion, QuestionWire } from '../validation/question.js'

export type GeneratedQuestion = {
  question: { category: string; text: string; competency: string; topic: string; audience: string | null;
    duplicateOf: number | null; promptVersion: string; modelId: string }
  prepCard: PrepCard
  /** What memory was really given and used, to record with memory_record_use once the session exists. */
  memoryUsed: { question: string[]; prep: string[] }
}

// A regeneration is only started with this much of the shared budget left (one attempt plus margin).
const REGENERATE_MIN_LEFT_MS = 50_000

const material = (i: MemoryItem, why: PrepMaterial['why']): PrepMaterial => ({
  id: i.id, title: i.title, kind: i.kind === 'idea' ? 'idea' : 'experience', summary: cardText(i), origin: i.origin,
  needsReview: i.status === 'needs_review' || i.facts.some((f) => f.status === 'needs_review'), why,
})

/** The prep card's memories: the one the question was based on, then stories that share words with the question. */
export function prepMaterials(items: MemoryItem[], basedOn: MemoryItem | null, questionText: string): PrepMaterial[] {
  const stories = items.filter((i) => (i.kind === 'experience' || i.kind === 'idea') && i.id !== basedOn?.id)
  const more = related(stories, questionText, MEMORY_LIMITS.prepMaterials - (basedOn ? 1 : 0))
  return [...(basedOn ? [material(basedOn, 'question')] : []), ...more.map((i) => material(i, 'related'))]
}

/**
 * One new question for the plan. A duplicate of a recent or scheduled question is regenerated once;
 * if it is still a duplicate it is kept and marked (spec §6.2.5). Both calls share one STEP_BUDGET_S
 * deadline, so the route always finishes inside API_AI_MAX_DURATION_S.
 * Memory is optional context: with none, the question is written exactly as before.
 */
export async function generateQuestion(llm: Llm, ctx: Context, plan: NewPlan, stepOpts: StepOpts = {},
  memory: MemoryContext = EMPTY_MEMORY, opts: { exclude?: string[] } = {}): Promise<GeneratedQuestion> {
  // A plain turn writes the question as before memory existed; the prep card may still list related memories.
  const plain = isPlainTurn(memory.newPracticesBefore)
  const { stories, background } = plain ? { stories: [], background: [] } : pickForQuestion(memory.items, plan.category as Category, opts.exclude)
  const offered = labelled(stories, 'm')
  const weakness = plain ? null : focusWeakness(memory.performance, plan.category as Category)
  const { system, prompt } = buildQuestionPrompt({ ...plan, profile: ctx.profile, recentTexts: ctx.recentTexts,
    stories: offered.map(({ label, item }) => ({ label, kind: item.kind === 'idea' ? 'idea' : 'experience', title: item.title,
      summary: promptText(item), unconfirmed: item.status === 'needs_review' })),
    background: background.map((b) => ({ title: b.title, summary: promptText(b) })),
    focus: weakness ? { nameEn: WEAKNESS_TAGS.find((t) => t.code === weakness.tag)?.nameEn ?? weakness.tag } : null })
  const now = stepOpts.now ?? Date.now
  const deadlineMs = now() + RULES.STEP_BUDGET_S * 1000
  // Normalizing inside the attempt makes a failed strict check an invalid_output that runStep retries once.
  const once = () => runStep(async (timeoutMs) => {
    const r = await llm.generate({
      model: models().scoring, system, prompt, schema: QuestionWire, schemaName: QUESTION_PROMPT_VERSION, timeoutMs,
    })
    return { ...r, data: normalizeQuestion(r.data) }
  }, { ...stepOpts, deadlineMs })

  let res = await once()
  let dup = isDuplicate({ ...plan, competency: res.data.competency, topic: res.data.topic }, ctx.dedupeKeys)
  if (dup !== null && deadlineMs - now() >= REGENERATE_MIN_LEFT_MS) {
    res = await once()
    dup = isDuplicate({ ...plan, competency: res.data.competency, topic: res.data.topic }, ctx.dedupeKeys)
  }
  const out = res.data
  // Only a label that was offered counts: anything else means the question was not based on a memory.
  const basedOn = offered.find((o) => o.label === out.memory_id)?.item ?? null
  const materials = prepMaterials(memory.items, basedOn, `${out.text} ${out.topic}`)
  return {
    question: { category: plan.category, text: out.text, competency: out.competency, topic: out.topic.trim(),
      audience: plan.audience, duplicateOf: dup, promptVersion: QUESTION_PROMPT_VERSION, modelId: res.modelId },
    // keywords stays as an empty list: a page opened before this version reads its length.
    prepCard: { ...out.prep_card, keywords: [], materials,
      basis: { weakness: weakness ? { ...weakness, window: memory.performance.window } : null, ...(plain ? { plain: true } : {}) } },
    memoryUsed: { question: basedOn ? [basedOn.id] : [], prep: materials.map((m) => m.id) },
  }
}
