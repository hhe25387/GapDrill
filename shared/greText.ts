/** Display helpers for a GRE word card (spec §2.3). Pure, shared by the card and tests. */

export function splitExample(example: string | null | undefined): { en: string; zh: string } {
  if (!example) return { en: '', zh: '' }
  const i = example.indexOf(' — ')
  return i < 0 ? { en: example.trim(), zh: '' } : { en: example.slice(0, i).trim(), zh: example.slice(i + 3).trim() }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Splits a sentence so the word (and simple -s/-es/-ed/-d/-ing, y→ies/ied forms) can be bolded. */
export function highlight(sentence: string, word: string): { text: string; hit: boolean }[] {
  const w = word.toLowerCase()
  const stem = w.endsWith('y') ? `(?:${escape(w)}|${escape(w.slice(0, -1))}(?:ies|ied))` : escape(w.replace(/e$/, ''))
  const forms = w.endsWith('y') ? `${stem}(?:s|ing)?` : `${stem}(?:e|es|ed|d|s|ing)?`
  const re = new RegExp(`\\b(${forms})\\b`, 'gi')
  const out: { text: string; hit: boolean }[] = []
  let last = 0
  for (const m of sentence.matchAll(re)) {
    if (m.index! > last) out.push({ text: sentence.slice(last, m.index), hit: false })
    out.push({ text: m[0], hit: true })
    last = m.index! + m[0].length
  }
  if (last < sentence.length) out.push({ text: sentence.slice(last), hit: false })
  return out
}

export function zhMeanings(defZh: string | null | undefined): string[] {
  return (defZh ?? '').split(/[；;，,]/).map((s) => s.trim()).filter(Boolean).slice(0, 4)
}

export function synonyms(roots: string | null | undefined): string[] {
  const m = roots?.match(/^≈\s*(.+)$/)
  return m ? m[1].split(',').map((s) => s.trim()).filter(Boolean) : []
}
