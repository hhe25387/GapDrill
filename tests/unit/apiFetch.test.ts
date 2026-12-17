import { apiFetch } from '@/services/supabase'

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }) } }),
}))

afterEach(() => vi.unstubAllGlobals())

test('a request that never answers rejects with timeout after timeoutMs', async () => {
  vi.stubGlobal('fetch', (_: string, init: RequestInit) => new Promise((_, reject) => {
    init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
  }))
  await expect(apiFetch('/api/x', { timeoutMs: 50 })).rejects.toMatchObject({ status: 0, timeout: true })
})

test('error responses carry status and the JSON error body', async () => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'take_limit' }), { status: 409 }))
  await expect(apiFetch('/api/x')).rejects.toMatchObject({ status: 409, body: { error: 'take_limit' } })
})
