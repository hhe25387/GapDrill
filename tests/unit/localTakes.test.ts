import 'fake-indexeddb/auto'
import { localTakes, LocalWriteError, type LocalTake } from '@/local/takes'
import { remainingTakes } from '@/local/sync'

const take = (over: Partial<LocalTake> = {}): LocalTake => ({
  clientTakeId: crypto.randomUUID(), userId: 'u1', sessionId: 's1', blob: new Blob(['x'], { type: 'audio/webm' }),
  mime: 'audio/webm', durationS: 9, status: 'pending_upload', createdAt: Date.now(), ...over,
})

test('save and list are scoped to the user (and optionally the session)', async () => {
  const a = take(); const b = take({ sessionId: 's2' }); const c = take({ userId: 'u2' })
  for (const t of [a, b, c]) await localTakes.save(t)
  expect((await localTakes.list('u1')).map((t) => t.clientTakeId).sort()).toEqual([a.clientTakeId, b.clientTakeId].sort())
  expect((await localTakes.list('u1', 's2')).map((t) => t.clientTakeId)).toEqual([b.clientTakeId])
  await localTakes.update(a.clientTakeId, { status: 'needs_attention', reason: 'invalid' })
  expect((await localTakes.get(a.clientTakeId))).toMatchObject({ status: 'needs_attention', reason: 'invalid' })
  await localTakes.remove(a.clientTakeId)
  expect(await localTakes.get(a.clientTakeId)).toBeUndefined()
})

test('a failing write throws LocalWriteError', async () => {
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
  await expect(localTakes.save(take())).rejects.toBeInstanceOf(LocalWriteError)
  spy.mockRestore()
})

test('export names the file by date and extension', async () => {
  const t = take({ createdAt: Date.parse('2026-10-31T10:00:00Z'), mime: 'audio/mp4' })
  await localTakes.save(t)
  const f = await localTakes.exportFile(t.clientTakeId)
  expect(f.name).toMatch(/^take-2026-10-31-[0-9a-f]{8}\.m4a$/)
})

test('remaining takes = 3 − confirmed − pending locally, never negative', () => {
  expect(remainingTakes(1, 1)).toBe(1)
  expect(remainingTakes(2, 2)).toBe(0)
  expect(remainingTakes(0, 0)).toBe(3)
})
