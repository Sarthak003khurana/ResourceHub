# ResourceHub 2.0 — Security Architecture & Hardening Overview

ResourceHub 2.0 applies layered controls across authentication, authorization, session state, pass cryptography, AI quotas, email templates, and database isolation. Vulnerability reporting instructions live in [../SECURITY.md](../SECURITY.md).

---

## 1. Authentication & Session Integrity

- **Password Storage:** Passwords are salted and hashed with `bcryptjs` (`^2.4.3`, cost factor `10`). Plaintext passwords and hashes are stripped from user API responses.
- **Forced First-Login Reset:** Admin-provisioned accounts receive cryptographically strong (`>= 12`-char) temporary passwords with `temporaryPasswordExpiresAt` and `mustChangePassword: true`; affected accounts are restricted from normal application APIs until rotated via `POST /api/auth/change-password`.
- **Stateless + Stateful JWT Revocation:** Session tokens are signed with `JWT_SECRET` (`7d` expiry) and carry a monotonic `tokenVersion` claim checked against the authoritative user record on every protected request (`server/middleware/auth.js`). Password rotation or admin session invalidation increments `tokenVersion` so stolen tokens stop working immediately.
- **Google Sign-In OAuth (`POST /api/auth/google`):** The browser uses Firebase Web Authentication solely to obtain an OAuth ID token (`signInWithPopup`), which the backend verifies server-side with `firebaseAuth.verifyIdToken(...)` before minting a ResourceHub session JWT.

---

## 2. Authorization & Data Access Control

- **Server-Side RBAC (`server/middleware/rbac.js`):** Enforces four distinct roles: `student`, `faculty`, `lab_manager`, and `admin`. Self-registration (`POST /api/auth/register`) explicitly blocks privilege escalation to `admin` or `lab_manager`.
- **Dual-Gate Viva Mode Authorization:** Short-duration testing bookings (0-min advance notice, 1–10 minute duration) require **both** global `testingMode.enabled === true` AND user-specific `vivaModeAccess === true` toggled by an administrator.
- **Scanner vs Auth Error Separation:** Invalid, expired, duplicate, or `NO_SHOW` QR passes presented at `/api/library/access/*` return domain-specific `4xx` errors (`400`/`404`/`409`) without emitting spurious `HTTP 401` errors that would accidentally sign out the scanning staff member.
- **Locked Direct Firestore Access ([../firestore.rules](../firestore.rules)):** Direct client reads and writes to Cloud Firestore are denied (`allow read, write: if false;`), routing all mutations safely through the authenticated Express backend.

---

## 3. Cryptography, Secrets & Injection Defenses

| Control | Implementation | Reference |
| :--- | :--- | :--- |
| **QR Gate Pass Signing** | Purpose-bound HMAC/JWT pass tokens via `QR_TOKEN_SECRET` (optional fallback `PASS_SIGNING_SECRET` / derived key in dev; distinct strong random key mandatory in production) | `libraryAccessService.js` |
| **Device Token Encryption** | Push notification tokens stored encrypted at rest using **AES-256-GCM** (`FCM_TOKEN_ENCRYPTION_KEY`, 32-character / 256-bit key) | `notificationService.js` |
| **XSS & Email HTML Escaping** | All user-controlled strings (`name`, `email`, `role`) are HTML-entity escaped before inserting into transactional HTML templates | `server/utils/email.js` |
| **CSV Formula Injection Guard** | Administrative CSV inventory & library exports neutralize spreadsheet formula prefixes (`=`, `+`, `-`, `@`) | `items.js`, `libraryAnalyticsService.js` |
| **Error & Log Redaction** | Brevo & Gemini HTTP error messages scrub API keys before logging or surfacing sanitized client errors | `email.js`, `geminiClient.js` |

---

## 4. Rate Limiting, CORS & Quota Protection

- **Endpoint Rate Limiting (`server/middleware/rateLimit.js` & route limiters):** Protects login/auth endpoints, AI chat bursts (`GEMINI_RPM_LIMIT`, `GEMINI_USER_WINDOW_LIMIT`, daily budget persistence in `ai_quota_state`), and `?refresh=true` analytics refreshes.
- **CORS Allowlisting (`server/server.js`):** In `NODE_ENV=production`, requests with browser `Origin` headers must match comma-separated entries configured in `CORS_ORIGIN`.
- **Quota Circuit Breakers:** Persistent Gemini daily budget checks (`quotaManager.js`), Brevo auth-email quota reservation (`BREVO_DAILY_BUDGET`), and Firestore `RESOURCE_EXHAUSTED` backoff (`firestoreQuota.js`).

---

## 5. Production Dependency Audit Summary (`npm audit --omit=dev`)

Following controlled dependency patching (`ad71d83` / `8ce5a62`), both root and `client/` production dependency trees report **0 critical vulnerabilities**:

| Package | Advisory Level | Scope | Architectural Mitigation in ResourceHub |
| :--- | :--- | :--- | :--- |
| `nodemailer` (`<=10.1.3`) | High (transitive dev/legacy option) | Root | Production uses `EMAIL_PROVIDER=brevo` HTTPS API; SMTP transport unused |
| `@grpc/grpc-js` (`<=1.13.5`) | High (via `firebase` web SDK) | Root / Client | Client uses only `firebase/app` + `firebase/auth` (not Firestore web SDK); backend uses newer `firebase-admin` |
| `react-router` / `react-router-dom` (`6.x`) | High / Moderate | Client | Client-side SPA only; SSR hydration/server redirect APIs are unused |

CodeQL JavaScript static analysis runs automatically via [.github/workflows/codeql.yml](../.github/workflows/codeql.yml), and Dependabot monitors root npm, `client/` npm, and GitHub Actions weekly via [.github/dependabot.yml](../.github/dependabot.yml).
