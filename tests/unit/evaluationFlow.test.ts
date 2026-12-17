import 'fake-indexeddb/auto'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

// Real stores and the real view with only the services mocked: the selection bugs live between them.
const svc = {
  open: vi.fn(), today: vi.fn(), submit: vi.fn(), setMode: vi.fn(), evaluate: vi.fn(), coach: vi.fn(), evaluation: vi.fn(),
  retry: vi.fn(), reselect: vi.fn(), openTasks: vi.fn(), abandon: vi.fn(), pendingAnswers: vi.fn(), playUrl: vi.fn(),
}
vi.mock('@/services/interview', () => ({ interviewService: svc }))
const sync = vi.hoisted(() => ({ syncAll: vi.fn(async () => {}) }))
vi.mock('@/local/sync', async (orig) => ({ ...(await orig<object>()), syncAll: () => sync.syncAll() }))
vi.mock('@/local/device', () => ({ deviceId: () => 'dev-a' }))
vi.mock('@/stores/day', () => ({ useDay: () => ({ load: vi.fn() }) }))
vi.mock('@/stores/session', () => ({ useSession: () => ({ user: { id: 'u1' } }) }))
const { useInterview } = await import('@/stores/interview')
const { useEvaluation } = await import('@/stores/evaluation')
const { default: InterviewView } = await import('@/views/InterviewView.vue')
const { default: EvaluationCard } = await import('@/components/interview/EvaluationCard.vue')
enableAutoUnmount(afterEach)

const view = (id: string, over: Record<string, unknown> = {}) => ({
  id, sessionId: `s-${id}`, status: 'valid', errorCode: null, userMessage: null, attempts: 1, manualRetries: 0,
  scores: { relevance: 4, structure: 3, specificity: 4, language: 4 }, overall: 3.8, quotes: null, weaknesses: [], takeNo: 1, transcript: 'secret transcript',
  coachingStatus: 'valid', coachErrorCode: null, coachAttempts: 1, advice: [{ quote: 'q q q', start: 0, end: 5, problem: 'p', fix: 'f' }], createdAt: 'x', ...over,
})
const session = (over: Record<string, unknown> = {}) => ({
  id: 's1', day: '2026-11-02', mode: 'mock', status: 'draft', swapUsed: false, deviceId: 'dev-a', timeLimitS: 180, isRepeat: false, practiceIndex: 1,
  prepCard: null, selectedTakeNo: null, creditedDay: null, evaluationStatus: null, evaluationId: null, assistedRepeatsInARow: 0, lastAdvice: null, takes: [],
  question: { id: 1, category: 'project', text: 'Q?', competency: 'ownership', audience: 'tech' }, ...over,
})
const last = (over: Record<string, unknown> = {}) => ({ id: 'e0', sessionId: 's-e0', day: '2026-10-25', status: 'valid', coachingStatus: 'valid', questionText: 'Q?', questionId: 1, takeNos: [1], ...over })
const row = (id: string, over: Record<string, unknown> = {}) => ({ evaluationId: id, sessionId: `s-${id}`, day: '2026-10-25', status: 'error', coachingStatus: 'pending', errorCode: 'quota',
  coachErrorCode: null, userMessage: 'm', attempts: 1, coachAttempts: 0, questionText: 'Q?', questionId: 9, takeNos: [1], ...over })
const settle = async () => { for (let i = 0; i < 5; i++) await flushPromises() }

beforeEach(() => {
  setActivePinia(createPinia())
  Object.values(svc).forEach((f) => f.mockReset())
  sync.syncAll.mockReset(); sync.syncAll.mockImplementation(async () => {})
  localStorage.clear()
  svc.openTasks.mockResolvedValue([])
  svc.pendingAnswers.mockResolvedValue([])
  svc.evaluation.mockImplementation(async (id: string) => view(id))
})

