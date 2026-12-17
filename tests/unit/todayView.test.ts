import { vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const dayState = { day: '2026-11-04', goals: { interview: 1, greNew: 5, cards: 5 }, done: { interview: false, gre: false, material: false }, cardsDone: 2, dueAtOpen: 7 }
const { reactive } = await import('vue')
const dayStore = reactive({ state: dayState as typeof dayState, error: false, load: vi.fn(), listen: vi.fn() })
vi.mock('@/stores/day', () => ({ useDay: () => dayStore }))
vi.mock('@/stores/profile', () => ({ useProfile: () => ({ profile: {}, load: vi.fn() }) }))
const full = (day: string) => ({ day, interviewDone: true, greDone: true, greActivity: true, materialActivity: false })
vi.mock('@/services/progress', () => ({ progressService: { logs: vi.fn().mockResolvedValue([full('2026-11-02'), full('2026-11-03')]) } }))

const pending = { n: 0 }
vi.mock('@/stores/session', () => ({ useSession: () => ({ user: { id: 'u1' } }) }))
vi.mock('@/local/takes', () => ({ localTakes: { list: async () => Array.from({ length: pending.n }, () => ({ status: 'pending_upload' })) } }))

const iv = { today: vi.fn().mockResolvedValue({ session: null, pendingEarlier: null }) }
vi.mock('@/services/interview', () => ({ interviewService: iv }))
const ev = reactive({ view: null as any, phase: 'idle', pending: [] as any[], stillPending: 0, resume: vi.fn() })
vi.mock('@/stores/evaluation', () => ({ useEvaluation: () => ev }))
const { default: TodayView } = await import('@/views/TodayView.vue')
const stubs = { global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } } }

test('shows today\'s interview, GRE group progress, and streak', async () => {
  setActivePinia(createPinia())
  const w = mount(TodayView, stubs)
  await flushPromises()
  expect(w.find('[data-card="interview"]').text()).toContain('今天的题目')
  expect(w.find('[data-goal]').text()).toContain('今天还差 2 件事')
  expect(w.find('[data-gre]').text()).toContain('今天 2 / 5 张')
  expect(w.find('[data-due]').text()).toContain('7')
  expect(w.find('[data-stat="streak"]').text()).toContain('2')
})

test('a day with nothing scheduled says so instead of empty goals', async () => {
  setActivePinia(createPinia())
  dayStore.state = { ...dayState, goals: { interview: 1, greNew: 0, cards: 0 } }
  const w = mount(TodayView, { global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } } })
  await flushPromises()
  expect(w.find('[data-nothing]').exists()).toBe(true)
  expect(w.find('[data-gre]').exists()).toBe(false)
})

test('a submitted interview and a finished GRE group complete today\'s goal', async () => {
  setActivePinia(createPinia())
  dayStore.state = { ...dayState, done: { interview: true, gre: true, material: false } }
  const w = mount(TodayView, stubs)
  await flushPromises()
  expect(w.find('[data-card="interview"]').text()).toContain('已提交')
  expect(w.find('[data-goal]').text()).toContain('今天都做完了')
})

test('recordings still on this device are mentioned on the interview card', async () => {
  setActivePinia(createPinia())
  dayStore.state = { ...dayState }
  pending.n = 2
  const w = mount(TodayView, stubs)
  await flushPromises()
  expect(w.find('[data-card="interview"]').text()).toContain('有录音还没上传')
  pending.n = 0
})

describe('interview card evaluation states', () => {
  const submittedWith = (status: string) => {
    dayStore.state = { ...dayState, done: { interview: true, gre: false, material: false } }
    iv.today.mockResolvedValue({ session: { status: 'submitted', evaluationId: 'e1', evaluationStatus: status }, pendingEarlier: null })
  }
  test.each([
    ['valid', '已提交 · 已评分'],
    ['pending', '已提交 · 评分中'],
    ['error', '评分失败，点开重试'],
  ])('%s → %s', async (status, text) => {
    setActivePinia(createPinia())
    submittedWith(status)
    const w = mount(TodayView, stubs)
    await flushPromises()
    expect(w.find('[data-card="interview"]').text()).toContain(text)
  })

  test('an unfinished evaluation is resumed on open', async () => {
    setActivePinia(createPinia())
    ev.resume.mockClear()
    submittedWith('pending')
    mount(TodayView, stubs)
    await flushPromises()
    expect(ev.resume).toHaveBeenCalledWith('e1')
  })
})

test('unfinished earlier answers are counted on the interview card', async () => {
  setActivePinia(createPinia())
  dayStore.state = { ...dayState, done: { interview: false, gre: false, material: false } }
  iv.today.mockResolvedValue({ session: null, pendingEarlier: null,
    lastEvaluation: { id: 'e0', sessionId: 's0', day: '2026-10-31', status: 'error', coachingStatus: 'pending', questionText: 'Q', takeNos: [1] } })
  ev.stillPending = 3
  const w = mount(TodayView, stubs)
  await flushPromises()
  expect(w.find('[data-card="interview"]').text()).toContain('有 3 条回答待处理，点开查看')
  expect(ev.resume).toHaveBeenCalledWith('e0')
  ev.stillPending = 0
})

test('the recent days show the streak trail, and tapping one says what happened that day', async () => {
  setActivePinia(createPinia())
  dayStore.state = { ...dayState }
  iv.today.mockResolvedValue({ session: null, pendingEarlier: null })
  const w = mount(TodayView, stubs)
  await flushPromises()
  expect(w.findAll('[data-day]')).toHaveLength(14)
  expect(w.find('[data-day="2026-11-04"]').classes()).toContain('today')
  expect(w.find('[data-day="2026-11-03"]').classes()).toContain('full')
  await w.find('[data-day="2026-11-03"]').trigger('click')
  expect(w.find('[data-day-note]').text()).toContain('11月3日')
  expect(w.find('[data-day-note]').text()).toContain('面试和 GRE 都完成了')
})

test('settings are reached from the profile button', async () => {
  setActivePinia(createPinia())
  const w = mount(TodayView, { global: { stubs: { RouterLink: { props: ['to'], template: '<a :data-to="to"><slot /></a>' } } } })
  await flushPromises()
  expect(w.find('[data-to="/settings"]').exists()).toBe(true)
})
