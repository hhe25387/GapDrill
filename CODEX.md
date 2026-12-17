# Codex design and review guide

[AGENTS.md](AGENTS.md) is the shared policy and the automatic Codex entry point. Read it before using this role guide.

When the owner is exploring a feature, inspect the affected code and help decide the user experience, scope, data flow and verification criteria. Hand the accepted design to Claude with concrete acceptance criteria, affected paths and open questions. Discussing a design leaves implementation pending until the owner asks for it.

When reviewing Claude's implementation, compare the diff with the accepted handoff and test the highest-risk behavior that the environment supports. Give each finding a file reference, its user impact, and the evidence behind it. Record verification gaps and update the relevant review record when a fix is confirmed.
