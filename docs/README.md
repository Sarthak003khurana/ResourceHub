# ResourceHub 2.0 Documentation Hub

Welcome to the central technical documentation portal for **ResourceHub 2.0**. Every document here reflects verified architecture, routes, tests, and deployment configurations present in the repository.

---

## Core Documentation Index

| Category | Document | Scope |
| :--- | :--- | :--- |
| **Overview & Hub** | [../README.md](../README.md) | Product showcase, architecture diagrams, API summary, setup & roadmap |
| **System Architecture** | [ARCHITECTURE.md](ARCHITECTURE.md) | Frontend SPA, Express REST/SSE layers, service modules & RBAC overview |
| **Full Engineering Manual** | [../ARCHITECTURE.md](../ARCHITECTURE.md) | Detailed v1–v2 architecture reference, ERDs & change notes |
| **Database Topology** | [DATABASE_ARCHITECTURE.md](DATABASE_ARCHITECTURE.md) | MongoDB Atlas primary, Firestore secondary, `SyncJournal` & circuit breaker |
| **Backup & Recovery** | [DATABASE_RECOVERY.md](DATABASE_RECOVERY.md) | Controlled failover, reconciliation, backups & write-freeze cutover runbook |
| **REST & SSE API** | [API_REFERENCE.md](API_REFERENCE.md) | Complete verified endpoints across all 12 route modules + synthetic JSON payloads |
| **Resource Management** | [RESOURCE_MANAGEMENT.md](RESOURCE_MANAGEMENT.md) | Books, single-unit lab equipment, borrowing/returning, waitlist & fines |
| **Local Development** | [DEVELOPMENT.md](DEVELOPMENT.md) | Prerequisites, environment placeholders, Firestore Emulator & Vite dev setup |
| **Testing & QA** | [TESTING.md](TESTING.md) | Automated Jest (`8` tests) & Node.js (`182` tests across `41` suites) reference |
| **Jest Academic Evaluation** | [JEST_TESTING.md](JEST_TESTING.md) | Dedicated 5 Login Page Jest test cases (`TC-01`–`TC-05`) & viva guide |
| **Production Deployment** | [DEPLOYMENT.md](DEPLOYMENT.md) | Vercel SPA + Render API, env vars, CORS, Brevo IP rules & free-tier caveats |
| **Security & Hardening** | [SECURITY_OVERVIEW.md](SECURITY_OVERVIEW.md) | Auth, JWT `tokenVersion`, QR signatures, FCM encryption & dependency audit summary |
| **Operations & Support** | [TROUBLESHOOTING.md](TROUBLESHOOTING.md) | Verified fixes for quota exhaustion, CRLF checks, CORS, scanner & SSE issues |
| **Product Roadmap** | [ROADMAP.md](ROADMAP.md) | Implemented features vs in-progress items vs unimplemented long-term hardware/mobile scope |
| **FAQ** | [FAQ.md](FAQ.md) | Architectural rationale, interview talking points & licensing clarifications |
| **Postman Collection** | [../ResourceHub_Postman_Collection.json](../ResourceHub_Postman_Collection.json) | Importable REST API workspace for manual testing |

---

## Governance & Legal Documents (Repository Root)

- [../LICENSE](../LICENSE) — Proprietary software license (**All Rights Reserved**, 2026)
- [../THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) — Open-source dependency license summary
- [../CONTRIBUTING.md](../CONTRIBUTING.md) — Branch model, commit conventions & verification checklist
- [../SECURITY.md](../SECURITY.md) — Responsible vulnerability disclosure & prohibited targets
- [../CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md) — Community behavior and moderation standards
- [../CHANGELOG.md](../CHANGELOG.md) — Verified Git release and checkpoint history
- [../SUPPORT.md](../SUPPORT.md) — Evaluation assistance and issue-filing guidelines
