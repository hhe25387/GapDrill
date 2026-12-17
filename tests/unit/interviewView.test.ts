import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const { reactive, ref } = await import('vue')
const store = reactive({
  phase: 'ready', session: null as any, pendingEarlier: null as any, rows: [] as any[], remaining: 3, canSwap: true,
  otherDevice: false, submitted: false, offline: false, busy: false, message: null as string | null, local: [] as any[],
  earlierRows: [] as any[], staleCache: false, onOnline: vi.fn(), retryPending: vi.fn(), today: null as any,
  load: vi.fn(), swap: vi.fn(), setMode: vi.fn(), saveRecording: vi.fn(), takeover: vi.fn(), submit: vi.fn(),
  retryLocal: vi.fn(), deleteLocal: vi.fn(), exportLocal: vi.fn(), sourceFor: vi.fn(async (r: any) => `src-${r.key}`), sync: vi.fn(),
})
vi.mock('@/stores/interview', () => ({ useInterview: () => store }))
const ev = reactive({ view: null as any, currentId: null as string | null, pending: [] as any[], inFlight: [] as string[], resuming: false, phase: 'idle', busy: false, message: null, budgetUsed: false, adviceBudgetUsed: false, retry: vi.fn(), reselect: vi.fn(), abandon: vi.fn(), load: vi.fn(), close: vi.fn() })
vi.mock('@/stores/evaluation', () => ({ useEvaluation: () => ev, MAX_ATTEMPTS: 6,
  answerState: (p: any) => ({ label: `label-${p.status}`, attention: p.status === 'error' }) }))
const recorder = { state: ref('idle'), elapsedS: ref(0), result: ref<any>(null), start: vi.fn(), stop: vi.fn(), cancel: vi.fn() }
vi.mock('@/composables/useRecorder', () => ({ useRecorder: () => recorder }))
const { default: InterviewView } = await import('@/views/InterviewView.vue')
enableAutoUnmount(afterEach)

const prepCard = { focus: 'What it tests', structure: ['Answer first'], keywords: [{ term: 'trade-off', meaning: 'm' }], patterns: ['The key change was …'], materials: [] }
const session = (over: Record<string, unknown> = {}) => ({
  id: 's1', mode: 'assisted', status: 'draft', swapUsed: false, deviceId: null, timeLimitS: 180, prepCard, takes: [],
  selectedTakeNo: null, question: { id: 1, category: 'project', text: 'Tell me about X?', audience: 'tech' }, ...over,
})
const cloud = (n: number) => ({ kind: 'cloud', key: `c${n}`, takeNo: n, durationS: 10 + n, take: { storagePath: `p${n}` } })

beforeEach(() => {
  setActivePinia(createPinia())
  recorder.state.value = 'idle'; recorder.result.value = null; store.saveRecording.mockClear()
  Object.assign(store, { phase: 'ready', session: session(), pendingEarlier: null, rows: [], earlierRows: [], staleCache: false, remaining: 3, canSwap: true, otherDevice: false, submitted: false, offline: false, message: null, local: [] })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
})

test('assisted mode shows the prep card before recording', async () => {
  const v = mount(InterviewView)
  await flushPromises()
  expect(v.text()).toContain('Tell me about X?')
  expect(v.find('[data-prep]').text()).toContain('What it tests')
})

test('mock mode hides the prep card until submitted', async () => {
  store.session = session({ mode: 'mock' })
  const v = mount(InterviewView)
  await flushPromises()
  expect(v.find('[data-prep]').exists()).toBe(false)
  store.session = session({ mode: 'mock', status: 'submitted', selectedTakeNo: 1, takes: [{}] })
  store.submitted = true
  await flushPromises()
  expect(v.find('[data-prep]').exists()).toBe(true)
  expect(v.text()).toContain('已提交')
})

test('takes are listed with play buttons; playing take 2 replaces take 1', async () => {
  store.rows = [cloud(1), cloud(2)]
  const v = mount(InterviewView)
  await flushPromises()
  const rows = v.findAll('[data-take]')
  expect(rows.map((r) => r.text())).toEqual([expect.stringContaining('第 1 段'), expect.stringContaining('第 2 段')])
  await rows[0].find('button.play').trigger('click')
  await flushPromises()
  expect(v.find('audio').attributes('src')).toBe('src-c1')
  await rows[1].find('button.play').trigger('click')
  await flushPromises()
  expect(v.find('audio').attributes('src')).toBe('src-c2')
  expect(v.findAll('audio')).toHaveLength(1)
})

