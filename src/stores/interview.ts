import { defineStore } from 'pinia'
import { RULES } from '@shared/rules'
import type { Mode } from '@shared/interview'
import { interviewService, type Session, type Take, type Today } from '@/services/interview'
import type { ApiError } from '@/services/supabase'
import { deviceId } from '@/local/device'
import { localTakes, LocalWriteError, type LocalTake } from '@/local/takes'
import { remainingTakes, syncAll } from '@/local/sync'
import { useDay } from '@/stores/day'
import { useSession } from '@/stores/session'
import { useProfile } from '@/stores/profile'
import { useEvaluation } from '@/stores/evaluation'
import { practiceDay } from '@shared/practiceDay'
import type { Recording } from '@/composables/useRecorder'

/**
 * Today's interview practice (spec §2.2): question + prep card, takes recorded on this device
 * (kept in IndexedDB until the server confirms them), cloud playback, choose one, submit.
 */
export type Phase = 'loading' | 'ready' | 'timeout' | 'offlineNoCache' | 'error'
export type Row =
  | { kind: 'cloud'; key: string; takeNo: number; durationS: number; take: Take }
  | { kind: 'local'; key: string; takeNo: null; durationS: number; status: LocalTake['status']; reason?: LocalTake['reason']; lastError?: string; local: LocalTake }

const cacheKey = (userId: string) => `hehe-interview-${userId}`
const err = (e: unknown) => (e ?? {}) as ApiError
// Signed playback URLs live 1 h; reuse one for 50 min.
const URL_REUSE_MS = 50 * 60 * 1000
const playUrls = new Map<string, { url: string; at: number }>()
/** Forget everything cached for the previous account (called on sign-out / account switch). */
export function resetInterviewCaches() {
  playUrls.clear()
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith('hehe-interview-')) localStorage.removeItem(k)
  } catch { /* storage unavailable */ }
}
// Local takes that will still upload (and so count against the take limit).
const readToday = async (): Promise<Today | null> => {
  try { return (await interviewService.today()) ?? null } catch { return null }
}
let lastReadStarted = 0
let lastReadApplied = 0
const stillUploading = (t: LocalTake) => t.status !== 'needs_attention' || t.reason === 'other_device'

