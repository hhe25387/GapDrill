import { execSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import pg from 'pg'

type Status = { API_URL: string; ANON_KEY: string; SERVICE_ROLE_KEY: string; DB_URL: string }

let cached: Status | null = null
/** Local Supabase connection info, read at runtime so no keys live in the repo. */
export function localStatus(): Status {
  cached ??= JSON.parse(execSync('npx supabase status -o json', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
  return cached!
}

const noSession = { auth: { persistSession: false, autoRefreshToken: false } }

export function adminClient(): SupabaseClient {
  const s = localStatus()
  return createClient(s.API_URL, s.SERVICE_ROLE_KEY, noSession)
}

/** Creates a confirmed user and returns a client signed in as that user. */
export async function createUser(email = `u-${randomUUID()}@test.local`): Promise<{ client: SupabaseClient; userId: string }> {
  const password = `pw-${randomUUID()}`
  const { data, error } = await adminClient().auth.admin.createUser({ email, password, email_confirm: true })
  if (error) throw error
  const s = localStatus()
  const client = createClient(s.API_URL, s.ANON_KEY, noSession)
  const { error: signInError } = await client.auth.signInWithPassword({ email, password })
  if (signInError) throw signInError
  return { client, userId: data.user.id }
}

let pool: pg.Pool | null = null
/** Runs SQL as the postgres superuser (test setup only). */
export async function sql<T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> {
  pool ??= new pg.Pool({ connectionString: localStatus().DB_URL, max: 2 })
  return (await pool.query(query, params)).rows as T[]
}

/**
 * Test words use rank >= 100000; delete them (and dependent progress/attempts) after each file.
 * Integration files run serially (fileParallelism: false) because gre_words is a shared table.
 */
export async function cleanupTestWords(): Promise<void> {
  await sql(`delete from gre_words where rank >= 100000`)
}

export async function closeSql(): Promise<void> {
  await pool?.end()
  pool = null
}

/** Calls a Vercel handler in-process as the given user (or without a token). */
export async function callApi(
  handler: (req: any, res: any) => unknown,
  client: SupabaseClient | null,
  body: unknown = {},
): Promise<{ status: number; body: any }> {
  const s = localStatus()
  process.env.VITE_SUPABASE_URL = s.API_URL
  process.env.VITE_SUPABASE_ANON_KEY = s.ANON_KEY
  const token = client ? (await client.auth.getSession()).data.session?.access_token : undefined
  const req = { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body, query: {} }
  const out = { status: 0, body: undefined as any }
  const res = {
    status(code: number) { out.status = code; return res },
    json(b: unknown) { out.body = b; return res },
  }
  await handler(req, res)
  return out
}

/** A route handler with an action field added to every request body. */
export const withAction = (handler: (req: any, res: any) => unknown, action: string) =>
  (req: any, res: any) => handler({ ...req, body: { ...req.body, action } }, res)
