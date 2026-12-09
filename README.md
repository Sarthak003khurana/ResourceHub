# ResourceHub 2.0 — Smart Library & Lab Equipment Management System

ResourceHub 2.0 is a full-stack, role-based academic resource management platform built for universities and technical institutions. It unifies physical library seat management, book circulation, laboratory equipment scheduling, AI-assisted booking and analytics, real-time notifications, and dual-database failover under a single web application.

For detailed system design, sequence diagrams, and API specifications, see [ARCHITECTURE.md](ARCHITECTURE.md). For production deployment steps, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). For Jest UI and backend authentication testing, see [docs/JEST_TESTING.md](docs/JEST_TESTING.md).

---

## 1. Problem Statement

Academic institutions frequently manage library seating, physical book inventories, and shared laboratory equipment through disconnected tools, spreadsheets, or manual registers. Common operational issues include:

- Concurrent booking conflicts and oversubscribed equipment slots or book copies.
- Lack of real-time seat occupancy tracking, entry verification, and overstay enforcement.
- Manual user onboarding and delayed credential delivery.
- Static reporting dashboards that provide raw counts without structured trend interpretation or demand context.
- Single-database outages interrupting active circulation and reservation workflows.

## 2. Project Objectives

- Provide a unified, role-based web platform for `student`, `faculty`, `lab_manager`, and `admin` users.
- Enforce atomic capacity and inventory checks on seat reservations, book loans, and equipment time slots.
- Support verifiable QR gate passes, Code 128 barcode circulation, and optional RFID tag simulation/verification.
- Deliver real-time session reminders, expiry alerts, and browser-based simulated incoming overstay calls via Server-Sent Events (SSE).
- Integrate Google Gemini for natural-language reservation assistance (with explicit two-step confirmation) and structured analytics verified against authoritative database metrics.
- Maintain Cloud Firestore as the primary database with MongoDB Atlas replication, a synchronization journal, and controlled failover.

---

## 3. Major Features

### Administrator & Student Functionality
- **Role-Based Access Control (RBAC)**: Enforced across backend middleware and protected frontend routes (`student`, `faculty`, `lab_manager`, `admin`).
- **Account Provisioning & Onboarding**: Administrators can create user accounts with cryptographically generated temporary passwords (`mustChangePassword: true` with expiry) and send onboarding credentials via Brevo.
- **Google Sign-In & Local Auth**: Supports email/password login (`bcryptjs` + signed JWT with `tokenVersion` revocation) and Google Sign-In via Firebase Authentication.
- **Book & Equipment Management**: Multi-copy book inventory, Open Library ISBN lookup, bulk CSV/JSON catalog import, CSV export, and 14-day single-unit laboratory equipment scheduling with interval collision checks.
- **Priority Waitlist & Fine Ledger**: Weighted waitlist scoring (role, reliability score, urgency, wait time) and automated late/condition-damage fine calculation.

### Smart Library, Seat Reservations & Gate Verification
- **Seat Reservations & Real-Time Availability**: Interval-based capacity engine (2,500-seat configurable capacity) with atomic reservation creation, live vacancy updates over SSE, and extension support.
- **QR Gate Passes**: Signed QR tokens generated per eligible booking, validated at the administrator Gate Scanner (`POST /api/library/scan` / gate endpoints) with atomic check-in, duplicate-scan protection, entry-grace enforcement, and automatic `NO_SHOW` scheduling.
- **Barcode & RFID Support**: Code 128 barcode generation and scanning (`@zxing/browser` + `jsbarcode`) for staff-assisted book circulation and copy tracking, alongside RFID registration/verification endpoints (`ALLOW_RFID_SIMULATOR`).

### Real-Time Notifications & Simulated Incoming Calls
- **Persistent Notification Outbox & SSE**: Background scheduler (`librarySchedulerService`) and delivery worker (`notificationDeliveryService`) process booking confirmations, entry notices, expiry reminders, overstay warnings, and checkout confirmations, pushing live updates to authenticated user sessions over SSE.
- **Simulated Incoming Calls**: When a checked-in session expires and its overstay grace period elapses without checkout or extension, the backend emits an overstay call event over SSE. The frontend renders an interactive simulated incoming-call overlay with browser ringtone playback and Web Speech API voice announcements. *Note: These are browser-based simulated alerts for demonstration and overstay notification, not PSTN/carrier telephone calls.*

