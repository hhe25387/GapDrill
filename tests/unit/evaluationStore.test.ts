import 'fake-indexeddb/auto'
import { createPinia, setActivePinia } from 'pinia'

const svc = {
  open: vi.fn(), today: vi.fn(), submit: vi.fn(), evaluate: vi.fn(), coach: vi.fn(), evaluation: vi.fn(),
  retry: vi.fn(), reselect: vi.fn(), openTasks: vi.fn(), abandon: vi.fn(), pendingAnswers: vi.fn(),
}
vi.mock('@/services/interview', () => ({ interviewService: svc }))
vi.mock('@/local/sync', async (orig) => ({ ...(await orig<object>()), syncAll: async () => {} }))
vi.mock('@/local/device', () => ({ deviceId: () => 'dev-a' }))
vi.mock('@/stores/day', () => ({ useDay: () => ({ load: vi.fn() }) }))
vi.mock('@/stores/session', () => ({ useSession: () => ({ user: { id: 'u1' } }) }))
const { useInterview } = await import('@/stores/interview')
const { useEvaluation } = await import('@/stores/evaluation')

const view = (over: Record<string, unknown> = {}) => ({
  id: 'e1', sessionId: 's1', status: 'valid', errorCode: null, userMessage: null, attempts: 1, manualRetries: 0,
  scores: { relevance: 4, structure: 3, specificity: 4, language: 4 }, overall: 3.8, quotes: null, weaknesses: [],
  takeNo: 1, transcript: 't', coachingStatus: 'pending', coachErrorCode: null, coachAttempts: 0, advice: null, createdAt: 'x', ...over,
})
const session = (over: Record<string, unknown> = {}) => ({
  id: 's1', day: '2026-11-02', mode: 'assisted', status: 'submitted', swapUsed: false, deviceId: 'dev-a', timeLimitS: 180,
  isRepeat: false, prepCard: null, selectedTakeNo: 1, creditedDay: '2026-11-02', evaluationStatus: 'pending', evaluationId: 'e1',
  assistedRepeatsInARow: 0, lastAdvice: null, takes: [{ takeNo: 1 }, { takeNo: 2 }],
  question: { id: 1, category: 'project', text: 'Q?', competency: 'ownership', audience: 'tech' }, ...over,
})
const task = (over: Record<string, unknown> = {}) => ({ evaluationId: 'e1', sessionId: 's1', status: 'pending', coachingStatus: 'pending',
  lastErrorKind: null, coachErrorKind: null, attempts: 0, coachAttempts: 0, ...over })
const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  setActivePinia(createPinia())
  Object.values(svc).forEach((f) => f.mockReset())
  localStorage.clear()
})

test('submit → evaluate → coach, in order', async () => {
  svc.open.mockResolvedValue({ session: session({ status: 'recording', evaluationId: null }), pendingEarlier: null })
  svc.openTasks.mockResolvedValue([])
  svc.submit.mockResolvedValue({ evaluationId: 'e1', creditedDay: '2026-11-02', replay: false })
  svc.today.mockResolvedValue({ session: session(), pendingEarlier: null })
  svc.evaluate.mockResolvedValue(view())
  svc.coach.mockResolvedValue(view({ coachingStatus: 'valid', advice: [{ quote: 'q q q', start: 0, end: 5, problem: 'p', fix: 'f' }] }))
  const s = useInterview()
  await s.load()
  await s.submit(1)
  await vi.waitFor(() => expect(svc.coach).toHaveBeenCalled())
  expect(svc.evaluate).toHaveBeenCalledWith('e1', false)
  expect(svc.evaluate.mock.invocationCallOrder[0]).toBeLessThan(svc.coach.mock.invocationCallOrder[0])
  const e = useEvaluation()
  await vi.waitFor(() => expect(e.phase).toBe('done'))
  expect(e.view?.advice).toHaveLength(1)
})

