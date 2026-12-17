import { defineStore } from 'pinia'
import { RULES } from '@shared/rules'
import { memoryService } from '@/services/memory'
import { interviewService, type EvaluationView, type OpenTask, type PendingAnswer } from '@/services/interview'
import type { ApiError } from '@/services/supabase'
import { useInterview } from '@/stores/interview'

/**
 * Drives the evaluate and advice steps of one submitted answer (spec §6.6, §6.7 advice subset, §12.2).
 * The client never retries an AI call by itself: a timeout reads the status once; errors wait for a button,
 * except the resume on app open, which asks the server with auto=true (the server enforces the budget).
 */
export type EvalPhase = 'idle' | 'scoring' | 'advising' | 'done' | 'error'

/** Error kinds the app may resume by itself on open (mirrors evaluation_auto_resumable() in SQL). */
export const TEMPORARY = new Set(['transient', 'rate_limited', 'lease_expired', 'internal'])
export const MAX_ATTEMPTS = 1 + RULES.EVAL_MANUAL_RETRY_MAX

const resumable = (status: string, kind: string | null) =>
  status === 'pending' || status === 'processing' || (status === 'error' && !!kind && TEMPORARY.has(kind))
const needsScoring = (t: OpenTask) => t.attempts < MAX_ATTEMPTS && resumable(t.status, t.lastErrorKind)
const needsAdvice = (t: Pick<OpenTask, 'status' | 'coachingStatus' | 'coachErrorKind' | 'coachAttempts'>) =>
  t.status === 'valid' && t.coachAttempts < MAX_ATTEMPTS && resumable(t.coachingStatus, t.coachErrorKind)

/** Short status for a row of the pending list. */
export function pendingLabel(p: Pick<PendingAnswer, 'status' | 'coachingStatus'>): string {
  if (p.status === 'pending' || p.status === 'processing') return '评分中'
  if (p.status === 'error' || p.status === 'invalid') return '评分失败'
  if (p.status === 'abandoned') return '已结束'
  if (p.status === 'insufficient') return '回答太短，未评分'
  if (p.coachingStatus === 'pending' || p.coachingStatus === 'processing') return '正在生成建议'
  if (p.coachingStatus === 'error' || p.coachingStatus === 'invalid') return '建议生成失败'
  return p.coachingStatus === 'abandoned' ? '已结束' : '已完成'
}
/**
 * What a folded answer says on its title. `attention` means it will not move on without the user: a failed step, or a
 * pending step with no run going, which is when its card offers 继续评分 / 继续生成建议.
 */
export function answerState(p: Pick<PendingAnswer, 'status' | 'coachingStatus'>, running: boolean): { label: string; attention: boolean } {
  if (!running && p.status === 'pending') return { label: '待继续评分', attention: true }
  if (!running && p.status === 'valid' && p.coachingStatus === 'pending') return { label: '待继续生成建议', attention: true }
  const failed = p.status === 'error' || p.status === 'invalid' ||
    (p.status === 'valid' && (p.coachingStatus === 'error' || p.coachingStatus === 'invalid'))
  return { label: pendingLabel(p), attention: failed }
}
const unfinished = (p: PendingAnswer) => !['已结束', '已完成', '回答太短，未评分'].includes(pendingLabel(p))

function phaseOf(v: EvaluationView | null): EvalPhase {
  if (!v) return 'idle'
  if (v.status === 'pending' || v.status === 'processing') return 'scoring'
  if (v.status === 'valid' && (v.coachingStatus === 'pending' || v.coachingStatus === 'processing')) return 'advising'
  return v.status === 'valid' || v.status === 'insufficient' || v.status === 'abandoned' ? 'done' : 'error'
}

