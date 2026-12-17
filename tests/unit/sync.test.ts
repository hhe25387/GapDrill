import { Blob as NodeBlob } from 'node:buffer'
import 'fake-indexeddb/auto'
import { localTakes, type LocalTake } from '@/local/takes'
import { syncAll, syncTake } from '@/local/sync'

// jsdom's Blob has no arrayBuffer() and does not survive structured clone; browsers and Node's do both.
globalThis.Blob = NodeBlob as unknown as typeof Blob

const take = (over: Partial<LocalTake> = {}): LocalTake => ({
  clientTakeId: crypto.randomUUID(), userId: 'u1', sessionId: 's1', blob: new Blob(['x'], { type: 'audio/webm' }),
  mime: 'audio/webm', durationS: 9, status: 'pending_upload', createdAt: Date.now(), ...over,
})
const httpError = (status: number, error?: string) => Object.assign(new Error('x'), { status, body: { error } })

function fakeSvc(over: Partial<Record<'uploadUrl' | 'upload' | 'confirm', any>> = {}) {
  const calls: string[] = []
  return {
    calls,
    uploadUrl: over.uploadUrl ?? (async () => { calls.push('url'); return { path: 'p', token: 't' } }),
    upload: over.upload ?? (async () => { calls.push('upload') }),
    confirm: over.confirm ?? (async (t: any) => { calls.push(`confirm:${t.clientTakeId}`); return { takeNo: 1 } }),
  }
}

test('happy path: upload, confirm, then the local copy is removed', async () => {
  const t = take(); await localTakes.save(t)
  const svc = fakeSvc()
  expect(await syncTake(t, svc, 'dev')).toBe('synced')
  expect(svc.calls).toEqual(['url', 'upload', `confirm:${t.clientTakeId}`])
  expect(await localTakes.get(t.clientTakeId)).toBeUndefined()
})

test('a network error leaves the take pending for a later retry', async () => {
  const t = take(); await localTakes.save(t)
  expect(await syncTake(t, fakeSvc({ upload: async () => { throw httpError(0) } }), 'dev')).toBe('pending_upload')
  expect(await localTakes.get(t.clientTakeId)).toMatchObject({ status: 'pending_upload' })
})

test('a failed upload keeps which step failed, why, and the file size', async () => {
  const t = take(); await localTakes.save(t)
  const cause = new TypeError('Load failed')
  await syncTake(t, fakeSvc({ upload: async () => { throw Object.assign(new Error('upload failed'), { status: 0, cause }) } }), 'dev')
  expect((await localTakes.get(t.clientTakeId))?.lastError).toBe('upload · 0 · Load failed · 1 B')
})

test('a failed step is named: the upload URL and the confirm', async () => {
  const a = take(); await localTakes.save(a)
  await syncTake(a, fakeSvc({ uploadUrl: async () => { throw httpError(500) } }), 'dev')
  expect((await localTakes.get(a.clientTakeId))?.lastError).toBe('upload-url · 500 · x · 1 B')
  const b = take(); await localTakes.save(b)
  await syncTake(b, fakeSvc({ confirm: async () => { throw httpError(423, 'other_device') } }), 'dev')
  expect((await localTakes.get(b.clientTakeId))?.lastError).toBe('confirm · 423 · x · 1 B')
})

test('the kept failure never holds a URL or a token', async () => {
  const t = take(); await localTakes.save(t)
  const message = 'failed https://x.supabase.co/sign/a?token=abc123 with eyJhbGciOiJI.eyJzdWIi.c2lnbmF0dXJl'
  await syncTake(t, fakeSvc({ upload: async () => { throw Object.assign(new Error(message), { status: 0 }) } }), 'dev')
  const kept = (await localTakes.get(t.clientTakeId))?.lastError ?? ''
  expect(kept).toContain('failed')
  expect(kept).not.toMatch(/token=|https?:|eyJ/)
})

test.each([
  [httpError(423, 'other_device'), 'other_device'],
  [httpError(409, 'take_limit'), 'take_limit'],
  [httpError(409, 'conflict'), 'submitted'],
  [httpError(400, 'invalid'), 'invalid'],
  [httpError(404, 'not_found'), 'invalid'],
])('confirm error %# → needs_attention / %s', async (err, reason) => {
  const t = take(); await localTakes.save(t)
  expect(await syncTake(t, fakeSvc({ confirm: async () => { throw err } }), 'dev')).toBe('needs_attention')
  expect(await localTakes.get(t.clientTakeId)).toMatchObject({ status: 'needs_attention', reason })
})

test('a lost confirm response is retried with the same client take id', async () => {
  const t = take(); await localTakes.save(t)
  let n = 0
  const svc = fakeSvc({ confirm: async (x: any) => { n++; if (n === 1) throw httpError(0); svc.calls.push(x.clientTakeId); return { takeNo: 1 } } })
  expect(await syncTake(t, svc, 'dev')).toBe('pending_upload')
  expect(await syncTake((await localTakes.get(t.clientTakeId))!, svc, 'dev')).toBe('synced')
  expect(svc.calls.filter((c) => c === t.clientTakeId)).toHaveLength(1)
  expect(n).toBe(2)
})

