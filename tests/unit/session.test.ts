import { setActivePinia, createPinia } from 'pinia'
import { vi } from 'vitest'

const auth = {
  getSession: vi.fn(),
  refreshSession: vi.fn(),
  signInWithPassword: vi.fn(),
  signUp: vi.fn(),
  signOut: vi.fn(),
  onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe() {} } } })),
}
vi.mock('@/services/supabase', () => ({ supabase: { auth }, AUTH_STORAGE_KEY: 'hehe-auth' }))

const { useSession } = await import('@/stores/session')
const user = { id: 'u1', email: 'a@b.c' }

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

test('valid session → signedIn', async () => {
  auth.getSession.mockResolvedValue({ data: { session: { user, expires_at: Math.floor(Date.now() / 1000) + 3600 } }, error: null })
  const s = useSession()
  await s.init()
  expect(s.status).toBe('signedIn')
  expect(s.user?.id).toBe('u1')
})

test('no session → signedOut', async () => {
  auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
  const s = useSession()
  await s.init()
  expect(s.status).toBe('signedOut')
})

test('signing in as a different account clears the previous account\'s cached data', async () => {
  const { useProfile } = await import('@/stores/profile')
  auth.signInWithPassword.mockResolvedValue({ data: { session: { user: { id: 'u2' } } }, error: null })
  const s = useSession()
  s.$patch({ user: user as never, status: 'signedIn' })
  useProfile().$patch({ profile: { resume_text: 'first user resume' } as never })
  await s.signIn('b@c.d', 'pw')
  expect(useProfile().profile).toBeNull()
})

test('signing out clears cached profile and day', async () => {
  const { useProfile } = await import('@/stores/profile')
  const { useDay } = await import('@/stores/day')
  auth.signOut.mockResolvedValue({ error: null })
  const s = useSession()
  useProfile().$patch({ profile: { resume_text: 'x' } as never })
  useDay().$patch({ state: { day: '2026-11-01' } as never })
  await s.signOut()
  expect(useProfile().profile).toBeNull()
  expect(useDay().state).toBeNull()
})
