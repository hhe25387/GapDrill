import type { SupabaseClient } from '@supabase/supabase-js'
import { EMPTY_MEMORY, type MemoryContext } from '../../shared/memory.js'
import type { GeneratedQuestion } from '../interview/generate.js'

/**
 * Memory a task may use (rules in memory_usable, 0025). A failed read gives no memory: the practice
 * goes on exactly as without it.
 */
export async function readMemory(db: SupabaseClient, purpose: 'question' | 'prep' | 'advice'): Promise<MemoryContext> {
  try {
    const { data, error } = await db.rpc('memory_for', { p_purpose: purpose })
    if (error || !data) throw error ?? new Error('no data')
    return data as MemoryContext
  } catch {
    console.warn(JSON.stringify({ route: 'memory', code: 'read_failed', purpose }))
    return EMPTY_MEMORY
  }
}

/** Records what was given to a task. Never throws: a lost record must not undo the practice. */
export async function recordUse(db: SupabaseClient, ids: string[], purpose: 'question' | 'prep' | 'advice',
  where: { sessionId?: string | null; evaluationId?: string | null }): Promise<void> {
  if (!ids.length) return
  try {
    const { error } = await db.rpc('memory_record_use', { p_item_ids: ids, p_purpose: purpose,
      p_session_id: where.sessionId ?? null, p_evaluation_id: where.evaluationId ?? null })
    if (error) throw error
  } catch {
    console.warn(JSON.stringify({ route: 'memory', code: 'record_failed', purpose }))
  }
}

/** Records the memory behind a new card, only when the session saved is the one just written (not a race's). */
export async function recordUses(db: SupabaseClient, session: { id: string; question: { text: string } } | null, g: GeneratedQuestion): Promise<void> {
  if (!session || session.question.text !== g.question.text) return
  await recordUse(db, g.memoryUsed.question, 'question', { sessionId: session.id })
  await recordUse(db, g.memoryUsed.prep, 'prep', { sessionId: session.id })
}
