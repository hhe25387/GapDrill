import type { SupabaseClient } from '@supabase/supabase-js'
import type { MemorySource } from '../../shared/memory.js'
import { labelled } from '../../shared/memory.js'
import { RULES } from '../../shared/rules.js'
import { AiError, models, runStep, type Llm, type StepOpts } from '../ai/index.js'
import { must } from '../http.js'
import { buildMemoryPrompt, MEMORY_PROMPT_VERSION } from '../prompts/memory.v2.js'
import { MemoryWire, normalizeMemory } from '../validation/memory.js'

// Keep this much of the route's time for saving and answering after the last source.
const MIN_LEFT_MS = 30_000
const isStale = (e: unknown) => (e as { code?: string })?.code === 'HC409'

/**
 * Extracts memory from one source: claim, one AI step, save once. A failure is stored on the source (to retry
 * later) and never thrown, so it cannot touch an interview, a check-in or an evaluation. Logs counts only.
 */
export async function processSource(db: SupabaseClient, llm: Llm, sourceId: string, step: StepOpts = {}): Promise<MemorySource> {
  const claim = must(await db.rpc('memory_claim', { p_source_id: sourceId }))
  if (!claim.claimed) return claim.source
  const source: MemorySource = claim.source
  try {
    const existing = labelled(claim.existing as { id: string; kind: string; title: string; summary: string }[], 'e')
    const labels = new Map(existing.map((e) => [e.label, e.item.id]))
    const { system, prompt } = buildMemoryPrompt({ kind: source.kind, body: source.body,
      existing: existing.map((e) => ({ label: e.label, kind: e.item.kind, title: e.item.title, summary: e.item.summary })) })
    const r = await runStep((timeoutMs) => llm.generate({ model: models().scoring, system, prompt, schema: MemoryWire,
      schemaName: MEMORY_PROMPT_VERSION, timeoutMs }), step)
    const { items, dropped } = normalizeMemory(r.data, source.kind, labels)
    const saved: MemorySource = must(await db.rpc('memory_save', { p_source_id: sourceId, p_token: claim.token,
      p_items: items, p_prompt_version: MEMORY_PROMPT_VERSION, p_model_id: r.modelId }))
    console.log(JSON.stringify({ route: 'memory', kind: source.kind, items: items.length, added: saved.itemsAdded, dropped }))
    return saved
  } catch (e) {
    if (isStale(e)) return must(await db.rpc('memory_claim', { p_source_id: sourceId })).source
    const code = e instanceof AiError ? e.kind : 'internal'
    console.error(JSON.stringify({ route: 'memory', code }))
    return must(await db.rpc('memory_fail', { p_source_id: sourceId, p_token: claim.token, p_code: code }))
  }
}

/** Every source that can be processed now, one after another, while the route has time. */
export async function processPending(db: SupabaseClient, llm: Llm, opts: StepOpts = {}): Promise<MemorySource[]> {
  const now = opts.now ?? Date.now
  const deadlineMs = now() + RULES.STEP_BUDGET_S * 1000
  const ids: string[] = must(await db.rpc('memory_pending'))
  const out: MemorySource[] = []
  for (const id of ids) {
    if (deadlineMs - now() < MIN_LEFT_MS) break
    out.push(await processSource(db, llm, id, { ...opts, deadlineMs }))
  }
  return out
}
