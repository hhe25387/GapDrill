# Backlog

This list carries forward the open product and release work. See the [review index](reviews/codex/README.md) for historical findings and the code revisions they cover.

## Release verification

- Verify the current personal-memory and vocabulary migrations on a hosted test project. Confirm that existing learning progress survives and verify the deployment flow before upgrading a live database.
- Test the current interview and memory flow on iPhone. Cover recording and offline upload, same-question repeats, review and correction of extracted memories, and the memory-off setting.
- Test session expiry, practice-day rollover and installed PWA updates on the target device. Preserve learning progress across reauthentication.
- Recheck expression suggestions against the synthetic vocabulary suite and review naturalness and meaning by hand. Treat retrieval recall and bilingual matching as known quality limits.

## Product follow-ups

- Improve recovery from expired sessions and incomplete evaluations without taking the user out of their current practice.
- Decide how an empty GRE schedule affects streaks. Consider a separate GRE mastery quiz that leaves the review schedule alone.
- Improve interview history and same-question comparisons before adding an expression collection and more detailed coaching.
- Evaluate whether repeat prep should include updated memories, and whether advice should surface a related example the answer omitted.
- Review device-specific settings, the app icon and read timeouts as part of release polish.

Historical implementation plans and verification logs may be available in a development checkout. Check the relevant report and current tests before treating an item as verified or expanding its scope.