### Viva Mode (Rapid Session Testing Mode)
- **Dual-Gate Authorization**: Requires both **Global Viva Mode** enabled by an administrator on `/library` and individual `vivaModeAccess` permission granted to a student on `/admin/users` (propagated in real time via `USER_PERMISSIONS_UPDATED` SSE events without requiring logout/refresh).
- **Configurable Rapid Timings**: Supports `0`-minute advance booking (`Book Now`, `+1 min`, `+2 min`), short durations (`1`, `2`, `3`, `5`, `10` minutes), configurable entry/overstay grace windows, short reminders, automatic simulated overstay calls, and external email suppression during rapid Viva tests.

### Gemini AI Chatbot & Gemini-Powered Analytics
- **ResourceHub AI Chatbot**: Uses `@google/genai` function-calling tools to search resources, check seat availability, inspect effective booking policies (Normal vs. Viva Mode), and propose reservations/extensions using a two-step user confirmation workflow.
- **Gemini-Powered System Analytics**: Analyzes aggregated database records (catalog items, active loans, overdue penalties, fines collected, top borrowed resources, category utilization, overdue trends) to produce structured insights validated deterministically against database totals, falling back cleanly if Gemini is unavailable.
- **AI Seat Demand & Availability Analysis**: Evaluates historical non-Viva library bookings. Rapid Viva Mode sessions are excluded from demand forecasting, and when fewer than 5 genuine historical bookings exist, the system explicitly flags insufficient historical data rather than fabricating demand predictions.

### Dual-Database Architecture, Failover & Transactional Email
- **Firestore Primary + MongoDB Secondary**: Cloud Firestore serves as the primary application store across audited collections, synchronized to MongoDB Atlas (`resourcehub` database) via a durable synchronization journal (`unifiedRepository`, `syncService`, `databaseRouter`).
- **Controlled Failover**: Transitions to `DEGRADED_MONGODB` if Firestore becomes unavailable or hits quota exhaustion, queueing writes and blocking unsafe failback until pending synchronization operations are reconciled.
- **Brevo Transactional Email**: Primary email adapter using Brevo's HTTPS API with HTML entity escaping, rate-limit/timeout handling, daily quota protection, and API key redaction in logs.

---

## 4. Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 18, Vite 5, React Router 6, Tailwind CSS 3, Chart.js, Lucide React, Axios, `@zxing/browser`, `qrcode`, `jsbarcode`, Three.js (`ColorBends` background) |
| **Backend** | Node.js (20.x target / tested on 24.x), Express 4, `jsonwebtoken`, `bcryptjs`, `multer`, Server-Sent Events (SSE) |
| **Databases** | Google Cloud Firestore (`firebase-admin`), MongoDB Atlas (`mongoose` 9) |
| **AI & Email** | Google Gemini (`@google/genai`), Brevo HTTPS API (optional Resend / Nodemailer adapters) |
| **Testing** | Node.js built-in test runner (`node --test`), Jest 30, React Testing Library (`@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`) |
| **Deployment** | Vercel (Frontend SPA), Render (Backend Node.js Web Service) |

---

## 5. System Architecture

```mermaid
flowchart TB
    Client["React 18 SPA (Vercel / Vite)"]
    Auth["Firebase Auth (Google Sign-In)"]
    API["Express REST & SSE Server (Render / Node.js)"]
    Scheduler["Library Session Scheduler & Delivery Worker"]
    Router["Database Router & Unified Repository"]
    Firestore["Google Cloud Firestore (Primary)"]
    Mongo["MongoDB Atlas - resourcehub (Secondary Replica / Failover)"]
    Gemini["Google Gemini API (@google/genai)"]
    Brevo["Brevo Transactional Email API"]

    Client -->|"HTTPS REST + Bearer JWT"| API
    Client -->|"Authenticated SSE Stream"| API
    Client -->|"Popup OAuth Token"| Auth
    API -->|"Verify ID Token"| Auth
    API --> Router
    Scheduler --> Router
    Scheduler -->|"SSE Events / Overstay Call"| API
    Router -->|"Primary Reads & Writes"| Firestore
    Router -->|"Sync Journal & Failover"| Mongo
    API -->|"Chatbot Tools & Analytics"| Gemini
    API -->|"Onboarding & Alerts"| Brevo
```

---

## 6. Project Folder Structure

