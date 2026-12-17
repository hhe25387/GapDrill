// Single source of truth for every rule parameter (spec §4).
// Frontend, backend and tests import from here. A few values are mirrored in SQL
// (see supabase/migrations) and pinned equal by tests/int/parity.test.ts.

export const RULES = {
  // Day boundary: practice before 04:00 local still counts for the previous day.
  DAY_BOUNDARY_HOUR: 4,

  // Interview recording
  TIME_LIMIT_S: 180,
  MAX_TAKES: 3,
  MIN_TAKE_SECONDS: 5,

  // Question selection
  NEW_MIN_IN_LAST_5: 2,
  CATEGORY_WEIGHTS: { project: 0.4, behavioral: 0.35, concept: 0.25 },
  COVERAGE_WINDOW: 20,
  AUDIENCE_WINDOW: 9,
  WEAKNESS_FOCUS_WINDOW: 10,
  WEAKNESS_FOCUS_MIN: 2,
  DEDUPE_WINDOW_DAYS: 45,

  // Repeat scheduling: days between consecutive practices of the same question
  REPEAT_INTERVALS_DAYS: [7, 21, 60],
  LOW_SCORE_RETRY_DAYS: 3,
  PASS_OVERALL_MIN: 3.5,
  PASS_DIMENSION_MIN: 3,
  LOW_OVERALL_MAX: 2.5, // exclusive
  REPEAT_SNOOZE_DAYS: 1,

  // Scoring and validation
  MIN_WORDS_FOR_SCORING: 30,
  MIN_QUOTE_WORDS: 3,
  // Above this Whisper no_speech_prob a near-empty transcript is silence, not a short answer
  NO_SPEECH_PROB_SILENT: 0.6,

  // Speech metrics (estimates; never affect scores)
  PAUSE_THRESHOLD_S: 1.5,
  MIN_WINDOW_FOR_METRICS_S: 15,
  ASR_MIN_AVG_LOGPROB: -1.0,
  VAD_FRAME_MS: 50,

  // Progress
  WEAKNESS_COMPARE_WINDOW: 6,
  WEAKNESS_CHANGE_MIN_DIFF: 2 / 6,
  WEAKNESS_TREND_MIN_EVALS: 6,
  MOVING_AVG_N: 5,

  // GRE
  GRE_INTERVALS_DAYS: [1, 3, 7, 21, 45, 90],
  GRE_NEW_PER_DAY_DEFAULT: 5,
  GRE_NEW_PER_DAY_MAX: 30,
  GRE_GROUP_SIZE: 5,
  GRE_LAPSE_STEP_BACK: 2,
  GRE_LONG_TERM_MIN_DAYS: 21,

  // Storage and task recovery
  UNSELECTED_TAKE_TTL_DAYS: 7,
  ORPHAN_FILE_TTL_HOURS: 24,
  LEASE_MINUTES: 5,
  STEP_BUDGET_S: 120, // all attempts, backoffs and waits of one AI step together
  // One time budget for AI and API calls; vercel.json is pinned to these by tests/unit/timeBudget.test.ts.
  AI_ATTEMPT_TIMEOUT_S: 45, // one LLM request; capped by what is left of STEP_BUDGET_S
  API_AI_MAX_DURATION_S: 150, // Vercel maxDuration for routes that call the AI
  API_MAX_DURATION_S: 15, // Vercel maxDuration for every other route
  CLIENT_AI_TIMEOUT_S: 160, // apiFetch timeout for AI routes (> API_AI_MAX_DURATION_S)
  CLIENT_API_TIMEOUT_S: 20, // apiFetch timeout for other routes (> API_MAX_DURATION_S)
  TRANSIENT_RETRIES: 2,
  TRANSIENT_BACKOFF_S: [2, 8],
  RATE_LIMIT_MAX_WAIT_S: 30,
  EVAL_MANUAL_RETRY_MAX: 5,

  // Advice (Plan 2b subset of spec §6.7)
  ADVICE_MIN: 1,
  ADVICE_MAX: 2,
  VOCABULARY_MAX: 3, // words or phrases to learn after an answer; 0 is a normal result
  VOCABULARY_RETRY_TIMEOUT_S: 20, // finished advice must not wait long for a retry made only for the vocabulary
} as const
