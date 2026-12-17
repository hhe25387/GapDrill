import type { VercelRequest, VercelResponse } from '@vercel/node'
import type { SupabaseClient } from '@supabase/supabase-js'
import { userClientFromRequest } from '../auth.js'
import { sendError } from '../http.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)
export const isText = (v: unknown, max = 128): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** POST-only route as the calling user; errors go through sendError. */
export function postRoute(route: string, fn: (db: SupabaseClient, body: any, res: VercelResponse) => Promise<unknown>) {
  return async (req: VercelRequest, res: VercelResponse) => {
    const started = Date.now()
    if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' })
    const db = userClientFromRequest(req)
    if (!db) return res.status(401).json({ error: 'unauthorized' })
    try {
      return await fn(db, req.body ?? {}, res)
    } catch (e) {
      return sendError(res, route, e, started)
    }
  }
}
