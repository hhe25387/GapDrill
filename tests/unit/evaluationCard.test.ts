import { mount, flushPromises } from '@vue/test-utils'

const { reactive } = await import('vue')
const transcript = 'I built a course planner. First I set up the data model. In the end that was it.'
const view = (over: Record<string, unknown> = {}) => ({
  id: 'e1', sessionId: 's1', status: 'valid', errorCode: null, userMessage: null, attempts: 1, manualRetries: 0,
  scores: { relevance: 4, structure: 2, specificity: 3, language: 4 }, overall: 3.3,
  quotes: {
    relevance: { text: 'I built a course planner', start: 0, end: 24 },
    structure: { text: 'First I set up', start: 26, end: 40 },
    specificity: { text: 'the data model', start: 41, end: 55 },
    language: { text: 'In the end that was it', start: 57, end: 79 },
  },
  weaknesses: [{ tag: 'no_closing', nameZh: '结尾没有收束', evidence: 'that was it' }],
  takeNo: 1, transcript, coachingStatus: 'valid', coachErrorCode: null, coachAttempts: 1,
  advice: [
    { quote: 'In the end that was it', start: 57, end: 79, problem: '结尾没有结果。', fix: '说出结果。' },
    { quote: 'First I set up', start: 26, end: 40, problem: '没先给结论。', fix: '先说结论。' },
  ],
  createdAt: 'x', ...over,
})
const ev = reactive({ view: view() as any, phase: 'done', busy: false, message: null as string | null, budgetUsed: false, adviceBudgetUsed: false,
  retry: vi.fn(), reselect: vi.fn(), abandon: vi.fn() })
vi.mock('@/stores/evaluation', () => ({ useEvaluation: () => ev, MAX_ATTEMPTS: 6 }))
const { default: EvaluationCard } = await import('@/components/interview/EvaluationCard.vue')
const mountCard = () => mount(EvaluationCard, { props: { sessionId: 's1', takeNos: [1, 2, 3] } })

beforeEach(() => {
  Object.assign(ev, { view: view(), phase: 'done', busy: false, message: null, budgetUsed: false, adviceBudgetUsed: false })
  ev.retry.mockReset(); ev.reselect.mockReset(); ev.abandon.mockReset()
})

test('four scores with Chinese labels and their quotes; overall is marked as reference only', () => {
  const w = mountCard()
  const dims = w.findAll('[data-dim]')
  expect(dims.map((d) => d.attributes('data-dim'))).toEqual(['relevance', 'structure', 'specificity', 'language'])
  expect(dims[0].text()).toContain('切题')
  expect(dims[0].text()).toContain('4')
  expect(dims[0].text()).toContain('I built a course planner')
  expect(w.find('[data-overall]').text()).toContain('仅供参考')
  expect(w.find('[data-weaknesses]').text()).toContain('结尾没有收束')
})

test('tapping a quote highlights it in the transcript', async () => {
  const w = mountCard()
  await w.find('[data-dim="structure"] button.quote').trigger('click')
  expect(w.find('[data-transcript] mark').text()).toBe('First I set up')
  expect((w.find('[data-transcript]').element as HTMLDetailsElement).open).toBe(true)
})

test('advice renders in order: quote, problem, fix', () => {
  const items = mountCard().findAll('[data-advice] li')
  expect(items).toHaveLength(2)
  expect(items[0].text()).toMatch(/In the end that was it[\s\S]*结尾没有结果。[\s\S]*说出结果。/)
  expect(items[1].text()).toContain('先说结论。')
})

test('advice pending, and advice failure with a regenerate button that retries the advice', async () => {
  ev.view = view({ coachingStatus: 'pending', advice: null }); ev.phase = 'advising'
  expect(mountCard().text()).toContain('正在生成建议…')
  ev.view = view({ coachingStatus: 'error', advice: null }); ev.phase = 'done'
  const w = mountCard()
  expect(w.text()).toContain('建议生成失败')
  expect(w.findAll('[data-dim]')).toHaveLength(4)
  await w.find('button.regen').trigger('click')
  expect(ev.retry).toHaveBeenCalledWith('coach')
})

test('insufficient shows the reason and no scores', () => {
  ev.view = view({ status: 'insufficient', scores: null, quotes: null, userMessage: '回答太短（少于 30 个词），这次不评分', coachingStatus: 'pending', advice: null })
  const w = mountCard()
  expect(w.text()).toContain('回答太短')
  expect(w.findAll('[data-dim]')).toHaveLength(0)
  expect(w.find('button.retry').exists()).toBe(false)
})

