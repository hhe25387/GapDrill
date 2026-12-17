import { vi } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const svc = { nextGroup: vi.fn(), learn: vi.fn(), rate: vi.fn() }
vi.mock('@/services/gre', () => ({ greService: svc }))
const { reactive } = await import('vue')
const dayStore = reactive({ state: { day: '2026-11-02' } as { day: string }, load: vi.fn(), listen: vi.fn() })
vi.mock('@/stores/day', () => ({ useDay: () => dayStore }))
const router = { push: vi.fn() }
vi.mock('vue-router', async (orig) => ({ ...(await orig<object>()), useRouter: () => router }))
const { default: GreView } = await import('@/views/GreView.vue')
enableAutoUnmount(afterEach)

const w = (id: number) => ({ id, word: `w${id}`, pos: 'n', phonetic: '/x/', def_en: `d${id}`, def_zh: `中${id}`, example: null, roots: null })
const group = (cards: { type: 'review' | 'new'; id: number }[], extra = {}) => ({
  day: '2026-11-02', cards: cards.map((c) => ({ type: c.type, step: 0, word: w(c.id) })), dueRemaining: 4, newRemaining: 5, cardsDone: 0, goalCards: 5, ...extra,
})

beforeEach(() => {
  setActivePinia(createPinia())
  Object.values(svc).forEach((f) => f.mockReset())
  dayStore.state = { day: '2026-11-02' }
  svc.rate.mockResolvedValue({ first: true, step: 1, due_on: '2026-11-05', why: '很顺：升到第 1 级，3 天后复习' })
})

test('review card: word only, then answer and rating buttons', async () => {
  svc.nextGroup.mockResolvedValue(group([{ type: 'review', id: 1 }, { type: 'review', id: 2 }]))
  const v = mount(GreView)
  await flushPromises()
  expect(v.find('.word').text()).toBe('w1')
  expect(v.text()).not.toContain('中1')
  await v.find('button.reveal').trigger('click')
  expect(v.text()).toContain('中1')
  await v.find('[data-grade="2"]').trigger('click')
  await flushPromises()
  expect(v.find('.why').text()).toContain('3 天后')
  expect(v.find('.word').text()).toBe('w2')
})

test('new word card shows everything with a "记住了" button', async () => {
  svc.nextGroup.mockResolvedValue(group([{ type: 'new', id: 3 }]))
  const v = mount(GreView)
  await flushPromises()
  expect(v.text()).toContain('中3')
  expect(v.find('button.learned').exists()).toBe(true)
})

test('summary shows progress and offers another group when available', async () => {
  svc.nextGroup.mockResolvedValue(group([], { cardsDone: 5, goalCards: 5, dueRemaining: 12 }))
  svc.nextGroup.mockResolvedValueOnce(group([{ type: 'review', id: 1 }], { cardsDone: 5, goalCards: 5, dueRemaining: 12 }))
  const v = mount(GreView)
  await flushPromises()
  // first call returned a card; go straight to the summary by answering it
  await v.find('button.reveal').trigger('click')
  await v.find('[data-grade="2"]').trigger('click')
  await flushPromises()
  expect(v.find('[data-summary]').text()).toContain('5 / 5')
  expect(v.text()).toContain('今天的 GRE 完成了')
})

test('nothing scheduled says so', async () => {
  svc.nextGroup.mockResolvedValue(group([], { goalCards: 0, dueRemaining: 0 }))
  const v = mount(GreView)
  await flushPromises()
  expect(v.text()).toContain('今天没有安排')
})

test('the queue reloads when the practice day changes', async () => {
  svc.nextGroup.mockResolvedValue(group([{ type: 'review', id: 1 }]))
  mount(GreView)
  await flushPromises()
  dayStore.state = { day: '2026-11-03' }
  await flushPromises()
  expect(svc.nextGroup).toHaveBeenCalledTimes(2)
})

describe('leaving (a group started by mistake)', () => {
  beforeEach(() => router.push.mockClear())

  test('every card has an exit that saves nothing new and goes to Today', async () => {
    svc.nextGroup.mockResolvedValue(group([{ type: 'new', id: 1 }, { type: 'review', id: 2 }]))
    const v = mount(GreView)
    await flushPromises()
    await v.find('button.exit').trigger('click')
    expect(router.push).toHaveBeenCalledWith('/')
    expect(svc.learn).not.toHaveBeenCalled()
    expect(svc.rate).not.toHaveBeenCalled()
  })

  test('also available on the answer side of a review and during the wrap-up', async () => {
    svc.nextGroup.mockResolvedValue(group([{ type: 'review', id: 1 }]))
    const v = mount(GreView)
    await flushPromises()
    await v.find('button.reveal').trigger('click')
    expect(v.find('button.exit').exists()).toBe(true)
    svc.rate.mockResolvedValue({ first: true, step: 0, due_on: '2026-11-03', why: 'x', grade: 0 })
    await v.find('[data-grade="0"]').trigger('click')
    await flushPromises()
    expect(v.text()).toContain('组末回顾')
    expect(v.find('button.exit').exists()).toBe(true)
  })

  test('the summary offers going back next to another group', async () => {
    svc.nextGroup.mockResolvedValueOnce(group([{ type: 'review', id: 1 }])).mockResolvedValue(group([{ type: 'new', id: 2 }], { cardsDone: 5 }))
    svc.rate.mockResolvedValue({ first: true, step: 1, due_on: '2026-11-05', why: 'x', grade: 2 })
    const v = mount(GreView)
    await flushPromises()
    await v.find('button.reveal').trigger('click')
    await v.find('[data-grade="2"]').trigger('click')
    await flushPromises()
    expect(v.find('button.again').exists()).toBe(true)
    await v.find('button.exit').trigger('click')
    expect(router.push).toHaveBeenCalledWith('/')
  })
})