```text
library-management-system/
├── client/                     # React 18 + Vite frontend SPA
│   ├── public/                 # Static assets & SPA fallback redirects
│   ├── src/
│   │   ├── components/         # UI components (scanner, notifications, call overlay, layout)
│   │   ├── context/            # AuthContext, NotificationContext, ToastContext
│   │   ├── layouts/            # AppLayout with fixed sidebar & ColorBends background
│   │   ├── pages/              # Student & Admin pages (SmartLibrary, AdminUsers, GateScanner, etc.)
│   │   └── services/           # API client (api.js) and Firebase client initialization
│   ├── .env.example
│   └── package.json
├── server/                     # Node.js + Express backend
│   ├── middleware/             # Auth (JWT + tokenVersion), RBAC, rate limiting, logging, errors
│   ├── models/                 # Mongoose schemas for MongoDB mirror & failover
│   ├── routes/                 # auth, items, reservations, waitlist, fines, analytics, library, notifications, assistant, circulation, adminDb, mongoDemo
│   ├── services/               # unifiedRepository, databaseRouter, libraryService, scheduler, delivery, AI services
│   ├── scripts/                # Migration & maintenance utilities
│   ├── utils/                  # Email adapters (Brevo), QR/barcode token helpers
│   ├── firebase.js             # Firebase Admin initialization
│   ├── mongodb.js              # MongoDB Atlas connection manager
│   └── server.js               # Express entry point
├── jest/                       # Jest test suites (Login.test.jsx, authBackend.test.js)
├── test/                       # Node.js built-in test runner suites (39 suites, 176 tests)
├── docs/                       # JEST_TESTING.md, DEPLOYMENT.md
├── scripts/                    # Local emulator seed & dev helpers
├── .env.example                # Backend environment placeholder template
├── ARCHITECTURE.md             # Detailed technical architecture documentation
├── firestore.rules             # Cloud Firestore security rules
├── firestore.indexes.json      # Cloud Firestore composite indexes
├── vercel.json                 # Vercel SPA rewrite configuration
└── package.json
```

---

## 7. Local Installation & Environment Setup

### Prerequisites
- Node.js `20.x` or compatible LTS/current runtime (`npm` included)
- Firebase project with Cloud Firestore enabled and service account JSON
- MongoDB Atlas cluster URI (for secondary replication/failover)
- Google Gemini API key and Brevo API key (for AI and email features)

### Setup Steps
1. **Install dependencies**:
   ```bash
   npm ci
   npm --prefix client ci
   ```
2. **Configure environment files**:
   - Copy `.env.example` to `.env` in the repository root and fill in placeholder values.
   - Copy `client/.env.example` to `client/.env` (leave `VITE_API_URL=` empty for local Vite proxy).
   - Place your Firebase Admin service account file at `./firebase-service-account.json` (excluded from Git via `.gitignore`).
3. **Run in development**:
   ```bash
   npm run dev
   ```
   - Frontend: `http://localhost:5173`
   - Backend API: `http://localhost:5000`
   - Health check: `http://localhost:5000/api/health`

### Key Environment Variables (Placeholders Only)

| Variable | Scope | Description |
| :--- | :--- | :--- |
| `NODE_ENV` | Backend | `development` or `production` |
| `PORT` | Backend | HTTP server port (default `5000`) |
| `CORS_ORIGIN` | Backend | Comma-separated allowed frontend origins in production |
| `APP_LOGIN_URL` | Backend | Frontend URL used in onboarding/credential emails |
| `JWT_SECRET` | Backend | Secret key for signing user session JWTs |
| `QR_TOKEN_SECRET` | Backend | Secret key for signing library QR entry passes |
| `FCM_TOKEN_ENCRYPTION_KEY` | Backend | Key for encrypting stored notification tokens |
| `FIREBASE_SERVICE_ACCOUNT` | Backend | Single-line JSON service account credentials (recommended for Render) |
| `MONGODB_URI` | Backend | MongoDB Atlas connection string (`resourcehub` database) |
| `GEMINI_API_KEY` | Backend | Google Gemini API key |
| `EMAIL_PROVIDER` | Backend | Active email adapter (`brevo`) |
| `BREVO_API_KEY` | Backend | Brevo transactional email API key |
| `EMAIL_FROM` | Backend | Verified sender email address in Brevo |
| `VITE_API_URL` | Frontend | Deployed backend base URL for Vercel builds (empty locally) |

---

## 8. API Overview

All API endpoints are mounted under `/api` in [server/server.js](server/server.js):