test('error: retry; once the budget is used up the button is disabled with a message', async () => {
  ev.view = view({ status: 'error', errorCode: 'transient', userMessage: 'AI 暂时不可用，可以重试', scores: null, quotes: null, advice: null }); ev.phase = 'error'
  const w = mountCard()
  expect(w.text()).toContain('AI 暂时不可用')
  await w.find('button.retry').trigger('click')
  expect(ev.retry).toHaveBeenCalledWith('evaluate')
  ev.budgetUsed = true
  await flushPromises()
  expect(w.find('button.retry').attributes('disabled')).toBeDefined()
  expect(w.text()).toContain('已经尝试 6 次了，需要处理')
})

test('invalid_input offers the other confirmed takes, not the selected one', async () => {
  ev.view = view({ status: 'error', errorCode: 'invalid_input', userMessage: '这段录音无法识别，可以改选另一段', scores: null, quotes: null, advice: null, takeNo: 2 })
  ev.phase = 'error'
  const w = mountCard()
  const opts = w.findAll('button.reselect')
  expect(opts.map((b) => b.text())).toEqual(['改选第 1 段', '改选第 3 段'])
  await opts[1].trigger('click')
  expect(ev.reselect).toHaveBeenCalledWith('s1', 3)
})

test('scoring in progress: transcribing, then scoring', () => {
  ev.view = view({ status: 'processing', transcript: null, scores: null }); ev.phase = 'scoring'
  expect(mountCard().text()).toContain('正在转写…')
  ev.view = view({ status: 'processing', scores: null })
  expect(mountCard().text()).toContain('正在评分…')
})

test('invalid_input: no retry of the same file; reselect is disabled once the budget is used up', async () => {
  ev.view = view({ status: 'error', errorCode: 'invalid_input', userMessage: '这段录音无法识别，可以改选另一段', scores: null, quotes: null, advice: null, takeNo: 1 })
  ev.phase = 'error'
  const w = mountCard()
  expect(w.find('button.retry').exists()).toBe(false)
  expect(w.find('button.reselect').attributes('disabled')).toBeUndefined()
  ev.budgetUsed = true
  await flushPromises()
  expect(w.find('button.reselect').attributes('disabled')).toBeDefined()
  expect(w.text()).toContain('需要处理')
})

test('invalid_input with no other take says so instead of pointing at a missing button', () => {
  ev.view = view({ status: 'error', errorCode: 'invalid_input', userMessage: '这段录音无法识别，可以改选另一段', scores: null, quotes: null, advice: null, takeNo: 1 })
  ev.phase = 'error'
  const w = mount(EvaluationCard, { props: { sessionId: 's1', takeNos: [1] } })
  expect(w.find('button.reselect').exists()).toBe(false)
  expect(w.text()).toContain('没有其他录音可改选')
})

describe('ending a failed step', () => {
  test('failure: 结束这次评价 asks once, then ends the evaluation; also available with the budget used up', async () => {
    ev.view = view({ status: 'error', errorCode: 'quota', userMessage: 'm', scores: null, quotes: null, advice: null }); ev.phase = 'error'
    ev.budgetUsed = true
    const w = mountCard()
    await w.find('button.end').trigger('click')
    expect(ev.abandon).not.toHaveBeenCalled()
    expect(w.text()).toContain('如果这道题已经在复练计划里，之后可以继续复练；第一次回答不会进入复练')
    await w.find('button.end-confirm').trigger('click')
    expect(ev.abandon).toHaveBeenCalledWith('evaluate')
  })

  test('abandoned shows its message, no scores and no buttons', () => {
    ev.view = view({ status: 'abandoned', userMessage: '这次评价已结束，不计分。打卡不受影响。', scores: null, quotes: null, advice: null }); ev.phase = 'done'
    const w = mountCard()
    expect(w.text()).toContain('这次评价已结束')
    expect(w.findAll('button.retry, button.end, [data-dim]')).toHaveLength(0)
  })

  test('advice failure can be ended too; scores stay; ended advice says so', async () => {
    ev.view = view({ coachingStatus: 'error', advice: null })
    const w = mountCard()
    await w.find('button.end-advice').trigger('click')
    await w.find('button.end-confirm').trigger('click')
    expect(ev.abandon).toHaveBeenCalledWith('coach')
    ev.view = view({ coachingStatus: 'abandoned', advice: null })
    const x = mountCard()
    expect(x.text()).toContain('这次没有生成建议')
    expect(x.findAll('[data-dim]')).toHaveLength(4)
    expect(x.find('button.regen').exists()).toBe(false)
  })

  test('advice out of credit says to top up before regenerating', () => {
    ev.view = view({ coachingStatus: 'error', coachErrorCode: 'quota', advice: null })
    expect(mountCard().text()).toContain('先充值')
  })
})