test('choose a take and submit it', async () => {
  store.rows = [cloud(1), cloud(2)]
  const v = mount(InterviewView)
  await flushPromises()
  await v.find('[data-take="c2"] input[type=radio]').setValue(true)
  await v.find('button.submit').trigger('click')
  expect(store.submit).toHaveBeenCalledWith(2)
})

test('local takes say they are only on this device; problems offer retry, delete, export', async () => {
  const local = { blob: new Blob(['a']), clientTakeId: 'l1' }
  store.rows = [{ kind: 'local', key: 'l1', takeNo: null, durationS: 8, status: 'needs_attention', reason: 'invalid', local }]
  store.local = [local]
  const v = mount(InterviewView)
  await flushPromises()
  expect(v.text()).toContain('只在这台设备上')
  expect(v.text()).toContain('关掉 app 之后不会自动上传')
  for (const b of ['retry', 'delete', 'export']) expect(v.find(`[data-take="l1"] button.${b}`).exists()).toBe(true)
  await v.find('[data-take="l1"] button.retry').trigger('click')
  expect(store.retryLocal).toHaveBeenCalledWith('l1')
})

test('another device banner offers takeover', async () => {
  store.otherDevice = true
  const v = mount(InterviewView)
  await flushPromises()
  expect(v.text()).toContain('这次练习在另一台设备上进行')
  await v.find('button.takeover').trigger('click')
  expect(store.takeover).toHaveBeenCalled()
})

test('an earlier unsubmitted practice can be played and still be submitted', async () => {
  store.pendingEarlier = session({ id: 's0', takes: [{ takeNo: 1, clientTakeId: 'e1', durationS: 9, storagePath: 'p' }] })
  store.earlierRows = [{ kind: 'cloud', key: 'e1', takeNo: 1, durationS: 9, take: { storagePath: 'p' } }]
  const v = mount(InterviewView)
  await flushPromises()
  expect(v.text()).toContain('昨天的练习还没提交')
  await v.find('[data-earlier] [data-take="e1"] button.play').trigger('click')
  await flushPromises()
  expect(store.sourceFor).toHaveBeenCalled()
  await v.find('button.submit-earlier').trigger('click')
  expect(store.submit).toHaveBeenCalledWith(1, 's0')
})

test('swap button only when allowed; record button disabled with no takes left', async () => {
  store.canSwap = false
  store.remaining = 0
  const v = mount(InterviewView)
  await flushPromises()
  expect(v.find('button.swap').exists()).toBe(false)
  expect(v.find('button.record').attributes('disabled')).toBeDefined()
})

test('timeout and offline states', async () => {
  store.phase = 'timeout'
  const v = mount(InterviewView)
  await flushPromises()
  expect(v.text()).toContain('出题超时了')
  store.phase = 'offlineNoCache'
  await flushPromises()
  expect(v.text()).toContain('需要联网获取今天的题目')
})

test('a finished recording is saved exactly once', async () => {
  const v = mount(InterviewView)
  await flushPromises()
  recorder.state.value = 'recording'
  await flushPromises()
  recorder.result.value = { blob: new Blob(['a']), mime: 'audio/webm', durationS: 8 }
  recorder.stop.mockImplementation(async () => { recorder.state.value = 'stopped'; return recorder.result.value })
  await v.find('button.record').trigger('click')
  await flushPromises()
  expect(store.saveRecording).toHaveBeenCalledTimes(1)
})

