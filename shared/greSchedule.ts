import { RULES } from './rules.js'
import { addDays } from './practiceDay.js'

/** 0 忘了 / 1 有点费劲 / 2 很顺 */
export type Grade = 0 | 1 | 2
export type Schedule = { step: number; dueOn: string; why: string }

const LADDER = RULES.GRE_INTERVALS_DAYS
const TOP = LADDER.length - 1

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

/**
 * Next step for a word's first self-rating of the practice day (spec §8).
 * Mirrors gre_rate() in SQL; tests/int/gre.test.ts pins both to SCHEDULE_CASES.
 */
export function schedule(step: number, lastReviewedOn: string, grade: Grade, today: string): Schedule {
  if (grade === 0) {
    const s = step <= 1 ? 0 : step - RULES.GRE_LAPSE_STEP_BACK
    return { step: s, dueOn: addDays(today, 1), why: `忘了：退到第 ${s} 级，明天再复习` }
  }
  if (grade === 1) {
    return { step, dueOn: addDays(today, LADDER[step]), why: `有点费劲：留在第 ${step} 级，${LADDER[step]} 天后复习` }
  }
  // Easy: at least one level up; if recalled after a longer real gap, jump to the level that gap reached.
  const elapsed = daysBetween(lastReviewedOn, today)
  const earned = LADDER.findLastIndex((d) => d <= elapsed)
  const s = Math.min(Math.max(step + 1, earned), TOP)
  return { step: s, dueOn: addDays(today, LADDER[s]), why: `很顺：升到第 ${s} 级，${LADDER[s]} 天后复习` }
}