test('an evaluate timeout reads the status once and does not evaluate again', async () => {
  svc.evaluate.mockRejectedValue({ status: 0, timeout: true })
  svc.evaluation.mockResolvedValue(view({ status: 'processing' }))
  const e = useEvaluation()
  await e.start('e1')
  expect(svc.evaluate).toHaveBeenCalledTimes(1)
  expect(svc.evaluation).toHaveBeenCalledTimes(1)
  expect(svc.coach).not.toHaveBeenCalled()
  expect(e.phase).toBe('scoring')
  expect(e.message).toBe('还在处理，稍后回来看看')
})

test('valid scores with a failed advice step: done, scores kept, advice retry offered', async () => {
  svc.evaluate.mockResolvedValue(view())
  svc.coach.mockResolvedValue(view({ coachingStatus: 'error', coachErrorCode: 'quota' }))
  const e = useEvaluation()
  await e.start('e1')
  expect(e.phase).toBe('done')
  expect(e.view).toMatchObject({ scores: { relevance: 4 }, coachingStatus: 'error' })
  svc.retry.mockResolvedValue(view({ coachingStatus: 'pending' }))
  svc.coach.mockResolvedValue(view({ coachingStatus: 'valid', advice: [] }))
  await e.retry('coach')
  expect(svc.retry).toHaveBeenCalledWith('e1', 'coach')
  expect(e.view?.coachingStatus).toBe('valid')
})

test('invalid_input → reselect another take, which runs the evaluation again', async () => {
  svc.evaluate.mockResolvedValueOnce(view({ status: 'error', errorCode: 'invalid_input', scores: null }))
  const e = useEvaluation()
  await e.start('e1')
  expect(e.phase).toBe('error')
  expect(e.view?.errorCode).toBe('invalid_input')
  svc.reselect.mockResolvedValue(view({ status: 'pending', scores: null, takeNo: 2 }))
  svc.evaluate.mockResolvedValue(view({ takeNo: 2, coachingStatus: 'valid' }))
  await e.reselect('s1', 2)
  expect(svc.reselect).toHaveBeenCalledWith('s1', 2)
  expect(e.view).toMatchObject({ status: 'valid', takeNo: 2 })
})

describe('resume on app open', () => {
  const openWith = async (tasks: unknown[], evalView = view({ coachingStatus: 'valid' })) => {
    svc.open.mockResolvedValue({ session: session(), pendingEarlier: null })
    svc.openTasks.mockResolvedValue(tasks)
    svc.evaluation.mockResolvedValue(evalView)
    svc.evaluate.mockResolvedValue(view())
    svc.coach.mockResolvedValue(view({ coachingStatus: 'valid' }))
    await useInterview().load()
    await settle(); await settle()
  }

  test('a pending evaluation is started once with auto', async () => {
    await openWith([task()])
    await vi.waitFor(() => expect(svc.coach).toHaveBeenCalled())
    expect(svc.evaluate).toHaveBeenCalledTimes(1)
    expect(svc.evaluate).toHaveBeenCalledWith('e1', true)
    expect(svc.coach).toHaveBeenCalledWith('e1', true)
  })

  test('an error/quota evaluation makes no AI call; the retry button is shown', async () => {
    await openWith([task({ status: 'error', lastErrorKind: 'quota' })], view({ status: 'error', errorCode: 'quota', scores: null }))
    await vi.waitFor(() => expect(useEvaluation().phase).toBe('error'))
    expect(svc.evaluate).not.toHaveBeenCalled()
    expect(svc.coach).not.toHaveBeenCalled()
  })

  test('valid with valid advice: no AI calls, the result is loaded', async () => {
    await openWith([])
    await vi.waitFor(() => expect(useEvaluation().view?.coachingStatus).toBe('valid'))
    expect(svc.evaluate).not.toHaveBeenCalled()
    expect(svc.coach).not.toHaveBeenCalled()
  })

  test('valid with a transient advice error resumes only the advice', async () => {
    await openWith([task({ status: 'valid', coachingStatus: 'error', coachErrorKind: 'transient' })])
    await vi.waitFor(() => expect(svc.coach).toHaveBeenCalledWith('e1', true))
    expect(svc.evaluate).not.toHaveBeenCalled()
  })
})

