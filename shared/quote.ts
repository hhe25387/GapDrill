import { RULES } from './rules.js'

// Quote matching for AI output validation (spec §6.9): lower-case, punctuation removed, whitespace collapsed.
// Apostrophes are dropped ("don't" = "dont"); any other punctuation separates words ("follow-up" = "follow up").

const APOSTROPHE = /['’ʼ]/u
const SEPARATOR = /[\p{P}\p{S}\s]/u

/** Normalized text plus, for each normalized index, the index of the original character. */
export function normalizeForMatch(input: string): { text: string; map: number[] } {
  // NFC first so a decomposed accent matches a composed one. Offsets index this NFC string, which equals the
  // original for transcripts (Whisper and the client produce NFC).
  const s = input.normalize('NFC')
  let text = ''
  const map: number[] = []
  let gap = -1
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (APOSTROPHE.test(ch)) continue
    if (SEPARATOR.test(ch)) {
      if (gap < 0) gap = i
      continue
    }
    if (gap >= 0 && text.length) {
      text += ' '
      map.push(gap)
    }
    gap = -1
    // Some characters lower-case to more than one unit (İ → i̇): map every unit back to the same original index.
    for (const c of ch.toLowerCase()) {
      text += c
      map.push(i)
    }
  }
  return { text, map }
}

/** Offsets of every whole-word match of `needle` in the original text, of any length. */
export function findAllMatches(text: string, needle: string): { start: number; end: number }[] {
  const q = normalizeForMatch(needle).text
  if (!q) return []
  const t = normalizeForMatch(text)
  const found: { start: number; end: number }[] = []
  for (let at = t.text.indexOf(q); at >= 0; at = t.text.indexOf(q, at + 1)) {
    const end = at + q.length
    if ((at === 0 || t.text[at - 1] === ' ') && (end === t.text.length || t.text[end] === ' ')) {
      found.push({ start: t.map[at], end: t.map[end - 1] + 1 })
    }
  }
  return found
}

/** Offsets of the first whole-word match of `quote` in the original transcript; null if too short or absent. */
export function findQuote(transcript: string, quote: string): { start: number; end: number } | null {
  const q = normalizeForMatch(quote).text
  if (!q || q.split(' ').length < RULES.MIN_QUOTE_WORDS) return null
  return findAllMatches(transcript, quote)[0] ?? null
}

const CONTEXT_MAX = 220
/** The real sentence around a span, cut to a short window when the text has no sentence ends. */
export function sentenceAround(text: string, start: number, end: number): string {
  const before = text.slice(0, start)
  const from = Math.max(...[...before.matchAll(/[.!?]\s+/g)].map((m) => m.index + m[0].length), 0)
  const next = /[.!?](?=\s|$)/.exec(text.slice(end))
  const to = next ? end + next.index + 1 : text.length
  if (to - from <= CONTEXT_MAX) return text.slice(from, to).trim()
  const side = Math.max(0, (CONTEXT_MAX - (end - start)) >> 1)
  const left = Math.max(from, start - side)
  const right = Math.min(to, end + side)
  return `${left > from ? '… ' : ''}${text.slice(left, right).trim()}${right < to ? ' …' : ''}`
}
