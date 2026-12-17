import { vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

vi.mock('@/services/supabase', () => ({ supabase: { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } } }))
const { createAppRouter } = await import('@/router')
const { useSession } = await import('@/stores/session')
const { createMemoryHistory } = await import('vue-router')

beforeEach(() => setActivePinia(createPinia()))

test('signed-out users are redirected to /login', async () => {
  const s = useSession()
  s.$patch({ status: 'signedOut', ready: true })
  const router = createAppRouter(createMemoryHistory())
  await router.push('/gre')
  expect(router.currentRoute.value.path).toBe('/login')
})

test('offline users with a known account can stay in the app', async () => {
  const s = useSession()
  s.$patch({ status: 'offline', ready: true, user: { id: 'u1' } as never })
  const router = createAppRouter(createMemoryHistory())
  await router.push('/gre')
  expect(router.currentRoute.value.path).toBe('/gre')
})