describe('checkpoint B fixes', () => {
  test('resume runs once per app launch; later mounts only read the status', async () => {
    svc.openTasks.mockResolvedValue([task({ status: 'error', lastErrorKind: 'transient', attempts: 1 })])
    svc.evaluate.mockResolvedValue(view({ status: 'error', errorCode: 'transient', scores: null }))
    svc.evaluation.mockResolvedValue(view({ status: 'error', errorCode: 'transient', scores: null }))
    const e = useEvaluation()
    await e.resume('e1')
    await e.resume('e1')
    await e.resume('e1')
    expect(svc.evaluate).toHaveBeenCalledTimes(1)
    expect(svc.evaluation).toHaveBeenCalledTimes(2)
  })

  test('a task whose budget is used up is not resumed', async () => {
    svc.openTasks.mockResolvedValue([task({ status: 'error', lastErrorKind: 'transient', attempts: 6 })])
    svc.evaluation.mockResolvedValue(view({ status: 'error', scores: null, attempts: 6 }))
    await useEvaluation().resume('e1')
    expect(svc.evaluate).not.toHaveBeenCalled()
  })

  test('a submit whose response was lost still starts scoring once the server shows it submitted', async () => {
    svc.open.mockResolvedValue({ session: session({ status: 'recording', evaluationId: null }), pendingEarlier: null })
    svc.openTasks.mockResolvedValue([])
    svc.submit.mockRejectedValue({ status: 0, timeout: true })
    svc.today.mockResolvedValue({ session: session(), pendingEarlier: null })
    svc.evaluate.mockResolvedValue(view({ coachingStatus: 'valid' }))
    const s = useInterview()
    await s.load()
    await s.submit(1)
    await vi.waitFor(() => expect(svc.evaluate).toHaveBeenCalledWith('e1', false))
  })

  test('a step held by another run says it is still working', async () => {
    svc.evaluate.mockResolvedValue(view({ status: 'processing', scores: null, reason: 'held' }))
    const e = useEvaluation()
    await e.start('e1')
    expect(e.message).toBe('还在处理，稍后回来看看')
  })

  test('retry answered "already final" shows the result instead of the budget message', async () => {
    svc.evaluate.mockResolvedValue(view({ status: 'error', scores: null }))
    const e = useEvaluation()
    await e.start('e1')
    svc.retry.mockRejectedValue({ status: 409, body: { error: 'already_final' } })
    svc.evaluation.mockResolvedValue(view({ coachingStatus: 'valid' }))
    await e.retry('evaluate')
    expect(e.view?.status).toBe('valid')
    expect(e.message).toBeNull()
    svc.retry.mockRejectedValue({ status: 409, body: { error: 'conflict' } })
    await e.retry('evaluate')
    expect(e.message).toBe('已经尝试 6 次了，需要处理')
  })

  test('reselect re-reads the practice so the header shows the new take', async () => {
    svc.evaluate.mockResolvedValueOnce(view({ status: 'error', errorCode: 'invalid_input', scores: null }))
    const e = useEvaluation()
    await e.start('e1')
    svc.reselect.mockResolvedValue(view({ status: 'pending', scores: null, takeNo: 2 }))
    svc.evaluate.mockResolvedValue(view({ takeNo: 2, coachingStatus: 'valid' }))
    svc.today.mockResolvedValue({ session: session({ selectedTakeNo: 2 }), pendingEarlier: null })
    await e.reselect('s1', 2)
    expect(svc.today).toHaveBeenCalled()
  })
})

test('with no answer today yet, the latest earlier answer is the one resumed and shown', async () => {
  svc.open.mockResolvedValue({ session: session({ status: 'draft', evaluationId: null }), pendingEarlier: null,
    lastEvaluation: { id: 'e0', sessionId: 's0', day: '2026-10-31', status: 'pending', coachingStatus: 'pending', questionText: 'Q0', takeNos: [1] } })
  svc.openTasks.mockResolvedValue([task({ evaluationId: 'e0', sessionId: 's0' })])
  svc.evaluate.mockResolvedValue(view({ id: 'e0', sessionId: 's0', coachingStatus: 'valid' }))
  await useInterview().load()
  await vi.waitFor(() => expect(useEvaluation().view?.id).toBe('e0'))
  expect(svc.evaluate).toHaveBeenCalledWith('e0', true)
})

