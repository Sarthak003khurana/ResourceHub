# Support & Evaluation Guide

Welcome to **ResourceHub 2.0** support resources. Before opening an issue, please review the documentation and checklists below.

---

## 1. Documentation Resources

| Need | Resource |
| :--- | :--- |
| Documentation Portal | [docs/README.md](docs/README.md) |
| Architecture & Flows | [ARCHITECTURE.md](ARCHITECTURE.md) & [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Local Setup & Env Vars | [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) |
| Database Topology (MongoDB Primary + Firestore Secondary) | [docs/DATABASE_ARCHITECTURE.md](docs/DATABASE_ARCHITECTURE.md) & [docs/DATABASE_RECOVERY.md](docs/DATABASE_RECOVERY.md) |
| REST API & SSE Endpoints | [docs/API_REFERENCE.md](docs/API_REFERENCE.md) & [ResourceHub_Postman_Collection.json](ResourceHub_Postman_Collection.json) |
| Automated Testing & Academic Evaluation | [docs/TESTING.md](docs/TESTING.md) & [docs/JEST_TESTING.md](docs/JEST_TESTING.md) |
| Production Deployment (Vercel + Render) | [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) |
| Common Issues & Debugging | [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) & [docs/FAQ.md](docs/FAQ.md) |

---

## 2. How to Get Help

- **Questions & Academic Evaluation Help:** Open an issue or reach out via GitHub repository discussions/issues, clearly describing your setup (Node.js version, OS, local emulator vs isolated staging DB).
- **Bug Reports:** Use the structured [Bug Report Issue Form](.github/ISSUE_TEMPLATE/bug_report.yml) so maintainers have reproduction steps, component/route context, and sanitized console/API logs.
- **Feature Proposals:** Use the [Feature Request Form](.github/ISSUE_TEMPLATE/feature_request.yml).
- **Security Vulnerabilities:** **Never post security issues publicly.** Follow [SECURITY.md](SECURITY.md) to report privately.

---

## 3. Issue Submission Checklist

When requesting support or filing a bug:
- Mask or remove all secrets (`JWT_SECRET`, `GEMINI_API_KEY`, `BREVO_API_KEY`, `MONGODB_URI`, service account JSON, Bearer tokens, and user passwords).
- Mask personal emails or institutional IDs in screenshots or logs.
- State the exact branch/commit (`git rev-parse --short HEAD`), Node.js version (`node -v`), and active database configuration (`DB_PRIMARY` mode).
- Reproduce against local isolated dependencies before assuming a hosted failure.
