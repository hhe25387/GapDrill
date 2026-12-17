import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Advice, VocabularyItem } from '../../shared/interview.js'
import { findAllMatches, findQuote, normalizeForMatch } from '../../shared/quote.js'
import { RULES } from '../../shared/rules.js'

// advice.v5 output: plain wire shape (see validation/evaluation.ts); validateAdvice and validateVocabulary check the content.
export const AdviceWire = z.object({
  advice: z.array(z.object({ quote: z.string(), problem: z.string(), fix: z.string() })),
  vocabulary: z.array(z.object({ source: z.string(), anchor: z.string(), suggestion: z.string(), note: z.string() })),
  /** Labels of the speaker's notes this advice used (n1 …); anything not offered is ignored. */
  memory_ids: z.array(z.string()),
})
export type AdviceWire = z.infer<typeof AdviceWire>

export function validateAdvice(wire: Pick<AdviceWire, 'advice'>, transcript: string): { ok: true; advice: Advice[] } | { ok: false; errors: string[] } {
  const errors: string[] = []
  const n = wire.advice.length
  if (n < RULES.ADVICE_MIN || n > RULES.ADVICE_MAX) errors.push(`give ${RULES.ADVICE_MIN}–${RULES.ADVICE_MAX} suggestions, not ${n}`)
  const seen = new Set<string>()
  const advice: Advice[] = []
  wire.advice.forEach((a, i) => {
    const at = findQuote(transcript, a.quote)
    if (!at) errors.push(`suggestion ${i + 1}: quote "${a.quote}" is not 3+ words copied exactly from the transcript`)
    const key = normalizeForMatch(a.quote).text
    if (seen.has(key)) errors.push(`suggestion ${i + 1}: the same quote is used twice`)
    seen.add(key)
    if (!a.problem.trim()) errors.push(`suggestion ${i + 1}: problem is empty`)
    if (!a.fix.trim()) errors.push(`suggestion ${i + 1}: fix is empty`)
    if (at) advice.push({ quote: a.quote.trim(), start: at.start, end: at.end, problem: a.problem.trim(), fix: a.fix.trim() })
  })
  return errors.length ? { ok: false, errors } : { ok: true, advice }
}

export type VocabularyWire = AdviceWire['vocabulary'][number]

const MAX_PHRASE_WORDS = 8
const MAX_SUGGESTION = 80
const MAX_NOTE = 200
// A clause, not a phrase: a subject pronoun with at least this many words.
const MIN_CLAUSE_WORDS = 4
// Not "one": it is usually a pronoun. Includes the vague quantities that inflate a claim just as a figure does.
const NUMBER_WORDS = new Set(('two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen ' +
  'twenty thirty forty fifty sixty seventy eighty ninety hundred hundreds thousand thousands million millions billion billions percent ' +
  'dozen dozens twice double doubled triple tripled half').split(' '))
const norm = (s: string) => normalizeForMatch(s).text
const words = (s: string) => norm(s).split(' ').filter(Boolean)
/** A figure is one token: 3,000 is not 3 and 000. Commas are only grouping, so 3,000 equals 3000. */
const figures = (s: string) => (s.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, ''))
const quantities = (s: string) => [...figures(s), ...words(s).filter((w) => NUMBER_WORDS.has(w))]

const lettersOnly = (s: string) => norm(s).replace(/ /g, '')
/** "sign-up sheet" for "sign up sheet" sounds the same. Dropping a word ("comes back" for "comes back again") does not, and appears unchanged in the source. */
const onlyRespelled = (suggestion: string, source: string) =>
  lettersOnly(source).includes(lettersOnly(suggestion)) && !source.toLowerCase().includes(suggestion.toLowerCase())

const PLACEHOLDER = /\.\.\.|…|_{2,}|[[\](){}<>]/
const PLACEHOLDER_WORD = /^(tbd|todo|n a|na|none|placeholder|x+|word|phrase|example)$/
const CLAUSE_START = /^(i|we|he|she|they|you|it|this|that|there)\b/
const looksLikeSentence = (s: string) => /[.!?]$/.test(s) || /[.!?;:]\s+\S/.test(s) || (CLAUSE_START.test(norm(s)) && words(s).length >= MIN_CLAUSE_WORDS)

// Facts a form check can see. Each is a general rule about the wording: it cannot judge meaning, so "see if people use it" → "conduct user testing" passes.
const OWNERS = [/\b(i|me|my|mine|myself)\b/, /\b(we|us|our|ours|ourselves)\b/]
const addsOwner = (source: string, suggestion: string) => OWNERS.some((o) => o.test(suggestion) && !o.test(source))
const NEGATION = /\b(not|never|no|none|without|cannot|dont|doesnt|didnt|wont|cant|couldnt|shouldnt|wouldnt|isnt|arent|wasnt|werent|hasnt|havent|hadnt)\b/
const POSSIBILITY = /\b(might|may|maybe|perhaps|probably|possibly|could)\b/
const PLAN = /\b(will|plan|plans|planned|planning|going to|want|wants|hope|hopes|intend|intends|aim|aims)\b/
const SAME_MEANING: { name: string; marker: RegExp; alsoFine: RegExp }[] = [
  { name: 'negation', marker: NEGATION, alsoFine: /\b(unable|fail\w*|avoid\w*|lack\w*|miss\w*|skip\w*|refus\w*|declin\w*)\b/ },
  { name: 'possibility', marker: POSSIBILITY, alsoFine: /\b(likely|potential\w*)\b/ },
  { name: 'plan', marker: PLAN, alsoFine: /\b(would|to|shall|expect\w*|try|prepar\w*)\b/ },
]
const changedMeaning = (source: string, suggestion: string) => SAME_MEANING.find(({ marker, alsoFine }) =>
  marker.test(source) ? !marker.test(suggestion) && !alsoFine.test(suggestion) : marker.test(suggestion))?.name

