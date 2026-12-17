import { vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

const open = vi.fn()
vi.mock('@/services/day', () => ({ dayService: { open } }))
vi.mock('@/services/profile', () => ({ profileService: { get: vi.fn(), update: vi.fn() } }))

const { useDay } = await import('@/stores/day')
const { useProfile } = await import('@/stores/profile')

const state = (day: string) => ({ day, goals: { interview: 1, greNew: 5, cards: 5 }, done: { interview: false, gre: false, material: false }, cardsDone: 2, dueAtOpen: 7 })

beforeEach(() => {
  setActivePinia(createPinia())
  open.mockReset()
  useProfile().$patch({ profile: { timezone: 'America/Los_Angeles' } as never })
})
afterEach(() => vi.useRealTimers())

test('page left open across 04:00 reopens the new day on visibility change', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-03T11:59:00Z')) // 03:59 PST → practice day 11-02
  open.mockResolvedValueOnce(state('2026-11-02')).mockResolvedValueOnce(state('2026-11-03'))
  const day = useDay()
  await day.load()
  day.listen()
  expect(day.state?.day).toBe('2026-11-02')

  vi.setSystemTime(new Date('2026-11-03T12:01:00Z')) // 04:01 PST
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.waitFor(() => expect(day.state?.day).toBe('2026-11-03'))
  expect(open).toHaveBeenCalledTimes(2)
})

test('same practice day does not refetch', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-03T18:00:00Z'))
  open.mockResolvedValue(state('2026-11-03'))
  const day = useDay()
  await day.load()
  await day.refreshIfDayChanged()
  expect(open).toHaveBeenCalledTimes(1)
})

test('load failure is surfaced, not thrown', async () => {
  open.mockRejectedValue(new Error('boom'))
  const day = useDay()
  await day.load()
  expect(day.error).toBe(true)
})

test('a computed day behind the shown day (westward tz change) does not refetch', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-03T18:00:00Z')) // LA practice day 11-03
  open.mockResolvedValue(state('2026-11-04')) // server kept a later day
  const day = useDay()
  await day.load()
  await day.refreshIfDayChanged()
  expect(open).toHaveBeenCalledTimes(1)
})
