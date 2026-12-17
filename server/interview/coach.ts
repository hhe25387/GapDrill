import type { SupabaseClient } from '@supabase/supabase-js'
import type { Advice, EvaluationView, VocabularyResult } from '../../shared/interview.js'
import { labelled, MEMORY_LIMITS, promptText, related } from '../../shared/memory.js'
import { readMemory, recordUse } from '../memory/use.js'
import { RULES } from '../../shared/rules.js'
import { AiError, models, runStep, type Llm, type StepOpts } from '../ai/index.js'
import { must } from '../http.js'
import { isBadPayload } from './evaluate.js'
import { ADVICE_PROMPT_VERSION, buildAdvicePrompt, type AdvicePromptInput } from '../prompts/advice.v5.js'
import { AdviceWire, validateAdvice, validateVocabulary, type VocabularyWire } from '../validation/advice.js'

const MIN_LEFT_MS = 5_000
const isStale = (e: unknown) => (e as { code?: string })?.code === 'HC409'

/** A note offered to the advice; the prompt sees it under a short label, never its id. */
export type AdviceNote = { id: string; kind: string; title: string; summary: string }

/** A dropped candidate and why, for review in scripts/eval-golden.ts only: runCoach never logs or saves the text. */
export type Rejected = { item: VocabularyWire; reason: string }
const rejectedOf = (list: VocabularyWire[], errors: string[]): Rejected[] => errors.flatMap((e) => {
  const m = /^vocabulary item (\d+): (.*)$/.exec(e)
  return m && list[Number(m[1]) - 1] ? [{ item: list[Number(m[1]) - 1], reason: m[2] }] : []
})

/**
 * Advice and vocabulary for one scored transcript, in at most two calls. Pure: also used by scripts/eval-golden.ts.
 * Invalid advice gets one corrective retry. Advice that is valid is kept: a retry made only for the vocabulary cannot
 * lose it, whatever that retry does. If no candidate can be used the status says so, so it never reads as "none needed".
 */
export async function adviseTranscript(llm: Llm, input: Omit<AdvicePromptInput, 'correction' | 'memory'> & { memory?: AdviceNote[] }, step: StepOpts):
  Promise<{ ok: true; advice: Advice[]; vocabulary: VocabularyResult; dropped: number; rejected: Rejected[]; memoryUsed: string[]; calls: number; modelId: string | null } | { ok: false; raw: unknown; modelId: string | null }> {
  const now = step.now ?? Date.now
  let correction: string[] | undefined
  let modelId: string | null = null
  let raw: unknown
  let kept: Advice[] | null = null
  let dropped = 0
  let calls = 0
  const rejected: Rejected[] = []
  const notes = labelled(input.memory ?? [], 'n')
  // Labels are for the model only: one written into the advice is shown as the note's title (「…」).
  const unlabel = (t: string) => notes.reduce((out, n) => out.replace(new RegExp(`\\s*\\b${n.label}\\b\\s*`, 'g'), `「${n.item.title}」`), t)
  let memoryUsed: string[] = []
  const done = (advice: Advice[], vocabulary: VocabularyResult) => ({ ok: true as const, advice, vocabulary, dropped, rejected, memoryUsed, calls, modelId })
  const unavailable = (advice: Advice[]) => done(advice, { status: 'unavailable', items: [] })
  for (let attempt = 0; attempt < 2; attempt++) {
    if (step.deadlineMs !== undefined && step.deadlineMs - now() < MIN_LEFT_MS) {
      if (kept) return unavailable(kept)
      throw new AiError('transient')
    }
    const { system, prompt } = buildAdvicePrompt({ ...input, memory: notes.map(({ label, item }) => ({ label, kind: item.kind, title: item.title, summary: item.summary })), correction })
    const request = (timeoutMs: number) => llm.generate({ model: models().scoring, system, prompt, schema: AdviceWire,
      schemaName: ADVICE_PROMPT_VERSION, timeoutMs })
    let r
    calls++
    try {
      // Advice is ready and the user is waiting for it: one short try for the vocabulary, with no backoff.
      const left = step.deadlineMs === undefined ? Infinity : step.deadlineMs - now()
      r = kept ? await request(Math.min(RULES.VOCABULARY_RETRY_TIMEOUT_S * 1000, left)) : await runStep(request, step)
    } catch (e) {
      if (kept) return unavailable(kept)
      throw e
    }
    modelId = r.modelId
    const v = validateAdvice(r.data, input.transcript)
    const x = validateVocabulary(r.data.vocabulary, input.transcript, input.feedbackLang)
    dropped += x.dropped
    rejected.push(...rejectedOf(r.data.vocabulary, x.errors))
    const advice: Advice[] | null = kept ?? (v.ok ? v.advice.map((a) => ({ ...a, problem: unlabel(a.problem), fix: unlabel(a.fix) })) : null)
    // Only labels that were offered, and only from the call whose advice is kept.
    if (!kept && advice) memoryUsed = notes.filter((n) => r.data.memory_ids.includes(n.label)).map((n) => n.item.id)
    if (!advice) {
      correction = [...(v.ok ? [] : v.errors), ...x.errors]
      raw = { output: r.data, errors: correction }
      continue
    }
    if (x.items.length) return done(advice, { status: x.dropped ? 'partial' : 'complete', items: x.items })
    // An empty list means "nothing to suggest", which a retry after rejected candidates cannot say.
    if (!kept && r.data.vocabulary.length === 0) return done(advice, { status: 'complete', items: [] })
    if (attempt > 0) return unavailable(advice)
    kept = advice
    correction = x.errors
  }
  return { ok: false, raw, modelId }
}

