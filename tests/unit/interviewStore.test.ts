import { Blob as NodeBlob } from 'node:buffer'
import 'fake-indexeddb/auto'
import { createPinia, setActivePinia } from 'pinia'
import { localTakes } from '@/local/takes'

// jsdom's Blob has no arrayBuffer() and does not survive structured clone; browsers and Node's do both.
globalThis.Blob = NodeBlob as unknown as typeof Blob

const svc = {
  open: vi.fn(), today: vi.fn(), swap: vi.fn(), setMode: vi.fn(), takeover: vi.fn(), submit: vi.fn(), playUrl: vi.fn(),
  uploadUrl: vi.fn(), upload: vi.fn(), confirm: vi.fn(),
}
vi.mock('@/services/interview', () => ({ interviewService: svc }))
const sync = { syncAll: vi.fn(async () => {}) }
vi.mock('@/local/sync', async (orig) => ({ ...(await orig<object>()), syncAll: (...a: unknown[]) => sync.syncAll(...(a as [])) }))
vi.mock('@/local/device', () => ({ deviceId: () => 'dev-a' }))
const day = { load: vi.fn() }
vi.mock('@/stores/day', () => ({ useDay: () => day }))
let userId = 'u1'
vi.mock('@/stores/session', () => ({ useSession: () => ({ user: { id: userId } }) }))
const { useInterview } = await import('@/stores/interview')

const session = (over: Record<string, unknown> = {}) => ({
  id: 's1', day: '2026-11-02', mode: 'assisted', status: 'draft', swapUsed: false, deviceId: null, timeLimitS: 180,
  isRepeat: false, prepCard: { focus: 'f', structure: ['a'], keywords: [], patterns: [], materials: [] },
  selectedTakeNo: null, creditedDay: null, evaluationStatus: null, takes: [],
  question: { id: 1, category: 'project', text: 'Q?', competency: 'ownership', audience: 'tech' }, ...over,
})
const take = (n: number) => ({ takeNo: n, clientTakeId: `c${n}`, durationS: 10 + n, mime: 'audio/webm', storagePath: `u1/s1/c${n}.webm`, confirmedAt: 'x' })
const today = (s: any = session(), pendingEarlier: any = null) => ({ session: s, pendingEarlier })
const rec = (durationS: number) => ({ blob: new Blob(['a'], { type: 'audio/webm' }), mime: 'audio/webm', durationS })

beforeEach(async () => {
  setActivePinia(createPinia())
  Object.values(svc).forEach((f) => f.mockReset())
  sync.syncAll.mockClear(); day.load.mockReset()
  localStorage.clear()
  userId = `u-${crypto.randomUUID()}`
})

test('first load opens today\'s practice and caches it for offline use', async () => {
  svc.open.mockResolvedValue(today())
  const s = useInterview()
  await s.load()
  expect(s.phase).toBe('ready')
  expect(s.session?.question.text).toBe('Q?')
  expect(JSON.parse(localStorage.getItem(`hehe-interview-${userId}`)!).session.id).toBe('s1')
})

test('a timeout reads today() once and never generates again by itself', async () => {
  svc.open.mockRejectedValue({ status: 0, timeout: true })
  svc.today.mockResolvedValue(today(null))
  const s = useInterview()
  await s.load()
  expect(s.phase).toBe('timeout')
  expect(svc.open).toHaveBeenCalledTimes(1)
  svc.today.mockResolvedValue(today())
  svc.open.mockRejectedValue({ status: 0, timeout: true })
  await s.load()
  expect(s.phase).toBe('ready') // the server finished in the meantime
})

test('offline: the cached question is shown; without a cache, a clear message', async () => {
  svc.open.mockRejectedValue({ status: 0 })
  const s = useInterview()
  await s.load()
  expect(s.phase).toBe('offlineNoCache')
  localStorage.setItem(`hehe-interview-${userId}`, JSON.stringify(today()))
  await s.load()
  expect(s.phase).toBe('ready')
  expect(s.offline).toBe(true)
})

test('swap is only offered before any take exists', async () => {
  svc.open.mockResolvedValue(today())
  const s = useInterview()
  await s.load()
  expect(s.canSwap).toBe(true)
  await s.saveRecording(rec(8))
  expect(s.canSwap).toBe(false)
  s.today = today(session({ takes: [take(1)] }))
  s.local = []
  expect(s.canSwap).toBe(false)
})

