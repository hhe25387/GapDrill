import { z } from 'zod'
import { findQuote } from '../../shared/quote.js'
import { RUBRIC_VERSION, SCORING_PROMPT_VERSION } from '../prompts/scoring.v1.js'

// scoring.v1 output. As in Plan 2a, the wire shape asked from the model holds plain numbers, strings and
// arrays (structured outputs do not enforce limits or enums); validateScoring checks everything, including
// that every quote really is in the transcript, and builds the finalize_evaluation payload.

export const DIMENSIONS = ['relevance', 'structure', 'specificity', 'language'] as const
export type Dimension = (typeof DIMENSIONS)[number]

const Dim = z.object({ score: z.number(), quote: z.string() })
export const ScoringWire = z.object({
  scores: z.object({ relevance: Dim, structure: Dim, specificity: Dim, language: Dim }),
  weaknesses: z.array(z.object({ tag: z.string(), state: z.string(), evidence: z.string() })),
})
export type ScoringWire = z.infer<typeof ScoringWire>

type Span = { text: string; start: number; end: number }
export type WeaknessState =
  | { tag: string; state: 'not_found' | 'unable' }
  | { tag: string; state: 'present'; evidence: string; offsets: [number, number] }
export type ScoringPayload = {
  scores: Record<Dimension, number>
  quotes: Record<Dimension, Span>
  weaknesses: WeaknessState[]
  rubricVersion: string
  promptVersion: string
}

export function validateScoring(wire: ScoringWire, transcript: string, applicableTags: string[]):
  { ok: true; payload: ScoringPayload } | { ok: false; errors: string[] } {
  const errors: string[] = []
  const scores = {} as Record<Dimension, number>
  const quotes = {} as Record<Dimension, Span>
  for (const d of DIMENSIONS) {
    const { score, quote } = wire.scores[d]
    if (!Number.isInteger(score) || score < 1 || score > 5) errors.push(`${d}: score must be an integer from 1 to 5`)
    const at = findQuote(transcript, quote)
    if (!at) errors.push(`${d}: quote "${quote}" is not 3+ words copied exactly from the transcript`)
    scores[d] = score
    quotes[d] = { text: quote.trim(), ...(at ?? { start: -1, end: -1 }) }
  }
  const weaknesses: WeaknessState[] = []
  const seen = new Set<string>()
  for (const w of wire.weaknesses) {
    const tag = w.tag.trim()
    if (!applicableTags.includes(tag)) { errors.push(`${tag}: not one of the listed tags`); continue }
    if (seen.has(tag)) { errors.push(`${tag}: listed more than once`); continue }
    seen.add(tag)
    const state = w.state.trim()
    if (state === 'not_found' || state === 'unable') weaknesses.push({ tag, state })
    else if (state === 'present') {
      const at = findQuote(transcript, w.evidence)
      if (!at) errors.push(`${tag}: "present" needs evidence of 3+ words copied exactly from the transcript`)
      else weaknesses.push({ tag, state, evidence: w.evidence.trim(), offsets: [at.start, at.end] })
    } else errors.push(`${tag}: state must be present, not_found or unable`)
  }
  for (const tag of applicableTags) if (!seen.has(tag)) errors.push(`${tag}: missing; give a state for every listed tag`)
  if (errors.length) return { ok: false, errors }
  return { ok: true, payload: { scores, quotes, weaknesses, rubricVersion: RUBRIC_VERSION, promptVersion: SCORING_PROMPT_VERSION } }
}
