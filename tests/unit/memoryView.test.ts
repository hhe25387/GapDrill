import { vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import type { MemoryItem, MemorySource } from '@shared/memory'

const svc = {
  items: vi.fn(), sources: vi.fn(), performance: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn(), retry: vi.fn(), process: vi.fn(), fact: vi.fn(), bodies: vi.fn(), recentQuestionStories: vi.fn(), mute: vi.fn(),
}
vi.mock('@/services/memory', () => ({ memoryService: svc }))
const { default: MemoryView } = await import('@/views/MemoryView.vue')

const item = (over: Partial<MemoryItem> = {}): MemoryItem => ({ id: 'i1', kind: 'experience', title: 'Unity rhythm game', summary: 'Wrote the beat code.',
  keywords: [], facts: [], status: 'active', reviewReason: null, origin: 'note', editedAt: null, createdAt: '', updatedAt: '', ...over })
const source = (over: Partial<MemorySource> = {}): MemorySource => ({ id: 's1', kind: 'note', body: 'A note', evaluationId: null, status: 'done',
  attempts: 1, errorCode: null, itemsAdded: 1, createdAt: '', processedAt: '', ...over })

beforeEach(() => {
  vi.clearAllMocks()
  svc.items.mockResolvedValue([])
  svc.sources.mockResolvedValue([])
  svc.performance.mockResolvedValue({ window: 0, weaknesses: [] })
  svc.process.mockResolvedValue({ sources: [] })
  svc.bodies.mockResolvedValue({})
  svc.recentQuestionStories.mockResolvedValue([])
})

test('a note is saved first, then processed; the box empties only after the save', async () => {
  svc.add.mockResolvedValue(source({ id: 'new', status: 'pending' }))
  const w = mount(MemoryView)
  await flushPromises()
  await w.find('textarea#note').setValue('Built a rhythm game.')
  await w.find('[data-note] button.primary').trigger('click')
  await flushPromises()
  expect(svc.add).toHaveBeenCalledWith('note', 'Built a rhythm game.')
  expect(svc.process).toHaveBeenCalledWith('new')
  expect((w.find('textarea#note').element as HTMLTextAreaElement).value).toBe('')
})

test('a failed save keeps the text for another try', async () => {
  svc.add.mockRejectedValue(new Error('offline'))
  const w = mount(MemoryView)
  await flushPromises()
  await w.find('textarea#note').setValue('Keep me.')
  await w.find('[data-note] button.primary').trigger('click')
  await flushPromises()
  expect((w.find('textarea#note').element as HTMLTextAreaElement).value).toBe('Keep me.')
  expect(w.text()).toContain('保存失败')
})

test('items wait for review apart, with why; confirm, disable and delete call the service', async () => {
  svc.items.mockResolvedValue([item({ id: 'r', status: 'needs_review', reviewReason: 'from_answer', origin: 'answer' }), item({ id: 'a' })])
  svc.update.mockResolvedValue({})
  const w = mount(MemoryView)
  await flushPromises()
  expect(w.find('[data-review]').text()).toContain('不用于答后指导')
  await w.find('[data-review] button.confirm').trigger('click')
  expect(svc.update).toHaveBeenCalledWith('r', { status: 'active' })
  await w.find('[data-kind="experience"] button.disable').trigger('click')
  expect(svc.update).toHaveBeenCalledWith('a', { status: 'disabled' })
  await w.find('[data-kind="experience"] button.delete').trigger('click')
  expect(svc.remove).not.toHaveBeenCalled()
  await w.find('[data-kind="experience"] button.delete-confirm').trigger('click')
  expect(svc.remove).toHaveBeenCalledWith('a')
})

test('waiting sources are processed on open; a failed one can be retried', async () => {
  svc.sources.mockResolvedValue([source({ id: 'e', status: 'error', errorCode: 'quota' })])
  svc.retry.mockResolvedValue({})
  const w = mount(MemoryView)
  await flushPromises()
  expect(svc.process).toHaveBeenCalledWith(undefined)
  expect(w.find('[data-sources]').text()).toContain('整理失败')
  await w.find('[data-sources] button.retry').trigger('click')
  await flushPromises()
  expect(svc.retry).toHaveBeenCalledWith('e')
  expect(svc.process).toHaveBeenCalledWith('e')
})

test('practice weaknesses are shown from the counts', async () => {
  svc.performance.mockResolvedValue({ window: 5, weaknesses: [{ tag: 'unclear_ownership', nameZh: '个人贡献不清楚', count: 3 }] })
  const w = mount(MemoryView)
  await flushPromises()
  expect(w.find('[data-performance]').text()).toContain('最近 5 次回答中，有 3 道题出现「个人贡献不清楚」')
})

describe('editing (review M2, M6)', () => {
  const form = (w: ReturnType<typeof mount>, id: string) => w.find(`[data-item="${id}"]`)

  test('an item waiting for review can be edited before it is confirmed', async () => {
    svc.items.mockResolvedValue([item({ id: 'r', status: 'needs_review', reviewReason: 'from_answer', origin: 'answer', title: 'Cooper netties' })])
    svc.update.mockResolvedValue({})
    const w = mount(MemoryView)
    await flushPromises()
    await form(w, 'r').find('button.edit').trigger('click')
    expect(form(w, 'r').find('input[aria-label="标题"]').exists()).toBe(true)
    await form(w, 'r').find('input[aria-label="标题"]').setValue('Kubernetes cluster')
    await form(w, 'r').find('button.save-edit').trigger('click')
    await flushPromises()
    expect(svc.update).toHaveBeenCalledWith('r', { title: 'Kubernetes cluster', summary: 'Wrote the beat code.', kind: 'experience' })
  })

  test('a failed save keeps the form open with what was typed', async () => {
    svc.items.mockResolvedValue([item({ id: 'a' })])
    svc.update.mockRejectedValue(new Error('offline'))
    const w = mount(MemoryView)
    await flushPromises()
    await form(w, 'a').find('button.edit').trigger('click')
    await form(w, 'a').find('textarea[aria-label="内容"]').setValue('My corrected text.')
    await form(w, 'a').find('button.save-edit').trigger('click')
    await flushPromises()
    expect((form(w, 'a').find('textarea[aria-label="内容"]').element as HTMLTextAreaElement).value).toBe('My corrected text.')
    expect(w.text()).toContain('没有保存成功')
  })

  test('keywords are sent only when changed; otherwise the server rebuilds them from the new text', async () => {
    svc.items.mockResolvedValue([item({ id: 'a', keywords: ['unity', 'rhythm'] })])
    svc.update.mockResolvedValue({})
    const w = mount(MemoryView)
    await flushPromises()
    await form(w, 'a').find('button.edit').trigger('click')
    expect((form(w, 'a').find('input[aria-label="检索关键词"]').element as HTMLInputElement).value).toBe('unity, rhythm')
    await form(w, 'a').find('input[aria-label="检索关键词"]').setValue('python, scheduler ,')
    await form(w, 'a').find('button.save-edit').trigger('click')
    await flushPromises()
    expect(svc.update).toHaveBeenCalledWith('a', { title: 'Unity rhythm game', summary: 'Wrote the beat code.', kind: 'experience', keywords: ['python', 'scheduler'] })
  })

  test('a later fact waiting for review can be confirmed or removed on its own', async () => {
    svc.items.mockResolvedValue([item({ id: 'a', facts: [{ sourceId: 's9', text: 'Won an award.', status: 'needs_review', reason: 'uncertain' }] })])
    svc.fact.mockResolvedValue({})
    const w = mount(MemoryView)
    await flushPromises()
    const fact = form(w, 'a').find('[data-fact="s9"]')
    expect(fact.text()).toContain('待核对')
    await fact.find('button.confirm-fact').trigger('click')
    expect(svc.fact).toHaveBeenCalledWith('a', 's9', 'confirm')
    await fact.find('button.remove-fact').trigger('click')
    expect(svc.fact).toHaveBeenCalledWith('a', 's9', 'remove')
  })

  test('an item replaced by a newer profile says so', async () => {
    svc.items.mockResolvedValue([item({ id: 'old', kind: 'background', status: 'disabled', origin: 'profile', replacedAt: '2026-11-18T00:00:00Z' })])
    const w = mount(MemoryView)
    await flushPromises()
    expect(form(w, 'old').text()).toContain('已被新档案替换')
  })
})

describe('review 2026-11-19: B1 and B3', () => {
  test('B1: "确认已完成" first opens the text to check, prefilled with what was added, then saves it and folds the facts in', async () => {
    svc.items.mockResolvedValue([item({ id: 'p', kind: 'idea', status: 'needs_review', reviewReason: 'plan_done', summary: 'Plans a site. Nothing is built yet.',
      facts: [{ sourceId: 's1', text: 'Finished the site last week.', status: 'active' }] })])
    svc.update.mockResolvedValue({})
    const w = mount(MemoryView)
    await flushPromises()
    await w.find('[data-item="p"] button.plan-done').trigger('click')
    expect(svc.update).not.toHaveBeenCalled()
    expect((w.find('[data-item="p"] textarea[aria-label="内容"]').element as HTMLTextAreaElement).value).toBe('Finished the site last week.')
    await w.find('[data-item="p"] textarea[aria-label="内容"]').setValue('Built my portfolio site last week.')
    await w.find('[data-item="p"] button.save-edit').trigger('click')
    await flushPromises()
    expect(svc.update).toHaveBeenCalledWith('p', expect.objectContaining({ summary: 'Built my portfolio site last week.', kind: 'experience', status: 'active', absorbFacts: ['s1'] }))
  })

  test('B1: a conflict is resolved the same way: fix the text, then it comes back', async () => {
    svc.items.mockResolvedValue([item({ id: 'c', status: 'needs_review', reviewReason: 'conflict', summary: 'Ran five interviews.',
      facts: [{ sourceId: 's2', text: 'Three interviews, not five.', status: 'needs_review', reason: 'uncertain' }] })])
    svc.update.mockResolvedValue({})
    const w = mount(MemoryView)
    await flushPromises()
    await w.find('[data-item="c"] button.resolve').trigger('click')
    await w.find('[data-item="c"] textarea[aria-label="内容"]').setValue('Ran three interviews.')
    await w.find('[data-item="c"] button.save-edit').trigger('click')
    await flushPromises()
    expect(svc.update).toHaveBeenCalledWith('c', expect.objectContaining({ summary: 'Ran three interviews.', status: 'active', absorbFacts: ['s2'] }))
  })

  test('B3: a confirmed item with a fact waiting is in the review area, once, without a button that would confirm the whole item', async () => {
    svc.items.mockResolvedValue([item({ id: 'a', facts: [{ sourceId: 's3', text: 'Won an award.', status: 'needs_review', reason: 'from_answer' }] })])
    const w = mount(MemoryView)
    await flushPromises()
    const review = w.find('[data-review]')
    expect(review.find('[data-item="a"]').exists()).toBe(true)
    expect(review.text()).toContain('主内容已确认，有补充待核对')
    expect(review.find('[data-item="a"] button.confirm').exists()).toBe(false)
    expect(review.find('[data-fact="s3"] button.confirm-fact').exists()).toBe(true)
    expect(w.findAll('[data-item="a"]')).toHaveLength(1)
  })
})