describe('a repeat must not show last time before answering (review I1)', () => {
  test.each(['mock', 'assisted'])('%s: the same question\'s last result is hidden until submit', async (mode) => {
    const repeat = session({ isRepeat: true, practiceIndex: 2, mode })
    svc.open.mockResolvedValue({ session: repeat, pendingEarlier: null, lastEvaluation: last() })
    const v = mount(InterviewView)
    await settle()
    expect(v.find('[data-earlier-evaluation]').exists()).toBe(false)
    expect(v.find('[data-evaluation]').exists()).toBe(false)
    expect(v.text()).not.toContain('secret transcript')
    expect(svc.evaluation).not.toHaveBeenCalledWith('e0')
  })

  test('another question\'s last result still shows on a repeat day', async () => {
    svc.open.mockResolvedValue({ session: session({ isRepeat: true, practiceIndex: 2 }), pendingEarlier: null, lastEvaluation: last({ questionId: 2, questionText: 'Other?' }) })
    const v = mount(InterviewView)
    await settle()
    expect(v.find('[data-earlier-evaluation]').exists()).toBe(true)
  })

  test('a pending row of the same question cannot be opened until submit; other rows can', async () => {
    svc.open.mockResolvedValue({ session: session({ isRepeat: true, practiceIndex: 2 }), pendingEarlier: null, lastEvaluation: null })
    svc.pendingAnswers.mockResolvedValue([row('same', { questionId: 1 }), row('other', { questionId: 9 })])
    const v = mount(InterviewView)
    await settle()
    const rows = v.findAll('[data-pending-row]')
    expect(rows[0].find('button.open').attributes('disabled')).toBeDefined()
    expect(rows[0].text()).toContain('提交后可以查看')
    expect(rows[1].find('button.open').attributes('disabled')).toBeUndefined()
  })
})

describe('what is selected stays selected (review I2)', () => {
  test('submitting while an old answer is being resumed: today\'s answer stays on screen', async () => {
    let release!: (v: unknown) => void
    svc.openTasks.mockResolvedValue([{ evaluationId: 'e0', sessionId: 's-e0', status: 'pending', coachingStatus: 'pending', lastErrorKind: null, coachErrorKind: null, attempts: 0, coachAttempts: 0 }])
    svc.evaluate.mockImplementation((id: string) => (id === 'e0' ? new Promise((r) => { release = r }) : Promise.resolve(view(id))))
    const e = useEvaluation()
    const resuming = e.resume('e0')
    await settle()
    await e.start('T')
    expect(e.view?.id).toBe('T')
    release(view('e0'))
    await resuming
    expect(e.currentId).toBe('T')
    expect(e.view?.id).toBe('T')
  })

  test('an open row stays open when the app re-reads (coming online)', async () => {
    const e = useEvaluation()
    await e.resume(null)
    await e.load('row1')
    await e.resume('other')
    expect(e.currentId).toBe('row1')
    expect(svc.evaluation).not.toHaveBeenCalledWith('other')
    e.close()
    await e.resume('other')
    expect(e.currentId).toBe('other')
  })

  test('a late resume of another account does not use up the next account\'s resume (M10)', async () => {
    let release!: (v: unknown[]) => void
    svc.openTasks.mockReturnValueOnce(new Promise((r) => { release = r }))
    const e = useEvaluation()
    const old = e.resume('e0')
    await settle()
    e.$reset()
    release([])
    await old
    expect(e.resumed).toBe(false)
    expect(e.currentId).toBeNull()
  })

  test('a submit answered 409 (first response lost, another take tapped) starts today\'s scoring', async () => {
    svc.open.mockResolvedValue({ session: session({ status: 'recording' }), pendingEarlier: null, lastEvaluation: null })
    svc.submit.mockRejectedValue({ status: 409 })
    svc.today.mockResolvedValue({ session: session({ status: 'submitted', selectedTakeNo: 1, evaluationId: 'T' }), pendingEarlier: null, lastEvaluation: null })
    svc.evaluate.mockResolvedValue(view('T'))
    const s = useInterview()
    await s.load()
    await s.submit(2)
    await vi.waitFor(() => expect(svc.evaluate).toHaveBeenCalledWith('T', false))
    await settle()
    expect(useEvaluation().view?.id).toBe('T')
  })

  test('after submit, today\'s card is only today\'s answer; another selection is replaced', async () => {
    svc.open.mockResolvedValue({ session: session({ status: 'submitted', selectedTakeNo: 1, evaluationId: 'T' }), pendingEarlier: null, lastEvaluation: last({ questionId: 2 }) })
    const e = useEvaluation()
    e.currentId = 'e0'
    const v = mount(InterviewView)
    await settle()
    expect(e.currentId).toBe('T')
    expect(v.findAll('[data-evaluation]')).toHaveLength(1)
  })
})