/**
 * The advice step: claim, one LLM call with one corrective retry, save. It writes only the advice
 * (coach_save), never scores, status, schedule or check-in. AI failures are stored, never thrown.
 */
export async function runCoach(db: SupabaseClient, llm: Llm, evaluationId: string, opts: { auto: boolean } & StepOpts): Promise<EvaluationView> {
  const get = async (): Promise<EvaluationView> => must(await db.rpc('evaluation_get', { p_evaluation_id: evaluationId }))
  const claim = must(await db.rpc('coach_claim', { p_evaluation_id: evaluationId, p_auto: opts.auto }))
  if (!claim.claimed) return { ...(await get()), reason: claim.reason }
  const { token, job } = claim
  const now = opts.now ?? Date.now
  const step: StepOpts = { ...opts, deadlineMs: now() + RULES.STEP_BUDGET_S * 1000 }
  const save = async (status: 'valid' | 'invalid' | 'error', code: string | null, advice: unknown, modelId: string | null) =>
    must(await db.rpc('coach_save', { p_evaluation_id: evaluationId, p_token: token, p_status: status, p_error_code: code,
      p_advice: advice, p_prompt_version: ADVICE_PROMPT_VERSION, p_model_id: modelId }))

  try {
    const { data: profile } = await db.from('profiles').select('feedback_lang').maybeSingle()
    const feedbackLang = profile?.feedback_lang === 'en' ? 'en' : 'zh'
    // Only notes that share words with this question and answer; preferences always. Scoring never sees any of it.
    const memory = await readMemory(db, 'advice')
    const notes = related(memory.items.filter((i) => i.kind !== 'preference'), `${job.question.text} ${job.transcript ?? ''}`, MEMORY_LIMITS.advice)
    const preferences = memory.items.filter((i) => i.kind === 'preference').slice(0, MEMORY_LIMITS.preferences).map((i) => i.summary)
    const r = await adviseTranscript(llm, { question: job.question.text, transcript: job.transcript ?? '',
      scores: job.scores, quotes: job.quotes, weaknesses: job.weaknesses, feedbackLang,
      memory: notes.map((n) => ({ id: n.id, kind: n.kind, title: n.title, summary: promptText(n) })), preferences }, step)
    if (r.ok) {
      await save('valid', null, { advice: r.advice, vocabulary: r.vocabulary }, r.modelId)
      // coach_save also queued this answer for memory, in the same transaction (0026).
      await recordUse(db, r.memoryUsed, 'advice', { evaluationId })
      console.log(JSON.stringify({ route: 'interview/coach', vocabulary: r.vocabulary.status, items: r.vocabulary.items.length, dropped: r.dropped }))
      return await get()
    }
    await save('invalid', 'invalid_output', null, r.modelId)
    return await get()
  } catch (e) {
    if (isStale(e)) return await get()
    try {
      const kind = e instanceof AiError ? e.kind : isBadPayload(e) ? 'bad_payload' : 'internal'
      if (!(e instanceof AiError)) console.error(JSON.stringify({ route: 'interview/coach', code: kind }))
      await save(kind === 'invalid_output' ? 'invalid' : 'error', kind, null, null)
    } catch (f) {
      if (!isStale(f)) throw f
    }
    return await get()
  }
}
