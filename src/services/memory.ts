import { RULES } from '@shared/rules'
import { waitsForReview, type MemoryItem, type MemoryKind, type MemorySource, type Performance } from '@shared/memory'
import { apiFetch, supabase } from './supabase'

const rpc = async <T>(fn: string, args: Record<string, unknown> = {}): Promise<T> => {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw error
  return data as T
}
const rowToItem = (r: any): MemoryItem => ({ id: r.id, kind: r.kind, title: r.title, summary: r.summary, keywords: r.keywords ?? [], facts: r.facts ?? [],
  status: r.status, reviewReason: r.review_reason, origin: r.origin, originSourceId: r.origin_source_id, editedAt: r.edited_at, replacedAt: r.replaced_at, createdAt: r.created_at, updatedAt: r.updated_at })
const rowToSource = (r: any): MemorySource => ({ id: r.id, kind: r.kind, body: r.body, evaluationId: r.evaluation_id, status: r.status, attempts: r.attempts,
  errorCode: r.error_code, itemsAdded: r.items_added, createdAt: r.created_at, processedAt: r.processed_at })

export const memoryService = {
  async items(): Promise<MemoryItem[]> {
    const { data, error } = await supabase.from('memory_items').select('*').order('updated_at', { ascending: false })
    if (error) throw error
    return (data ?? []).map(rowToItem)
  },
  async sources(limit = 20): Promise<MemorySource[]> {
    const { data, error } = await supabase.from('memory_sources').select('*').order('created_at', { ascending: false }).limit(limit)
    if (error) throw error
    return (data ?? []).map(rowToSource)
  },
  performance: () => rpc<Performance>('memory_performance'),
  /** "这条判断不准": the weakness stops steering questions for 14 days; mute false lifts it. */
  mute: (tag: string, mute: boolean) => rpc<Performance>('memory_mute_weakness', { p_tag: tag, p_mute: mute }),
  /** The original text of some sources, to show beside what was taken from them. */
  async bodies(ids: string[]): Promise<Record<string, string>> {
    if (!ids.length) return {}
    const { data, error } = await supabase.from('memory_sources').select('id, body').in('id', ids)
    if (error) throw error
    return Object.fromEntries((data ?? []).map((r: { id: string; body: string }) => [r.id, r.body]))
  },
  /** The stories behind the last 10 questions, newest first, as recorded. */
  async recentQuestionStories(): Promise<string[]> {
    const { data, error } = await supabase.from('memory_uses').select('title').eq('purpose', 'question').order('created_at', { ascending: false }).limit(10)
    if (error) throw error
    return (data ?? []).map((r: { title: string }) => r.title)
  },
  /** Items and later facts waiting for review, for the count on Today. */
  async reviewCount(): Promise<number> {
    const { data, error } = await supabase.from('memory_items').select('status, facts')
    if (error) throw error
    return (data ?? []).filter((r: Pick<MemoryItem, 'status' | 'facts'>) => waitsForReview(r)).length
  },
  /** Saved as written, before any AI runs: a failed extraction never loses the note. */
  add: (kind: 'note' | 'profile', body: string) => rpc<MemorySource | null>('memory_add', { p_kind: kind, p_body: body }),
  /** Leave keywords out to have them rebuilt from a changed title or summary. */
  update: (id: string, patch: Partial<Pick<MemoryItem, 'title' | 'summary' | 'kind' | 'status' | 'keywords'>> & { kind?: MemoryKind; absorbFacts?: string[] }) =>
    rpc<MemoryItem>('memory_item_update', { p_item_id: id, p_patch: patch }),
  fact: (itemId: string, sourceId: string, action: 'confirm' | 'remove') =>
    rpc<MemoryItem>('memory_fact_update', { p_item_id: itemId, p_source_id: sourceId, p_action: action }),
  remove: (id: string) => rpc<void>('memory_item_delete', { p_item_id: id }),
  retry: (sourceId: string) => rpc<MemorySource>('memory_retry', { p_source_id: sourceId }),
  /** Extracts memory from one source, or from every source waiting. Shares the advice function (12-function limit). */
  process: (sourceId?: string) => apiFetch<{ sources: MemorySource[] }>('/api/interview/coach',
    { method: 'POST', body: JSON.stringify({ action: 'memory', ...(sourceId ? { sourceId } : {}) }), timeoutMs: RULES.CLIENT_AI_TIMEOUT_S * 1000 }),
  /** Fire and forget: memory work must never block or fail the page that started it. */
  processInBackground(): void {
    memoryService.process().catch(() => {})
  },
}
