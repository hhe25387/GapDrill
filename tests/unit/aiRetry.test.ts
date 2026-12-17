import { AiError } from '../../server/ai/errors'
import { runStep } from '../../server/ai/retry'

/** A fake clock: sleep advances time; each attempt takes `attemptS` seconds. */
function harness(outcomes: (AiError | 'ok')[], attemptS = 0, startS = 0) {
  let t = startS * 1000
  const slept: number[] = []
  const timeouts: number[] = []
  const attempt = async (timeoutMs: number) => {
    timeouts.push(timeoutMs / 1000)
    t += Math.min(attemptS * 1000, timeoutMs)
    const o = outcomes.shift()
    if (o === undefined || o === 'ok') return 'done'
    throw o
  }
  const opts = { now: () => t, sleep: async (s: number) => { slept.push(s); t += s * 1000 }, startMs: 0 }
  return { attempt, opts, slept, timeouts, elapsed: () => t / 1000 }
}
const transient = () => new AiError('transient')

test('transient twice then success: three attempts, backoff 2 then 8', async () => {
  const h = harness([transient(), transient(), 'ok'])
  expect(await runStep(h.attempt, h.opts)).toBe('done')
  expect(h.slept).toEqual([2, 8])
  expect(h.timeouts).toEqual([45, 45, 45])
})

test('transient three times → throws after three attempts', async () => {
  const h = harness([transient(), transient(), transient()])
  await expect(runStep(h.attempt, h.opts)).rejects.toMatchObject({ kind: 'transient' })
  expect(h.timeouts).toHaveLength(3)
})

test('rate limit longer than 30 s is not waited for', async () => {
  const h = harness([new AiError('rate_limited', { retryAfterS: 45 }), 'ok'])
  await expect(runStep(h.attempt, h.opts)).rejects.toMatchObject({ kind: 'rate_limited' })
  expect(h.slept).toEqual([])
})

test('short rate limit is waited for once', async () => {
  const h = harness([new AiError('rate_limited', { retryAfterS: 5 }), 'ok'])
  expect(await runStep(h.attempt, h.opts)).toBe('done')
  expect(h.slept).toEqual([5])
})

test('auth fails at once', async () => {
  const h = harness([new AiError('auth'), 'ok'])
  await expect(runStep(h.attempt, h.opts)).rejects.toMatchObject({ kind: 'auth' })
  expect(h.timeouts).toHaveLength(1)
})

test('late in the budget the next attempt gets only what is left', async () => {
  // 0–45 s fail, wait 2 → 47–92 s fail, wait 8 → 100 s: 20 s left for the last attempt.
  const h = harness([transient(), transient(), 'ok'], 45)
  expect(await runStep(h.attempt, h.opts)).toBe('done')
  expect(h.timeouts).toEqual([45, 45, 20])
})

test('no wait or attempt is started that cannot finish with 5 s before the deadline', async () => {
  // 0–45 s fail, wait 2 → 47–92 s rate limited for 25 s: 25 + 5 > 28 s left → give up without waiting.
  const h = harness([transient(), new AiError('rate_limited', { retryAfterS: 25 }), 'ok'], 45)
  await expect(runStep(h.attempt, h.opts)).rejects.toMatchObject({ kind: 'rate_limited' })
  expect(h.timeouts).toHaveLength(2)
  expect(h.slept).toEqual([2])
})

test('a long run of failures never exceeds the 120 s step budget', async () => {
  const h = harness([transient(), transient(), transient()], 45)
  await expect(runStep(h.attempt, h.opts)).rejects.toBeInstanceOf(AiError)
  expect(h.elapsed()).toBeLessThanOrEqual(120)
})

test('invalid output gets exactly one corrective retry, without waiting', async () => {
  const h = harness([new AiError('invalid_output'), new AiError('invalid_output'), 'ok'])
  await expect(runStep(h.attempt, h.opts)).rejects.toMatchObject({ kind: 'invalid_output' })
  expect(h.timeouts).toHaveLength(2)
  expect(h.slept).toEqual([])
  const ok = harness([new AiError('invalid_output'), 'ok'])
  expect(await runStep(ok.attempt, ok.opts)).toBe('done')
})