- `GET /api/health` — Backend liveness and service health check
- `/api/auth` — Login, registration, Google Sign-In, password change, admin user provisioning, Viva Mode access toggle (`PATCH`)
- `/api/items` — Books and lab equipment CRUD, search, CSV/JSON bulk import, CSV export
- `/api/reservations` — Book borrowing, equipment timeline reservations, returns, reliability updates
- `/api/circulation` — Staff-assisted barcode copy issue and return workflows
- `/api/library` — Smart Library configuration, Global Viva Mode controls, seat booking, QR scan check-in/checkout, extensions, RFID endpoints
- `/api/waitlist` — Priority waitlist queue and scoring
- `/api/fines` — Fine ledger listing and settlement
- `/api/notifications` — Persistent notifications and authenticated SSE event stream
- `/api/analytics` — Gemini-powered system analytics, deterministic verification, and seat demand analysis
- `/api/assistant` — Gemini AI chatbot conversations and two-step action confirmations
- `/api/admin/database` & `/api/mongo-demo` — Database router status, sync journal, and controlled failover controls

---

## 9. Testing Instructions

ResourceHub 2.0 maintains **184 unique automated tests** across two complementary runners (using isolated mocks/emulators without touching live databases or sending real emails):

| Suite | Command | Count | Purpose |
| :--- | :--- | :--- | :--- |
| **Login Page Jest Suite** | `npm run test:login` | 5 / 5 | Functional UI tests (`TC-01` to `TC-05`) on `AuthPage.jsx` (included in `test:jest`) |
| **Complete Jest Suite** | `npm run test:jest` | 8 / 8 | `jest/Login.test.jsx` (5) + `jest/authBackend.test.js` (3 real `bcryptjs`/JWT/RBAC tests) |
| **Node.js Backend & Integration Suite** | `node --test --test-concurrency=1 test/*.test.js` | 176 / 176 | 39 suites covering library booking, Viva Mode, QR, scheduler, notifications, Gemini, Brevo, failover |
| **Combined Unique Total** | — | **184 / 184** | 176 Node.js + 8 Jest (not double-counting the 5 Login tests) |

On Windows checkouts with `core.autocrlf=true`, run Node.js tests in an LF checkout (`git -c core.autocrlf=false`) or ensure LF line endings on `server/routes/auth.js` so literal LF string checks in `test/brevoEmailAuth.test.js` match. For the live Viva demonstration of a deliberate Jest failure and restoration, see [docs/JEST_TESTING.md](docs/JEST_TESTING.md).

---

## 10. Deployment Summary

- **Frontend**: Deployed on Vercel using [vercel.json](vercel.json) SPA rewrites and `VITE_API_URL` pointing to the backend URL.
- **Backend**: Deployed on Render (`npm install` build, `npm start` start command) with `NODE_ENV=production`, `CORS_ORIGIN` set to the Vercel domain, `FIREBASE_SERVICE_ACCOUNT`, `MONGODB_URI`, Brevo, and Gemini secrets configured.
- **Important Hosting Limitation**: Background session reminders and overstay simulated calls rely on in-process timers (`librarySchedulerService` / `notificationDeliveryService`) and active SSE connections. Sleeping free-tier backend instances do **not** guarantee uninterrupted scheduled notifications or timely overstay calls.

Full step-by-step instructions and the pre-launch checklist are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

---

## 11. Security Considerations & Known Limitations

- **Dependency Audit Status**: `npm audit --omit=dev` reports **0 critical** vulnerabilities in both root and client trees (`15` remaining in root: `5` high, `10` moderate; `6` remaining in client: `5` high, `1` moderate). Remaining `nodemailer` (`<=10.1.3`), `@grpc/grpc-js` (`firebase` web SDK Firestore transport), and `react-router` findings require SemVer-major or prohibited downgrades and are non-blocking under the current Brevo HTTPS API + SPA architecture (detailed in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)).
- **Simulated Calls**: Overstay voice alerts and ringtones run inside the authenticated browser session; they require an open, unlocked browser audio context and active SSE connection.
- **Seat Demand Analysis**: Excludes Viva Mode rapid bookings and requires at least 5 genuine historical bookings before generating AI seat demand trends.
- **Fine Settlement & Single-Unit Equipment**: Fines update an internal ledger without an external payment gateway; lab equipment items are tracked as individual single-unit records.

## 12. Future Scope

- Integrating an online payment gateway (such as Razorpay or Stripe) for automated fine settlement.
- Migrating background scheduler jobs to a persistent external job queue or dedicated worker process to decouple job execution from web server uptime.
- Upgrading `react-router-dom` (`v7`) and `nodemailer` (`v10+`) in a scheduled major-dependency maintenance cycle.
- Expanding institutional analytics with multi-semester historical demand forecasting once sufficient non-Viva booking history is accumulated.
