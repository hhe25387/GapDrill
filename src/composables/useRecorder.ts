import { ref } from 'vue'

export type RecorderState = 'idle' | 'requesting' | 'recording' | 'stopped' | 'denied' | 'busy' | 'unsupported'
export type Recording = { blob: Blob; mime: string; durationS: number }

// iOS Safari records mp4/aac; Chromium records webm/opus.
const MIMES = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm']

/**
 * One recording at a time across tabs (Web Lock `hehe-recording`, spec §11.4). Stops itself at `limitS`.
 * Duration is the wall-clock time between start and stop. `requesting` = waiting for the lock or the microphone
 * permission: `cancel()` (or stop) ends it, and a permission that arrives later turns the microphone straight off.
 */
export function useRecorder({ limitS }: { limitS: number }) {
  const state = ref<RecorderState>('idle')
  const elapsedS = ref(0)
  const result = ref<Recording | null>(null)
  let rec: MediaRecorder | null = null
  let stream: MediaStream | null = null
  let startedAt = 0
  let ticker: ReturnType<typeof setInterval> | undefined
  let limit: ReturnType<typeof setTimeout> | undefined
  let releaseLock: (() => void) | null = null
  let stopping: Promise<Recording | null> | null = null
  let startToken = 0 // a start() whose token is no longer current was cancelled

  async function acquireLock(): Promise<boolean> {
    const locks = (navigator as Navigator & { locks?: LockManager }).locks
    if (!locks) return true
    return new Promise<boolean>((resolve) => {
      void locks.request('hehe-recording', { ifAvailable: true }, async (lock) => {
        if (!lock) return resolve(false)
        resolve(true)
        await new Promise<void>((r) => (releaseLock = r))
      })
    })
  }

  function cleanup() {
    clearInterval(ticker)
    clearTimeout(limit)
    stream?.getTracks().forEach((t) => t.stop())
    stream = null
    releaseLock?.()
    releaseLock = null
  }

  async function start(): Promise<void> {
    if (state.value === 'recording' || state.value === 'requesting') return
    result.value = null
    elapsedS.value = 0
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) { state.value = 'unsupported'; return }
    const token = ++startToken
    state.value = 'requesting'
    if (!(await acquireLock())) {
      if (token === startToken) state.value = 'busy'
      return
    }
    if (token !== startToken) return cleanup()
    try {
      const granted = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (token !== startToken) {
        granted.getTracks().forEach((t) => t.stop())
        return cleanup()
      }
      stream = granted
    } catch {
      cleanup()
      if (token === startToken) state.value = 'denied'
      return
    }
    const mimeType = MIMES.find((m) => MediaRecorder.isTypeSupported(m)) ?? ''
    try {
      rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
    } catch {
      cleanup()
      state.value = 'unsupported'
      return
    }
    const chunks: Blob[] = []
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
    stopping = new Promise((resolve) => {
      rec!.onstop = () => {
        const durationS = Math.min(limitS, Math.round((Date.now() - startedAt) / 100) / 10)
        const mime = rec!.mimeType || mimeType || chunks[0]?.type || 'audio/webm'
        result.value = { blob: new Blob(chunks, { type: mime }), mime, durationS }
        cleanup()
        state.value = 'stopped'
        resolve(result.value)
      }
    })
    startedAt = Date.now()
    try {
      rec.start()
    } catch {
      cleanup()
      state.value = 'unsupported'
      return
    }
    state.value = 'recording'
    ticker = setInterval(() => { elapsedS.value = Math.floor((Date.now() - startedAt) / 1000) }, 250)
    limit = setTimeout(() => void stop(), limitS * 1000)
  }

  /** Ends a start() that is still waiting; a recording in progress is not touched. */
  function cancel() {
    if (state.value !== 'requesting') return
    startToken++
    state.value = 'idle'
  }

  async function stop(): Promise<Recording | null> {
    if (state.value === 'requesting') {
      cancel()
      return null
    }
    if (state.value !== 'recording' || !rec) return result.value
    rec.stop()
    return stopping
  }

  return { state, elapsedS, result, start, stop, cancel }
}
