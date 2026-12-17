# Independent review index

The index records the scope and baseline of past Codex reviews. Dated folders contain local notes and reproduction material when present. Git ignores these folders, so a GitHub checkout can use the index without having copies of the reports.

| Date | Review | Baseline | Local folder |
| --- | --- | --- | --- |
| 2026-11-01 | Recording, practice modes, GRE retries and evaluation recovery | `42c816e` | `2026-11-01-functional-audit/` |
| 2026-11-01 | Scoring examples, fairness and calibration | `bf72c26` | `2026-11-01-scoring-calibration-review/` |
| 2026-11-02 | Formality, weakness consistency, repeat isolation and paired evaluation | `4db80a0` | `2026-11-02-formality-design-review/` |
| 2026-11-03 | Plan 2c scope, factual rewrites, old data and partial failures | `bbdf305` | `2026-11-03-plan2c-scope-review/` |
| 2026-11-03 | Interview flow and proposed material-library integration | `bbdf305` | `2026-11-03-interview-loop-explained/` |
| 2026-11-04 | Post-answer vocabulary and same-question repeats | `bbdf305` | `2026-11-04-answer-vocabulary-review/` |
| 2026-11-08 | Suggested expressions, fallback behavior and migration compatibility | `1e27b83` plus roadmap | `2026-11-08-answer-expressions-stage2-review/` |
| 2026-11-18 | Memory edits, review state, profile replacement and recovery | `7212890` plus local changes | `2026-11-18-personal-memory-review/` |
| 2026-11-19 | Memory correction, expiry and centralized review | `95a2e50` plus local changes | `2026-11-19-memory-bias-guards-review/` |

Open the related report when available and compare its findings with current code. Write new reports under `YYYY-MM-DD-topic/README.md` and put any synthetic reproductions in its `repro/` directory. Add the date, change and verification evidence to the original report when handling a finding. Keep the original evidence and mark a fix as verified after checking the expected behavior.
