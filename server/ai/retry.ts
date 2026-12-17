import { RULES } from '../../shared/rules.js'
import { AiError, classify } from './errors.js'

const MIN_ATTEMPT_S = 5

export type StepOpts = {
  sleep?: (s: number) => Promise<void>
  now?: () => number
  /** Shared deadline (ms, same clock as `now`) when several calls make up one step. */
  deadlineMs?: number
}

/**
 * Runs one AI step under the single time budget (spec §12.2): every attempt, backoff and
 * rate-limit wait together stay within STEP_BUDGET_S; each attempt's timeout is
 * min(AI_ATTEMPT_TIMEOUT_S, what is left). Only transient and short rate-limit errors are retried.
 */
export async function runStep<T>(attempt: (timeoutMs: number) => Promise<T>, opts: StepOpts = {}): Promise<T> {
  const now = opts.now ?? Date.now
  const sleep = opts.sleep ?? ((s: number) => new Promise<void>((r) => setTimeout(r, s * 1000)))
  const deadline = opts.deadlineMs ?? now() + RULES.STEP_BUDGET_S * 1000
  for (let retry = 0; ; retry++) {
    const leftS = (deadline - now()) / 1000
    try {
      return await attempt(Math.min(RULES.AI_ATTEMPT_TIMEOUT_S, leftS) * 1000)
    } catch (raw) {
      const e: AiError = classify(raw)
      // invalid_output: one immediate corrective retry (spec §12.1); transient: backoff; short rate limits: wait.
      if (e.kind === 'invalid_output') {
        if (retry >= 1 || (deadline - now()) / 1000 < MIN_ATTEMPT_S) throw e
        continue
      }
      const waitS = e.kind === 'transient' ? RULES.TRANSIENT_BACKOFF_S[retry]
        : e.kind === 'rate_limited' && (e.retryAfterS ?? 2) <= RULES.RATE_LIMIT_MAX_WAIT_S ? (e.retryAfterS ?? 2)
        : undefined
      if (waitS === undefined || retry >= RULES.TRANSIENT_RETRIES) throw e
      if ((deadline - now()) / 1000 < waitS + MIN_ATTEMPT_S) throw e
      await sleep(waitS)
    }
  }
}