test('a swap that already happened (409 or timeout) re-reads today', async () => {
  svc.open.mockResolvedValue(today())
  svc.swap.mockRejectedValue({ status: 409, body: { error: 'conflict' } })
  svc.today.mockResolvedValue(today(session({ swapUsed: true, question: { id: 2, category: 'concept', text: 'New?', competency: 'tech_explain', audience: null } })))
  const s = useInterview()
  await s.load()
  await s.swap()
  expect(s.session?.question.text).toBe('New?')
  expect(s.message).toBeNull()
})

test('a take under 5 s is not stored', async () => {
  svc.open.mockResolvedValue(today())
  const s = useInterview()
  await s.load()
  await s.saveRecording(rec(4.9))
  expect(s.message).toBe('太短了，没有保存')
  expect(await localTakes.list(userId)).toEqual([])
  expect(sync.syncAll).not.toHaveBeenCalledWith(userId)
})

test('a failed local write says so and does not use a take', async () => {
  svc.open.mockResolvedValue(today())
  const s = useInterview()
  await s.load()
  const spy = vi.spyOn(localTakes, 'save').mockRejectedValue(new (await import('@/local/takes')).LocalWriteError('full'))
  await s.saveRecording(rec(9))
  spy.mockRestore()
  expect(s.message).toBe('没有保存，请检查手机存储空间')
  expect(s.remaining).toBe(3)
})

test('a saved take is listed as local and starts a sync', async () => {
  svc.open.mockResolvedValue(today())
  const s = useInterview()
  await s.load()
  await s.saveRecording(rec(9))
  expect(s.rows).toEqual([expect.objectContaining({ kind: 'local', status: 'pending_upload', durationS: 9 })])
  expect(s.remaining).toBe(2)
  expect((sync.syncAll.mock.calls.at(-1) as unknown[] | undefined)?.[0]).toBe(userId)
})

test('after a reload confirmed takes come from the server and play from a signed URL', async () => {
  svc.open.mockResolvedValue(today(session({ takes: [take(1), take(2)] })))
  svc.playUrl.mockResolvedValue('https://signed/1')
  const s = useInterview()
  await s.load()
  expect(s.rows.map((r) => [r.kind, r.takeNo])).toEqual([['cloud', 1], ['cloud', 2]])
  expect(await s.sourceFor(s.rows[0])).toBe('https://signed/1')
  expect(await s.sourceFor(s.rows[0])).toBe('https://signed/1')
  expect(svc.playUrl).toHaveBeenCalledTimes(1) // cached until near expiry
})

test('submit marks the practice submitted and refreshes Today', async () => {
  svc.open.mockResolvedValue(today(session({ takes: [take(1), take(2)] })))
  svc.submit.mockResolvedValue({ evaluationId: 'e', creditedDay: '2026-11-02', replay: false })
  svc.today.mockResolvedValue(today(session({ takes: [take(1), take(2)], status: 'submitted', selectedTakeNo: 2 })))
  const s = useInterview()
  await s.load()
  await s.submit(2)
  expect(svc.submit).toHaveBeenCalledWith('s1', 2, 'dev-a')
  expect(s.session?.status).toBe('submitted')
  expect(day.load).toHaveBeenCalled()
})

test('a session held by another device shows the banner until takeover', async () => {
  svc.open.mockResolvedValue(today(session({ deviceId: 'dev-b', takes: [take(1)] })))
  svc.takeover.mockResolvedValue({ session: session({ deviceId: 'dev-a', takes: [take(1)] }) })
  const s = useInterview()
  await s.load()
  expect(s.otherDevice).toBe(true)
  await s.takeover()
  expect(svc.takeover).toHaveBeenCalledWith('s1', 'dev-a')
  expect(s.otherDevice).toBe(false)
})

test('submit refused with 423 turns on the banner', async () => {
  svc.open.mockResolvedValue(today(session({ takes: [take(1)], deviceId: 'dev-a' })))
  svc.submit.mockRejectedValue({ status: 423, body: { error: 'other_device' } })
  svc.today.mockResolvedValue(today(session({ takes: [take(1)], deviceId: 'dev-b' })))
  const s = useInterview()
  await s.load()
  await s.submit(1)
  expect(s.otherDevice).toBe(true)
})