const MENTIONS_SPEECH_SKILL = /拼写|发音|读音|spell|pronunc/i
/** An English sentence inside a Chinese note: a run of 6+ words, once the source and the suggestion are taken out. */
const ENGLISH_RUN = /(?:[A-Za-z][\w'-]*[\s,]+){5,}[A-Za-z]/

/** Said in place of source, the suggestion would repeat the word just before or after it ("the the bottleneck"). */
function repeatsNeighbour(suggestion: string, transcript: string, at: { start: number; end: number }): string | null {
  const w = words(suggestion)
  const before = words(transcript.slice(0, at.start)).at(-1)
  const after = words(transcript.slice(at.end))[0]
  return w.length && ((before && w[0] === before) || (after && w.at(-1) === after))
    ? 'source must be the whole part that suggestion replaces: the suggestion repeats a word next to it' : null
}

/** The one place this item means, or why it cannot be told. Never falls back to the first match. */
function locate(x: VocabularyWire, transcript: string): { start: number; end: number } | string {
  const all = findAllMatches(transcript, x.source)
  if (!all.length) return `source "${x.source}" is not copied exactly from the transcript`
  if (all.length === 1) return all[0]
  const anchors = x.anchor.trim() ? findAllMatches(transcript, x.anchor) : []
  const inside = anchors.length === 1 ? all.filter((m) => m.start >= anchors[0].start && m.end <= anchors[0].end) : []
  return inside.length === 1 ? inside[0]
    : `source "${x.source}" appears ${all.length} times: anchor must copy words around the one you mean, and appear once`
}

/** Why one item cannot be kept, or null. These checks catch form and some invented facts: they cannot prove the suggestion means the same. */
function itemProblem(x: VocabularyWire, source: string, said: Set<string>, feedbackLang: 'zh' | 'en'): string | null {
  const [suggestion, note] = [x.suggestion.trim(), x.note.trim()]
  if (!norm(suggestion) || !note) return 'suggestion and note must not be empty'
  if (words(source).length > MAX_PHRASE_WORDS || words(suggestion).length > MAX_PHRASE_WORDS) return 'source and suggestion must be a word or short phrase'
  if (suggestion.length > MAX_SUGGESTION || note.length > MAX_NOTE) return 'too long'
  if (PLACEHOLDER.test(suggestion) || PLACEHOLDER_WORD.test(norm(suggestion))) return 'suggestion has a placeholder'
  if (looksLikeSentence(suggestion)) return 'suggestion must be a word or phrase, not a sentence'
  if (onlyRespelled(suggestion, source)) return 'suggestion only changes spelling or punctuation, which cannot be heard'
  if (norm(suggestion) === norm(source)) return 'suggestion is the same as source'
  if (/(?!\p{Script=Latin})\p{L}/u.test(suggestion)) return 'suggestion must be English'
  const added = quantities(suggestion).find((q) => !said.has(q))
  if (added) return `suggestion adds the number "${added}", which was not said`
  if (addsOwner(norm(source), norm(suggestion))) return 'suggestion changes who did it'
  const changed = changedMeaning(norm(source), norm(suggestion))
  if (changed) return `suggestion changes the ${changed} in the source`
  if (MENTIONS_SPEECH_SKILL.test(note)) return 'note must not mention spelling or pronunciation'
  if (feedbackLang === 'zh' && ENGLISH_RUN.test(note.replace(source, '').replace(suggestion, ''))) return 'note must not include an English example sentence'
  return null
}

/** Checks each item on its own: a bad one is dropped and the rest are kept. */
export function validateVocabulary(list: VocabularyWire[], transcript: string, feedbackLang: 'zh' | 'en' = 'zh'): { items: VocabularyItem[]; errors: string[]; dropped: number } {
  const said = new Set(quantities(transcript))
  const seen = new Set<string>()
  const items: VocabularyItem[] = []
  const errors: string[] = []
  let dropped = 0
  list.forEach((x, i) => {
    const at = locate(x, transcript)
    const source = typeof at === 'string' ? '' : transcript.slice(at.start, at.end)
    const place = typeof at === 'string' ? '' : `at ${at.start}`
    const wording = `said ${norm(x.suggestion)}`
    const problem = typeof at === 'string' ? at
      : seen.has(place) ? 'the same place is used twice'
      : seen.has(wording) ? 'the same suggestion is used twice'
      : repeatsNeighbour(x.suggestion, transcript, at) ?? itemProblem(x, source, said, feedbackLang)
    if (problem || typeof at === 'string') {
      errors.push(`vocabulary item ${i + 1}: ${problem}`)
      dropped++
    } else if (items.length >= RULES.VOCABULARY_MAX) {
      dropped++
    } else {
      seen.add(place).add(wording)
      const suggestion = x.suggestion.trim()
      const id = createHash('sha256').update(`${at.start}:${at.end}\n${suggestion}`).digest('hex').slice(0, 16)
      items.push({ id, source, start: at.start, end: at.end, suggestion, note: x.note.trim() })
    }
  })
  return { items, errors, dropped }
}
