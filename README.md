<div align="center">

<img src="docs/assets/resourcehub-hero.svg" alt="ResourceHub 2.0 — AI-Powered Library & Resource Management System" width="100%" />

<br />

<a href="https://git.io/typing-svg">
  <img src="https://readme-typing-svg.demolab.com?font=Inter&weight=600&size=18&duration=2800&pause=1000&color=A855F7&center=true&vCenter=true&width=760&lines=2%2C500-Seat+Smart+Library+%26+Interval+Capacity+Engine;Google+Gemini+AI+Assistant+%26+Verified+Analytics;QR+%E2%80%A2+Code+128+Barcode+%E2%80%A2+RFID+Gate+Verification;Firestore+Primary+%2B+MongoDB+Atlas+Controlled+Failover;184%2F184+Automated+Tests+Passing+%E2%80%A2+0+Critical+Vulnerabilities" alt="ResourceHub 2.0 Capabilities" />
</a>

<br />

[![Live Frontend](https://img.shields.io/badge/Live_App-Vercel-000000?style=for-the-badge&logo=vercel&logoColor=38BDF8)](https://resourcehub-sarthak.vercel.app)
[![Live API](https://img.shields.io/badge/Backend_API-Render-46E3B7?style=for-the-badge&logo=render&logoColor=000000)](https://resourcehub-batr.onrender.com/api/health)
[![GitHub Branch](https://img.shields.io/badge/Branch-resourcehub--v2.0-6D28D9?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Sarthak003khurana/ResourceHub/tree/resourcehub-v2.0)
[![Tests](https://img.shields.io/badge/Tests-184%2F184_Passing-10B981?style=for-the-badge&logo=jest&logoColor=white)](#6-testing-and-quality-assurance)
[![Security](https://img.shields.io/badge/Critical_Vulns-0-38BDF8?style=for-the-badge&logo=shield&logoColor=000000)](#6-testing-and-quality-assurance)

<br />

**Live Website:** [resourcehub-sarthak.vercel.app](https://resourcehub-sarthak.vercel.app) &nbsp;•&nbsp;
**API Health:** [resourcehub-batr.onrender.com/api/health](https://resourcehub-batr.onrender.com/api/health) &nbsp;•&nbsp;
**Architecture:** [ARCHITECTURE.md](ARCHITECTURE.md) &nbsp;•&nbsp;
**Deployment:** [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) &nbsp;•&nbsp;
**Jest Guide:** [docs/JEST_TESTING.md](docs/JEST_TESTING.md) &nbsp;|&nbsp; **Resource Management Guide:** [docs/RESOURCE_MANAGEMENT.md](docs/RESOURCE_MANAGEMENT.md)

</div>

---

## Table of Contents

- [1. Project Overview](#1-project-overview)
- [2. Feature Showcase](#2-feature-showcase)
- [3. Technology Stack](#3-technology-stack)
- [4. System Architecture and Lifecycles](#4-system-architecture-and-lifecycles)
- [5. Application Screenshot Gallery](#5-application-screenshot-gallery)
- [6. Testing and Quality Assurance](#6-testing-and-quality-assurance)
- [7. API Documentation](#7-api-documentation)
- [8. Installation and Local Setup](#8-installation-and-local-setup)
- [9. Deployment Architecture](#9-deployment-architecture)
- [10. Project Documentation](#10-project-documentation)
- [11. Team and Module Responsibilities](#11-team-and-module-responsibilities)
- [12. Future Roadmap](#12-future-roadmap)

---

## 1. Project Overview

Traditional academic libraries and university laboratories rely on fragmented registers, disconnected catalog software, and manual spreadsheets. That separation creates recurring operational bottlenecks: double-booked laboratory equipment, oversubscribed book copies, unverified seat occupancy, delayed overdue follow-ups, and static reports that offer counts without actionable analysis.

**ResourceHub 2.0** addresses these challenges as an integrated, production-engineered academic resource management platform combining:

- **Smart Library Seat Management** (2,500-seat capacity engine, interval reservations, QR/Barcode/RFID gate passes, live attendance, and overstay detection).
- **Unified Book & Lab Equipment Circulation** (multi-copy book inventory, 14-day single-unit equipment timeline scheduling, weighted waitlist, and automated fine calculations).
- **Google Gemini AI Integration** (natural-language reservation assistant with two-step confirmation, plus AI-powered administrative analytics verified deterministically against database records).
- **Real-Time Automation** (Server-Sent Events for live UI updates, browser-based simulated overstay calls with Web Speech API voice alerts, and Brevo transactional email delivery).
- **Dual-Database Resilience** (Google Cloud Firestore as the primary database with MongoDB Atlas replication, a synchronization journal, and controlled failover).

---

## 2. Feature Showcase

<table>
  <tr>
    <td width="50%" valign="top">

### Smart Library
- **2,500-Seat Capacity Engine**: Interval-based seat availability tracking with atomic reservation creation.
- **Time-Based Reservations**: Configurable booking windows, cancellation, and session extensions.
- **Digital Entry & Exit Passes**: Purpose-bound signed QR credentials (`PASS_SIGNING_SECRET` / derived `JWT_SECRET`), Code 128 barcodes, and RFID verification.
- **Gate & Session Lifecycle**: Staff Gate Scanner check-in/checkout, attendance tracking, waitlist management, and automated `NO_SHOW` / overstay detection.
- **Viva Mode (Rapid Testing)**: Dual-gate short-duration mode (`0`-minute advance booking, 1–10 minute sessions) controlled by Global Admin toggle + per-student permission.

    </td>
    <td width="50%" valign="top">

### Artificial Intelligence
- **Gemini AI Chatbot**: `@google/genai` function-calling orchestrator supporting natural-language search, policy checks (Normal vs. Viva Mode), and seat reservations.
- **Two-Step Confirmation**: AI-proposed reservations and extensions require explicit user confirmation (`/api/assistant/actions/:id/confirm`) before execution.
- **AI-Powered Analytics**: Analyzes catalog items, active loans, overdue penalties, fines collected, top borrowed resources, category utilization, and overdue trends.
- **Seat Demand Analysis**: Evaluates historical non-Viva bookings and flags insufficient data (`< 5` genuine bookings) rather than fabricating forecasts.
- **Authoritative Validation**: Numerical metrics in AI responses are verified deterministically against database totals with clean fallback on provider errors.

    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">

### Intelligent Automation
- **Automated Session Reminders**: In-process scheduler (`librarySchedulerService`) schedules first/final expiry reminders, `NO_SHOW` transitions, and overstay checks.
- **Simulated Voice Calls**: Overstay events pushed via SSE trigger an interactive browser incoming-call overlay with ringtone playback and Web Speech API announcements *(browser-based simulation, not PSTN telephony)*.
- **Real-Time SSE Updates**: Authenticated Server-Sent Events (`/api/notifications/stream`) update seat occupancy, notifications, and live Viva permissions without page reloads.
- **Brevo Transactional Email**: HTTPS API integration with HTML entity escaping, quota reservation, and secret redaction.
- **Automated Fine Engine**: Calculates overdue fees and condition-degradation penalties on check-in.

    </td>
    <td width="50%" valign="top">

### Resource Management
- **Book Catalogue & Circulation**: Multi-copy inventory, Open Library ISBN autofill, bulk CSV/JSON import, CSV export, and staff barcode issue/return (`/api/circulation`).
- **Equipment Reservations**: 14-day interactive timeline calendar for single-unit lab instruments with interval overlap protection (`HTTP 409`).
- **Borrowing & Returning**: Atomic stock decrements and reliability score updates (`0–100`).
- **Fine Management**: Student fine ledger and administrative settlement tracking.
- **Announcements & Admin Controls**: Campus-wide announcements, user provisioning, database status inspection, and system configuration.

    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">

### Authentication & Security
- **JWT & Session Revocation**: 7-day signed Bearer tokens validated against authoritative `tokenVersion` on protected routes.
- **bcrypt Password Hashing**: Salted hashing (`bcryptjs`) with forced first-login reset for temporary passwords.
- **Google Sign-In**: Firebase Authentication popup exchange verified server-side via Firebase Admin SDK.
- **Role-Based Access Control**: Strict RBAC scopes for `student`, `faculty`, `lab_manager`, and `admin`.
- **Hardening**: Express input validation, endpoint rate limiting (auth, scanner, chat, analytics), and CORS origin allowlisting in production.

    </td>
    <td width="50%" valign="top">

### Database Reliability
- **Primary Store (MongoDB Atlas)**: `resourcehub` database serves as the authoritative primary database (`DB_PRIMARY=mongodb`) using Mongoose ACID transactions (`session.withTransaction`), compound indexes, and atomic updates.
- **Secondary Store (Firebase Firestore)**: Cloud Firestore (`resourcehub-9ebef`) serves as the quota-aware secondary database (`DB_SECONDARY=firestore`) while Firebase Authentication remains active for Google Sign-In.
- **Quota-Aware Synchronization**: `unifiedRepository.js` and `syncService.js` maintain exclusive write ownership, record mutations in `SyncJournal`, and defer secondary batch sync (`syncPendingBatchSafe`) via circuit-breaker backoff on `RESOURCE_EXHAUSTED` instead of synchronously writing every mutation to Firestore.
- **Controlled Failover**: Failover from MongoDB to Firestore is only permitted when replica freshness, zero pending journal operations, and open Firestore quota are verified (`MODES.BLOCKED` prevents split-brain or stale failover).

    </td>
  </tr>
</table>

---

## 3. Technology Stack

<div align="center">

![React](https://img.shields.io/badge/React-18.3.1-20232A?style=flat-square&logo=react&logoColor=61DAFB)
![Vite](https://img.shields.io/badge/Vite-5.4.11-646CFF?style=flat-square&logo=vite&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-ES2023-F7DF1E?style=flat-square&logo=javascript&logoColor=black)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-3.4.17-38BDF8?style=flat-square&logo=tailwindcss&logoColor=white)
![Three.js](https://img.shields.io/badge/Three.js-0.187.0-000000?style=flat-square&logo=threedotjs&logoColor=white)
![Chart.js](https://img.shields.io/badge/Chart.js-4.4.7-FF6384?style=flat-square&logo=chartdotjs&logoColor=white)
![Axios](https://img.shields.io/badge/Axios-1.7.9-5A29E4?style=flat-square&logo=axios&logoColor=white)
<br />
![Node.js](https://img.shields.io/badge/Node.js-20.x_LTS-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Express.js](https://img.shields.io/badge/Express.js-4.19.2-000000?style=flat-square&logo=express&logoColor=white)
![Firebase](https://img.shields.io/badge/Firebase-Admin_13.5-FFCA28?style=flat-square&logo=firebase&logoColor=black)
![MongoDB Atlas](https://img.shields.io/badge/MongoDB_Atlas-Cluster0-47A248?style=flat-square&logo=mongodb&logoColor=white)
![Mongoose](https://img.shields.io/badge/Mongoose-9.11.4-880000?style=flat-square&logo=mongoose&logoColor=white)
![Google Gemini](https://img.shields.io/badge/Google_Gemini-%40google%2Fgenai_3.7-4285F4?style=flat-square&logo=googlegemini&logoColor=white)
![Brevo](https://img.shields.io/badge/Brevo-Transactional_API-0B996E?style=flat-square&logo=brevo&logoColor=white)
<br />
![JWT](https://img.shields.io/badge/JWT-9.0.2-000000?style=flat-square&logo=jsonwebtokens&logoColor=white)
![Jest](https://img.shields.io/badge/Jest-30.5.2-C21325?style=flat-square&logo=jest&logoColor=white)
![Testing Library](https://img.shields.io/badge/Testing_Library-16.3.3-E33332?style=flat-square&logo=testinglibrary&logoColor=white)
![Postman](https://img.shields.io/badge/Postman-API_Collection-FF6C37?style=flat-square&logo=postman&logoColor=white)
![GitHub](https://img.shields.io/badge/GitHub-ResourceHub-181717?style=flat-square&logo=github&logoColor=white)
![Vercel](https://img.shields.io/badge/Vercel-Frontend_SPA-000000?style=flat-square&logo=vercel&logoColor=white)
![Render](https://img.shields.io/badge/Render-Backend_Service-46E3B7?style=flat-square&logo=render&logoColor=black)

</div>

<details>
<summary><strong>View Verified Package Manifests (package.json &amp; client/package.json)</strong></summary>

| Layer | Package | Manifest Range | Purpose |
| :--- | :--- | :--- | :--- |
| **Frontend** | `react` / `react-dom` | `^18.3.1` | Component UI & state management |
| **Frontend** | `vite` | `^5.4.11` | Dev server & production bundler |
| **Frontend** | `react-router-dom` | `^6.28.1` | Client-side SPA routing & guards |
| **Frontend** | `tailwindcss` | `^3.4.17` | Dark-first utility styling & glassmorphism |
| **Frontend** | `three` | `^0.187.0` | ColorBends WebGL shader background |
| **Frontend** | `chart.js` | `^4.4.7` | Analytics bar, doughnut & line charts |
| **Frontend** | `axios` | `^1.7.9` | HTTP client & Bearer interceptors |
| **Frontend** | `@zxing/browser` / `qrcode` / `jsbarcode` | `^0.2.1` / `^1.5.4` / `^3.12.3` | Camera QR/barcode scanning & pass rendering |
| **Backend** | `express` | `^4.19.2` | REST & SSE HTTP server |
| **Backend** | `firebase-admin` / `firebase` | `^13.5.0` / `^12.17.1` | Firestore Admin SDK & Auth verification |
| **Backend** | `mongoose` | `^9.11.4` | MongoDB Atlas secondary mirror & failover |
| **Backend** | `@google/genai` | `^3.7.0` | Gemini chatbot tools & AI analytics |
| **Backend** | `jsonwebtoken` / `bcryptjs` | `^9.0.2` / `^2.4.3` | Session JWTs & password hashing |
| **Testing** | `jest` / `babel-jest` / `@testing-library/react` | `^30.5.2` / `^16.3.3` | UI & isolated backend auth tests |

</details>

---

## 4. System Architecture and Lifecycles

### 4.1 High-Level System Architecture

```mermaid
flowchart LR
    User["User (Student / Faculty / Staff / Admin)"] --> React["React 18 Frontend (Vite SPA on Vercel)"]
    React -->|"HTTPS REST + SSE"| API["Express REST API (Node.js on Render)"]
    API --> Auth["Authentication & RBAC Middleware (JWT + tokenVersion + Rate Limiter)"]
    Auth --> Services["Service Layer (Library, Circulation, AI, Notifications, Analytics)"]

    Services --> Router["Database Router & Unified Repository (DB_PRIMARY=mongodb)"]
    Router -->|"Primary Reads, Writes & ACID Sessions (NORMAL)"| Mongo["MongoDB Atlas - resourcehub (Primary Database)"]
    Router -->|"Controlled Failover Only (DEGRADED_FIRESTORE)"| Firestore["Firebase Firestore (Quota-Aware Secondary)"]
    Mongo -.->|"SyncJournal & Quota-Aware Batch Sync"| Firestore

    Services -->|"Function Calling & Verified Analytics"| Gemini["Google Gemini API"]
    Services -->|"Transactional Emails"| Brevo["Brevo Email API"]
    Services --> Scheduler["Session Scheduler & Delivery Worker"]
    Scheduler -->|"Real-Time Alerts & Overstay Calls"| SSE["SSE Notification Stream"]
    SSE -->|"Live Push Events"| React
```

### 4.2 Smart Library Booking Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Reserved: Create Seat Reservation (Capacity Checked)
    Reserved --> QRPassGenerated: Sign QR Pass + Schedule Reminders & NO_SHOW
    QRPassGenerated --> CheckedIn: Gate Scanner Check-In (QR / Barcode / RFID)
    QRPassGenerated --> Cancelled: User Cancellation (Capacity Restored)
    QRPassGenerated --> NoShow: Entry Grace Elapsed Without Check-In

    CheckedIn --> ActiveSession: Attendance Recorded + Live Occupancy Updated
    ActiveSession --> RemindersSent: First & Final Expiry Reminders (SSE)
    ActiveSession --> Extended: Session Extended (Reminders Rescheduled)
    Extended --> ActiveSession
    ActiveSession --> CheckedOut: Gate Checkout / Manual Checkout (Capacity Restored)
    ActiveSession --> Overstay: Session Expired + Grace Elapsed

    Overstay --> SimulatedCall: SSE Overstay Event + Browser Voice Call
    SimulatedCall --> CheckedOut: Checkout or Extension Dismisses Call
    CheckedOut --> [*]
    Cancelled --> [*]
    NoShow --> [*]
```

---

## 5. Application Screenshot Gallery

No pre-captured UI screenshots are currently stored in the repository. Rather than using placeholder or fabricated mockups, the table below tracks the **8 required production screenshots** to capture and place under `docs/screenshots/` (with personal emails, tokens, and credentials masked):

| # | Required Screenshot | Target Route | Planned Asset Path | Status |
| :-: | :--- | :--- | :--- | :--- |
| 1 | Dark Mode Dashboard with ColorBends Background | `/dashboard` | `docs/screenshots/01-dark-dashboard.png` | Pending Capture |
| 2 | Student Smart Library (Seat Booking & Viva Mode) | `/library` | `docs/screenshots/02-smart-library.png` | Pending Capture |
| 3 | Digital QR Gate Pass & Entry Countdown | `/library` (Pass Modal) | `docs/screenshots/03-digital-qr-pass.png` | Pending Capture |
| 4 | Simulated Incoming Overstay Call Overlay | `/library` (SSE Overlay) | `docs/screenshots/04-simulated-call.png` | Pending Capture |
| 5 | Gemini-Powered System Analytics Dashboard | `/admin` | `docs/screenshots/05-gemini-analytics.png` | Pending Capture |
| 6 | ResourceHub AI Chatbot & Two-Step Confirmation | `/assistant` | `docs/screenshots/06-ai-chatbot.png` | Pending Capture |
| 7 | Book & Equipment Management + Barcode Circulation | `/admin/items` & `/admin/circulation` | `docs/screenshots/07-resource-management.png` | Pending Capture |
| 8 | Administrative Controls (Users, Viva Access & DB Status) | `/admin/users` & `/admin/library` | `docs/screenshots/08-admin-controls.png` | Pending Capture |

---

## 6. Testing and Quality Assurance

ResourceHub 2.0 maintains **184 unique automated tests** across Jest (frontend UI + isolated backend auth) and Node.js built-in test suites (`node --test`), verified without touching live production databases or sending external emails.

| Test Suite | Command | Verified Result | Status |
| :--- | :--- | :---: | :--- |
| **Login Page Jest Suite** | `npm run test:login` | **5 / 5 passed** | Completed (included inside `test:jest`) |
| **Backend Auth & RBAC Jest Suite** | `npm run test:jest` | **3 / 3 passed** | Completed (`8 / 8` total Jest) |
| **Node.js Backend & Integration Suites** | `node --test --test-concurrency=1 test/*.test.js` | **176 / 176 passed** | Completed (across 39 suites) |
| **Combined Unique Automated Tests** | — | **184 / 184 passed** | Verified (`176 + 8`, zero double-counting) |
| **Smart Library Jest UI Suite** | — | Planned | Planned (covered via Node.js integration tests) |
| **Book Management Jest UI Suite** | — | Planned | Planned (covered via Node.js integration tests) |

### Running Automated Tests Locally

```bash
# 1. Run the 5 Login page Jest tests (verbose)
npm run test:login

# 2. Run all 8 Jest tests (Login UI + Backend Auth/RBAC)
npm run test:jest

# 3. Run all 176 Node.js backend & integration tests (isolated emulator env)
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node --test --test-concurrency=1 test/*.test.js
```

*(Windows PowerShell: `$env:FIRESTORE_EMULATOR_HOST="127.0.0.1:8080"; node --test --test-concurrency=1 test/*.test.js`. Note that `test/brevoEmailAuth.test.js` expects LF line endings on `server/routes/auth.js`.)*

### Postman API Collection
An importable Postman collection is included in [ResourceHub_Postman_Collection.json](ResourceHub_Postman_Collection.json) for manual endpoint verification.

---

## 7. API Documentation

All routes are mounted under `/api` in [server/server.js](server/server.js).

| Method | Endpoint | Purpose | Authentication | Expected Response |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Service health & liveness check | Public | `200 OK` JSON status |
| `POST` | `/api/auth/login` | Email/password login returning JWT | Public | `200 OK` `{ token, user }` |
| `POST` | `/api/auth/google` | Google Sign-In ID token verification | Public | `200 OK` `{ token, user }` |
| `PATCH` | `/api/auth/users/:id/viva-access` | Grant or revoke individual Viva Mode access | `admin` | `200 OK` updated user + SSE event |
| `GET` | `/api/items` | List and filter books & lab equipment | Public / Auth | `200 OK` array of items |
| `POST` | `/api/items` | Create book or equipment record | `admin` / `lab_manager` | `201 Created` item record |
| `POST` | `/api/reservations/borrow-book` | Borrow available book copy atomically | Authenticated | `201 Created` reservation |
| `GET` | `/api/library/availability` | Query real-time seat availability | Authenticated | `200 OK` capacity snapshot |
| `POST` | `/api/library/bookings` | Create Smart Library seat reservation | Authenticated | `201 Created` booking + QR pass |
| `POST` | `/api/library/access/check-in` | Verify QR/Barcode/RFID pass at gate | `admin` / `lab_manager` | `200 OK` attendance check-in |
| `GET` | `/api/analytics/overview` | Gemini-powered & verified analytics | `admin` / `lab_manager` | `200 OK` validated metrics & AI insights |
| `GET` | `/api/notifications/stream` | Authenticated SSE stream (alerts & calls) | Authenticated | `200 OK` `text/event-stream` |
| `POST` | `/api/assistant/chat` | Gemini AI assistant conversation turn | Authenticated | `200 OK` reply + optional action proposal |

<details>
<summary><strong>Safe JSON Request &amp; Response Examples (Placeholder Values Only)</strong></summary>

#### `POST /api/auth/login`
```json
// Request
{
  "email": "student@example.edu",
  "password": "replace-with-user-password"
}

// Response (200 OK)
{
  "token": "<signed-jwt-bearer-token>",
  "user": {
    "id": "user-uuid",
    "name": "Sample Student",
    "email": "student@example.edu",
    "role": "student",
    "vivaModeAccess": true,
    "mustChangePassword": false
  }
}
```

#### `POST /api/library/bookings`
```json
// Request
{
  "date": "2026-12-10",
  "startTime": "10:00",
  "durationMinutes": 120
}

// Response (201 Created)
{
  "booking": {
    "id": "booking-uuid",
    "status": "CONFIRMED",
    "bookingMode": "NORMAL",
    "entryGraceMinutes": 15
  },
  "pass": {
    "qrToken": "RH2.<signed-pass-payload>"
  }
}
```

</details>

---

## 8. Installation and Local Setup

### Prerequisites
- **Node.js `20.x`** (or compatible LTS/current Node.js runtime) and `npm`
- **Firebase Project** with Cloud Firestore enabled and service account JSON (`./firebase-service-account.json`)
- **MongoDB Atlas** cluster URI (`resourcehub` database)
- **Google Gemini API Key** and **Brevo API Key**

### Setup & Run Commands

```bash
# 1. Clone the repository (resourcehub-v2.0 branch)
git clone -b resourcehub-v2.0 https://github.com/Sarthak003khurana/ResourceHub.git
cd ResourceHub

# 2. Install root and client dependencies
npm ci
npm --prefix client ci

# 3. Configure environment files from templates
cp .env.example .env
cp client/.env.example client/.env
```

<details>
<summary><strong>Required Environment Variables (Placeholders Only)</strong></summary>

```env
# Root .env (Backend)
NODE_ENV=development
PORT=5000
CORS_ORIGIN=http://localhost:5173
APP_LOGIN_URL=http://localhost:5173

JWT_SECRET=replace-with-strong-random-jwt-secret
PASS_SIGNING_SECRET=optional-separate-qr-signing-secret
FCM_TOKEN_ENCRYPTION_KEY=optional-32-char-device-encryption-key

FIREBASE_PROJECT_ID=your-firebase-project-id
FIREBASE_SERVICE_ACCOUNT_PATH=./firebase-service-account.json
# Production (Render): FIREBASE_SERVICE_ACCOUNT={"type":"service_account",...}

MONGODB_URI=mongodb+srv://<username>:<password>@<cluster>.mongodb.net/resourcehub

EMAIL_PROVIDER=brevo
BREVO_API_KEY=replace-with-brevo-api-key
EMAIL_FROM=verified-sender@example.com

AI_PROVIDER=gemini
GEMINI_API_KEY=replace-with-gemini-api-key
```

```env
# client/.env (Frontend)
VITE_API_URL=
# Production (Vercel): VITE_API_URL=https://resourcehub-batr.onrender.com
```

</details>

```bash
# 4. Run frontend and backend concurrently in development
npm run dev

# 5. Build frontend for production
npm run build
```

---

## 9. Deployment Architecture

| Component | Platform | Configuration & Operational Notes |
| :--- | :--- | :--- |
| **Frontend SPA** | **Vercel** | Built from `client` (`npm run build` → `client/dist`); [vercel.json](vercel.json) rewrites all routes to `/index.html`; `VITE_API_URL` targets the Render backend. |
| **Backend API** | **Render** | Node.js `20.x` service (`npm ci` + `npm start`); `NODE_ENV=production`, `CORS_ORIGIN`, `FIREBASE_SERVICE_ACCOUNT`, `MONGODB_URI`, Gemini, and Brevo variables configured. |
| **Primary DB** | **MongoDB Atlas** | `DB_PRIMARY=mongodb` connected to `resourcehub` database with Mongoose ACID transactions and compound indexes. |
| **Secondary DB & Auth** | **Firebase Firestore & Auth** | `DB_SECONDARY=firestore` with quota-aware `SyncJournal` batch sync; Firebase Auth retained for Google Sign-In. |

> **Free-Tier & Operational Caveats**:
> - Free-tier Render services spin down after inactivity, causing cold-start latency and pausing in-process scheduler timers and SSE streams while asleep; uninterrupted background reminders and simulated overstay calls require an always-running backend instance.
> - External providers (Firestore, Google Gemini, Brevo) are subject to configured daily quotas and rate limits.
> - Production dependency audits report **0 critical** vulnerabilities (`npm audit --omit=dev`); remaining non-blocking high/moderate findings (`nodemailer`, `@grpc/grpc-js` via `firebase` web SDK, `react-router-dom@6`) are documented with configuration assumptions in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

---

## 10. Project Documentation

| Document | Description | Status |
| :--- | :--- | :--- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Complete system architecture, ERDs, failover & ResourceHub 2.0 addendum | Available |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Vercel + Render deployment guide, env vars, CORS, IP & sleep notes | Available |
| [docs/JEST_TESTING.md](docs/JEST_TESTING.md) | Jest + RTL testing guide, 5 Login TCs & viva failure demonstration | Available |
| [ResourceHub_Postman_Collection.json](ResourceHub_Postman_Collection.json) | Importable Postman API test collection | Available |
| Final Project Report & Presentation (PPT) | Academic evaluation report & slide deck | Pending GitHub commit (`Documentation/` contains local PDF draft) |

---

## 11. Team and Module Responsibilities

**Institution:** Chitkara University &nbsp;|&nbsp; **Faculty Evaluator:** Dr. Ravinder Kumar

| Team Member | Assigned Modules & Responsibilities | Verified Completed Contributions |
| :--- | :--- | :--- |
| **Sarthak Khurana** *(Project Lead, Backend & AI)* | Backend development & REST APIs, system architecture, Firebase & MongoDB integration, Gemini chatbot & AI analytics, scheduler & simulated calls, deployment | Implemented full-stack ResourceHub 2.0 architecture, **5/5** Login page Jest tests, **3/3** backend auth Jest tests, **176/176** Node.js tests, security patching, and Vercel/Render deployment |
| **Sahilpreet Singh** *(Smart Library & Authentication)* | Authentication, Smart Library & seat booking, QR/barcode/RFID verification, attendance & Viva Mode | Contributed to authentication, Smart Library, and verification workflows *(Smart Library Jest UI suite: planned until verified)* |
| **Shivani Jindal** *(Resource Management & Documentation)* | Book & equipment management, borrowing & returning, fines & announcements, project documentation | Contributed to book/equipment UI, circulation workflows, and documentation *(Book Management Jest UI suite: planned until verified)* |

---

## 12. Future Roadmap

### Implemented (ResourceHub 2.0)
- [x] 2,500-seat Smart Library with interval availability, QR/Barcode/RFID gate verification, and Viva Mode
- [x] Google Gemini AI chatbot (two-step confirmation) and verified administrative AI analytics
- [x] Real-time SSE notifications and browser-based simulated incoming overstay voice calls
- [x] Cloud Firestore primary + MongoDB Atlas secondary synchronization and controlled failover
- [x] 184/184 verified automated tests (Jest + Node.js) and Vercel + Render production deployment

### Planned Improvements
- [ ] **Student-Facing AI Analytics**: Peak-hour trend analysis and less-crowded visiting-time recommendations for students
- [ ] **Dedicated Mobile Applications**: Native Android and iOS apps for reservations, digital passes, and push alerts
- [ ] **Real-Time Mobile Voice Call Alerts**: Carrier/VoIP-based mobile voice call reminders for session expiry and checkout, replacing browser-based simulated calls
- [ ] **Physical RFID & IoT Gate Integration**: Hardware turnstile and RFID reader integration at physical library entrances
- [ ] **Advanced AI Resource Recommendations**: Personalized academic book and lab equipment suggestions based on course history
- [ ] **University Management System (UMS) Integration**: Direct SSO and student roster synchronization with institutional ERP/UMS systems
- [ ] **Production Scalability & Monitoring**: External persistent job queues, telemetry dashboards, and high-availability worker scaling