describe('a pending step always has a way forward (review I3)', () => {
  const lostFirst = () => {
    svc.evaluate.mockRejectedValueOnce({ status: 0 })
    svc.evaluation.mockResolvedValueOnce(view('T', { status: 'pending', scores: null }))
  }

  test('evaluate never reached the server: the next open runs it again', async () => {
    const e = useEvaluation()
    await e.resume(null)
    lostFirst()
    await e.start('T')
    expect(e.view?.status).toBe('pending')
    svc.evaluation.mockResolvedValueOnce(view('T', { status: 'pending', scores: null }))
    svc.evaluate.mockResolvedValue(view('T'))
    await e.resume('T')
    expect(svc.evaluate).toHaveBeenCalledTimes(2)
    expect(e.view?.status).toBe('valid')
  })

  test('not while a run for it is still going', async () => {
    let release!: (v: unknown) => void
    const e = useEvaluation()
    await e.resume(null)
    svc.evaluate.mockReturnValueOnce(new Promise((r) => { release = r }))
    const first = e.start('T')
    await settle()
    expect(e.running).toBe(true)
    svc.evaluation.mockResolvedValueOnce(view('T', { status: 'pending', scores: null }))
    await e.resume('T')
    expect(svc.evaluate).toHaveBeenCalledTimes(1)
    release(view('T'))
    await first
    expect(e.running).toBe(false)
  })

  test('with the page left open: 继续评分 runs it; hidden while a run is going', async () => {
    const e = useEvaluation()
    await e.resume(null)
    lostFirst()
    await e.start('T')
    const w = mount(EvaluationCard, { props: { sessionId: 's', takeNos: [1] } })
    await settle()
    svc.evaluate.mockResolvedValue(view('T'))
    await w.find('button.continue').trigger('click')
    await settle()
    expect(svc.evaluate).toHaveBeenCalledTimes(2)
    expect(e.view?.status).toBe('valid')
    expect(w.find('button.continue').exists()).toBe(false)
  })

  test('advice that never reached the server can be continued too', async () => {
    const e = useEvaluation()
    await e.resume(null)
    svc.evaluate.mockResolvedValue(view('T', { coachingStatus: 'pending', advice: null }))
    svc.coach.mockRejectedValueOnce({ status: 0 })
    svc.evaluation.mockResolvedValueOnce(view('T', { coachingStatus: 'pending', advice: null }))
    await e.start('T')
    const w = mount(EvaluationCard, { props: { sessionId: 's', takeNos: [1] } })
    await settle()
    svc.coach.mockResolvedValue(view('T'))
    await w.find('button.continue').trigger('click')
    await settle()
    expect(svc.coach).toHaveBeenCalledTimes(2)
  })

  test('coming back online tries again', async () => {
    svc.open.mockResolvedValue({ session: session({ status: 'submitted', evaluationId: 'T', selectedTakeNo: 1 }), pendingEarlier: null, lastEvaluation: null })
    svc.today.mockResolvedValue({ session: session({ status: 'submitted', evaluationId: 'T', selectedTakeNo: 1 }), pendingEarlier: null, lastEvaluation: null })
    const s = useInterview()
    await s.load()
    await settle()
    svc.evaluation.mockResolvedValue(view('T', { status: 'pending', scores: null }))
    svc.evaluate.mockResolvedValue(view('T'))
    await s.onOnline()
    await settle()
    expect(svc.evaluate).toHaveBeenCalledWith('T', true)
  })
})

describe('the recording lock (review I4, M1)', () => {
  test('saving a take does not wait for the upload', async () => {
    svc.open.mockResolvedValue({ session: session(), pendingEarlier: null, lastEvaluation: null })
    sync.syncAll.mockImplementation(() => new Promise(() => {}))
    const s = useInterview()
    await s.load()
    await s.saveRecording({ blob: new Blob(['a'], { type: 'audio/webm' }), mime: 'audio/webm', durationS: 10 }, 1)
    expect(s.local).toHaveLength(1)
    await s.deleteLocal(s.local[0].clientTakeId)
  })
})

