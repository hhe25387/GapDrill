import { schedule } from '@shared/greSchedule'
import { SCHEDULE_CASES } from '@shared/greScheduleCases'

test.each(SCHEDULE_CASES)('$name', (c) => {
  const r = schedule(c.step, c.lastReviewedOn, c.grade, c.today)
  expect({ step: r.step, dueOn: r.dueOn }).toEqual({ step: c.step_after, dueOn: c.due_on })
})

test('explanations name the outcome', () => {
  expect(schedule(3, '2026-11-01', 0, '2026-11-22').why).toMatch(/忘了.*第 1 级.*明天/)
  expect(schedule(3, '2026-11-01', 1, '2026-11-22').why).toMatch(/有点费劲.*第 3 级.*21 天后/)
  expect(schedule(1, '2026-11-01', 2, '2026-11-04').why).toMatch(/很顺.*第 2 级.*7 天后/)
})
