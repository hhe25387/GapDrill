// Uses the real supabase-js client (no mocking of getSession) to pin offline behaviour (spec §11.3).
// Each test gets a fresh module graph so no client state or auth listeners leak between tests.
import { vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

const KEY = 'hehe-auth'
const expiredSession = {
  access_token: 'expired', refresh_token: 'r1', token_type: 'bearer', expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) - 3600,
  user: { id: 'u-offline', email: 'me@test.local', aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01' },
}

function setOnline(v: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => v })
}

async function freshSession() {
  vi.resetModules()
  setActivePinia(createPinia())
  const { useSession } = await import('@/stores/session')
  return useSession()
}

beforeEach(() => localStorage.setItem(KEY, JSON.stringify(expiredSession)))
afterEach(() => {
  vi.unstubAllGlobals()
  setOnline(true)
  localStorage.clear()
})

test('offline launch with an expired token stays in the app as offline', async () => {
  setOnline(false)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
  const s = await freshSession()
  await s.init()
  expect(s.status).toBe('offline')
  expect(s.user?.id).toBe('u-offline')
  expect(localStorage.getItem(KEY)).not.toBeNull()
})

test('online but the refresh request cannot reach the server → offline, not signed out', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
  const s = await freshSession()
  await s.init()
  expect(s.status).toBe('offline')
  expect(s.user?.id).toBe('u-offline')
}, 15_000)

test('refresh rejected by the server (revoked token) → signed out', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(
    JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid Refresh Token', code: 'refresh_token_not_found' }),
    { status: 400, headers: { 'Content-Type': 'application/json' } })))
  const s = await freshSession()
  await s.init()
  expect(s.status).toBe('signedOut')
  expect(s.user).toBeNull()
})
