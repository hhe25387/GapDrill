import { practiceDay, addDays } from '@shared/practiceDay'

test('03:59 local belongs to previous day', () =>
  expect(practiceDay(new Date('2026-11-02T11:59:00Z'), 'America/Los_Angeles')).toBe('2026-11-01'))
test('04:00 local starts the new day', () =>
  expect(practiceDay(new Date('2026-11-02T12:00:00Z'), 'America/Los_Angeles')).toBe('2026-11-02'))
test('other timezone', () =>
  expect(practiceDay(new Date('2026-11-01T19:30:00Z'), 'Asia/Shanghai')).toBe('2026-11-01')) // 03:30 local
test('DST fall-back day', () => // 11:30Z = 03:30 PST, after the 02:00 PDT→PST switch
  expect(practiceDay(new Date('2026-11-01T11:30:00Z'), 'America/Los_Angeles')).toBe('2026-10-31'))
test('invalid tz falls back to UTC', () =>
  expect(practiceDay(new Date('2026-11-02T03:00:00Z'), 'Not/AZone')).toBe('2026-11-01'))
test('empty tz falls back to UTC', () =>
  expect(practiceDay(new Date('2026-11-02T05:00:00Z'), '')).toBe('2026-11-02'))
test('addDays crosses month', () => expect(addDays('2026-10-31', 1)).toBe('2026-11-01'))
test('addDays negative crosses year', () => expect(addDays('2027-01-01', -1)).toBe('2026-12-31'))
