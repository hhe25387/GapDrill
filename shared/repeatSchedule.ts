import { RULES } from './rules.js'
import { addDays } from './practiceDay.js'
import type { Mode } from './interview.js'

// Same-question repeat schedule (spec §6.3). Mirrors interview_next_repeat() in SQL;
// tests/int/evaluationRpc.test.ts pins both to REPEAT_CASES.

export type RepeatState = { state: 'none' | 'scheduled' | 'graduated'; stage: number; dueOn: string | null }
export type RepeatEval = { isRepeat: boolean; mode: Mode; scores: [number, number, number, number]; completedOn: string }
export type RepeatResult = RepeatState & { why: 'first' | 'pass' | 'low' | 'other' | 'graduated' }

const LADDER = RULES.REPEAT_INTERVALS_DAYS
const LAST_STAGE = LADDER.length - 1

/** Average of the four scores rounded to 1 decimal, like SQL round(avg, 1). */
export function overallScore(scores: readonly number[]): number {
  return Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10
}

export function nextRepeat(prev: RepeatState, ev: RepeatEval): RepeatResult {
  // The first valid evaluation always schedules the first repeat; the 3-day rule is for repeats only.
  if (!ev.isRepeat) return { state: 'scheduled', stage: 0, dueOn: addDays(ev.completedOn, LADDER[0]), why: 'first' }
  const overall = overallScore(ev.scores)
  const pass = ev.mode === 'mock' && overall >= RULES.PASS_OVERALL_MIN && ev.scores.every((s) => s >= RULES.PASS_DIMENSION_MIN)
  if (pass) {
    const stage = prev.stage + 1
    if (stage > LAST_STAGE) return { state: 'graduated', stage, dueOn: null, why: 'graduated' }
    return { state: 'scheduled', stage, dueOn: addDays(ev.completedOn, LADDER[stage]), why: 'pass' }
  }
  if (overall < RULES.LOW_OVERALL_MAX || ev.scores.some((s) => s === 1)) {
    return { state: 'scheduled', stage: prev.stage, dueOn: addDays(ev.completedOn, RULES.LOW_SCORE_RETRY_DAYS), why: 'low' }
  }
  return { state: 'scheduled', stage: prev.stage, dueOn: addDays(ev.completedOn, LADDER[prev.stage]), why: 'other' }
}