describe('late responses (final review)', () => {
  test('a re-read that started before a newer one cannot put the page back (M1)', async () => {
    svc.open.mockResolvedValue({ session: session({ status: 'recording' }), pendingEarlier: null, lastEvaluation: null })
    const s = useInterview()
    await s.load()
    let releaseOld!: (v: unknown) => void
    svc.today.mockReturnValueOnce(new Promise((r) => { releaseOld = r }))
    const older = s.reread()
    svc.today.mockResolvedValueOnce({ session: session({ status: 'submitted', selectedTakeNo: 1, evaluationId: 'T' }), pendingEarlier: null, lastEvaluation: null })
    await s.reread()
    releaseOld({ session: session({ status: 'recording' }), pendingEarlier: null, lastEvaluation: null })
    await older
    expect(s.submitted).toBe(true)
  })

  test('a slow status read cannot overwrite a newer result (M2)', async () => {
    const e = useEvaluation()
    await e.resume(null)
    let releaseRead!: (v: unknown) => void
    svc.evaluation.mockReturnValueOnce(new Promise((r) => { releaseRead = r }))
    const reading = e.load('T')
    svc.evaluate.mockResolvedValue(view('T'))
    await e.run('T')
    expect(e.view?.status).toBe('valid')
    releaseRead(view('T', { status: 'processing', scores: null }))
    await reading
    expect(e.view?.status).toBe('valid')
  })

  test('an answer already run in this launch is not claimed again by the launch list (M3)', async () => {
    let releaseList!: (v: unknown) => void
    svc.openTasks.mockReturnValueOnce(new Promise((r) => { releaseList = r }))
    const e = useEvaluation()
    const resuming = e.resume(null)
    await settle()
    svc.evaluate.mockResolvedValue(view('r1', { status: 'error', errorCode: 'transient', scores: null }))
    await e.start('r1')
    releaseList([{ evaluationId: 'r1', sessionId: 's', status: 'pending', coachingStatus: 'pending', lastErrorKind: null, coachErrorKind: null, attempts: 0, coachAttempts: 0 }])
    await resuming
    expect(svc.evaluate).toHaveBeenCalledTimes(1)
  })

  test('a failed local list read after saving still starts the upload (M6)', async () => {
    svc.open.mockResolvedValue({ session: session(), pendingEarlier: null, lastEvaluation: null })
    const s = useInterview()
    await s.load()
    sync.syncAll.mockClear()
    const refresh = vi.spyOn(s, 'refreshLocal').mockRejectedValueOnce(new Error('idb'))
    await s.saveRecording({ blob: new Blob(['a'], { type: 'audio/webm' }), mime: 'audio/webm', durationS: 10 }, 1)
    refresh.mockRestore()
    await settle()
    expect(sync.syncAll).toHaveBeenCalled()
    await s.refreshLocal()
    for (const t of s.local) await s.deleteLocal(t.clientTakeId)
  })
})

describe('smaller review fixes', () => {
  test('a mode change refused because it was submitted elsewhere says so (M3)', async () => {
    svc.open.mockResolvedValue({ session: session({ status: 'recording' }), pendingEarlier: null, lastEvaluation: null })
    svc.setMode.mockRejectedValue({ status: 409 })
    svc.today.mockResolvedValue({ session: session({ status: 'submitted', evaluationId: 'T', selectedTakeNo: 1 }), pendingEarlier: null, lastEvaluation: null })
    const s = useInterview()
    await s.load()
    await s.setMode('assisted')
    expect(s.message).toContain('已经提交')
  })

  test('an earlier day\'s answer just submitted appears in the pending list once it has run (M4)', async () => {
    svc.open.mockResolvedValue({ session: session(), pendingEarlier: session({ id: 's0', day: '2026-11-01', takes: [{ takeNo: 1 }] }), lastEvaluation: null })
    svc.submit.mockResolvedValue({ evaluationId: 'E', creditedDay: '2026-11-02', replay: false })
    svc.today.mockResolvedValue({ session: session(), pendingEarlier: null, lastEvaluation: null })
    svc.evaluate.mockResolvedValue(view('E', { status: 'error', scores: null }))
    const s = useInterview()
    await s.load()
    await settle()
    svc.pendingAnswers.mockResolvedValue([row('E')])
    await s.submit(1, 's0')
    await vi.waitFor(() => expect(useEvaluation().pending).toHaveLength(1))
  })

  test('a failed retry on an answer no longer open leaves no message on the one now open (M5)', async () => {
    let reject!: (e: unknown) => void
    const e = useEvaluation()
    await e.load('a')
    svc.retry.mockReturnValueOnce(new Promise((_, r) => { reject = r }))
    const retrying = e.retry('evaluate')
    await e.load('b')
    reject({ status: 500 })
    await retrying
    expect(e.message).toBeNull()
    expect(e.busy).toBe(false)
  })

  test('closing a row brings back the last answer\'s card (M6)', async () => {
    svc.open.mockResolvedValue({ session: session(), pendingEarlier: null, lastEvaluation: last({ questionId: 2 }) })
    svc.pendingAnswers.mockResolvedValue([row('r1')])
    const v = mount(InterviewView)
    await settle()
    await v.find('[data-pending-row] button.open').trigger('click')
    await settle()
    expect(useEvaluation().currentId).toBe('r1')
    await v.find('[data-pending-row] button.open').trigger('click')
    await settle()
    expect(useEvaluation().currentId).toBe('e0')
    expect(v.find('[data-earlier-evaluation]').exists()).toBe(true)
  })
})

