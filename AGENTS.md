# GapDrill engineering guide

[README.md](README.md) describes the product, architecture and local setup. Check [the backlog](docs/BACKLOG.md) and [the review index](docs/reviews/codex/README.md) for the area you are changing. Verify historical findings against current code and open any related local report when available.

See [CODEX.md](CODEX.md) for design and review and [CLAUDE.md](CLAUDE.md) for implementation.

## Design and implementation workflow

1. **Design with Codex.** For work that changes product behavior, the owner and Codex agree on the user flow, scope, failure states and acceptance criteria. Codex checks the relevant code, migrations and tests and records open decisions.
2. **Hand off to Claude.** Keep the handoff in the related issue or design note. Include the goal, affected paths, existing contracts, acceptance criteria, verification commands and any migration, rollout or data-handling requirements. Resolve product decisions that affect implementation before coding.
3. **Implement and verify.** Claude follows the agreed scope, preserves existing Git changes and runs the checks relevant to the feature. Record the changed paths, test results and anything that still needs a device, hosted environment or owner decision.
4. **Review with Codex.** Review the implementation against the agreed criteria and report actionable findings with file references and observed or expected behavior. Record fixes and verification in the originating report while preserving its findings. The owner can assign any role explicitly, and a scoped fix can use the same workflow in a single change.

## Shared product and repository sync

- Maintain one implementation for shared functionality. After verifying a general feature or fix, sync it to both the private development repository and the public GapDrill repository. Include the migrations, configuration examples, tests and documentation it needs. Transfer reviewed changes into a separate public checkout and commit them on its own history.
- Keep public repository documentation in English, including the README, setup and deployment instructions, contributor guides and release notes. Keep setup instructions current so anyone can run their own instance with their own account, data and service configuration. Verify changes to first-run setup from a clean checkout with synthetic data and fake providers.
- Keep the owner's personal data, provider credentials and instance-specific deployment settings in the owner's environment and out of both repositories. Use `.env.example` for placeholder configuration, and use synthetic data for shared fixtures, screenshots and examples. Only the Supabase URL and public client key belong in browser-facing configuration.

## Full-stack conventions

- Keep view state and user interactions in `src/`, request boundaries in `api/`, server logic in `server/`, and cross-runtime schemas and rules in `shared/`.
- Preserve browser storage keys, routes, API contracts and saved data unless the approved scope includes a migration. Use a new forward migration for a database change and check row-level access, retries and partial failures where relevant.
- Keep rubric scoring independent of personal memory. Test question and advice changes separately from scoring, using the relevant synthetic eval fixtures when prompt behavior changes.
- Keep secrets, recordings, transcripts, resumes, database exports and private notes out of commits, test traces, screenshots and issue text. Put local material in `private/` and environment values in ignored env files.

## Verification

Run `npm test` and `npm run build` for code changes. Use `npm run test:int` for database, RPC or API behavior and `npm run test:e2e` for browser flows, against disposable local Supabase data. Use fake providers by default. Record which checks ran and reserve real-provider, device and hosted verification for the changes that need them.
