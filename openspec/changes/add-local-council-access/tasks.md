- [x] Identify existing council mandates and inconsistent authorization checks.
- [x] Prepare the proposal and acceptance scenarios.
- [x] Confirm who can change council membership and approve the proposal.
- [x] Introduce a shared current council-access decision with revocation and provenance.
- [x] Apply council access to operational API guards and service checks across modules.
- [x] Add the council management page, navigation, and authorized mandate operations.
- [x] Verify module access, expiry, revocation, independent rights, and audit behavior.
- [x] Run API/web checks and browser verification.

Validation: full API suite passed (58 suites, 646 tests), followed by the finance suite with the additional council-review scenario (4 tests). Full web suite passed (26 suites, 103 tests) with `--maxWorkers=2`; the unrestricted parallel run initially timed out in an unrelated PWA test and its dependent cleanup. Council browser suite passed (4 desktop/mobile and access-control scenarios). API/web production builds and typechecks, changed-file ESLint/Prettier, OpenSpec strict validation and diff whitespace checks passed. The PostgreSQL smoke fixture now registers the mandate entity; that smoke was not run because no local test PostgreSQL was listening. No production changes have been applied.
