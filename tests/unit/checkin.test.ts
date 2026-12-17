import { computeStats, weekGrid, isGoalComplete, recentDays, type DayLog } from '@shared/checkin'

const full = (day: string): DayLog => ({ day, interviewDone: true, greDone: true, greActivity: true, materialActivity: false })
const empty = (day: string): DayLog => ({ day, interviewDone: false, greDone: false, greActivity: false, materialActivity: false })

test('goal requires interview and the GRE group', () => {
  expect(isGoalComplete(full('2026-11-01'))).toBe(true)
  expect(isGoalComplete({ ...full('2026-11-01'), greDone: false })).toBe(false)
  expect(isGoalComplete({ ...full('2026-11-01'), interviewDone: false })).toBe(false)
})

test('streak counts consecutive goal days ending today', () => {
  const logs = ['2026-11-02', '2026-11-03', '2026-11-04'].map(full)
  expect(computeStats(logs, '2026-11-04').streak).toBe(3)
})

test('today incomplete does not break a streak ending yesterday', () => {
  const logs = [...['2026-11-01', '2026-11-02', '2026-11-03'].map(full), empty('2026-11-04')]
  expect(computeStats(logs, '2026-11-04').streak).toBe(3)
  expect(computeStats(logs.slice(0, 3), '2026-11-04').streak).toBe(3) // no row for today yet
})

test('streak is 0 when yesterday and today are incomplete', () => {
  const logs = [full('2026-11-01'), full('2026-11-02'), empty('2026-11-03'), empty('2026-11-04')]
  expect(computeStats(logs, '2026-11-04').streak).toBe(0)
})

test('a gap resets the streak', () => {
  const logs = ['2026-11-01', '2026-11-03', '2026-11-04'].map(full)
  expect(computeStats(logs, '2026-11-04').streak).toBe(2)
})

test('material-only day counts as active but not goal', () => {
  const logs = [{ ...empty('2026-11-01'), materialActivity: true }, full('2026-11-02'), { ...empty('2026-11-03'), greActivity: true }]
  expect(computeStats(logs, '2026-11-03')).toMatchObject({ activeDays: 3, goalDays: 1 })
})

test('weekGrid covers Monday–Sunday of today', () => {
  const grid = weekGrid([full('2026-11-03')], '2026-11-04') // Wednesday
  expect(grid.map((g) => g.day)).toEqual(['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08'])
  expect(grid[1]).toEqual({ day: '2026-11-03', interview: true, gre: true, material: false })
  expect(grid[0].gre).toBe(false)
})

test('weekGrid on a Sunday starts the previous Monday', () => {
  expect(weekGrid([], '2026-11-08')[0].day).toBe('2026-11-02')
})

test('today complete but yesterday not → streak 1', () => {
  expect(computeStats([empty('2026-11-03'), full('2026-11-04')], '2026-11-04').streak).toBe(1)
})

describe('recentDays', () => {
  const log = (day: string, over: Partial<DayLog> = {}): DayLog => ({ day, interviewDone: false, greDone: false, greActivity: false, materialActivity: false, ...over })

  test('lists the last days oldest first, ending today', () => {
    const days = recentDays([], '2026-11-04', 3)
    expect(days.map((d) => d.day)).toEqual(['2026-11-02', '2026-11-03', '2026-11-04'])
    expect(days.map((d) => d.today)).toEqual([false, false, true])
  })

  test('a day is full only with the goal done, part with any activity, otherwise none', () => {
    const days = recentDays([
      log('2026-11-01', { interviewDone: true, greDone: true }),
      log('2026-11-02', { interviewDone: true }),
      log('2026-11-03', { materialActivity: true }),
    ], '2026-11-04', 4)
    expect(days.map((d) => d.level)).toEqual(['full', 'part', 'part', 'none'])
  })
})
