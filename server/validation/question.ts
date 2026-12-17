import { z } from 'zod'
import { COMPETENCIES } from '../../shared/interview.js'
import { AiError } from '../ai/errors.js'

// question.v4 output in two steps:
// 1. QuestionWire — the shape requested from the model. Structured outputs only pass limits and enums to the
//    model as descriptions (they are not enforced), so the wire shape holds plain strings and arrays; the
//    prompt states the limits.
// 2. normalizeQuestion() trims every text and caps patterns (3), then QuestionStrict checks
//    everything. A blank text, too few items, more than 6 structure steps (the last step is usually the
//    close — never cut it), a topic over 60 characters (it is a dedupe key — never cut it) or an unknown
//    competency fails as invalid_output, which gets one corrective retry.

export const LIMITS = { textMin: 10, textMax: 400, topicMax: 60, structureMax: 6, patternsMin: 2, patternsMax: 3 } as const

export const QuestionWire = z.object({
  text: z.string(),
  competency: z.string(),
  topic: z.string(),
  prep_card: z.object({
    focus: z.string(),
    structure: z.array(z.string()),
    patterns: z.array(z.string()),
  }),
  /** Label of the memory the question is based on (m1 …), or empty. Checked against the labels offered in generate.ts. */
  memory_id: z.string(),
})
export type QuestionWire = z.infer<typeof QuestionWire>

const text = z.string().min(1)
export const QuestionStrict = z.object({
  text: z.string().min(LIMITS.textMin).max(LIMITS.textMax),
  competency: z.enum(COMPETENCIES),
  topic: text.max(LIMITS.topicMax),
  memory_id: z.string(),
  prep_card: z.object({
    focus: text,
    structure: z.array(text).min(1).max(LIMITS.structureMax),
    patterns: z.array(text).min(LIMITS.patternsMin).max(LIMITS.patternsMax),
  }),
})
export type QuestionOutput = z.infer<typeof QuestionStrict>

/** Trim, cap patterns, then validate strictly; throws AiError('invalid_output'). */
export function normalizeQuestion(q: QuestionWire): QuestionOutput {
  const t = (s: string) => s.trim()
  const out = {
    text: t(q.text),
    competency: t(q.competency),
    memory_id: t(q.memory_id),
    topic: t(q.topic),
    prep_card: {
      focus: t(q.prep_card.focus),
      structure: q.prep_card.structure.map(t),
      patterns: q.prep_card.patterns.slice(0, LIMITS.patternsMax).map(t),
    },
  }
  const r = QuestionStrict.safeParse(out)
  if (!r.success) throw new AiError('invalid_output', { cause: r.error })
  return r.data
}