describe('folded records keep every way forward (2c stage 1)', () => {
  const failed = (id: string) => view(id, { status: 'error', errorCode: 'quota', userMessage: '额度用完', scores: null, coachingStatus: 'pending', advice: null })
  const toggle = (v: any) => v.find('[data-earlier-evaluation] button.fold-toggle')

  test('a failed answer that is not in the list: the title says so, retry works inside, and the title then follows', async () => {
    svc.open.mockResolvedValue({ session: session(), pendingEarlier: null, lastEvaluation: last({ questionId: 2, status: 'error', coachingStatus: 'pending' }) })
    svc.evaluation.mockImplementation(async (id: string) => failed(id))
    const v = mount(InterviewView)
    await settle()
    expect(toggle(v).text()).toContain('评分失败')
    expect(toggle(v).text()).toContain('需要处理')
    expect(v.find('[data-evaluation]').exists()).toBe(false)
    await toggle(v).trigger('click')
    await settle()
    svc.retry.mockResolvedValue(view('e0', { status: 'pending', scores: null, coachingStatus: 'pending', advice: null }))
    svc.evaluate.mockResolvedValue(view('e0'))
    await v.find('[data-earlier-evaluation] button.retry').trigger('click')
    await settle()
    expect(svc.retry).toHaveBeenCalledWith('e0', 'evaluate')
    expect(toggle(v).text()).toContain('已完成')
    expect(toggle(v).text()).not.toContain('需要处理')
  })

  test('a step that never reached the server says it waits, and 继续评分 is inside', async () => {
    svc.open.mockResolvedValue({ session: session(), pendingEarlier: null, lastEvaluation: last({ questionId: 2, status: 'pending', coachingStatus: 'pending' }) })
    svc.evaluation.mockImplementation(async (id: string) => view(id, { status: 'pending', scores: null, coachingStatus: 'pending', advice: null }))
    const v = mount(InterviewView)
    await settle()
    expect(toggle(v).text()).toContain('待继续评分')
    expect(toggle(v).text()).toContain('需要处理')
    await toggle(v).trigger('click')
    await settle()
    expect(v.find('[data-earlier-evaluation] button.continue').exists()).toBe(true)
  })

  test('a failed pending row opens to its retry and its reselect', async () => {
    svc.open.mockResolvedValue({ session: session(), pendingEarlier: null, lastEvaluation: last({ id: 'r1', questionId: 9, status: 'error' }) })
    svc.pendingAnswers.mockResolvedValue([row('r1', { takeNos: [1, 2], errorCode: 'invalid_input' })])
    svc.evaluation.mockImplementation(async (id: string) => view(id, { status: 'error', errorCode: 'invalid_input', userMessage: '无法识别', scores: null, takeNo: 1 }))
    const v = mount(InterviewView)
    await settle()
    expect(useEvaluation().currentId).toBe('r1')
    expect(v.find('[data-evaluation]').exists()).toBe(false)
    await v.find('[data-pending-row] button.open').trigger('click')
    await settle()
    expect(v.find('[data-pending-row] button.reselect').text()).toContain('改选第 2 段')
    expect(v.find('[data-pending-row] button.end').exists()).toBe(true)
  })

  test('folding leaves the resume alone: a pending answer is still run while nothing is open', async () => {
    svc.open.mockResolvedValue({ session: session(), pendingEarlier: null, lastEvaluation: last({ questionId: 2, status: 'pending', coachingStatus: 'pending' }) })
    svc.openTasks.mockResolvedValue([{ evaluationId: 'e0', sessionId: 's-e0', status: 'pending', coachingStatus: 'pending', lastErrorKind: null, coachErrorKind: null, attempts: 0, coachAttempts: 0 }])
    svc.evaluate.mockResolvedValue(view('e0'))
    const v = mount(InterviewView)
    await settle()
    expect(svc.evaluate).toHaveBeenCalledWith('e0', true)
    expect(v.find('[data-evaluation]').exists()).toBe(false)
    expect(toggle(v).text()).toContain('已完成')
  })

  test('a real background re-read keeps the record open and its answer selected', async () => {
    const t = { session: session(), pendingEarlier: null, lastEvaluation: last({ questionId: 2 }) }
    svc.open.mockResolvedValue(t)
    svc.today.mockResolvedValue(JSON.parse(JSON.stringify(t)))
    const v = mount(InterviewView)
    await settle()
    await toggle(v).trigger('click')
    await settle()
    await useInterview().reread()
    await settle()
    expect(toggle(v).attributes('aria-expanded')).toBe('true')
    expect(v.find('[data-earlier-evaluation] [data-evaluation]').exists()).toBe(true)
  })

  test('an open row that finishes and leaves the list on a re-read stays open as the last answer', async () => {
    const t = { session: session(), pendingEarlier: null, lastEvaluation: last({ questionId: 2, status: 'error' }) }
    svc.open.mockResolvedValue(t)
    svc.pendingAnswers.mockResolvedValue([row('e0', { questionId: 2 })])
    const v = mount(InterviewView)
    await settle()
    await v.find('[data-pending-row] button.open').trigger('click')
    await settle()
    svc.pendingAnswers.mockResolvedValue([])
    await useEvaluation().loadPending()
    await settle()
    expect(v.find('[data-pending-row]').exists()).toBe(false)
    expect(toggle(v).attributes('aria-expanded')).toBe('true')
    expect(v.find('[data-earlier-evaluation] [data-evaluation]').exists()).toBe(true)
  })

  test('opening a pending row closes the record; only one answer is open at a time', async () => {
    svc.open.mockResolvedValue({ session: session(), pendingEarlier: null, lastEvaluation: last({ questionId: 2 }) })
    svc.pendingAnswers.mockResolvedValue([row('r1')])
    const v = mount(InterviewView)
    await settle()
    await toggle(v).trigger('click')
    await settle()
    await v.find('[data-pending-row] button.open').trigger('click')
    await settle()
    expect(toggle(v).attributes('aria-expanded')).toBe('false')
    expect(v.findAll('[data-evaluation]')).toHaveLength(1)
    expect(v.find('[data-pending-row] [data-evaluation]').exists()).toBe(true)
  })
})