describe('checkpoint B fixes', () => {
  const localTake = (sessionId: string) => ({
    clientTakeId: crypto.randomUUID(), userId, sessionId, blob: new Blob(['a']), mime: 'audio/webm', durationS: 9,
    status: 'pending_upload' as const, createdAt: Date.now(),
  })

  test('a take recorded for an earlier day stays visible with the earlier practice', async () => {
    await localTakes.save(localTake('s0'))
    svc.open.mockResolvedValue(today(session(), session({ id: 's0', day: '2026-11-01', takes: [take(1)] })))
    const s = useInterview()
    await s.load()
    expect(s.rows).toEqual([])
    expect(s.earlierRows.map((r) => r.kind)).toEqual(['cloud', 'local'])
  })

  test('an earlier take whose session is not pendingEarlier (never confirmed) is still listed', async () => {
    await localTakes.save(localTake('s-old'))
    svc.open.mockResolvedValue(today())
    const s = useInterview()
    await s.load()
    expect(s.earlierRows).toEqual([expect.objectContaining({ kind: 'local' })])
  })

  test('the offline cache from an earlier practice day is marked stale', async () => {
    localStorage.setItem(`hehe-interview-${userId}`, JSON.stringify(today(session({ day: '2000-01-01' }))))
    svc.open.mockRejectedValue({ status: 0 })
    const s = useInterview()
    await s.load()
    expect(s.phase).toBe('ready')
    expect(s.staleCache).toBe(true)
  })

  test('after the day rolls over, a sync that finds no session for today loads the new day', async () => {
    svc.open.mockResolvedValueOnce(today())
    const s = useInterview()
    await s.load()
    svc.today.mockResolvedValue(today(null, null))
    svc.open.mockResolvedValue(today(session({ id: 's2', day: '2026-11-03' })))
    await s.sync()
    expect(s.session?.id).toBe('s2')
  })

  test('back online with no session for today → load', async () => {
    svc.open.mockRejectedValueOnce({ status: 0 })
    const s = useInterview()
    await s.load()
    expect(s.phase).toBe('offlineNoCache')
    svc.open.mockResolvedValue(today())
    await s.onOnline()
    expect(s.phase).toBe('ready')
  })

  test('submit refused because another take was submitted re-reads the server and says so', async () => {
    svc.open.mockResolvedValue(today(session({ takes: [take(1), take(2)] })))
    svc.submit.mockRejectedValue({ status: 409, body: { error: 'conflict' } })
    svc.today.mockResolvedValue(today(session({ takes: [take(1), take(2)], status: 'submitted', selectedTakeNo: 1 })))
    const s = useInterview()
    await s.load()
    await s.submit(2)
    expect(s.session?.status).toBe('submitted')
    expect(s.message).toBe('已经提交过第 1 段了')
  })

  test('sync stops if the user changes', async () => {
    svc.open.mockResolvedValue(today())
    const s = useInterview()
    await s.load()
    await s.saveRecording(rec(9))
    const stillCurrent = (sync.syncAll.mock.calls.at(-1) as unknown[])[3] as () => boolean
    expect(stillCurrent()).toBe(true)
    userId = 'someone-else'
    expect(stillCurrent()).toBe(false)
  })
})

test('a take confirmed on the server but still queued locally counts once', async () => {
  const s = useInterview()
  svc.open.mockResolvedValue(today(session({ takes: [take(1)] })))
  await localTakes.save({ clientTakeId: 'c1', userId, sessionId: 's1', blob: new Blob(['a']), mime: 'audio/webm', durationS: 9, status: 'pending_upload', createdAt: 1 })
  await s.load()
  expect(s.remaining).toBe(2)
})

test('sign-out forgets the cached question', async () => {
  const { resetInterviewCaches } = await import('@/stores/interview')
  localStorage.setItem('hehe-interview-u9', '{}')
  localStorage.setItem('other', 'x')
  resetInterviewCaches()
  expect(localStorage.getItem('hehe-interview-u9')).toBeNull()
  expect(localStorage.getItem('other')).toBe('x')
})

