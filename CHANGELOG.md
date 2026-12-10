# Changelog

All notable changes verified in the **ResourceHub** Git history are documented in this file. Dates and commit references reflect actual repository timestamps (no speculative or backdated entries).

---

## [Unreleased]

### Repository Transformation & Governance
- Added proprietary **All Rights Reserved** [LICENSE](LICENSE) (2026) with explicit contributor attribution and pending copyright ownership confirmation notice.
- Added [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) documenting verified direct runtime and development dependency licenses across root and `client/` manifests.
- Added root governance and community files: [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [CHANGELOG.md](CHANGELOG.md), and [SUPPORT.md](SUPPORT.md).
- Added GitHub automation and community health infrastructure: `.github/workflows/ci.yml`, `.github/workflows/codeql.yml`, `.github/dependabot.yml`, `.github/CODEOWNERS`, `.github/PULL_REQUEST_TEMPLATE.md`, and `.github/ISSUE_TEMPLATE/` (`bug_report.yml`, `feature_request.yml`, `config.yml`).
- Added developer hygiene configs: `.editorconfig` and `.gitattributes` (enforcing LF line endings on source, config, and Markdown files).
- Added custom `1280x640` social preview banner (`docs/assets/resourcehub-social-preview.svg`), screenshot capture checklist (`docs/screenshots/README.md`), and structured `docs/` documentation suite (`docs/README.md`, `API_REFERENCE.md`, `DATABASE_ARCHITECTURE.md`, `DATABASE_RECOVERY.md`, `DEVELOPMENT.md`, `TESTING.md`, `SECURITY_OVERVIEW.md`, `TROUBLESHOOTING.md`, `ROADMAP.md`, `FAQ.md`, `ARCHITECTURE.md`), and upgraded `README.md`.

---

## [2.0.0-rc.2] — 2026-12-10

### Database Primary Migration & Documentation
- **`8f727b7` — MongoDB Atlas Primary Migration:** Promoted MongoDB Atlas (`resourcehub`, `DB_PRIMARY=mongodb`) to authoritative primary write owner using Mongoose ACID transactions, hydration of `RouterState`, quota-aware deferred `SyncJournal` batch sync to Cloud Firestore (`DB_SECONDARY=firestore`), and gated failover (`MODES.BLOCKED` when stale/quota-closed). Added [test/mongoPrimaryMigration.test.js](test/mongoPrimaryMigration.test.js) and [test/vivaFailoverBooking.test.js](test/vivaFailoverBooking.test.js).
- **`e4857a4`, `fd07175` — Resource Management Guide:** Added [docs/RESOURCE_MANAGEMENT.md](docs/RESOURCE_MANAGEMENT.md) covering Books, Equipment, Circulation, Waitlist, and Fines workflows (Shivani Jindal).
- **`9e73398`, `eb02736` — Visual Showcase & Academic PDF:** Upgraded `README.md` with custom SVG hero (`docs/assets/resourcehub-hero.svg`) and added project evaluation PDF under `Documentation/`.

---

## [2.0.0-rc.1] — 2026-12-09

### Security Verification, Deployment Sync & UI Defaults
- **`33807be` — Default Dark Mode:** Configured Dark Mode as the default theme for first-time visitors (`client/index.html` flash-prevention bootstrap + persistence while keeping Light/Dark toggle).
- **`8ce5a62` — Lockfile Alignment:** Synchronized `package-lock.json` cleanly for Node.js `20.x` / npm `10` Render `npm ci` builds.
- **`ad71d83` (`resourcehub-v2.0-security-verified`) — Security Dependency Patches:** Applied non-breaking lockfile security patches reducing root/client production critical vulnerabilities to **0**.
- **`5d83e12` — Deployment & Jest Docs:** Added [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and [docs/JEST_TESTING.md](docs/JEST_TESTING.md).
- **`712866a` (`resourcehub-v2.0-stable`) — Stable Checkpoint:** Verified milestone before deployment audit with Smart Library, Viva Mode, Gemini AI Assistant & Analytics, Brevo email auth, and Jest Login page suite (`TC-01`–`TC-05`).

---

## [2.0.0-alpha] — 2026-12-07

### Platform Overhaul
- **`4ce2e3b` — UI & Feature Finalization:** Finalized React 18 SPA dark glassmorphism design, Three.js `ColorBends` animated background, fixed sidebar layout, Smart Library 2,500-seat engine, QR/Code 128/RFID verification, SSE notifications, browser simulated overstay calls, and Viva Mode controls.

---

## [1.1.0] — 2026-10-27 to 2026-10-28

### React Migration & Initial MongoDB Catalog Integration
- **`08c1137`, `debdae8`, `5605cd2`:** Integrated MongoDB Atlas for catalog inventory operations with URI normalization and auto-reconnect.
- **`4f12fd1`:** Added comprehensive technical [ARCHITECTURE.md](ARCHITECTURE.md).
- **`b64f8e3`, `f715eb0`:** Enforced forced first-login password change, HTML email escaping, sync validation, and CORS configuration updates.

---

## [1.0.0] — 2026-08-23 to 2026-08-26

### Initial Release
- **`4010358`..`b67b428`:** Initial ResourceHub library and lab equipment booking release built with Express, Firestore, and initial frontend views, featuring multi-contributor modules by Sarthak Khurana, Shivani Jindal, and Sahilpreet Singh Sidhu.
