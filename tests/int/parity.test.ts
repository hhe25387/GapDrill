import { RULES } from '@shared/rules'
import { practiceDay } from '@shared/practiceDay'
import { sql, closeSql } from './helpers'

afterAll(closeSql)

test('SQL rule mirrors equal shared/rules.ts', async () => {
  const [r] = await sql<Record<string, unknown>>(
    `select rules_gre_intervals() i, rules_day_boundary_hour() h, rules_gre_group_size() g,
            rules_gre_lapse_step_back() l, rules_gre_new_default() n, rules_gre_new_max() m`)
  expect(r).toEqual({
    i: [...RULES.GRE_INTERVALS_DAYS], h: RULES.DAY_BOUNDARY_HOUR, g: RULES.GRE_GROUP_SIZE,
    l: RULES.GRE_LAPSE_STEP_BACK, n: RULES.GRE_NEW_PER_DAY_DEFAULT, m: RULES.GRE_NEW_PER_DAY_MAX,
  })
})

const cases: [string, string][] = [
  ['2026-11-02T11:59:00Z', 'America/Los_Angeles'],
  ['2026-11-02T12:00:00Z', 'America/Los_Angeles'],
  ['2026-11-01T19:30:00Z', 'Asia/Shanghai'],
  ['2026-11-01T11:30:00Z', 'America/Los_Angeles'],
  ['2026-11-02T03:00:00Z', 'Not/AZone'],
  ['2026-11-02T05:00:00Z', ''],
]

test.each(cases)('SQL practice_day matches TS for %s %s', async (ts, tz) => {
  const [r] = await sql<{ d: string }>(`select practice_day($1::timestamptz, $2)::text d`, [ts, tz])
  expect(r.d).toBe(practiceDay(new Date(ts), tz))
})

test('Plan 2b SQL mirrors equal shared/rules.ts', async () => {
  const [r] = await sql<Record<string, unknown>>(
    `select rules_lease_minutes() lease, rules_eval_manual_retry_max() retries, rules_min_words_for_scoring() words,
            rules_repeat_intervals() intervals, rules_low_score_retry_days() low_days, rules_pass_overall_min()::float pass_overall,
            rules_pass_dimension_min() pass_dim, rules_low_overall_max()::float low_overall,
            rules_advice_min() advice_min, rules_advice_max() advice_max, rules_vocabulary_max() vocabulary_max, rules_repeat_snooze_days() snooze`)
  expect(r).toEqual({
    lease: RULES.LEASE_MINUTES, retries: RULES.EVAL_MANUAL_RETRY_MAX, words: RULES.MIN_WORDS_FOR_SCORING,
    intervals: [...RULES.REPEAT_INTERVALS_DAYS], low_days: RULES.LOW_SCORE_RETRY_DAYS, pass_overall: RULES.PASS_OVERALL_MIN,
    pass_dim: RULES.PASS_DIMENSION_MIN, low_overall: RULES.LOW_OVERALL_MAX, advice_min: RULES.ADVICE_MIN, advice_max: RULES.ADVICE_MAX, vocabulary_max: RULES.VOCABULARY_MAX, snooze: RULES.REPEAT_SNOOZE_DAYS,
  })
})

test('cleanup TTL mirrors equal shared/rules.ts', async () => {
  const [r] = await sql(`select rules_unselected_take_ttl_days() takes, rules_orphan_file_ttl_hours() orphans`)
  expect(r).toEqual({ takes: RULES.UNSELECTED_TAKE_TTL_DAYS, orphans: RULES.ORPHAN_FILE_TTL_HOURS })
})
