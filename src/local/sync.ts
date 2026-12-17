import { RULES } from '@shared/rules'
import { interviewService } from '@/services/interview'
import { deviceId as thisDevice } from './device'
import { localTakes, type AttentionReason, type LocalTake, type LocalTakeStatus } from './takes'

type Svc = Pick<typeof interviewService, 'uploadUrl' | 'upload' | 'confirm'>
type HttpErr = { status?: number; timeout?: boolean; body?: { error?: string }; message?: string; cause?: { message?: string } }
type Step = 'upload-url' | 'read' | 'upload' | 'confirm'

export const remainingTakes = (confirmed: number, localPending: number) =>
  Math.max(0, RULES.MAX_TAKES - confirmed - localPending)

const UPLOAD_TIMEOUT_MS = 120_000

/** A request lost in a network change may never answer, and the queue waits for it. A late finish is harmless: the upload overwrites the same object. */
function withUploadTimeout(upload: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout>
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), UPLOAD_TIMEOUT_MS) })
  return Promise.race([upload, limit]).finally(() => clearTimeout(timer))
}

/** Server answers that retrying will not fix; anything else (network, timeout, 5xx, 401) is retried later. */
function attention(e: HttpErr): AttentionReason | null {
  const s = e.status ?? 0
  if (s === 423) return 'other_device'
  if (s === 409) return e.body?.error === 'take_limit' ? 'take_limit' : 'submitted'
  // Other 4xx (bad input, storage rejections such as 403/413) will not fix themselves; 401/408/429 will.
  if (s >= 400 && s < 500 && ![401, 408, 429].includes(s)) return 'invalid'
  return null
}

/** Short enough to show under a take. The message is scrubbed: it is kept on the device and read by people. */
function describeFailure(step: Step, e: HttpErr, size: number): string {
  const message = (e.cause?.message ?? e.message ?? 'unknown')
    .replace(/https?:\/\/\S+/g, '[url]')
    .replace(/eyJ[\w-]*\.[\w-]*\.[\w-]*/g, '[token]')
    .slice(0, 120)
  return `${step} · ${e.status ?? 0} · ${message} · ${size} B`
}

/**
 * pending_upload → uploading → upload URL → upload → confirm → synced (local copy removed).
 * Never reports synced before the server confirmed. Same clientTakeId on every retry, so a lost
 * confirm response cannot create a second take.
 */
export async function syncTake(t: LocalTake, svc: Svc, deviceId: string,
  stillCurrent: () => boolean = () => true): Promise<LocalTakeStatus> {
  await localTakes.update(t.clientTakeId, { status: 'uploading' })
  let step: Step = 'upload-url'
  try {
    const url = await svc.uploadUrl(t.sessionId, t.clientTakeId, t.mime)
    // Already confirmed (the confirm response was lost): the server keeps the object; just confirm again.
    if (!('alreadyConfirmed' in url)) {
      step = 'read'
      const blob = await localTakes.readBlob(t.clientTakeId)
      step = 'upload'
      await withUploadTimeout(svc.upload(url.path, url.token, blob, t.mime))
    }
    // Signed out or switched account mid-take: never confirm with someone else's token.
    if (!stillCurrent()) throw { status: 0 }
    step = 'confirm'
    await svc.confirm({ sessionId: t.sessionId, clientTakeId: t.clientTakeId, deviceId, durationS: t.durationS, mime: t.mime })
  } catch (e) {
    const reason = attention(e as HttpErr)
    const status: LocalTakeStatus = reason ? 'needs_attention' : 'pending_upload'
    await localTakes.update(t.clientTakeId, { status, reason: reason ?? undefined, lastError: describeFailure(step, e as HttpErr, t.blob.size) })
    return status
  }
  await localTakes.remove(t.clientTakeId)
  return 'synced'
}

let running: Promise<void> | null = null

/**
 * Uploads the signed-in user's pending takes, one at a time. A call while one is running joins it;
 * the run re-reads the queue until nothing new is pending, so a take saved mid-run is not left behind.
 * `stillCurrent` stops the run if the user signs out or switches account.
 */
export function syncAll(userId: string, svc: Svc = interviewService, deviceId = thisDevice(),
  stillCurrent: () => boolean = () => true): Promise<void> {
  running ??= (async () => {
    const tried = new Set<string>()
    try {
      for (;;) {
        const next = (await localTakes.list(userId)).find((t) =>
          (t.status === 'pending_upload' || t.status === 'uploading') && !tried.has(t.clientTakeId))
        if (!next || !stillCurrent()) return
        tried.add(next.clientTakeId)
        await syncTake(next, svc, deviceId, stillCurrent)
      }
    } finally {
      running = null
    }
  })()
  return running
}