test('syncAll only touches the signed-in user\'s pending takes and never runs twice at once', async () => {
  const mine = take({ userId: 'me' }); const theirs = take({ userId: 'them' }); const stuck = take({ userId: 'me', status: 'needs_attention', reason: 'invalid' })
  for (const t of [mine, theirs, stuck]) await localTakes.save(t)
  const svc = fakeSvc()
  await Promise.all([syncAll('me', svc, 'dev'), syncAll('me', svc, 'dev')])
  expect(svc.calls.filter((c) => c.startsWith('confirm'))).toEqual([`confirm:${mine.clientTakeId}`])
  expect(await localTakes.get(theirs.clientTakeId)).toBeDefined()
})

describe('checkpoint B fixes', () => {
  test('an already confirmed take skips the upload and confirms (lost confirm response)', async () => {
    const t = take(); await localTakes.save(t)
    const svc = fakeSvc({ uploadUrl: async () => { svc.calls.push('url'); return { alreadyConfirmed: true } } })
    expect(await syncTake(t, svc, 'dev')).toBe('synced')
    expect(svc.calls).toEqual(['url', `confirm:${t.clientTakeId}`])
  })

  test.each([400, 403, 413])('a storage rejection %s needs attention instead of retrying forever', async (status) => {
    const t = take(); await localTakes.save(t)
    expect(await syncTake(t, fakeSvc({ upload: async () => { throw httpError(status) } }), 'dev')).toBe('needs_attention')
  })

  test('a take saved while a sync is running is uploaded by that same run', async () => {
    const first = take({ userId: 'late' }); await localTakes.save(first)
    const second = take({ userId: 'late', createdAt: Date.now() + 1 })
    let saved = false
    const svc = fakeSvc({
      upload: async () => { if (!saved) { saved = true; await localTakes.save(second) } },
    })
    await syncAll('late', svc, 'dev')
    expect(await localTakes.list('late')).toEqual([])
  })

  test('the run stops when the signed-in user changes', async () => {
    const a = take({ userId: 'switch' }); const b = take({ userId: 'switch' })
    await localTakes.save(a); await localTakes.save(b)
    let current = true
    const svc = fakeSvc({ confirm: async () => { current = false; return { takeNo: 1 } } })
    await syncAll('switch', svc, 'dev', () => current)
    expect(await localTakes.list('switch')).toHaveLength(1)
  })
})

test('a switch of account mid-take leaves that take pending instead of confirming it as someone else', async () => {
  const t = take({ userId: 'mid' }); await localTakes.save(t)
  let current = true
  const svc = fakeSvc({ upload: async () => { current = false } })
  await syncAll('mid', svc, 'dev', () => current)
  expect(svc.calls.some((c) => c.startsWith('confirm'))).toBe(false)
  expect(await localTakes.get(t.clientTakeId)).toMatchObject({ status: 'pending_upload' })
})

// Takes saved earlier may hold a blob that no longer reads; the stored one is what gets used.
describe('stored audio is read again just before use', () => {
  const textOf = async (b: Blob) => new TextDecoder().decode(await new Response(b).arrayBuffer())
  const dead = () => Object.assign(new Blob(['old']), { arrayBuffer: async () => { throw new DOMException('gone', 'NotFoundError') } })

  test('the upload sends what is stored now, not the blob from the queue', async () => {
    const t = take({ blob: new Blob(['stored']) }); await localTakes.save(t)
    let sent: Blob | undefined
    const svc = fakeSvc({ upload: async (_p: string, _t: string, b: Blob) => { sent = b } })
    expect(await syncTake({ ...t, blob: dead() }, svc, 'dev')).toBe('synced')
    expect(await textOf(sent!)).toBe('stored')
    expect(sent!.type).toBe('audio/webm')
  })

  test('a take deleted mid-sync is not uploaded or confirmed', async () => {
    const t = take()
    const svc = fakeSvc()
    expect(await syncTake(t, svc, 'dev')).toBe('pending_upload')
    expect(svc.calls).toEqual(['url'])
  })

  test('readBlob returns a copy that still works after the record is rewritten', async () => {
    const t = take({ blob: new Blob(['stored'], { type: 'audio/mp4' }) }); await localTakes.save(t)
    const copy = await localTakes.readBlob(t.clientTakeId)
    await localTakes.update(t.clientTakeId, { status: 'uploading' })
    expect(await textOf(copy)).toBe('stored')
    expect(copy.type).toBe('audio/mp4')
  })

  test('a read failure is recorded as the read step', async () => {
    const t = take(); await localTakes.save(t)
    const spy = vi.spyOn(localTakes, 'readBlob').mockRejectedValueOnce(new DOMException('gone', 'NotReadableError'))
    expect(await syncTake(t, fakeSvc(), 'dev')).toBe('pending_upload')
    spy.mockRestore()
    expect((await localTakes.get(t.clientTakeId))?.lastError).toMatch(/^read · 0 · gone/)
  })
})

test('an upload that never answers gives up, so it cannot block the queue', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const t = take(); await localTakes.save(t)
    const run = syncTake(t, fakeSvc({ upload: () => new Promise(() => {}) }), 'dev')
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(await run).toBe('pending_upload')
    expect((await localTakes.get(t.clientTakeId))?.lastError).toMatch(/^upload · 0 · timed out/)
  } finally {
    vi.useRealTimers()
  }
})
