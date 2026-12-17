import type { Grade } from './greSchedule.js'

/** Shared by the unit test and the SQL parity test (tests/int/gre.test.ts). */
export const SCHEDULE_CASES: { name: string; step: number; lastReviewedOn: string; grade: Grade; today: string; step_after: number; due_on: string }[] = [
  { name: 'forgot at 0', step: 0, lastReviewedOn: '2026-11-01', grade: 0, today: '2026-11-02', step_after: 0, due_on: '2026-11-03' },
  { name: 'forgot at 1', step: 1, lastReviewedOn: '2026-11-01', grade: 0, today: '2026-11-04', step_after: 0, due_on: '2026-11-05' },
  { name: 'forgot at 2', step: 2, lastReviewedOn: '2026-11-01', grade: 0, today: '2026-11-08', step_after: 0, due_on: '2026-11-09' },
  { name: 'forgot at 3', step: 3, lastReviewedOn: '2026-11-01', grade: 0, today: '2026-11-22', step_after: 1, due_on: '2026-11-23' },
  { name: 'forgot at 5', step: 5, lastReviewedOn: '2026-08-01', grade: 0, today: '2026-10-30', step_after: 3, due_on: '2026-10-31' },
  { name: 'hard at 0', step: 0, lastReviewedOn: '2026-11-01', grade: 1, today: '2026-11-02', step_after: 0, due_on: '2026-11-03' },
  { name: 'hard at 3', step: 3, lastReviewedOn: '2026-11-01', grade: 1, today: '2026-11-22', step_after: 3, due_on: '2026-12-13' },
  { name: 'easy day after learning', step: 0, lastReviewedOn: '2026-11-01', grade: 2, today: '2026-11-02', step_after: 1, due_on: '2026-11-05' },
  { name: 'easy at 1 on time', step: 1, lastReviewedOn: '2026-11-01', grade: 2, today: '2026-11-04', step_after: 2, due_on: '2026-11-11' },
  { name: 'easy at 1 after 20 days', step: 1, lastReviewedOn: '2026-11-01', grade: 2, today: '2026-11-21', step_after: 2, due_on: '2026-11-28' },
  { name: 'easy at 1 exactly 21 days later (interval boundary)', step: 1, lastReviewedOn: '2026-11-01', grade: 2, today: '2026-11-22', step_after: 3, due_on: '2026-12-13' },
  { name: 'easy at 1 after 30 days', step: 1, lastReviewedOn: '2026-11-01', grade: 2, today: '2026-12-01', step_after: 3, due_on: '2026-12-22' },
  { name: 'easy at 0 after 200 days', step: 0, lastReviewedOn: '2026-01-01', grade: 2, today: '2026-07-20', step_after: 5, due_on: '2026-10-18' },
  { name: 'easy at 5 stays at top', step: 5, lastReviewedOn: '2026-08-01', grade: 2, today: '2026-10-30', step_after: 5, due_on: '2027-01-28' },
]
