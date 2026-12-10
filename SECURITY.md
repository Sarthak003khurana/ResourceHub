# Security Policy

## 1. Supported Versions

| Version / Branch | Support Status | Notes |
| :--- | :--- | :--- |
| `resourcehub-v2.0` | Supported | Active ResourceHub 2.0 release branch with security updates |
| `main` (`ad71d83` / `712866a` tags) | Frozen Checkpoint | Audited historical v2.0 baseline; new fixes land on `resourcehub-v2.0` |
| `v1.x` / legacy `preserved-main` | Unsupported | Superseded by ResourceHub 2.0 |

---

## 2. Reporting a Vulnerability

**Do not disclose unpatched security vulnerabilities in public GitHub Issues, Discussions, or Pull Requests.**

If you discover a potential vulnerability—such as authentication/RBAC bypass, QR credential forgery, secret exposure, injection, cross-site scripting (XSS), race-condition double-booking, or misconfigured production access—please report it privately using one of these channels:

1. **GitHub Private Vulnerability Reporting (Preferred):**
   Navigate to the repository **Security** tab → **Advisories** → **Report a vulnerability** on [`Sarthak003khurana/ResourceHub`](https://github.com/Sarthak003khurana/ResourceHub/security/advisories).
2. **Direct Maintainer Contact:**
   Contact project maintainer **`@Sarthak003khurana`** privately via GitHub profile messaging if Private Vulnerability Reporting is temporarily unavailable.

### What to Include in Your Report

- Affected endpoint, file path, route, or React component.
- Step-by-step reproduction instructions (against a local isolated instance only).
- Proof-of-concept payload or curl trace (with any tokens/secrets redacted).
- Impact assessment (e.g., privilege escalation, data exposure, quota bypass).

### Response Timeline Targets

- **Acknowledgment:** Within **48 hours** of receipt.
- **Initial Triage & Severity Assessment:** Within **5 business days**.
- **Patch & Coordinated Disclosure:** Patches are validated locally and in CI before public changelog/advisory publication.

---

## 3. Responsible Testing Boundaries (No Production Targeting)

Do **NOT** perform vulnerability scanning, load flooding, brute-force testing, quota exhaustion probes, or destructive mutations against:
- Live frontend: `https://resourcehub-sarthak.vercel.app`
- Live backend: `https://resourcehub-batr.onrender.com`
- Production MongoDB Atlas cluster (`resourcehub`)
- Production Firebase project (`resourcehub-9ebef`) or archived project (`liberary-manager`)

All security testing must target an isolated local checkout using `.env` placeholders and the Firestore Emulator / isolated staging MongoDB database.

---

## 4. Built-In Security Controls

ResourceHub 2.0 enforces multiple defense-in-depth controls (see [docs/SECURITY_OVERVIEW.md](docs/SECURITY_OVERVIEW.md) for full details):
- **Session & Password Security:** `bcryptjs` password hashing, temporary password expiration (`temporaryPasswordExpiresAt`), mandatory first-login reset (`mustChangePassword`), and stateless + database-backed `tokenVersion` JWT revocation (`7d` TTL).
- **Google OAuth Verification:** Client Firebase ID tokens verified server-side via Firebase Admin SDK (`firebaseAuth.verifyIdToken`).
- **Role-Based Access Control:** Server-side `allowRoles(...)` middleware enforcing `student`, `faculty`, `lab_manager`, and `admin` scopes; Firestore Client SDK rules deny all direct client reads/writes (`firestore.rules`).
- **Credential Signing & Encryption:** Signed QR gate passes (`QR_TOKEN_SECRET` / fallback `PASS_SIGNING_SECRET` / `JWT_SECRET` — distinct `QR_TOKEN_SECRET` required in production) and AES-256-GCM encryption for stored notification device tokens (`FCM_TOKEN_ENCRYPTION_KEY`).
- **Abuse & Quota Protection:** Rate limiters on auth, AI chat (`GEMINI_RPM_LIMIT`, `GEMINI_DAILY_BUDGET`), scanner verification, and analytics refresh, plus Brevo HTTPS API quota/HTML-escaping protection and CORS allowlisting in production.

---

## 5. Dependency Vulnerability Status

- Root and client production dependency trees (`npm audit --omit=dev`) report **0 critical** vulnerabilities following controlled lockfile patching (`ad71d83` / `8ce5a62`).
- Remaining non-blocking high/moderate advisories (which require SemVer-major framework migrations or depend on specific unused code paths such as SSR React Router, legacy Gmail SMTP transport, or web Firestore SDK) are documented transparently with configuration assumptions in [docs/SECURITY_OVERVIEW.md](docs/SECURITY_OVERVIEW.md) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
- Automated weekly dependency alerts and GitHub CodeQL JavaScript scanning are configured via [.github/dependabot.yml](.github/dependabot.yml) and [.github/workflows/codeql.yml](.github/workflows/codeql.yml).