describe('checkpoint B fixes', () => {
  test('leaving the page while recording stops and saves the take once', async () => {
    const v = mount(InterviewView)
    await flushPromises()
    recorder.state.value = 'recording'
    recorder.stop.mockImplementation(async () => { recorder.state.value = 'stopped'; recorder.result.value = { blob: new Blob(['a']), mime: 'audio/webm', durationS: 8 }; return recorder.result.value })
    v.unmount()
    await flushPromises()
    expect(recorder.stop).toHaveBeenCalled()
    expect(store.saveRecording).toHaveBeenCalledTimes(1)
  })

  test('the choice follows the newest take until the user picks one', async () => {
    store.rows = [cloud(1)]
    const v = mount(InterviewView)
    await flushPromises()
    store.rows = [cloud(1), cloud(2)]
    await flushPromises()
    await v.find('button.submit').trigger('click')
    expect(store.submit).toHaveBeenLastCalledWith(2)
    await v.find('[data-take="c1"] input[type=radio]').setValue(true)
    store.rows = [cloud(1), cloud(2), cloud(3)]
    await flushPromises()
    await v.find('button.submit').trigger('click')
    expect(store.submit).toHaveBeenLastCalledWith(1)
  })

  test('a stale offline question is labelled; no-cache offline offers retry', async () => {
    store.staleCache = true
    store.offline = true
    const v = mount(InterviewView)
    await flushPromises()
    expect(v.text()).toContain('离线显示的是之前的题目')
    store.phase = 'offlineNoCache'
    await flushPromises()
    await v.find('button.retry-load').trigger('click')
    expect(store.load).toHaveBeenCalled()
  })

  test('a take waiting to upload can still be exported or deleted', async () => {
    store.rows = [{ kind: 'local', key: 'l2', takeNo: null, durationS: 8, status: 'pending_upload', local: {} }]
    const v = mount(InterviewView)
    await flushPromises()
    expect(v.find('[data-take="l2"] button.export').exists()).toBe(true)
    expect(v.find('[data-take="l2"] button.delete').exists()).toBe(true)
    expect(v.find('[data-take="l2"] button.retry').exists()).toBe(false)
  })
})

describe('repeat day', () => {
  const advice = [{ quote: 'and that was it', start: 0, end: 15, problem: '结尾没有结果。', fix: '下次说出结果。' }]
  const repeat = (over: Record<string, unknown> = {}) => session({ isRepeat: true, practiceIndex: 2, mode: 'mock', assistedRepeatsInARow: 0,
    lastAdvice: { day: '2026-10-25', advice, scores: { relevance: 2, structure: 2, specificity: 2, language: 2 } }, ...over })

  test('mock (the default): only a note before submit; the advice after submit, without scores', async () => {
    store.session = repeat()
    const v = mount(InterviewView)
    await flushPromises()
    expect(v.text()).toContain('复练 · 第 2 次')
    expect(v.find('.modes button.on').text()).toContain('模拟')
    expect(v.find('[data-last-advice]').exists()).toBe(false)
    expect(v.text()).toContain('提交后显示上次的建议')
    store.session = repeat({ status: 'submitted', selectedTakeNo: 1 })
    store.submitted = true
    await flushPromises()
    const last = v.find('[data-last-advice]')
    expect(last.text()).toContain('上次练这道题的建议（2026-10-25）')
    expect(last.text()).not.toContain('下次说出结果。')
    await last.find('button.fold-toggle').trigger('click')
    expect(last.text()).toContain('下次说出结果。')
    expect(last.text()).not.toMatch(/[1-5] ?分|relevance|切题/)
    store.submitted = false
  })

  test('assisted: last advice before recording, with the warning; the hint after two assisted repeats', async () => {
    store.session = repeat({ mode: 'assisted' })
    const v = mount(InterviewView)
    await flushPromises()
    expect(v.find('[data-last-advice]').exists()).toBe(true)
    expect(v.text()).toContain('辅助模式完成不会推进这道题的复练阶段')
    expect(v.text()).not.toContain('建议这次不看提示试试')
    store.session = repeat({ mode: 'mock', assistedRepeatsInARow: 2 })
    await flushPromises()
    expect(v.text()).toContain('建议这次不看提示试试')
  })

  test('after submit the evaluation card replaces the old "coming soon" note', async () => {
    store.session = session({ status: 'submitted', selectedTakeNo: 1, evaluationId: 'e1' })
    store.submitted = true
    store.rows = [cloud(1)]
    ev.currentId = 'e1'
    const v = mount(InterviewView)
    await flushPromises()
    expect(v.text()).not.toContain('评分在下一版上线')
    expect(v.find('[data-evaluation]').exists()).toBe(true)
  })
})

