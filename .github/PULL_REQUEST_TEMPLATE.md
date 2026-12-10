## Summary

<!-- Describe what this Pull Request changes, the problem it solves, and the affected modules. -->

Related Issue: #

---

## Type of Change

- [ ] Bug fix (non-breaking change addressing an issue or regression)
- [ ] Feature (new user-facing capability or endpoint)
- [ ] Security hardening or dependency patch
- [ ] Documentation, README, CI, or repository governance update
- [ ] Refactor or maintenance task (no functional behavior change)

---

## Affected Areas

- [ ] Frontend (`client/`) — UI, theme, Smart Library, Catalog, Admin views
- [ ] Backend (`server/`) — API routes, services, scheduler, SSE
- [ ] Database Routing (`MongoDB Primary` / `Firestore Secondary` / `SyncJournal`)
- [ ] AI / Email (`Gemini` / `Brevo`)
- [ ] Tests (`jest/` / `test/`) or CI (`.github/`)
- [ ] Documentation (`README.md`, `docs/`, `ARCHITECTURE.md`)

---

## Verification Checklist

- [ ] Tested strictly against **local Firestore Emulator** or an **isolated staging database** (never live production DBs).
- [ ] Verified Jest test suite passes (`npm run test:jest`).
- [ ] Verified Node.js backend test suite executed (`FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node --test --test-concurrency=1 test/*.test.js`).
- [ ] Verified frontend production build completes (`npm run build`).
- [ ] Confirmed LF line endings (`\n`) preserved across edited code/config/markdown files.
- [ ] Confirmed **no secrets, API keys, `.env`, service-account JSONs, PII, or unredacted screenshots** are included.
- [ ] Confirmed this submission complies with [CONTRIBUTING.md](../CONTRIBUTING.md) and proprietary [LICENSE](../LICENSE) terms.

---

## Testing Evidence

<!-- Paste exact commands run and observed pass/fail summary here. -->
