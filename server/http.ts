import type { VercelResponse } from '@vercel/node'
import { AiError } from './ai/errors.js'
import { isAuthError } from './auth.js'

// Counting RPCs raise these SQLSTATEs (supabase/migrations/0010_interview_rpc.sql, 0013_evaluation.sql).
const SQL_ERRORS: Record<string, [number, string]> = {
  HC400: [400, 'invalid'],
  HC404: [404, 'not_found'],
  HC409: [409, 'conflict'],
  HC423: [423, 'other_device'],
  HC429: [409, 'take_limit'],
  HC410: [409, 'already_final'],
  // Malformed input that slipped past route validation (bad uuid / number out of range / check constraint).
  '22P02': [400, 'invalid'],
  '22003': [400, 'invalid'],
  '23514': [400, 'invalid'],
}

/** Maps any error to one HTTP response and logs route, code and duration only (spec §12.3). */
export function sendError(res: VercelResponse, route: string, e: unknown, startedAt = Date.now()) {
  const ms = Date.now() - startedAt
  if (e instanceof AiError) {
    console.warn(JSON.stringify({ route, code: `ai_${e.kind}`, ms }))
    const status = e.kind === 'rate_limited' || e.kind === 'transient' ? 503 : 502
    return res.status(status).json({ error: e.kind, message: e.userMessage })
  }
  const err = e as { code?: string; status?: number }
  const mapped = err?.code ? SQL_ERRORS[err.code] : undefined
  if (mapped) {
    console.warn(JSON.stringify({ route, code: err.code, ms }))
    return res.status(mapped[0]).json({ error: mapped[1] })
  }
  if (err && isAuthError(err)) return res.status(401).json({ error: 'unauthorized' })
  console.error(JSON.stringify({ route, code: err?.code ?? 'internal', ms }))
  return res.status(500).json({ error: 'internal' })
}

/** Throws the Supabase error so sendError can map it; returns data otherwise. */
export function must<T>(r: { data: T; error: unknown }): T {
  if (r.error) throw r.error
  return r.data
}
