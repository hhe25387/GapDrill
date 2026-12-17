import { useRecorder } from '@/composables/useRecorder'

class FakeRecorder {
  static isTypeSupported = (t: string) => t === 'audio/webm;codecs=opus'
  state = 'inactive'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  constructor(public stream: unknown, public opts: { mimeType: string }) {}
  start() { this.state = 'recording' }
  stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['a'], { type: this.opts.mimeType }) }); this.onstop?.() }
}
const stream = { getTracks: () => [{ stop: vi.fn() }] }

function env(opts: { lockFree?: boolean; deny?: boolean } = {}) {
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => { if (opts.deny) throw new DOMException('no', 'NotAllowedError'); return stream } },
  })
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: (_n: string, _o: unknown, cb: (l: unknown) => Promise<void>) => cb(opts.lockFree === false ? null : {}) },
  })
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

test('records with the first supported mime and measures duration by the clock', async () => {
  env()
  const r = useRecorder({ limitS: 180 })
  await r.start()
  expect(r.state.value).toBe('recording')
  await vi.advanceTimersByTimeAsync(7000)
  const result = await r.stop()
  expect(result).toMatchObject({ mime: 'audio/webm;codecs=opus', durationS: 7 })
  expect(r.state.value).toBe('stopped')
})

test('stops by itself at the time limit', async () => {
  env()
  const r = useRecorder({ limitS: 3 })
  await r.start()
  await vi.advanceTimersByTimeAsync(3500)
  expect(r.state.value).toBe('stopped')
  expect(r.result.value?.durationS).toBe(3)
})

test('another tab holding the lock → busy; denied mic → denied', async () => {
  env({ lockFree: false })
  const a = useRecorder({ limitS: 180 })
  await a.start()
  expect(a.state.value).toBe('busy')
  env({ deny: true })
  const b = useRecorder({ limitS: 180 })
  await b.start()
  expect(b.state.value).toBe('denied')
})

describe('waiting for the microphone (audit F2)', () => {
  function pendingMic() {
    env()
    let allow!: (s: unknown) => void
    const stopTrack = vi.fn()
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => new Promise((r) => { allow = r }) } })
    return { allow: () => allow({ getTracks: () => [{ stop: stopTrack }] }), stopTrack }
  }

  test('the state says it is waiting, and a second start does not ask again', async () => {
    const m = pendingMic()
    const r = useRecorder({ limitS: 180 })
    const starting = r.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(r.state.value).toBe('requesting')
    await r.start()
    m.allow()
    await starting
    expect(r.state.value).toBe('recording')
  })

  test('cancel while waiting: a late permission turns the microphone straight off and never records', async () => {
    const m = pendingMic()
    const r = useRecorder({ limitS: 180 })
    const starting = r.start()
    await vi.advanceTimersByTimeAsync(0)
    r.cancel()
    expect(r.state.value).toBe('idle')
    m.allow()
    await starting
    expect(r.state.value).toBe('idle')
    expect(m.stopTrack).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5000)
    expect(r.elapsedS.value).toBe(0)
  })

  test('stop while waiting cancels too', async () => {
    const m = pendingMic()
    const r = useRecorder({ limitS: 180 })
    const starting = r.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(await r.stop()).toBeNull()
    m.allow()
    await starting
    expect(r.state.value).toBe('idle')
    expect(m.stopTrack).toHaveBeenCalled()
  })

  test('a MediaRecorder that cannot be built frees the microphone and the lock', async () => {
    env()
    const stopTrack = vi.fn()
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop: stopTrack }] }) } })
    vi.stubGlobal('MediaRecorder', Object.assign(function () { throw new Error('no') }, { isTypeSupported: () => true }))
    const r = useRecorder({ limitS: 180 })
    await r.start()
    expect(r.state.value).toBe('unsupported')
    expect(stopTrack).toHaveBeenCalled()
  })
})
