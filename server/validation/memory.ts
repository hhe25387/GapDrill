import { z } from 'zod'
import type { MemoryKind, MemoryOrigin } from '../../shared/memory.js'

export const MemoryWire = z.object({
  items: z.array(z.object({
    kind: z.string(), title: z.string(), summary: z.string(), keywords: z.array(z.string()), match_id: z.string(), uncertain: z.boolean(),
  })),
})
export type MemoryWire = z.infer<typeof MemoryWire>
export type MemoryDraft = { kind: MemoryKind; title: string; summary: string; keywords: string[]; matchId: string | null; uncertain: boolean }

const KINDS: MemoryKind[] = ['background', 'experience', 'idea', 'preference']
const ANSWER_KINDS: MemoryKind[] = ['experience', 'idea']
export const MEMORY_MAX_ITEMS = 5

/**
 * Keeps the usable items: a known kind (only experiences and ideas from an answer), a title and a summary.
 * A match label the prompt did not offer becomes a new item, never a guess at another one. Text is trimmed and capped.
 */
export function normalizeMemory(w: MemoryWire, origin: MemoryOrigin, labels: Map<string, string>): { items: MemoryDraft[]; dropped: number } {
  const allowed = origin === 'answer' ? ANSWER_KINDS : KINDS
  const items: MemoryDraft[] = []
  let dropped = 0
  for (const x of w.items) {
    const kind = x.kind.trim() as MemoryKind
    const [title, summary] = [x.title.trim().slice(0, 120), x.summary.trim().slice(0, 1000)]
    if (!allowed.includes(kind) || !title || !summary || items.length >= MEMORY_MAX_ITEMS) { dropped++; continue }
    const keywords = [...new Set(x.keywords.map((k) => k.trim().toLowerCase()).filter((k) => k && k.length <= 40))].slice(0, 8)
    items.push({ kind, title, summary, keywords, matchId: labels.get(x.match_id.trim()) ?? null, uncertain: x.uncertain })
  }
  return { items, dropped }
}
