import { Blob as NodeBlob } from 'node:buffer'
import 'fake-indexeddb/auto'
import { deleteDB, openDB } from 'idb'

// jsdom's Blob has no arrayBuffer() and does not survive structured clone; browsers and Node's do both.
globalThis.Blob = NodeBlob as unknown as typeof Blob

const take = (over: Record<string, unknown> = {}) => ({
  clientTakeId: crypto.randomUUID(), userId: 'u1', sessionId: 's1', blob: new Blob(['audio'], { type: 'audio/mp4' }),
  mime: 'audio/mp4', durationS: 9, status: 'pending_upload' as const, createdAt: 1, ...over,
})

async function freshModules() {
  vi.resetModules()
  const { localDb } = await import('@/local/db')
  const { localTakes } = await import('@/local/takes')
  return { localDb, localTakes }
}

beforeEach(async () => { await deleteDB('hehe-local') })
afterEach(async () => { (await (await import('@/local/db')).localDb()).close() })

// iOS Safari: reading a take right after its record was rewritten fails, so status changes must not touch it.
test('a status change never rewrites the record holding the audio', async () => {
  const { localDb, localTakes } = await freshModules()
  const t = take(); await localTakes.save(t)
  const put = vi.spyOn(IDBObjectStore.prototype, 'put')
  await localTakes.update(t.clientTakeId, { status: 'uploading' })
  await localTakes.update(t.clientTakeId, { status: 'pending_upload', lastError: 'upload · 0 · x · 1 B' })
  const stores = put.mock.contexts.map((s) => (s as IDBObjectStore).name)
  put.mockRestore()
  expect(stores.length).toBe(2)
  expect(stores).not.toContain('takes')
  expect((await (await localDb()).get('takes', t.clientTakeId)).status).toBe('pending_upload')
})

test('get and list show the latest status, and a cleared reason stays cleared', async () => {
  const { localTakes } = await freshModules()
  const t = take(); await localTakes.save(t)
  await localTakes.update(t.clientTakeId, { status: 'needs_attention', reason: 'other_device', lastError: 'e' })
  expect(await localTakes.get(t.clientTakeId)).toMatchObject({ status: 'needs_attention', reason: 'other_device', lastError: 'e' })
  await localTakes.update(t.clientTakeId, { status: 'pending_upload', reason: undefined })
  const [row] = await localTakes.list('u1', 's1')
  expect(row).toMatchObject({ status: 'pending_upload', lastError: 'e' })
  expect(row.reason).toBeUndefined()
  expect(await new Response(row.blob as any).text()).toBe('audio')
})

test('updating a take that no longer exists leaves nothing behind', async () => {
  const { localDb, localTakes } = await freshModules()
  await localTakes.update('gone', { status: 'uploading' })
  expect(await (await localDb()).getAll('take_status')).toEqual([])
})

test('removing a take removes its status too', async () => {
  const { localDb, localTakes } = await freshModules()
  const t = take(); await localTakes.save(t)
  await localTakes.update(t.clientTakeId, { status: 'uploading' })
  await localTakes.remove(t.clientTakeId)
  expect(await localTakes.get(t.clientTakeId)).toBeUndefined()
  expect(await (await localDb()).getAll('take_status')).toEqual([])
})

test('takes saved by the previous version survive the upgrade untouched', async () => {
  const t = take({ status: 'needs_attention', reason: 'invalid' })
  const old = await openDB('hehe-local', 1, {
    upgrade(d) {
      const s = d.createObjectStore('takes', { keyPath: 'clientTakeId' })
      s.createIndex('by_user_session', ['userId', 'sessionId'])
      s.createIndex('by_user', 'userId')
    },
  })
  await old.put('takes', t)
  old.close()
  const { localTakes } = await freshModules()
  const [row] = await localTakes.list('u1')
  expect(row).toMatchObject({ clientTakeId: t.clientTakeId, status: 'needs_attention', reason: 'invalid' })
  expect(await new Response(row.blob as any).text()).toBe('audio')
  await localTakes.update(t.clientTakeId, { status: 'pending_upload', reason: undefined })
  expect((await localTakes.list('u1'))[0].status).toBe('pending_upload')
})
