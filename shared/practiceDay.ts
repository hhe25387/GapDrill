import { RULES } from './rules.js'

function isValidTimeZone(tz: string): boolean {
  if (!tz) return false
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/**
 * Practice day (YYYY-MM-DD) for an instant: the local wall-clock time in `tz` minus 4 hours.
 * Wall-clock (not instant) arithmetic matches SQL `(ts at time zone tz) - interval '4 hours'`,
 * which differs on DST switch days. Invalid tz → UTC.
 */
export function practiceDay(ts: Date, tz: string): string {
  const timeZone = isValidTimeZone(tz) ? tz : 'UTC'
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(ts)
  const get = (type: string) => parts.find((p) => p.type === type)!.value
  const localDay = `${get('year')}-${get('month')}-${get('day')}`
  return Number(get('hour')) < RULES.DAY_BOUNDARY_HOUR ? addDays(localDay, -1) : localDay
}

/** Calendar arithmetic on YYYY-MM-DD strings. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