export const useInterview = defineStore('interview', {
  state: () => ({
    phase: 'loading' as Phase,
    today: null as Today | null,
    local: [] as LocalTake[], // this device's takes for today's session
    otherLocal: [] as LocalTake[], // this device's takes for any earlier session (e.g. recorded offline last night)
    offline: false,
    staleCache: false, // offline and showing an earlier practice day's cached question
    busy: false,
    message: null as string | null,
  }),
  getters: {
    userId: () => useSession().user?.id ?? '',
    session: (s): Session | null => s.today?.session ?? null,
    pendingEarlier: (s): Session | null => s.today?.pendingEarlier ?? null,
    submitted(): boolean { return this.session?.status === 'submitted' },
    rows(): Row[] {
      const cloud: Row[] = (this.session?.takes ?? []).map((t) => ({ kind: 'cloud', key: t.clientTakeId, takeNo: t.takeNo, durationS: t.durationS, take: t }))
      const confirmed = new Set(cloud.map((r) => r.key))
      const local: Row[] = this.local.filter((t) => !confirmed.has(t.clientTakeId)).map((t) => ({
        kind: 'local', key: t.clientTakeId, takeNo: null, durationS: t.durationS, status: t.status, reason: t.reason, lastError: t.lastError, local: t,
      }))
      return [...cloud, ...local]
    },
    /** The earlier practice that can still be submitted, plus takes on this device for earlier sessions. */
    earlierRows(): Row[] {
      const p = this.pendingEarlier
      const cloud: Row[] = p && p.status !== 'submitted'
        ? p.takes.map((t) => ({ kind: 'cloud', key: t.clientTakeId, takeNo: t.takeNo, durationS: t.durationS, take: t }))
        : []
      const confirmed = new Set(cloud.map((r) => r.key))
      const local: Row[] = this.otherLocal.filter((t) => !confirmed.has(t.clientTakeId)).map((t) => ({
        kind: 'local', key: t.clientTakeId, takeNo: null, durationS: t.durationS, status: t.status, reason: t.reason, lastError: t.lastError, local: t,
      }))
      return [...cloud, ...local]
    },
    remaining(): number {
      const confirmed = new Set((this.session?.takes ?? []).map((t) => t.clientTakeId))
      // A take whose confirm response was lost is both confirmed and still queued: count it once.
      return remainingTakes(confirmed.size, this.local.filter((t) => !confirmed.has(t.clientTakeId) && stillUploading(t)).length)
    },
    canSwap(): boolean {
      const s = this.session
      return !!s && !s.swapUsed && s.status !== 'submitted' && s.takes.length === 0 && this.local.length === 0 && !this.offline
    },
    /** On a repeat, last time's result of the same question stays hidden until this answer is submitted. */
    hidesUntilSubmit(): (questionId: number | undefined) => boolean {
      const s = this.session
      return (questionId) => !!s?.isRepeat && s.status !== 'submitted' && questionId === s.question.id
    },
    otherDevice(): boolean {
      const s = this.session
      if (!s || s.status === 'submitted') return false
      return (!!s.deviceId && s.deviceId !== deviceId()) || this.local.some((t) => t.reason === 'other_device')
    },
  },
  actions: {
    setToday(t: Today, offline = false) {
      this.today = t
      this.offline = offline
      this.staleCache = offline && !!t.session && t.session.day < practiceDay(new Date(), useProfile().timezone)
      this.phase = 'ready'
      if (!offline) {
        try { localStorage.setItem(cacheKey(this.userId), JSON.stringify(t)) } catch { /* cache is optional */ }
      }
    },
    cached(): Today | null {
      try { return JSON.parse(localStorage.getItem(cacheKey(this.userId)) ?? 'null') } catch { return null }
    },
    async refreshLocal() {
      const all = this.userId ? await localTakes.list(this.userId) : []
      const id = this.session?.id
      this.local = all.filter((t) => t.sessionId === id)
      this.otherLocal = all.filter((t) => t.sessionId !== id)
    },
    /** Server state after a timeout or conflict; never generates. */
    async reread(): Promise<boolean> {
      const n = ++lastReadStarted
      const t = await readToday()
      // A read that started before one already applied is older than what is on screen.
      if (t && n > lastReadApplied) {
        lastReadApplied = n
        this.setToday(t)
      }
      return !!t
    },

    async load() {
      this.phase = 'loading'
      this.message = null
      try {
        this.setToday(await interviewService.open())
      } catch (e) {
        const x = err(e)
        if (x.timeout) {
          const t = await readToday()
          if (t?.session) this.setToday(t)
          else this.phase = 'timeout'
        } else if (x.status === 0) {
          const c = this.cached()
          if (c?.session) this.setToday(c, true)
          else this.phase = 'offlineNoCache'
        } else {
          this.phase = 'error'
          this.message = x.body?.message ?? null
        }
      }
      await this.refreshLocal()
      if ((this.phase as Phase) === 'ready' && !this.offline && (this.local.length || this.otherLocal.length)) void this.sync()
      // Resume on app open (spec §12.2): the server decides what may run by itself.
      // Before today's answer, the latest earlier answer is the one shown (e.g. the answer scored after an upgrade).
      if ((this.phase as Phase) === 'ready' && !this.offline) this.resumeEvaluations()
    },
    resumeEvaluations() {
      const last = this.today?.lastEvaluation
      void useEvaluation().resume(this.session?.evaluationId ?? (last && !this.hidesUntilSubmit(last.questionId) ? last.id : null))
    },
    /** Back online: a page that never got today's practice (or showed a cached one) loads; otherwise uploads. */
    async onOnline() {
      if (!this.session || this.offline) await this.load()
      else {
        void this.sync().catch(() => {}) // an upload may take long; it must not hold back the resume
        this.resumeEvaluations()
      }
    },

    /** Runs repeatedly while the page is open: one attempt can fail just because the network is still coming up. */
    async retryPending() {
      const waiting = [...this.local, ...this.otherLocal].some((t) => t.status === 'pending_upload' || t.status === 'uploading')
      if (!waiting || this.busy) return
      // Not load(): its loading screen would flash on every attempt.
      if (this.offline) {
        if (!(await this.reread())) return
        this.resumeEvaluations()
      }
      await this.sync().catch(() => {})
    },

    async swap() {
      const s = this.session
      if (!s || !this.canSwap || this.busy) return
      this.busy = true
      this.message = null
      try {
        const r = await interviewService.swap(s.id)
        this.setToday({ ...this.today!, session: r.session })
      } catch (e) {
        const x = err(e)
        // The swap may have landed (lost response) — the server state decides.
        if (x.timeout || x.status === 409) await this.reread()
        else this.message = x.body?.message ?? '换题失败，可以重试'
      } finally {
        this.busy = false
      }
    },

    async setMode(mode: Mode) {
      const s = this.session
      if (!s || s.mode === mode || this.submitted) return
      try {
        const r = await interviewService.setMode(s.id, mode)
        this.setToday({ ...this.today!, session: r.session })
      } catch (e) {
        if (err(e).status === 409) {
          await this.reread()
          this.message = this.submitted ? '这次练习已经提交了' : '这次已经看过提示，不能再切回模拟'
        } else this.message = '切换模式失败'
      }
    },

    /** Keeps a finished recording on this device, then tries to upload it. */
    async saveRecording(rec: Recording, questionId?: number) {
      const s = this.session
      if (!s) return
      // A take belongs to the question it answered. Both cases need another device or a rollover: this page locks them.
      if (this.submitted) { this.message = '这次练习已经提交，这段录音没有保存'; return }
      if (questionId !== undefined && s.question.id !== questionId) { this.message = '题目已经换了，这段录音回答的是之前的题，没有保存'; return }
      this.message = null
      if (rec.durationS < RULES.MIN_TAKE_SECONDS) { this.message = '太短了，没有保存'; return }
      if (this.remaining === 0) { this.message = '已经有 3 段录音了'; return }
      try {
        await localTakes.save({
          clientTakeId: crypto.randomUUID(), userId: this.userId, sessionId: s.id, blob: rec.blob, mime: rec.mime,
          durationS: rec.durationS, status: 'pending_upload', createdAt: Date.now(),
        })
      } catch (e) {
        this.message = e instanceof LocalWriteError ? '没有保存，请检查手机存储空间' : '没有保存'
        return
      }
      await this.refreshLocal().catch(() => {})
      // The take is safe on this device now; the upload goes on in the background (it may take long on a weak network).
      void this.sync().catch(() => {})
    },

    async sync() {
      const uid = this.userId
      if (!uid) return
      await syncAll(uid, undefined, undefined, () => useSession().user?.id === uid)
      const had = !!this.session
      if (had) await this.reread()
      // The practice day rolled over while the page was open: today's session does not exist yet.
      if (had && !this.session) return this.load()
      await this.refreshLocal()
    },

    async retryLocal(id: string) {
      await localTakes.update(id, { status: 'pending_upload', reason: undefined })
      await this.sync()
    },
    async deleteLocal(id: string) {
      await localTakes.remove(id)
      await this.refreshLocal()
    },
    exportLocal: (id: string) => localTakes.exportFile(id),

    async takeover() {
      const s = this.session
      if (!s) return
      try {
        const r = await interviewService.takeover(s.id, deviceId())
        this.setToday({ ...this.today!, session: r.session })
        for (const t of this.local) if (t.reason === 'other_device') await localTakes.update(t.clientTakeId, { status: 'pending_upload', reason: undefined })
        await this.refreshLocal()
        if (this.local.length) await this.sync()
      } catch (e) {
        this.message = err(e).body?.message ?? '切换设备失败，可以重试'
      }
    },

    /** Audio source for a row: a signed URL for confirmed takes (cached), the blob for local ones. */
    async sourceFor(row: Row): Promise<string> {
      if (row.kind === 'local') return URL.createObjectURL(await localTakes.readBlob(row.local.clientTakeId))
      const hit = playUrls.get(row.take.storagePath)
      if (hit && Date.now() - hit.at < URL_REUSE_MS) return hit.url
      const url = await interviewService.playUrl(row.take.storagePath)
      playUrls.set(row.take.storagePath, { url, at: Date.now() })
      return url
    },

    async submit(takeNo: number, earlierSessionId?: string) {
      const sessionId = earlierSessionId ?? this.session?.id
      if (!sessionId || this.busy) return
      this.busy = true
      this.message = null
      try {
        const r = await interviewService.submit(sessionId, takeNo, deviceId())
        // Scoring runs after the check-in; it never blocks or undoes the submit. Selected before the re-read, so
        // the page never shows another answer. An earlier day's answer is scored in the background.
        const ev = useEvaluation()
        void (earlierSessionId ? ev.run(r.evaluationId).then(() => ev.loadPending()) : ev.start(r.evaluationId))
        await this.reread()
        void useDay().load()
      } catch (e) {
        const x = err(e)
        if (x.timeout || x.status === 0) {
          this.message = '网络不稳，提交可能还没完成，可以再点一次'
          await this.reread()
          // The submit landed after all: start scoring (the server's claim makes a second start harmless).
          const landed = earlierSessionId ? null : this.session
          if (landed?.status === 'submitted' && landed.evaluationId) { this.message = null; void useEvaluation().start(landed.evaluationId) }
        }
        else if (x.status === 423) await this.reread()
        else if (x.status === 409) {
          await this.reread()
          const done = (earlierSessionId ? this.pendingEarlier : this.session)?.selectedTakeNo ?? this.session?.selectedTakeNo
          this.message = done ? `已经提交过第 ${done} 段了` : '已经提交过了'
          // The first tap landed but its response was lost: this answer has not been scored yet.
          const landed = earlierSessionId ? null : this.session
          if (landed?.evaluationId) void useEvaluation().start(landed.evaluationId)
        }
        else this.message = x.body?.message ?? '提交失败，可以重试'
      } finally {
        this.busy = false
      }
    },
  },
})
