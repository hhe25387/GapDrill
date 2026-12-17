import { vi } from 'vitest'

const rpc = vi.fn()
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc }) }))
const { default: handler } = await import('../../api/day/open')

function mockRes() {
  const res: { statusCode?: number; body?: unknown; status: (c: number) => typeof res; json: (b: unknown) => typeof res } = {
    status(c) { this.statusCode = c; return this },
    json(b) { this.body = b; return this },
  }
  return res
}

test('POST /api/day/open without Authorization returns 401', async () => {
  const res = mockRes()
  await handler({ method: 'POST', headers: {} } as never, res as never)
  expect(res.statusCode).toBe(401)
})

test('non-POST returns 405', async () => {
  const res = mockRes()
  await handler({ method: 'GET', headers: { authorization: 'Bearer x' } } as never, res as never)
  expect(res.statusCode).toBe(405)
})

test.each([
  [{ code: 'PGRST303', message: 'JWT expired' }, 401],
  [{ code: 'PGRST301', message: 'bad signature' }, 401],
  [{ code: '42501', message: 'permission denied' }, 401],
  [{ code: '28000', message: 'not authenticated' }, 401],
  [{ code: '57014', message: 'timeout' }, 500],
])('rpc error %o → %i', async (error, status) => {
  rpc.mockResolvedValue({ data: null, error })
  const res = mockRes()
  await handler({ method: 'POST', headers: { authorization: 'Bearer t' } } as never, res as never)
  expect(res.statusCode).toBe(status)
})
