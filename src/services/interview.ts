import { RULES } from '@shared/rules'
import type { Advice, Audience, Category, EvaluationView, Mode, PrepCard, ScoreDimension } from '@shared/interview'
import { apiFetch, supabase } from './supabase'

export type Take = { takeNo: number; clientTakeId: string; durationS: number; mime: string; storagePath: string; confirmedAt: string }
export type Session = {
  id: string
  day: string
  mode: Mode
  status: 'draft' | 'recording' | 'submitted'
  swapUsed: boolean
  deviceId: string | null
  timeLimitS: number
  isRepeat: boolean
  practiceIndex: number
  prepCard: PrepCard | null
  selectedTakeNo: number | null
  creditedDay: string | null
  question: { id: number; category: Category; text: string; competency: string; audience: Audience | null }
  takes: Take[]
  evaluationStatus: string | null
  evaluationId: string | null
  /** Repeat days (Plan 2b). */
  assistedRepeatsInARow: number
  lastAdvice: { day: string; advice: Advice[] | null; scores: Record<ScoreDimension, number> } | null
}
export type { Advice, EvaluationView }
/** interview_open_tasks(): evaluations that may still need a step. */
export type OpenTask = { evaluationId: string; sessionId: string; status: EvaluationView['status']; coachingStatus: EvaluationView['coachingStatus'];
  lastErrorKind: string | null; coachErrorKind: string | null; attempts: number; coachAttempts: number }
/** The latest submitted answer other than today's (interview_today, 0019). */
export type LastEvaluation = { id: string; sessionId: string; day: string; status: EvaluationView['status'];
  coachingStatus: EvaluationView['coachingStatus']; questionText: string; questionId: number; takeNos: number[] }
/** interview_pending_answers(): an earlier answer with a step still unfinished. */
export type PendingAnswer = { evaluationId: string; sessionId: string; day: string; status: EvaluationView['status'];
  coachingStatus: EvaluationView['coachingStatus']; errorCode: string | null; coachErrorCode: string | null; userMessage: string | null;
  attempts: number; coachAttempts: number; questionText: string; questionId: number; takeNos: number[] }
export type Today = { session: Session | null; pendingEarlier: Session | null; lastEvaluation?: LastEvaluation | null }
export type SubmitResult = { evaluationId: string; creditedDay: string; replay: boolean }

const AI = { timeoutMs: RULES.CLIENT_AI_TIMEOUT_S * 1000 }
const post = <T>(path: string, body: unknown, extra: { timeoutMs?: number } = {}) =>
  apiFetch<T>(path, { method: 'POST', body: JSON.stringify(body), ...extra })

export const interviewService = {
  /** Read-only: never generates. Used to check what landed after a timeout. */
  async today(): Promise<Today> {
    const { data, error } = await supabase.rpc('interview_today')
    if (error) throw error
    return data as Today
  },
  /** Today's practice, generated on the server if needed (may take up to CLIENT_AI_TIMEOUT_S). */
  open: () => post<Today>('/api/interview/question', {}, AI),
  swap: (sessionId: string) => post<{ session: Session }>('/api/interview/swap', { sessionId }, AI),
  setMode: (sessionId: string, mode: Mode) => post<{ session: Session }>('/api/interview/mode', { sessionId, mode }),
  uploadUrl: (sessionId: string, clientTakeId: string, mime: string) =>
    post<{ path: string; token: string } | { alreadyConfirmed: true }>('/api/takes/upload-url', { sessionId, clientTakeId, mime }),
  async upload(path: string, token: string, blob: Blob, mime: string): Promise<void> {
    const { error } = await supabase.storage.from('recordings').uploadToSignedUrl(path, token, blob, { contentType: mime, upsert: true })
    if (!error) return
    // Storage rejections (e.g. 403, 413) keep their status; network failures are status 0 (retried later).
    const e = error as { status?: number; statusCode?: string | number }
    const status = Number(e.status ?? e.statusCode) || 0
    throw Object.assign(new Error('upload failed'), { status, cause: error })
  },
  confirm: (t: { sessionId: string; clientTakeId: string; deviceId: string; durationS: number; mime: string }) =>
    post<Take>('/api/takes/confirm', t),
  takeover: (sessionId: string, deviceId: string) => post<{ session: Session }>('/api/interview/takeover', { sessionId, deviceId }),
  submit: (sessionId: string, takeNo: number, deviceId: string) =>
    post<SubmitResult>('/api/interview/submit', { sessionId, takeNo, deviceId }),
  evaluate: (evaluationId: string, auto = false) => post<EvaluationView>('/api/interview/evaluate', { evaluationId, auto }, AI),
  coach: (evaluationId: string, auto = false) => post<EvaluationView>('/api/interview/coach', { evaluationId, auto }, AI),
  evaluation: (evaluationId: string) => post<EvaluationView>('/api/interview/evaluation', { evaluationId }),
  retry: (evaluationId: string, step: 'evaluate' | 'coach') => post<EvaluationView>('/api/interview/evaluation', { action: 'retry', evaluationId, step }),
  abandon: (evaluationId: string, step: 'evaluate' | 'coach') => post<EvaluationView>('/api/interview/evaluation', { action: 'abandon', evaluationId, step }),
  reselect: (sessionId: string, takeNo: number) => post<EvaluationView>('/api/interview/evaluation', { action: 'reselect', sessionId, takeNo }),
  async openTasks(): Promise<OpenTask[]> {
    const { data, error } = await supabase.rpc('interview_open_tasks')
    if (error) throw error
    return (data ?? []) as OpenTask[]
  },
  async pendingAnswers(): Promise<PendingAnswer[]> {
    const { data, error } = await supabase.rpc('interview_pending_answers')
    if (error) throw error
    return (data ?? []) as PendingAnswer[]
  },
  /** Short-lived playback URL for a confirmed take; storage RLS decides who may sign it. */
  async playUrl(storagePath: string): Promise<string> {
    const { data, error } = await supabase.storage.from('recordings').createSignedUrl(storagePath, 3600)
    if (error || !data) throw error ?? new Error('no url')
    return data.signedUrl
  },
}
