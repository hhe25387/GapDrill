import type { RepeatEval, RepeatResult, RepeatState } from './repeatSchedule.js'

const none: RepeatState = { state: 'none', stage: 0, dueOn: null }
const at = (stage: number, dueOn = '2026-11-01'): RepeatState => ({ state: 'scheduled', stage, dueOn })
const ev = (isRepeat: boolean, mode: RepeatEval['mode'], scores: RepeatEval['scores'], completedOn = '2026-11-01'): RepeatEval =>
  ({ isRepeat, mode, scores, completedOn })

/** Shared by the unit test and the SQL parity test (tests/int/evaluationRpc.test.ts). */
export const REPEAT_CASES: { name: string; prev: RepeatState; ev: RepeatEval; expected: RepeatResult }[] = [
  { name: 'first evaluation, good scores → +7', prev: none, ev: ev(false, 'mock', [4, 4, 5, 4]),
    expected: { state: 'scheduled', stage: 0, dueOn: '2026-11-08', why: 'first' } },
  { name: 'first evaluation, all 1s → still +7, not 3', prev: none, ev: ev(false, 'mock', [1, 1, 1, 1]),
    expected: { state: 'scheduled', stage: 0, dueOn: '2026-11-08', why: 'first' } },
  { name: 'first evaluation in assisted mode → +7', prev: none, ev: ev(false, 'assisted', [3, 3, 3, 3]),
    expected: { state: 'scheduled', stage: 0, dueOn: '2026-11-08', why: 'first' } },
  { name: 'pass at stage 0 → stage 1, +21', prev: at(0), ev: ev(true, 'mock', [4, 4, 3, 4]),
    expected: { state: 'scheduled', stage: 1, dueOn: '2026-11-22', why: 'pass' } },
  { name: 'pass at stage 1 → stage 2, +60', prev: at(1), ev: ev(true, 'mock', [4, 4, 4, 4]),
    expected: { state: 'scheduled', stage: 2, dueOn: '2026-12-31', why: 'pass' } },
  { name: 'pass at stage 2 → graduated', prev: at(2), ev: ev(true, 'mock', [5, 4, 4, 4]),
    expected: { state: 'graduated', stage: 3, dueOn: null, why: 'graduated' } },
  { name: 'low by overall 2.25 → 2.3', prev: at(1), ev: ev(true, 'mock', [2, 2, 2, 3]),
    expected: { state: 'scheduled', stage: 1, dueOn: '2026-11-04', why: 'low' } },
  { name: 'low by a single 1 with overall 3.75', prev: at(0), ev: ev(true, 'mock', [1, 5, 5, 4]),
    expected: { state: 'scheduled', stage: 0, dueOn: '2026-11-04', why: 'low' } },
  { name: 'assisted with all 5s → other (never passes)', prev: at(1), ev: ev(true, 'assisted', [5, 5, 5, 5]),
    expected: { state: 'scheduled', stage: 1, dueOn: '2026-11-22', why: 'other' } },
  { name: 'mock overall 3.5 with one dimension 2 → other', prev: at(0), ev: ev(true, 'mock', [2, 4, 4, 4]),
    expected: { state: 'scheduled', stage: 0, dueOn: '2026-11-08', why: 'other' } },
  { name: 'overall exactly 2.5 → other (low is exclusive)', prev: at(0), ev: ev(true, 'mock', [2, 2, 3, 3]),
    expected: { state: 'scheduled', stage: 0, dueOn: '2026-11-08', why: 'other' } },
  { name: 'mock overall 3.25 at stage 2 → other', prev: at(2), ev: ev(true, 'mock', [3, 3, 3, 4]),
    expected: { state: 'scheduled', stage: 2, dueOn: '2026-12-31', why: 'other' } },
  { name: 'mock overall exactly 3.5, all ≥ 3 → pass', prev: at(0), ev: ev(true, 'mock', [3, 3, 4, 4]),
    expected: { state: 'scheduled', stage: 1, dueOn: '2026-11-22', why: 'pass' } },
  { name: 'late completion: due counts from the completion day', prev: at(0, '2026-10-01'), ev: ev(true, 'mock', [3, 3, 3, 3], '2026-10-20'),
    expected: { state: 'scheduled', stage: 0, dueOn: '2026-10-27', why: 'other' } },
  { name: 'assisted low repeat → low (+3), stage kept', prev: at(1), ev: ev(true, 'assisted', [1, 2, 2, 2]),
    expected: { state: 'scheduled', stage: 1, dueOn: '2026-11-04', why: 'low' } },
]
