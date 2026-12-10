# Contributing to ResourceHub 2.0

Thank you for your interest in **ResourceHub 2.0**.

> **Proprietary License Notice:** ResourceHub 2.0 is proprietary software governed by [LICENSE](LICENSE) (All Rights Reserved). Contributions are accepted from project team members, invited collaborators, and approved contributors. All accepted contributions remain subject to the repository's proprietary licensing terms unless a separate written agreement states otherwise. By opening a Pull Request, you confirm that your submission is original work (or properly attributed third-party code compatible with [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)) and may be maintained within ResourceHub 2.0.

All participants must follow the [Code of Conduct](CODE_OF_CONDUCT.md).

---

## 1. Repository Branching Model

| Branch | Role | Target for PRs |
| :--- | :--- | :--- |
| `resourcehub-v2.0` | Active production & release branch | Feature/fix PRs for ResourceHub 2.0 |
| `main` | Stable repository baseline checkpoint | Coordinated milestone syncs only (do not force-merge casually) |
| `feat/<scope>` | New feature or capability | Merge into `resourcehub-v2.0` |
| `fix/<scope>` | Bug fix or regression patch | Merge into `resourcehub-v2.0` |
| `docs/<scope>` | Documentation, README, or asset improvements | Merge into `resourcehub-v2.0` |
| `security/<scope>` | Dependency or security hardening patches | Coordinated review + verification |

Never force-push (`git push --force`) or rewrite shared history on `resourcehub-v2.0` or `main`.

---

## 2. Commit Message Convention

We follow [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>(<optional-scope>): <imperative concise summary>
```

Common types:
- `feat:` — New user-facing capability or endpoint
- `fix:` — Bug fix or reliability correction
- `docs:` — Documentation, architecture, or governance updates
- `test:` — Test additions or fixes (no production logic changes)
- `security:` — Vulnerability fixes, secret redaction, auth/RBAC hardening
- `refactor:` — Code cleanup without changing observable behavior
- `chore:` — Tooling, CI workflows, or configuration maintenance

Examples:
- `feat(library): add waitlist hold expiration countdown`
- `fix(scanner): separate QR pass validation errors from JWT auth expiry`
- `docs(api): document /api/admin/database failover responses`

---

## 3. Coding & Formatting Standards

- **Runtime & Module Split:**
  - **Backend (`server/`):** Node.js `20.x`, CommonJS (`require` / `module.exports`).
  - **Frontend (`client/`):** React `18.3.1` + Vite `5.4.11` ESM (`import` / `export`), Tailwind CSS `3.4.17`.
- **Line Endings & Editor Settings:**
  - Obey [.editorconfig](.editorconfig) (`utf-8`, 2-space indentation, trimmed trailing whitespace, final newline).
  - Obey [.gitattributes](.gitattributes) — keep LF (`\n`) line endings on `.js`, `.jsx`, `.json`, `.yml`, and `.md` files (note that `test/brevoEmailAuth.test.js` explicitly inspects `server/routes/auth.js` formatting expectations).
- **Database Ownership Rules:**
  - Route application data operations through `server/services/unifiedRepository.js` and `server/services/databaseRouter.js` — never bypass write ownership with ad-hoc direct writes to secondary Firestore (`DB_PRIMARY=mongodb`).
  - Wrap multi-collection capacity/booking updates in `runUnifiedTransaction(...)`.
- **Zero Secrets Policy:**
  - Never commit `.env`, `.env*.local`, `firebase-service-account*.json`, database backups (`server/data/backups/`), API keys, JWT secrets, or real institutional user PII/passwords.
  - Use synthetic placeholders (`example.edu`, `replace-with-...`) in documentation, examples, and tests.

---

## 4. Development & Verification Workflow

Before opening a Pull Request:

1. **Use an isolated environment:** Point tests to `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080` or an isolated staging MongoDB database—never run automated test mutations against production MongoDB (`resourcehub`) or production Firebase (`resourcehub-9ebef`).
2. **Run Jest suites (UI + isolated backend auth):**
   ```bash
   npm run test:jest
   ```
3. **Run Node.js backend & integration tests:**
   ```bash
   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node --test --test-concurrency=1 test/*.test.js
   ```
   *(Windows PowerShell: `$env:FIRESTORE_EMULATOR_HOST="127.0.0.1:8080"; node --test --test-concurrency=1 test/*.test.js`)*
4. **Verify frontend production build:**
   ```bash
   npm run build
   ```
5. **Confirm clean diff & secret hygiene:** Review `git status` and `git diff` carefully to ensure no unintended artifacts, lockfile churn, or secrets are staged.

For full local setup instructions, see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) and [docs/TESTING.md](docs/TESTING.md).

---

## 5. Governance Note on `CODEOWNERS`

The [.github/CODEOWNERS](.github/CODEOWNERS) file documents suggested reviewers per subsystem. In GitHub, `CODEOWNERS` alone **does not enforce merge approvals or restrict repository write access** unless repository branch protection rules (requiring code-owner review) are enabled by the repository administrator.
