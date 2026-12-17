// Direct access to the local Supabase for E2E setup and assertions (local stack only).
import { execSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { createClient } from '@supabase/supabase-js'

const status = JSON.parse(execSync('npx supabase status -o json', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
const pool = new pg.Pool({ connectionString: status.DB_URL, max: 2 })

export async function sql<T = Record<string, unknown>>(q: string, params: unknown[] = []): Promise<T[]> {
  return (await pool.query(q, params)).rows as T[]
}

/** Creates a confirmed account without opening any practice day yet. */
export async function createAccount(prefix = 'e2e-'): Promise<{ email: string; password: string; userId: string }> {
  const email = `${prefix}${randomUUID()}@test.local`
  const password = 'e2e-password-123'
  const admin = createClient(status.API_URL, status.SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
  if (error) throw error
  return { email, password, userId: data.user.id }
}