describe('saving a take for the question it answered (audit F1)', () => {
  test('the question changed meanwhile (another device swapped): not saved, and it says so', async () => {
    svc.open.mockResolvedValue(today(session({ question: { id: 2, category: 'project', text: 'Q2', competency: 'x', audience: null } })))
    const s = useInterview()
    await s.load()
    await s.saveRecording(rec(10), 1)
    expect(s.local).toHaveLength(0)
    expect(s.message).toContain('题目已经换了')
  })

  test('already submitted meanwhile: not saved, and it says so instead of staying silent', async () => {
    svc.open.mockResolvedValue(today(session({ status: 'submitted', selectedTakeNo: 1 })))
    const s = useInterview()
    await s.load()
    await s.saveRecording(rec(10), 1)
    expect(s.local).toHaveLength(0)
    expect(s.message).toContain('已经提交')
  })

  test('same question: saved', async () => {
    svc.open.mockResolvedValue(today())
    svc.today.mockResolvedValue(today())
    const s = useInterview()
    await s.load()
    await s.saveRecording(rec(10), 1)
    expect(s.local).toHaveLength(1)
  })
})

test('a refused mode change re-reads the server and says why', async () => {
  svc.open.mockResolvedValue(today(session({ isRepeat: true, mode: 'assisted' })))
  svc.today.mockResolvedValue(today(session({ isRepeat: true, mode: 'assisted' })))
  svc.setMode.mockRejectedValue({ status: 409 })
  const s = useInterview()
  await s.load()
  await s.setMode('mock')
  expect(svc.today).toHaveBeenCalled()
  expect(s.message).toContain('看过提示')
})

test('playing a local take uses the audio stored now, not the blob held by the list', async () => {
  svc.open.mockResolvedValue(today())
  const s = useInterview()
  await s.load()
  await s.saveRecording(rec(10))
  const row = s.rows.find((r) => r.kind === 'local')!
  const dead = Object.assign(new Blob(['old']), { arrayBuffer: async () => { throw new DOMException('gone', 'NotFoundError') } })
  const created = vi.fn((_b: Blob) => 'blob:x')
  URL.createObjectURL = created as unknown as typeof URL.createObjectURL
  expect(await s.sourceFor({ ...row, local: { ...(row as any).local, blob: dead } } as any)).toBe('blob:x')
  expect(await new Response(created.mock.calls[0][0] as any).text()).toBe('a')
})

describe('retryPending', () => {
  const ready = async () => {
    svc.open.mockResolvedValue(today())
    const s = useInterview()
    await s.load()
    sync.syncAll.mockClear()
    return s
  }

  test('does nothing when no take is waiting', async () => {
    const s = await ready()
    await s.retryPending()
    expect(sync.syncAll).not.toHaveBeenCalled()
  })

  test('tries again while a take is waiting, and shows the latest failure', async () => {
    const s = await ready()
    await s.saveRecording(rec(10))
    sync.syncAll.mockClear()
    const id = s.local[0].clientTakeId
    await localTakes.update(id, { status: 'pending_upload', lastError: 'upload-url · 0 · Load failed · 1 B' })
    await s.retryPending()
    expect(sync.syncAll).toHaveBeenCalledTimes(1)
    expect(s.local[0].lastError).toBe('upload-url · 0 · Load failed · 1 B')
  })

  test('leaves a take that needs the owner alone', async () => {
    const s = await ready()
    await s.saveRecording(rec(10))
    await localTakes.update(s.local[0].clientTakeId, { status: 'needs_attention', reason: 'invalid' })
    await s.refreshLocal()
    sync.syncAll.mockClear()
    await s.retryPending()
    expect(sync.syncAll).not.toHaveBeenCalled()
  })

  test('a page opened offline recovers without showing the loading screen', async () => {
    svc.open.mockRejectedValue({ status: 0 })
    const first = useInterview()
    svc.open.mockResolvedValueOnce(today())
    await first.load()
    await first.load()
    expect(first.offline).toBe(true)
    await first.saveRecording(rec(10))
    sync.syncAll.mockClear()
    svc.today.mockResolvedValue(today())
    const phases: string[] = []
    first.$subscribe(() => phases.push(first.phase))
    await first.retryPending()
    expect(first.offline).toBe(false)
    expect(phases).not.toContain('loading')
    expect(sync.syncAll).toHaveBeenCalled()
  })

  test('still offline: no upload is attempted and nothing throws', async () => {
    svc.open.mockRejectedValue({ status: 0 })
    const s = useInterview()
    svc.open.mockResolvedValueOnce(today())
    await s.load()
    await s.load()
    await s.saveRecording(rec(10))
    sync.syncAll.mockClear()
    svc.today.mockRejectedValue({ status: 0 })
    await s.retryPending()
    expect(s.offline).toBe(true)
    expect(sync.syncAll).not.toHaveBeenCalled()
  })
})