describe('page order and folding (2c stage 1)', () => {
  const advice = [{ quote: 'and that was it', start: 0, end: 15, problem: '结尾没有结果。', fix: '下次说出结果。' }]
  const repeat = (over: Record<string, unknown> = {}) => session({ isRepeat: true, practiceIndex: 2, mode: 'assisted', assistedRepeatsInARow: 0,
    lastAdvice: { day: '2026-10-25', advice, scores: {} }, ...over })
  const lastEval = (over: Record<string, unknown> = {}) => ({ id: 'e0', sessionId: 's0', day: '2026-10-31', status: 'valid', coachingStatus: 'valid',
    questionText: 'Earlier Q?', questionId: 2, takeNos: [1, 2], ...over })
  const pendingRow = { evaluationId: 'e9', sessionId: 's9', day: '2026-10-20', status: 'error', coachingStatus: 'pending', questionText: 'Q e9', questionId: 9, takeNos: [1] }
  const adviceToggle = (v: any) => v.find('[data-last-advice] button.fold-toggle')
  const recordToggle = (v: any) => v.find('[data-earlier-evaluation] button.fold-toggle')
  afterEach(() => {
    store.today = null; store.submitted = false; store.rows = []
    ev.pending = []; ev.currentId = null; ev.view = null; ev.load.mockClear(); ev.close.mockClear()
  })

  test('the sections come in the agreed order', async () => {
    store.session = repeat()
    store.rows = [cloud(1)]
    store.today = { session: store.session, pendingEarlier: null, lastEvaluation: lastEval() }
    ev.pending = [pendingRow]
    const v = mount(InterviewView)
    await flushPromises()
    const at = (sel: string) => { const i = v.html().indexOf(sel); expect(i, sel).toBeGreaterThan(-1); return i }
    const order = ['card question', 'data-prep', 'data-last-advice', 'card recorder', 'data-pending-list', 'data-earlier-evaluation'].map(at)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  test('last time\'s advice starts folded, says what it is, and opens with a real button', async () => {
    store.session = repeat()
    const v = mount(InterviewView)
    await flushPromises()
    const head = adviceToggle(v)
    expect(head.element.tagName).toBe('BUTTON')
    expect(head.attributes('aria-expanded')).toBe('false')
    expect(head.text()).toContain('上次练这道题的建议（2026-10-25）')
    expect(head.text()).toContain('Tell me about X?')
    expect(v.text()).not.toContain('下次说出结果。')
    await head.trigger('click')
    expect(adviceToggle(v).attributes('aria-expanded')).toBe('true')
    expect(v.find(`#${adviceToggle(v).attributes('aria-controls')}`).text()).toContain('下次说出结果。')
    await adviceToggle(v).trigger('click')
    expect(v.text()).not.toContain('下次说出结果。')
  })

  test('mock before submit: nothing to open, and nothing in the page', async () => {
    store.session = repeat({ mode: 'mock' })
    const v = mount(InterviewView)
    await flushPromises()
    expect(v.find('[data-last-advice]').exists()).toBe(false)
    expect(v.html()).not.toContain('下次说出结果')
  })

  test('the same practice re-read stays open, even through the loading screen; a new practice or a swapped question folds again', async () => {
    store.session = repeat()
    store.today = { session: store.session, pendingEarlier: null, lastEvaluation: lastEval() }
    ev.currentId = 'e0'
    const v = mount(InterviewView)
    await flushPromises()
    await adviceToggle(v).trigger('click')
    await recordToggle(v).trigger('click')
    const bothOpen = () => [adviceToggle(v), recordToggle(v)].every((b: any) => b.attributes('aria-expanded') === 'true')
    expect(bothOpen()).toBe(true)

    store.session = repeat() // a background re-read: new objects, same practice
    store.today = { session: store.session, pendingEarlier: null, lastEvaluation: lastEval() }
    await flushPromises()
    expect(bothOpen()).toBe(true)

    store.phase = 'loading'
    await flushPromises()
    store.phase = 'ready'
    await flushPromises()
    expect(bothOpen()).toBe(true)

    store.session = repeat({ question: { id: 3, category: 'project', text: 'Swapped?', audience: null } })
    await flushPromises()
    expect(adviceToggle(v).attributes('aria-expanded')).toBe('false')

    await adviceToggle(v).trigger('click')
    store.session = repeat({ id: 's2', question: { id: 3, category: 'project', text: 'Swapped?', audience: null } })
    await flushPromises()
    expect(adviceToggle(v).attributes('aria-expanded')).toBe('false')
  })

  test('the last answer starts folded with its date, question and status; opening reads it and shows its card', async () => {
    store.today = { session: store.session, pendingEarlier: null, lastEvaluation: lastEval() }
    Object.assign(ev, { currentId: 'e0', view: { id: 'e0', status: 'valid', scores: null } })
    const v = mount(InterviewView)
    await flushPromises()
    const head = recordToggle(v)
    expect(head.text()).toContain('上一场练习记录（2026-10-31）')
    expect(head.text()).toContain('Earlier Q?')
    expect(head.text()).toContain('label-valid')
    expect(head.text()).not.toContain('需要处理')
    expect(v.find('[data-earlier-evaluation] [data-evaluation]').exists()).toBe(false)
    await head.trigger('click')
    expect(ev.load).toHaveBeenCalledWith('e0')
    expect(v.find('[data-earlier-evaluation] [data-evaluation]').exists()).toBe(true)
  })

  test('a failed last answer says it needs handling while folded', async () => {
    store.today = { session: store.session, pendingEarlier: null, lastEvaluation: lastEval({ status: 'error' }) }
    const v = mount(InterviewView)
    await flushPromises()
    expect(recordToggle(v).text()).toContain('需要处理')
    expect(v.find('[data-evaluation]').exists()).toBe(false)
  })

  test('the status follows the live result, not the list read earlier', async () => {
    store.today = { session: store.session, pendingEarlier: null, lastEvaluation: lastEval({ status: 'error' }) }
    Object.assign(ev, { currentId: 'e0', view: { id: 'e0', status: 'valid', coachingStatus: 'valid' } })
    const v = mount(InterviewView)
    await flushPromises()
    expect(recordToggle(v).text()).toContain('label-valid')
    expect(recordToggle(v).text()).not.toContain('需要处理')
  })

  test('an answer in the pending list appears once, as a folded row even when it is the selected one', async () => {
    store.today = { session: store.session, pendingEarlier: null, lastEvaluation: lastEval({ id: 'e9', status: 'error' }) }
    ev.pending = [pendingRow]
    ev.currentId = 'e9'
    const v = mount(InterviewView)
    await flushPromises()
    expect(v.find('[data-earlier-evaluation]').exists()).toBe(false)
    const open = v.find('[data-pending-row] button.open')
    expect(open.text()).toContain('需要处理')
    expect(open.attributes('aria-expanded')).toBe('false')
    expect(v.find('[data-evaluation]').exists()).toBe(false)
    await open.trigger('click')
    expect(v.find('[data-pending-row] button.open').attributes('aria-expanded')).toBe('true')
    expect(v.find('[data-pending-row] [data-evaluation]').exists()).toBe(true)
  })

  test('the last answer of today\'s repeated question stays out of the page, title included', async () => {
    store.session = repeat({ mode: 'mock', question: { id: 2, category: 'project', text: 'Earlier Q?', audience: null } })
    store.today = { session: store.session, pendingEarlier: null, lastEvaluation: lastEval() }
    const v = mount(InterviewView)
    await flushPromises()
    expect(v.find('[data-earlier-evaluation]').exists()).toBe(false)
    expect(ev.load).not.toHaveBeenCalled()
  })
})

describe('pending answers list', () => {
  const row = (id: string, day: string) => ({ evaluationId: id, sessionId: `s-${id}`, day, status: 'error', coachingStatus: 'pending', questionText: `Q ${id}`, takeNos: [1, 2] })
  afterEach(() => { ev.pending = []; ev.currentId = null; ev.load.mockClear(); ev.close.mockClear() })

  test('lists every unfinished answer; tapping opens its card with its own takes', async () => {
    ev.pending = [row('e2', '2026-10-25'), row('e1', '2026-10-20')]
    const v = mount(InterviewView)
    await flushPromises()
    const rows = v.findAll('[data-pending-row]')
    expect(rows).toHaveLength(2)
    expect(v.find('[data-pending-list]').text()).toContain('待处理的回答（2）')
    expect(rows[1].text()).toContain('2026-10-20')
    expect(rows[1].text()).toContain('Q e1')
    expect(v.findAll('[data-pending-row] [data-evaluation]')).toHaveLength(0)
    await rows[1].find('button.open').trigger('click')
    expect(ev.load).toHaveBeenCalledWith('e1')
    ev.currentId = 'e1'
    await flushPromises()
    expect(v.findAll('[data-pending-row]')[1].find('[data-evaluation]').exists()).toBe(true)
    await v.findAll('[data-pending-row]')[1].find('button.open').trigger('click')
    expect(ev.close).toHaveBeenCalled()
  })

  test('after today\'s answer, opening an old row replaces today\'s card, and closing brings it back', async () => {
    store.session = session({ status: 'submitted', selectedTakeNo: 1, evaluationId: 'today' })
    store.submitted = true
    ev.pending = [row('e1', '2026-10-20')]
    ev.currentId = 'e1'
    const v = mount(InterviewView)
    await flushPromises()
    await v.find('[data-pending-row] button.open').trigger('click')
    expect(v.findAll('[data-evaluation]')).toHaveLength(1)
    expect(v.find('[data-pending-row] [data-evaluation]').exists()).toBe(true)
    await v.find('[data-pending-row] button.open').trigger('click')
    expect(ev.load).toHaveBeenCalledWith('today')
    store.submitted = false
  })
})

describe('while a recording is in progress (audit F1, F2)', () => {
  test.each(['requesting', 'recording'])('%s: swap, submit and mode are disabled', async (state) => {
    store.rows = [cloud(1)]
    const v = mount(InterviewView)
    await flushPromises()
    recorder.state.value = state
    await flushPromises()
    expect(v.find('button.swap').attributes('disabled')).toBeDefined()
    expect(v.find('button.submit').attributes('disabled')).toBeDefined()
    for (const b of v.findAll('.modes button')) expect(b.attributes('disabled')).toBeDefined()
    recorder.state.value = 'idle'
    await flushPromises()
    expect(v.find('button.submit').attributes('disabled')).toBeUndefined()
    store.rows = []
  })

  test('waiting for the microphone: the record button says so and cannot be tapped', async () => {
    const v = mount(InterviewView)
    await flushPromises()
    recorder.state.value = 'requesting'
    await flushPromises()
    expect(v.find('button.record').text()).toContain('等待麦克风')
    expect(v.find('button.record').attributes('disabled')).toBeDefined()
  })

  test('leaving while waiting cancels the request', async () => {
    const v = mount(InterviewView)
    await flushPromises()
    recorder.state.value = 'requesting'
    recorder.cancel.mockClear()
    v.unmount()
    expect(recorder.cancel).toHaveBeenCalled()
  })

  test('until the finished take is saved, submit stays disabled; the take is saved for the question it answered', async () => {
    let done!: () => void
    store.saveRecording.mockReturnValueOnce(new Promise<void>((r) => { done = r }))
    store.rows = [cloud(1)]
    const v = mount(InterviewView)
    await flushPromises()
    recorder.start.mockImplementationOnce(async () => { recorder.state.value = 'recording' })
    await v.find('button.record').trigger('click')
    await flushPromises()
    recorder.result.value = { blob: new Blob(['a']), mime: 'audio/webm', durationS: 8 }
    recorder.state.value = 'stopped'
    await flushPromises()
    expect(store.saveRecording).toHaveBeenCalledWith(recorder.result.value, 1)
    expect(v.find('button.submit').attributes('disabled')).toBeDefined()
    done()
    await flushPromises()
    expect(v.find('button.submit').attributes('disabled')).toBeUndefined()
    store.rows = []
  })
})

test('the assisted confirmation closes when recording starts (review M1)', async () => {
  store.session = session({ isRepeat: true, practiceIndex: 2, mode: 'mock', assistedRepeatsInARow: 0, lastAdvice: null })
  const v = mount(InterviewView)
  await flushPromises()
  await v.findAll('.modes button')[0].trigger('click')
  expect(v.find('button.confirm-assisted').exists()).toBe(true)
  recorder.state.value = 'requesting'
  await flushPromises()
  expect(v.find('button.confirm-assisted').exists()).toBe(false)
  recorder.state.value = 'idle'
})

describe('switching a repeat to assisted (audit F3)', () => {
  const repeat = (over: Record<string, unknown> = {}) => session({ isRepeat: true, practiceIndex: 2, mode: 'mock', assistedRepeatsInARow: 0, lastAdvice: null, ...over })
  const assistedBtn = (v: any) => v.findAll('.modes button')[0]
  const mockBtn = (v: any) => v.findAll('.modes button')[1]

  test('asks first, because it cannot be undone; then switches', async () => {
    store.session = repeat()
    store.setMode.mockClear()
    const v = mount(InterviewView)
    await flushPromises()
    await assistedBtn(v).trigger('click')
    expect(store.setMode).not.toHaveBeenCalled()
    expect(v.text()).toContain('这次不能再切回模拟')
    await v.find('button.confirm-assisted').trigger('click')
    expect(store.setMode).toHaveBeenCalledWith('assisted')
  })

  test('in assisted, the mock button is disabled and says why', async () => {
    store.session = repeat({ mode: 'assisted' })
    const v = mount(InterviewView)
    await flushPromises()
    expect(mockBtn(v).attributes('disabled')).toBeDefined()
    expect(v.text()).toContain('看过提示')
  })

  test('a new question switches at once, both ways', async () => {
    store.session = session({ isRepeat: false, mode: 'assisted' })
    store.setMode.mockClear()
    const v = mount(InterviewView)
    await flushPromises()
    expect(mockBtn(v).attributes('disabled')).toBeUndefined()
    await mockBtn(v).trigger('click')
    expect(store.setMode).toHaveBeenCalledWith('mock')
  })
})

describe('submit while a newer take is uploading (final review I1)', () => {
  const uploading = (status = 'uploading', reason?: string) => ({ kind: 'local', key: 'l1', takeNo: null, durationS: 9, status, reason, local: { clientTakeId: 'l1' } })
  afterEach(() => { store.rows = []; store.submit.mockClear() })

  test('blocks the default submit and says which take is uploading; an explicit tap still sends the older one', async () => {
    store.rows = [cloud(1), uploading()]
    const v = mount(InterviewView)
    await flushPromises()
    expect(v.find('button.submit').attributes('disabled')).toBeDefined()
    expect(v.find('[data-upload-wait]').text()).toContain('新录的一段还在上传')
    await v.find('button.submit-anyway').trigger('click')
    expect(store.submit).toHaveBeenCalledWith(1)
  })

  test('a take that failed to upload does not block', async () => {
    store.rows = [cloud(1), uploading('needs_attention', 'invalid')]
    const v = mount(InterviewView)
    await flushPromises()
    expect(v.find('button.submit').attributes('disabled')).toBeUndefined()
    expect(v.find('[data-upload-wait]').exists()).toBe(false)
  })

  test('nothing to submit yet: no "submit the older one" offer', async () => {
    store.rows = [uploading()]
    const v = mount(InterviewView)
    await flushPromises()
    expect(v.find('button.submit-anyway').exists()).toBe(false)
  })
})

describe('uploads are retried while the page is open', () => {
  beforeEach(() => { vi.useFakeTimers(); store.retryPending.mockClear() })
  afterEach(() => { vi.useRealTimers() })

  test('every 15 seconds, until the page is left', async () => {
    const v = mount(InterviewView)
    vi.advanceTimersByTime(15_000)
    expect(store.retryPending).toHaveBeenCalledTimes(1)
    v.unmount()
    vi.advanceTimersByTime(60_000)
    expect(store.retryPending).toHaveBeenCalledTimes(1)
  })

  test('not while recording', async () => {
    mount(InterviewView)
    recorder.state.value = 'recording'
    vi.advanceTimersByTime(15_000)
    expect(store.retryPending).not.toHaveBeenCalled()
  })

  test('at once when the app comes back to the front, and not while it is hidden', async () => {
    mount(InterviewView)
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    vi.advanceTimersByTime(15_000)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(store.retryPending).not.toHaveBeenCalled()
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(store.retryPending).toHaveBeenCalledTimes(1)
    hidden.mockRestore()
  })
})
