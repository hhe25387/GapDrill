import { vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import GreStats from '@/components/progress/GreStats.vue'
import MonthCalendar from '@/components/progress/MonthCalendar.vue'

const full = (day: string) => ({ day, interviewDone: true, greDone: true, greActivity: true, materialActivity: false })
const greOnly = (day: string) => ({ ...full(day), interviewDone: false })

const emptyStats = { learned: 0, longTerm: 0, dueRemaining: 0, backlog: [], recallByStep: [], groupMedianSec: null, legacyMc: { correct: 0, attempts: 0 } }

test('GRE stats with no recall data show "No data yet", never 0%', () => {
  const w = mount(GreStats, { props: { stats: emptyStats } })
  expect(w.find('[data-recall-empty]').text()).toBe('No data yet')
  expect(w.find('[data-median]').text()).toBe('No data yet')
  expect(w.text()).not.toContain('0%')
  expect(w.find('[data-legacy]').exists()).toBe(false)
})

test('GRE stats render recall by level, backlog bars, median and legacy line', () => {
  const stats = { ...emptyStats, learned: 40, longTerm: 6, dueRemaining: 3, groupMedianSec: 150,
    backlog: [{ day: '2026-11-01', dueAtOpen: 4 }, { day: '2026-11-02', dueAtOpen: 8 }],
    recallByStep: [{ step: 2, onTime: [1, 1, 2] as [number, number, number], overdue: [0, 0, 0] as [number, number, number] }],
    legacyMc: { correct: 7, attempts: 10 } }
  const w = mount(GreStats, { props: { stats } })
  expect(w.find('[data-step="2"]').text()).toContain('7 天')
  expect(w.find('[data-step="2"]').text()).toContain('25% 忘')
  expect(w.findAll('[data-backlog] i')).toHaveLength(2)
  expect(w.find('[data-median]').text()).toBe('2.5 分钟')
  expect(w.find('[data-legacy]').text()).toContain('7 / 10')
})

test('calendar stars goal days and shows the day detail on click', async () => {
  const w = mount(MonthCalendar, { props: { logs: [full('2026-11-02'), greOnly('2026-11-03')], today: '2026-11-04' } })
  expect(w.find('[data-day="2026-11-02"]').text()).toContain('⭐')
  expect(w.find('[data-day="2026-11-03"]').text()).not.toContain('⭐')
  await w.find('[data-day="2026-11-03"]').trigger('click')
  const detail = w.find('[data-detail]')
  expect(detail.text()).toContain('2026-11-03')
  expect(detail.find('[data-item="gre"]').classes()).toContain('done')
  expect(detail.find('[data-item="interview"]').classes()).not.toContain('done')
})

test('calendar month starts on Monday-aligned grid', () => {
  const w = mount(MonthCalendar, { props: { logs: [], today: '2026-11-04' } })
  const cells = w.findAll('[data-day]')
  expect(cells[0].attributes('data-day')).toBe('2026-11-01')
  expect(w.findAll('.pad')).toHaveLength(6) // Nov 1 2026 is a Sunday
})

vi.mock('@/services/progress', () => ({ progressService: { logs: vi.fn().mockResolvedValue([full('2026-11-03')]), greStats: vi.fn().mockRejectedValue(new Error('x')) } }))
vi.mock('@/stores/day', () => ({ useDay: () => ({ state: { day: '2026-11-04' }, load: vi.fn() }) }))

test('progress page renders stats even if GRE stats fail to load', async () => {
  setActivePinia(createPinia())
  const { default: ProgressView } = await import('@/views/ProgressView.vue')
  const w = mount(ProgressView)
  await flushPromises()
  expect(w.find('[data-stat="goalDays"]').text()).toContain('1')
  expect(w.find('[data-stat="streak"]').text()).toContain('1')
  expect(w.find('[role="alert"]').exists()).toBe(true)
})
