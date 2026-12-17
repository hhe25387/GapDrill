# Contributing to GapDrill

## Documentation

Write repository documentation in English. Update the README or deployment guide when a change affects setup, configuration, or how people use the app.

## Independent setup

Keep GapDrill runnable by someone using their own account, data, and service configuration. Document prerequisites and environment variable names. For setup changes, follow the [local setup instructions](README.md#run-locally) in a fresh checkout using synthetic data and fake providers.

## Testing

Run `npm test` and `npm run build` for code changes. Run `npm run test:int` for database and API changes, and `npm run test:e2e` for affected browser flows, against a disposable local Supabase instance. Report what you verified and any checks that still need a real device or provider.

## Privacy

Keep credentials, personal recordings, transcripts, résumés, database exports, and instance-specific deployment settings out of commits, issues, screenshots, and test artifacts. Use placeholders in [.env.example](.env.example) and synthetic data in examples and tests. Limit browser configuration to values intended for public use, such as the Supabase URL and public client key.