describe('pending list and ending a step', () => {
  const row = (over: Record<string, unknown> = {}) => ({ evaluationId: 'e1', sessionId: 's1', day: '2026-10-20', status: 'error', coachingStatus: 'pending',
    errorCode: 'quota', coachErrorCode: null, userMessage: 'x', attempts: 1, coachAttempts: 0, questionText: 'Q1', takeNos: [1], ...over })

  test('resume loads every pending answer, also on later mounts', async () => {
    svc.openTasks.mockResolvedValue([])
    svc.evaluation.mockResolvedValue(view())
    svc.pendingAnswers.mockResolvedValue([row(), row({ evaluationId: 'e2', sessionId: 's2' })])
    const e = useEvaluation()
    await e.resume('e1')
    expect(e.pending.map((p) => p.evaluationId)).toEqual(['e1', 'e2'])
    svc.pendingAnswers.mockResolvedValue([row()])
    await e.resume('e1')
    expect(e.pending).toHaveLength(1)
  })

  test('a background run updates its row even when another answer is being viewed', async () => {
    svc.pendingAnswers.mockResolvedValue([row({ evaluationId: 'e2', sessionId: 's2', status: 'pending' }), row()])
    svc.openTasks.mockResolvedValue([task({ evaluationId: 'e2', sessionId: 's2' })])
    svc.evaluate.mockResolvedValue(view({ id: 'e2', sessionId: 's2', coachingStatus: 'valid' }))
    svc.evaluation.mockResolvedValue(view({ status: 'error', scores: null }))
    const e = useEvaluation()
    await e.resume('e1')
    expect(e.view?.id).toBe('e1')
    expect(e.pending.find((p) => p.evaluationId === 'e2')).toMatchObject({ status: 'valid', coachingStatus: 'valid' })
  })

  test('opening a row shows that answer; ending a step shows the result and marks the row', async () => {
    svc.pendingAnswers.mockResolvedValue([row()])
    svc.openTasks.mockResolvedValue([])
    svc.evaluation.mockResolvedValue(view({ status: 'error', scores: null }))
    const e = useEvaluation()
    await e.resume(null)
    await e.load('e1')
    svc.abandon.mockResolvedValue(view({ status: 'abandoned', scores: null }))
    await e.abandon('evaluate')
    expect(svc.abandon).toHaveBeenCalledWith('e1', 'evaluate')
    expect(e.view?.status).toBe('abandoned')
    expect(e.phase).toBe('done')
    expect(e.pending[0].status).toBe('abandoned')
    expect(e.stillPending).toBe(0)
  })
})

test('a resume whose task list could not be read tries again on the next open (audit F6)', async () => {
  svc.pendingAnswers.mockResolvedValue([])
  svc.evaluation.mockResolvedValue(view({ status: 'pending', scores: null }))
  svc.openTasks.mockRejectedValueOnce(new Error('offline'))
  svc.evaluate.mockResolvedValue(view({ coachingStatus: 'valid' }))
  const e = useEvaluation()
  await e.resume('e1')
  expect(svc.evaluate).not.toHaveBeenCalled()
  svc.openTasks.mockResolvedValue([task()])
  await e.resume('e1')
  expect(svc.evaluate).toHaveBeenCalledTimes(1)
  svc.evaluation.mockResolvedValue(view({ coachingStatus: 'valid' }))
  await e.resume('e1')
  expect(svc.evaluate).toHaveBeenCalledTimes(1)
})

test('two opens at the same moment (Today and 🎤) resume once', async () => {
  svc.pendingAnswers.mockResolvedValue([])
  svc.openTasks.mockResolvedValue([task()])
  svc.evaluate.mockResolvedValue(view({ coachingStatus: 'valid' }))
  svc.evaluation.mockResolvedValue(view({ coachingStatus: 'valid' }))
  const e = useEvaluation()
  await Promise.all([e.resume('e1'), e.resume('e1')])
  expect(svc.openTasks).toHaveBeenCalledTimes(1)
  expect(svc.evaluate).toHaveBeenCalledTimes(1)
})