export const useEvaluation = defineStore('evaluation', {
  state: () => ({
    view: null as EvaluationView | null,
    currentId: null as string | null,
    phase: 'idle' as EvalPhase,
    busy: false,
    message: null as string | null,
    // Resume runs once per app launch (a page load), not on every mount of Today or Interview: each automatic
    // resume is a claim, and claims count against the attempt budget.
    resumed: false,
    resuming: false,
    // true once something was selected on purpose (submit, an opened row): resume then leaves the selection alone.
    pinned: false,
    inFlight: [] as string[], // answers with a run going in this page
    ran: [] as string[], // answers already run in this launch: the launch's task list must not claim them again
    resultGen: 0, // bumped by every step result; a status read that started earlier is stale
    launch: {} as object, // replaced by $reset, so work started for the previous account stops writing
    // Every earlier answer with a step unfinished. A row stays until the next read, so its result stays visible once done.
    pending: [] as PendingAnswer[],
  }),
  getters: {
    budgetUsed: (s) => (s.view?.attempts ?? 0) >= MAX_ATTEMPTS,
    adviceBudgetUsed: (s) => (s.view?.coachAttempts ?? 0) >= MAX_ATTEMPTS,
    stillPending: (s) => s.pending.filter(unfinished).length,
    running: (s) => !!s.currentId && s.inFlight.includes(s.currentId),
  },
  actions: {
    show(v: EvaluationView) {
      const row = this.pending.find((p) => p.evaluationId === v.id)
      if (row) Object.assign(row, { status: v.status, coachingStatus: v.coachingStatus, errorCode: v.errorCode, coachErrorCode: v.coachErrorCode,
        userMessage: v.userMessage, attempts: v.attempts, coachAttempts: v.coachAttempts })
      if (v.id !== this.currentId) return // a background run for another day's answer
      this.view = v
      this.phase = phaseOf(v)
    },
    /** One step call; a timeout or network failure reads the status once instead of calling again. */
    async step(id: string, call: () => Promise<EvaluationView>, isRead = false): Promise<EvaluationView | null> {
      try {
        const gen = this.resultGen
        const v = await call()
        if (isRead && gen !== this.resultGen) return this.view?.id === id ? this.view : null
        if (!isRead) this.resultGen++
        this.show(v)
        if (v.reason === 'held' && v.id === this.currentId) this.message = '还在处理，稍后回来看看'
        return v
      } catch (e) {
        const x = (e ?? {}) as ApiError
        try {
          const v = await interviewService.evaluation(id)
          this.show(v)
          if (x.timeout && id === this.currentId && (v.status === 'processing' || v.coachingStatus === 'processing')) this.message = '还在处理，稍后回来看看'
          return v
        } catch {
          if (id === this.currentId) { this.phase = 'error'; this.message = '网络不稳，稍后再看评分' }
          return null
        }
      }
    },
    /** Runs `fn` for this answer unless a run for it is already going in this page. */
    async track(id: string, fn: () => Promise<unknown>) {
      if (this.inFlight.includes(id)) return
      this.inFlight.push(id)
      this.ran.push(id)
      try {
        await fn()
      } finally {
        this.inFlight = this.inFlight.filter((x) => x !== id)
      }
    },
    /** Evaluate (if needed), then advice (if needed). Never throws. */
    async run(id: string, auto = false) {
      await this.track(id, async () => {
        let v: EvaluationView | null = this.currentId === id ? this.view : null
        if (!v || v.status !== 'valid') {
          if (id === this.currentId) this.phase = 'scoring'
          v = await this.step(id, () => interviewService.evaluate(id, auto))
        }
        if (v && v.status === 'valid' && (v.coachingStatus === 'pending' || (auto && needsAdvice({ ...v, coachErrorKind: v.coachErrorCode })))) {
          if (id === this.currentId) this.phase = 'advising'
          const after = await this.step(id, () => interviewService.coach(id, auto))
          // The server queued this answer for memory; extract it now, in the background.
          if (after?.coachingStatus === 'valid') memoryService.processInBackground()
        }
      })
    },
    /** A step that never reached the server stays pending: the user's way to run it again with the page left open. */
    async continueRun() {
      const id = this.currentId
      if (id) {
        this.message = null
        await this.run(id)
      }
    },
    select(id: string) {
      this.currentId = id
      this.pinned = true
      this.message = null
      if (this.view?.id !== id) this.view = null
    },
    /** After submit: run both steps for this answer. */
    async start(id: string, opts: { auto?: boolean } = {}) {
      this.select(id)
      await this.run(id, opts.auto ?? false)
    },
    /** The user (or today's result) selects this answer; status read only. */
    async load(id: string) {
      this.select(id)
      await this.step(id, () => interviewService.evaluation(id), true)
    },
    /** Closes the answer being viewed. */
    close() {
      this.currentId = null
      this.pinned = false
      this.view = null
      this.phase = 'idle'
      this.message = null
    },
    async loadPending() {
      const launch = this.launch
      try {
        const list = (await interviewService.pendingAnswers()) ?? []
        if (launch === this.launch) this.pending = list
      } catch { /* offline: keep what is shown */ }
    },
    /**
     * App open: resume what the server may still need to do. `defaultId` is shown only if nothing was selected:
     * this can finish minutes later, and must never replace what the user has on screen.
     */
    async resume(defaultId: string | null) {
      const launch = this.launch
      const already = this.resumed || this.resuming
      if (!already) this.resuming = true
      await this.loadPending()
      if (launch !== this.launch) return
      if (!this.pinned) {
        this.currentId = defaultId
        if (this.view?.id !== defaultId) this.view = null
      }
      if (already) {
        // A step that never reached the server is still pending and no claim was spent: run it again.
        const id = this.currentId
        if (!id) return
        const v = await this.step(id, () => interviewService.evaluation(id), true)
        if (launch === this.launch && v && (v.status === 'pending' || (v.status === 'valid' && v.coachingStatus === 'pending'))) await this.run(id, true)
        return
      }
      let tasks: OpenTask[] = []
      try {
        tasks = (await interviewService.openTasks()) ?? []
        // Only a list actually read uses up this launch's resume; offline, the next open tries again.
        if (launch === this.launch) this.resumed = true
      } catch { /* offline: nothing to resume yet */ }
      if (launch !== this.launch) return
      this.resuming = false
      let shown = false
      for (const t of tasks) {
        if (launch !== this.launch) return
        if (this.ran.includes(t.evaluationId) || (!needsScoring(t) && !needsAdvice(t))) continue
        if (t.evaluationId === this.currentId) shown = true
        if (needsScoring(t)) await this.run(t.evaluationId, true)
        else await this.track(t.evaluationId, () => this.step(t.evaluationId, () => interviewService.coach(t.evaluationId, true)))
      }
      const id = this.currentId
      if (launch === this.launch && id && !shown) await this.step(id, () => interviewService.evaluation(id), true)
    },
    /** The user's retry button for one step. */
    async retry(step: 'evaluate' | 'coach') {
      const id = this.currentId
      if (!id || this.busy) return
      this.busy = true
      this.message = null
      try {
        this.show(await interviewService.retry(id, step))
        this.resultGen++
        if (step === 'evaluate') await this.run(id)
        else {
          this.phase = 'advising'
          await this.track(id, () => this.step(id, () => interviewService.coach(id)))
        }
      } catch (e) {
        if (id !== this.currentId) return // the user moved on to another answer
        const x = (e ?? {}) as ApiError
        // already_final: another device or tab finished it; show the result.
        if (x.status === 409 && x.body?.error === 'already_final') await this.load(id)
        else this.message = x.status === 409 ? `已经尝试 ${MAX_ATTEMPTS} 次了，需要处理` : '重试失败，稍后再试'
      } finally {
        this.busy = false
      }
    },
    /** The user's "结束这次评价": ends a failed step for good; no scores, and the question can be repeated again. */
    async abandon(step: 'evaluate' | 'coach') {
      const id = this.currentId
      if (!id || this.busy) return
      this.busy = true
      this.message = null
      try {
        this.show(await interviewService.abandon(id, step))
        this.resultGen++
      } catch {
        if (id !== this.currentId) return
        await this.load(id)
        this.message = '没有结束成功，可以再试一次'
      } finally {
        this.busy = false
      }
    },
    /** After "这段录音无法识别": evaluate another confirmed take. */
    async reselect(sessionId: string, takeNo: number) {
      const id = this.currentId
      if (!id || this.busy) return
      this.busy = true
      this.message = null
      try {
        this.show(await interviewService.reselect(sessionId, takeNo))
        this.resultGen++
        void useInterview().reread() // the header shows the newly selected take
        await this.run(id)
      } catch {
        if (id === this.currentId) this.message = '改选失败，可以重试'
      } finally {
        this.busy = false
      }
    },
    reset() {
      this.$reset()
    },
  },
})