describe('answerState', () => {
  const state = async (p: Record<string, string>, running = false) => (await import('@/stores/evaluation')).answerState(p as any, running)
  test.each([
    [{ status: 'pending', coachingStatus: 'pending' }, false, '待继续评分', true],
    [{ status: 'pending', coachingStatus: 'pending' }, true, '评分中', false],
    [{ status: 'processing', coachingStatus: 'pending' }, false, '评分中', false],
    [{ status: 'error', coachingStatus: 'pending' }, false, '评分失败', true],
    [{ status: 'invalid', coachingStatus: 'pending' }, false, '评分失败', true],
    [{ status: 'valid', coachingStatus: 'pending' }, false, '待继续生成建议', true],
    [{ status: 'valid', coachingStatus: 'pending' }, true, '正在生成建议', false],
    [{ status: 'valid', coachingStatus: 'error' }, false, '建议生成失败', true],
    [{ status: 'valid', coachingStatus: 'invalid' }, false, '建议生成失败', true],
    [{ status: 'valid', coachingStatus: 'valid' }, false, '已完成', false],
    [{ status: 'valid', coachingStatus: 'abandoned' }, false, '已结束', false],
    [{ status: 'abandoned', coachingStatus: 'pending' }, false, '已结束', false],
    [{ status: 'insufficient', coachingStatus: 'pending' }, false, '回答太短，未评分', false],
  ])('%j running=%s', async (p, running, label, attention) => {
    expect(await state(p, running)).toEqual({ label, attention })
  })
})