describe('可学习的词与短语', () => {
  const x = { id: 'a', source: 'First I set up', start: 26, end: 40, suggestion: 'To begin', note: '开头更自然。' }
  const y = { id: 'b', source: 'the data model', start: 41, end: 55, suggestion: 'the schema', note: '更具体。' }
  const complete = (items: unknown[]) => ({ vocabulary: { status: 'complete', items } })
  const NONE = '这次没有要推荐的词或短语。'
  const FAILED = '这次没能生成可用的推荐'

  test('each item shows what was said, the suggestion, the note and the real sentence, after the advice', () => {
    ev.view = view(complete([x, y]))
    const w = mountCard()
    const block = w.find('[data-vocabulary]')
    expect(block.text()).toContain('可学习的词与短语')
    const items = block.findAll('li')
    expect(items).toHaveLength(2)
    expect(items[0].find('button.source').text()).toBe('First I set up')
    expect(items[0].find('.suggestion').text()).toContain('To begin')
    expect(items[0].find('.note').text()).toBe('开头更自然。')
    expect(items[0].find('.context').text()).toContain('First I set up the data model.')
    expect(w.html().indexOf('data-advice')).toBeLessThan(w.html().indexOf('data-vocabulary'))
  })

  test('no whole sentence is shown, and old fields are ignored', () => {
    ev.view = view({ ...complete([{ ...x, sentence: 'SHOULD NOT SHOW' }]), expressions: [{ id: 'old', quote: 'q', better: 'OLD BETTER', sentence: 'OLD SENTENCE', why: 'w' }] })
    const w = mountCard()
    expect(w.find('.sentence').exists()).toBe(false)
    for (const t of ['SHOULD NOT SHOW', 'OLD BETTER', 'OLD SENTENCE', '可以这样说']) expect(w.text()).not.toContain(t)
  })

  test('tapping the source highlights that place in the transcript', async () => {
    ev.view = view(complete([x]))
    const w = mountCard()
    await w.find('[data-vocabulary] button.source').trigger('click')
    expect(w.find('[data-transcript] mark').text()).toBe('First I set up')
  })

  test('generated none: says so, without praising the wording', () => {
    ev.view = view(complete([]))
    const w = mountCard()
    expect(w.text()).toContain(NONE)
    expect(w.text()).not.toContain(FAILED)
    expect(w.text()).not.toMatch(/很好|不用换/)
    expect(w.find('[data-vocabulary] li').exists()).toBe(false)
  })

  test('could not generate: says that, not that the wording is fine', () => {
    ev.view = view({ vocabulary: { status: 'unavailable', items: [] } })
    const w = mountCard()
    expect(w.text()).toContain(FAILED)
    expect(w.text()).not.toContain(NONE)
    expect(w.text()).not.toMatch(/很好|不用换/)
  })

  test('some dropped: the good ones, and a note that others are not shown', () => {
    ev.view = view({ vocabulary: { status: 'partial', items: [x] } })
    const w = mountCard()
    expect(w.findAll('[data-vocabulary] li')).toHaveLength(1)
    expect(w.find('[data-vocabulary-partial]').exists()).toBe(true)
    expect(w.text()).not.toContain(NONE)
  })

  test('complete: no note about dropped ones', () => {
    ev.view = view(complete([x]))
    expect(mountCard().find('[data-vocabulary-partial]').exists()).toBe(false)
  })

  test.each([[null], [undefined]])('%s (older answers): nothing at all', (vocabulary) => {
    ev.view = view({ vocabulary })
    const w = mountCard()
    expect(w.find('[data-vocabulary]').exists()).toBe(false)
    for (const t of ['可学习的词与短语', NONE, FAILED]) expect(w.text()).not.toContain(t)
  })

  test.each(['pending', 'processing', 'error', 'invalid', 'abandoned'])('advice %s: nothing, even if the field is there', (coachingStatus) => {
    ev.view = view({ coachingStatus, advice: null, ...complete([x]) })
    const w = mountCard()
    expect(w.find('[data-vocabulary]').exists()).toBe(false)
  })

  test('long unbroken text can wrap', () => {
    ev.view = view(complete([{ ...y, suggestion: 'x'.repeat(80) }]))
    const w = mountCard()
    for (const c of ['.suggestion', '.note', '.context', 'button.source']) expect(w.find(`[data-vocabulary] ${c}`).classes()).toContain('wrap')
  })
})
