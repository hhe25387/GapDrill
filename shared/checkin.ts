import { addDays } from './practiceDay.js'

/** One practice day's completion flags (daily_log_view, camel-cased). */
export type DayLog = {
  day: string
  interviewDone: boolean
  greDone: boolean
  greActivity: boolean
  materialActivity: boolean
}

export type WeekCell = { day: string; interview: boolean; gre: boolean; material: boolean }

/** Today's goal = interview + one GRE group; materials are extra (spec §5.3). */
export const isGoalComplete = (d: DayLog): boolean => d.interviewDone && d.greDone

export const isActive = (d: DayLog): boolean => d.interviewDone || d.greActivity || d.materialActivity

export function computeStats(logs: DayLog[], today: string): { activeDays: number; goalDays: number; streak: number } {
  const goalDays = new Set(logs.filter(isGoalComplete).map((d) => d.day))
  // An unfinished today doesn't break the streak; count back from yesterday instead.
  let cursor = goalDays.has(today) ? today : addDays(today, -1)
  let streak = 0
  while (goalDays.has(cursor)) {
    streak++
    cursor = addDays(cursor, -1)
  }
  return { activeDays: logs.filter(isActive).length, goalDays: goalDays.size, streak }
}

export function weekGrid(logs: DayLog[], today: string): WeekCell[] {
  const byDay = new Map(logs.map((d) => [d.day, d]))
  const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7 // Monday = 0
  const monday = addDays(today, -weekday)
  return Array.from({ length: 7 }, (_, i) => {
    const day = addDays(monday, i)
    const d = byDay.get(day)
    return { day, interview: !!d?.interviewDone, gre: !!d?.greDone, material: !!d?.materialActivity }
  })
}

export type RecentDay = { day: string; level: 'full' | 'part' | 'none'; today: boolean }

/** The last `count` practice days, oldest first, ending today. */
export function recentDays(logs: DayLog[], today: string, count: number): RecentDay[] {
  const byDay = new Map(logs.map((d) => [d.day, d]))
  return Array.from({ length: count }, (_, i) => {
    const day = addDays(today, i - count + 1)
    const d = byDay.get(day)
    return { day, level: d && isGoalComplete(d) ? 'full' : d && isActive(d) ? 'part' : 'none', today: day === today }
  })
}
