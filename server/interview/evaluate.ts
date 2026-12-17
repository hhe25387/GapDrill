import type { SupabaseClient } from '@supabase/supabase-js'
import type { EvaluationView } from '../../shared/interview.js'
import { RULES } from '../../shared/rules.js'
import { AiError, models, runStep, type Llm, type StepOpts } from '../ai/index.js'
import type { Transcriber } from '../ai/transcriber.js'
import { must } from '../http.js'
import { buildScoringPrompt, SCORING_PROMPT_VERSION, type ScoringPromptInput } from '../prompts/scoring.v1.js'
import { ScoringWire, validateScoring, type ScoringPayload } from '../validation/evaluation.js'

const MIN_LEFT_MS = 5_000

type Job = {
  evaluationId: string
  mode: 'assisted' | 'mock'
  timeLimitS: number
  take: { takeNo: number; storagePath: string; mime: string; transcript: string | null; asrQuality: { noSpeechProb?: number | null } | null }
  question: { text: string; category: 'behavioral' | 'project' | 'concept'; audience: 'tech' | 'design' | 'general' | null }
  applicableTags: string[]
}

export const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length

/**
 * Scores one transcript with one corrective retry (spec §6.6 steps 5–6). Pure: no database; also used by
 * scripts/eval-golden.ts. Throws AiError for provider failures.
 */
export async function scoreTranscript(llm: Llm, input: Omit<ScoringPromptInput, 'correction'>, step: StepOpts):
  Promise<{ ok: true; payload: ScoringPayload; modelId: string } | { ok: false; raw: unknown }> {
  const now = step.now ?? Date.now
  let correction: string[] | undefined
  let raw: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    if (step.deadlineMs !== undefined && step.deadlineMs - now() < MIN_LEFT_MS) throw new AiError('transient')
    const { system, prompt } = buildScoringPrompt({ ...input, correction })
    const r = await runStep((timeoutMs) => llm.generate({ model: models().scoring, system, prompt, schema: ScoringWire,
      schemaName: SCORING_PROMPT_VERSION, timeoutMs }), step)
    const v = validateScoring(r.data, input.transcript, input.applicableTags)
    if (v.ok) return { ok: true, payload: v.payload, modelId: r.modelId }
    raw = { output: r.data, errors: v.errors }
    correction = v.errors
  }
  return { ok: false, raw }
}

/** A write refused because a newer claim owns the evaluation: this worker just stops. */
const isStale = (e: unknown) => (e as { code?: string })?.code === 'HC409'
/** Our own RPC refused what we sent: re-running the AI would fail the same way, so it waits for the user. */
export const isBadPayload = (e: unknown) => (e as { code?: string })?.code === 'HC400'

/**
 * The evaluate step (spec §6.6): claim, transcribe (cached on the take), length check, score with one
 * corrective retry, finalize. Transcription and scoring share one STEP_BUDGET_S deadline. Every write
 * carries the claim token. AI failures are stored on the evaluation, never thrown.
 */
export async function runEvaluation(db: SupabaseClient, llm: Llm, transcriber: Transcriber, evaluationId: string,
  opts: { auto: boolean } & StepOpts): Promise<EvaluationView> {
  const get = async (): Promise<EvaluationView> => must(await db.rpc('evaluation_get', { p_evaluation_id: evaluationId }))
  const claim = must(await db.rpc('evaluation_claim', { p_evaluation_id: evaluationId, p_auto: opts.auto }))
  if (!claim.claimed) return { ...(await get()), reason: claim.reason }
  const token: string = claim.token
  const job: Job = claim.job
  const now = opts.now ?? Date.now
  const step: StepOpts = { ...opts, deadlineMs: now() + RULES.STEP_BUDGET_S * 1000 }
  const fail = async (status: 'invalid' | 'insufficient' | 'error', code: string, message: string, raw: unknown = null) =>
    must(await db.rpc('evaluation_fail', { p_evaluation_id: evaluationId, p_token: token, p_status: status,
      p_error_code: code, p_user_message: message, p_raw_output: raw }))

  try {
    let transcript = job.take.transcript
    let noSpeech = job.take.asrQuality?.noSpeechProb ?? null
    if (transcript == null) {
      const { data: audio, error } = await db.storage.from('recordings').download(job.take.storagePath)
      if (error || !audio) throw error ?? new Error('recording missing')
      const t = await runStep((ms) => transcriber.transcribe(audio, job.take.mime, ms), step)
      must(await db.rpc('evaluation_save_transcript', { p_evaluation_id: evaluationId, p_token: token, p_transcript: t.text,
        p_words: t.words, p_asr_quality: { durationS: t.durationS, avgLogprob: t.avgLogprob, noSpeechProb: t.noSpeechProb },
        p_transcriber_id: t.transcriberId }))
      transcript = t.text
      noSpeech = t.noSpeechProb
    }
    // Silence (nothing, or a few hallucinated words over no speech) is an unreadable take, not a short answer:
    // invalid_input lets the user choose another take.
    const words = wordCount(transcript)
    if (words === 0 || (noSpeech != null && noSpeech > RULES.NO_SPEECH_PROB_SILENT && words < RULES.MIN_WORDS_FOR_SCORING)) {
      throw new AiError('invalid_input')
    }
    if (words < RULES.MIN_WORDS_FOR_SCORING) {
      await fail('insufficient', 'too_short', `回答太短（少于 ${RULES.MIN_WORDS_FOR_SCORING} 个词），这次不评分`)
      return await get()
    }

    const scored = await scoreTranscript(llm, { question: job.question.text, category: job.question.category,
      audience: job.question.audience, mode: job.mode, timeLimitS: job.timeLimitS, applicableTags: job.applicableTags, transcript }, step)
    if (scored.ok) {
      must(await db.rpc('finalize_evaluation', { p_evaluation_id: evaluationId, p_token: token, p_payload: { ...scored.payload, modelId: scored.modelId } }))
      return await get()
    }
    await fail('invalid', 'invalid_output', '评价无效，可以重试', scored.raw)
    return await get()
  } catch (e) {
    if (isStale(e)) return await get()
    try {
      if (e instanceof AiError && e.kind === 'invalid_output') {
        await fail('invalid', 'invalid_output', '评价无效，可以重试')
      } else if (e instanceof AiError) {
        await fail('error', e.kind, e.kind === 'invalid_input' ? '这段录音无法识别，可以改选另一段' : e.userMessage)
      } else if (isBadPayload(e)) {
        console.error(JSON.stringify({ route: 'interview/evaluate', code: 'bad_payload' }))
        await fail('error', 'bad_payload', '处理失败，可以重试')
      } else {
        console.error(JSON.stringify({ route: 'interview/evaluate', code: 'internal' }))
        await fail('error', 'internal', '处理失败，可以重试')
      }
    } catch (f) {
      if (!isStale(f)) throw f
    }
    return await get()
  }
}
