- [x] Confirm the solution and scope with the user.
- [x] Add persistent individual approval metadata and a reversible migration.
- [x] Implement exact identity preview, confirmation, revocation and audit with current super-admin checks.
- [x] Integrate local approvals with login association, refresh and local responsibilities.
- [x] Add admin interface using the existing design system and explicit identity/revocation confirmations.
- [x] Verify authorization, first login, refresh, revocation, source failures and reapproval.
- [x] Run typechecks, tests, builds, migration checks, browser QA and strict spec validation.

Validation:

- Full API suite passed: 59 suites, 661 tests, followed by passing targeted tests for the fee-boundary guard and missing/unavailable source identity (14 local-access scenarios).
- Full web suite passed: 26 suites, 103 tests.
- PostgreSQL 17: migrated a fresh isolated localhost database, verified existing member scenarios plus concurrent approval uniqueness, first-login association, local-only mandates, refresh, account revocation, reapproval and a deleted upstream identity. Migration rerun applied no further changes.
- Browser: 8 council/local-access scenarios passed, including desktop/mobile approval, persistence, confirmed revocation, missing-identity feedback and council access denial. Desktop/mobile screenshots inspected.
- API/web typechecks and production builds, changed-file ESLint/Prettier, strict OpenSpec validation and whitespace checks passed.

No real identities were approved or upstream writes performed during validation. Publishing is authorized through the repository's PR and deployment workflow. The Orgo server token must be allowed to read the exact external identity; unavailable or forbidden source reads fail safely without changing approvals.
