export type GreWordInput = {
  word: string
  pos: string
  phonetic?: string
  def_en: string
  def_zh?: string
  example?: string
  roots?: string
  rank: number
}
export type CsvError = { line: number; message: string }

const REQUIRED = ['word', 'pos', 'def_en'] as const
const OPTIONAL = ['def_zh', 'example', 'roots'] as const

/** RFC-4180-style parse into records with their 1-based starting line numbers. */
function records(text: string): { line: number; fields: string[] }[] {
  const out: { line: number; fields: string[] }[] = []
  let fields: string[] = []
  let field = ''
  let quoted = false
  let line = 1
  let start = 1
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (c === '"') quoted = false
      else { if (c === '\n') line++; field += c }
    } else if (c === '"') quoted = true
    else if (c === ',') { fields.push(field); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      fields.push(field)
      if (fields.some((f) => f !== '')) out.push({ line: start, fields })
      fields = []; field = ''; line++; start = line
    } else field += c
  }
  fields.push(field)
  if (fields.some((f) => f !== '')) out.push({ line: start, fields })
  return out
}

export function parseGreCsv(text: string): { rows: GreWordInput[]; errors: CsvError[] } {
  const [head, ...body] = records(text.replace(/^﻿/, ''))
  if (!head) return { rows: [], errors: [{ line: 1, message: 'empty file' }] }
  const cols = head.fields.map((h) => h.trim().toLowerCase())
  const missing = REQUIRED.find((c) => !cols.includes(c))
  if (missing) return { rows: [], errors: [{ line: 1, message: `missing column: ${missing}` }] }

  const rows: GreWordInput[] = []
  const errors: CsvError[] = []
  const seen = new Set<string>()
  for (const { line, fields } of body) {
    const get = (name: string) => {
      const i = cols.indexOf(name)
      const v = i >= 0 ? fields[i]?.trim() : undefined
      return v ? v : undefined
    }
    const empty = REQUIRED.find((c) => !get(c))
    if (empty) { errors.push({ line, message: `missing ${empty}` }); continue }
    const word = get('word')!
    if (seen.has(word.toLowerCase())) { errors.push({ line, message: `duplicate word "${word}"` }); continue }
    seen.add(word.toLowerCase())
    const rankRaw = get('rank')
    // Default rank = line number, so it can't collide with explicit ranks earlier in the file.
    const row: GreWordInput = { word, pos: get('pos')!, def_en: get('def_en')!, rank: rankRaw ? Number(rankRaw) : line - 1 }
    if (!Number.isInteger(row.rank) || row.rank < 1 || row.rank >= 100000) {
      errors.push({ line, message: `bad rank "${rankRaw}" (whole number 1–99999)` })
      continue
    }
    for (const c of OPTIONAL) { const v = get(c); if (v) row[c] = v }
    const ipa = get('phonetic')
    if (ipa) row.phonetic = `/${ipa.replace(/^[[/]|[\]/]$/g, '').trim()}/`
    rows.push(row)
  }
  return { rows, errors }
}
