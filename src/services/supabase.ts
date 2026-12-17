import { createClient } from '@supabase/supabase-js'
import { RULES } from '@shared/rules'

/** Fixed key so the app can read the persisted session itself when offline (spec §11.3). */
export const AUTH_STORAGE_KEY = 'hehe-auth'

export const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY, {
  auth: { storageKey: AUTH_STORAGE_KEY },
})

export type ApiError = Error & { status: number; timeout?: boolean; body?: { error?: string; message?: string } }

/**
 * Calls our own /api with the current access token. Times out after `timeoutMs`
 * (default CLIENT_API_TIMEOUT_S) with `{ status: 0, timeout: true }`; error responses carry status and body.
 */
export async function apiFetch<T>(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const { timeoutMs = RULES.CLIENT_API_TIMEOUT_S * 1000, ...rest } = init
  const { data } = await supabase.auth.getSession()
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  let res: Response
  try {
    res = await fetch(path, {
      ...rest,
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...rest.headers, Authorization: `Bearer ${data.session?.access_token ?? ''}` },
    })
  } catch (e) {
    const timeout = ctrl.signal.aborted
    throw Object.assign(new Error(`api ${path} ${timeout ? 'timed out' : 'failed'}`), { status: 0, timeout, cause: e }) as ApiError
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) {
    const body = await res.json().catch(() => undefined)
    throw Object.assign(new Error(`api ${path} failed: ${res.status}`), { status: res.status, body }) as ApiError
  }
  return res.json() as Promise<T>
}
