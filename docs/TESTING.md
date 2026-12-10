# ResourceHub 2.0 — Automated Testing & Verification Guide

> For step-by-step academic viva instructions on the 5 Login page functional tests, also see [JEST_TESTING.md](JEST_TESTING.md).

---

## 1. Test Architecture Overview

ResourceHub 2.0 separates automated tests across two complementary runners configured in [../package.json](../package.json) without touching production databases or sending live transactional emails:

| Runner | Location | Test Scope | Verified Count |
| :--- | :--- | :--- | :---: |
| **Jest + React Testing Library (`jsdom`)** | `jest/Login.test.jsx` | Login form validation, admin/student redirects, wrong password, unregistered email toggle (`TC-01`–`TC-05`) | **5** |
| **Jest (Node isolated mock environment)** | `jest/authBackend.test.js` | Real `bcryptjs` password hashing/verification, `tokenVersion` JWT revocation, `admin` RBAC enforcement | **3** |
| **Node.js Built-in Runner (`node --test`)** | `test/*.test.js` (`41` suites) | Auth/security, Brevo email escaping & adapters, equipment conflict detection, fine calculations, Smart Library concurrency, QR/Code 128/RFID access, scheduler & outbox workers, simulated calls, Gemini tools/analytics, MongoDB primary migration & failover regressions | **182** |
| **Combined Unique Automated Tests** | Both runners (`8 + 182`) | Full project automated verification suite | **190** |

### Live Baseline Note (`2026-12-10`)
- Running under `node --test --test-concurrency=1 test/*.test.js` with `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080` after the MongoDB-primary cutover recorded **`8 / 8` Jest tests passing** and **`181 / 182` Node.js tests passing** (`189 / 190` combined passing).
- One existing scenario in `test/stage3bRapidSession.test.js:180` (`should run complete 2-min Book Now -> check-in -> reminders -> expiry -> 15s overstay -> simulated call -> checkout`) failed assertion `0 !== 1` (`callNotifs.length`) under post-migration repository mocks while `test/stage2dNotifications.test.js`, `test/vivaNotificationsAndCalls.test.js`, and `test/vivaFailoverBooking.test.js` passed cleanly. Per pre-deployment freeze rules, test and application code were left unmodified rather than loosening assertions.

---

## 2. Running Tests Locally

### Run All Jest Tests (UI + Backend Auth/RBAC)
```bash
npm run test:jest
```

### Run Only the 5 Login Page Functional Tests (`TC-01`–`TC-05`)
```bash
npm run test:login
```

### Generate Jest Code Coverage Report (`coverage/`)
```bash
npm run test:coverage
```

### Run Node.js Backend & Regression Test Suites
**Windows PowerShell:**
```powershell
$env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080"
node --test --test-concurrency=1 test/*.test.js
```

**macOS / Linux Bash:**
```bash
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node --test --test-concurrency=1 test/*.test.js
```

> **Important Line-Ending Note:** `test/brevoEmailAuth.test.js` asserts formatting invariants on `server/routes/auth.js` and expects **LF (`\n`)** line endings. [.gitattributes](../.gitattributes) enforces LF checkouts across platforms to prevent false Windows CRLF failures.

---

## 3. Continuous Integration Parity

GitHub Actions ([../.github/workflows/ci.yml](../.github/workflows/ci.yml)) executes on pushes and pull requests to `resourcehub-v2.0` and `main` using Node.js `20.x`, synthetic test environment variables (`NODE_ENV=test`, synthetic `JWT_SECRET`, `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080`), tracked-secret checks, JSON validation, `npm run test:jest`, `npm run build`, and `node --test --test-concurrency=1 test/*.test.js`.

---

## 4. Planned UI Expansion (Explicitly Pending)

While backend API/service coverage for Smart Library, Viva Mode, and Book/Equipment Management is already thoroughly exercised inside `test/*.test.js`, **dedicated React Testing Library (`jest/*.test.jsx`) component suites** for `SmartLibraryPage` and Book Management pages are listed on the [Roadmap](ROADMAP.md) as planned work.
