import { extForMime } from '@shared/interview'
import { localDb } from './db'

export type LocalTakeStatus = 'pending_upload' | 'uploading' | 'synced' | 'needs_attention'
export type AttentionReason = 'other_device' | 'take_limit' | 'invalid' | 'submitted'
export type LocalTake = {
  clientTakeId: string
  userId: string
  sessionId: string
  blob: Blob
  mime: string
  durationS: number
  status: LocalTakeStatus
  reason?: AttentionReason
  /** Why the last upload attempt failed; shown under the take. No URLs or tokens. */
  lastError?: string
  createdAt: number
}

/** The fields that change during an upload. They live in `take_status`; a take with no row there still has its saved values. */
export type TakeStatusPatch = Partial<Pick<LocalTake, 'status' | 'reason' | 'lastError'>>
type TakeStatusRow = TakeStatusPatch & { clientTakeId: string }

const withStatus = (t: LocalTake, s?: TakeStatusRow): LocalTake => ({ ...t, ...s })

/** IndexedDB refused the write (e.g. storage full). The take was not saved. */
export class LocalWriteError extends Error {}

export const localTakes = {
  async save(t: LocalTake): Promise<void> {
    try {
      await (await localDb()).put('takes', t)
    } catch (e) {
      throw new LocalWriteError('local save failed', { cause: e })
    }
  },
  async get(id: string): Promise<LocalTake | undefined> {
    const tx = (await localDb()).transaction(['takes', 'take_status'])
    const [t, s] = await Promise.all([tx.objectStore('takes').get(id), tx.objectStore('take_status').get(id)])
    return t && withStatus(t, s)
  },
  async list(userId: string, sessionId?: string): Promise<LocalTake[]> {
    const tx = (await localDb()).transaction(['takes', 'take_status'])
    const takes = tx.objectStore('takes')
    const [rows, statuses]: [LocalTake[], TakeStatusRow[]] = await Promise.all([
      sessionId
        ? takes.index('by_user_session').getAll([userId, sessionId])
        : takes.index('by_user').getAll(userId),
      tx.objectStore('take_status').getAll(),
    ])
    const byId = new Map(statuses.map((s) => [s.clientTakeId, s]))
    return rows.map((t) => withStatus(t, byId.get(t.clientTakeId))).sort((a, b) => a.createdAt - b.createdAt)
  },
  async update(id: string, patch: TakeStatusPatch): Promise<void> {
    const tx = (await localDb()).transaction(['takes', 'take_status'], 'readwrite')
    const status = tx.objectStore('take_status')
    const [key, current] = await Promise.all([tx.objectStore('takes').getKey(id), status.get(id)])
    if (key !== undefined) await status.put({ ...current, ...patch, clientTakeId: id })
    await tx.done
  },
  async remove(id: string): Promise<void> {
    const tx = (await localDb()).transaction(['takes', 'take_status'], 'readwrite')
    await Promise.all([tx.objectStore('takes').delete(id), tx.objectStore('take_status').delete(id), tx.done])
  },
  /** A private in-memory copy of the stored audio, so a failed read shows up here rather than as a failed upload. */
  async readBlob(id: string): Promise<Blob> {
    const t = await this.get(id)
    if (!t) throw new Error('take not found')
    return new Blob([await t.blob.arrayBuffer()], { type: t.blob.type || t.mime })
  },
  /** A file the user can save when a take cannot be uploaded. */
  async exportFile(id: string): Promise<File> {
    const t = await this.get(id)
    if (!t) throw new Error('take not found')
    const name = `take-${new Date(t.createdAt).toISOString().slice(0, 10)}-${t.clientTakeId.slice(0, 8)}.${extForMime(t.mime) ?? 'audio'}`
    return new File([t.blob], name, { type: t.blob.type || t.mime })
  },
}
