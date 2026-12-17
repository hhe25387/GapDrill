import type { VercelRequest } from '@vercel/node'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

/**
 * Supabase client acting as the caller, from `Authorization: Bearer <jwt>`.
 * The user id is never taken from the request body; RLS and auth.uid() decide.
 */
export function userClientFromRequest(req: VercelRequest): SupabaseClient | null {
  const header = req.headers.authorization
  const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null
  if (!token) return null
  return createClient(process.env.VITE_SUPABASE_URL!, process.env.VITE_SUPABASE_ANON_KEY!, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

// PostgREST JWT errors (expired / bad signature / missing), revoked EXECUTE for anon, and our own 28000.
const AUTH_CODES = new Set(['PGRST301', 'PGRST302', 'PGRST303', '42501', '28000'])

/** True when a Supabase error means "the caller is not (validly) signed in" → respond 401, not 500. */
export function isAuthError(error: { code?: string; status?: number }): boolean {
  return AUTH_CODES.has(error.code ?? '') || error.status === 401 || error.status === 403
}
