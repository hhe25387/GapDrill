import { nextRepeat } from '@shared/repeatSchedule'
import { REPEAT_CASES } from '@shared/repeatScheduleCases'

test('at least 12 shared cases', () => {
  expect(REPEAT_CASES.length).toBeGreaterThanOrEqual(12)
})

test.each(REPEAT_CASES)('$name', ({ prev, ev, expected }) => {
  expect(nextRepeat(prev, ev)).toEqual(expected)
})
