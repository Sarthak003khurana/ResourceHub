<div align="center">

<img src="docs/assets/resourcehub-hero.svg" alt="ResourceHub 2.0 — AI-Powered Smart Library and Academic Resource Platform" width="100%" />

<br />

<a href="https://git.io/typing-svg">
  <img src="https://readme-typing-svg.demolab.com?font=Inter&weight=600&size=18&duration=2800&pause=1000&color=A855F7&center=true&vCenter=true&width=820&lines=2%2C500-Seat+Smart+Library+%26+Interval+Capacity+Engine;MongoDB+Atlas+Primary+%2B+Quota-Aware+Firestore+Sync;Google+Gemini+AI+Assistant+%26+Verified+Analytics;QR+%E2%80%A2+Code+128+Barcode+%E2%80%A2+RFID+Gate+Verification;Real-Time+SSE+Alerts+%26+Simulated+Overstay+Calls" alt="ResourceHub 2.0 Capabilities" />
</a>

<br />

[![Live App](https://img.shields.io/badge/Live_App-Vercel-000000?style=for-the-badge&logo=vercel&logoColor=38BDF8)](https://resourcehub-sarthak.vercel.app)
[![Backend API](https://img.shields.io/badge/API_Health-Render-46E3B7?style=for-the-badge&logo=render&logoColor=000000)](https://resourcehub-batr.onrender.com/api/health)
[![CI Workflow](https://github.com/Sarthak003khurana/ResourceHub/actions/workflows/ci.yml/badge.svg?branch=resourcehub-v2.0)](https://github.com/Sarthak003khurana/ResourceHub/actions/workflows/ci.yml)
[![CodeQL](https://github.com/Sarthak003khurana/ResourceHub/actions/workflows/codeql.yml/badge.svg?branch=resourcehub-v2.0)](https://github.com/Sarthak003khurana/ResourceHub/actions/workflows/codeql.yml)
[![Proprietary License](https://img.shields.io/badge/License-Proprietary_All_Rights_Reserved-7C3AED?style=for-the-badge)](LICENSE)

<br />

[Overview](#1-product-overview) &nbsp;•&nbsp;
[Features](#2-platform-capabilities-18-modules) &nbsp;•&nbsp;
[Architecture](#4-system-architecture-and-lifecycles) &nbsp;•&nbsp;
[Tech Stack](#5-technology-stack) &nbsp;•&nbsp;
[Quick Start](#6-getting-started) &nbsp;•&nbsp;
[API Reference](#7-rest--sse-api-overview) &nbsp;•&nbsp;
[Testing](#8-automated-testing--quality-assurance) &nbsp;•&nbsp;
[Deployment](#9-deployment--monitoring) &nbsp;•&nbsp;
[Docs Hub](docs/README.md) &nbsp;•&nbsp;
[Security](SECURITY.md)

</div>

---

## Table of Contents

- [1. Product Overview](#1-product-overview)
- [2. Platform Capabilities (18 Modules)](#2-platform-capabilities-18-modules)
- [3. Architecture Preview & Screenshot Capture Plan](#3-architecture-preview--screenshot-capture-plan)
- [4. System Architecture and Lifecycles](#4-system-architecture-and-lifecycles)
- [5. Technology Stack](#5-technology-stack)
- [6. Getting Started](#6-getting-started)
- [7. REST & SSE API Overview](#7-rest--sse-api-overview)
- [8. Automated Testing & Quality Assurance](#8-automated-testing--quality-assurance)
- [9. Deployment & Monitoring](#9-deployment--monitoring)
- [10. Repository Structure & Documentation](#10-repository-structure--documentation)
- [11. Product Roadmap](#11-product-roadmap)
- [12. Governance, Contributors & License](#12-governance-contributors--license)

---

## 1. Product Overview

Academic libraries and university laboratories traditionally rely on disconnected desktop catalogs, manual attendance sheets, and ad-hoc booking logs. That fragmentation leads to double-booked laboratory instruments, inaccurate physical library occupancy, oversubscribed book copies, missed overdue returns, and static reporting without intelligent demand insight.

**ResourceHub 2.0** solves these operational challenges through a unified, full-stack academic resource management platform combining:

- **High-Concurrency Smart Library Operations:** 2,500-seat half-hour interval capacity engine, walk-ins, priority capacity waitlists, signed digital passes (`QR` / `Code 128` / registered `RFID` cards), dual-gate **Viva Mode** rapid testing controls, and automated `NO_SHOW` / overstay lifecycles.
- **Book & Lab Equipment Circulation:** Atomic multi-copy book stock management, Open Library ISBN metadata lookup, bulk CSV/JSON imports, staff copy-barcode circulation desk, 14-day single-unit equipment collision detection, weighted waitlist queueing, and automated condition/overdue fine ledgers.
- **Verified Google Gemini AI:** Natural-language assistant (`@google/genai`) with two-step explicit reservation confirmation plus AI-powered administrative analytics whose numeric claims are deterministically verified against database aggregates.
- **Real-Time SSE & Automated Engagement:** Authenticated Server-Sent Events (`/api/notifications/stream`) push instant alerts, permission updates (`USER_PERMISSIONS_UPDATED`), and **browser-based simulated incoming overstay voice calls** (Web Audio ringtone + Web Speech API), complemented by Brevo transactional emails.
- **MongoDB-Primary Dual-Database Resilience:** Authoritative **MongoDB Atlas (`resourcehub`)** primary storage backed by Mongoose ACID transactions and `SyncJournal` quota-aware replication to **Google Cloud Firestore (`resourcehub-9ebef`)**, alongside **Firebase Authentication** for Google Sign-In.

---

## 2. Platform Capabilities (18 Modules)

<table>
  <tr>
    <td width="50%" valign="top">

### Smart Library & Gate Access
1. **2,500-Seat Interval Capacity Engine:** Half-hour occupancy slot accounting preventing oversubscription under concurrent load.
2. **Seat Reservations, Walk-Ins & Extensions:** Real-time hourly availability timeline, instant walk-in issuance, and atomic session extensions.
3. **Signed Digital Gate Passes:** Purpose-bound signed QR credentials (`QR_TOKEN_SECRET`), Code 128 barcodes, and self-refresh passes.
4. **Staff Gate Scanner (`/admin/library/scanner`):** Camera QR/barcode check-in and checkout with domain-isolated error handling that keeps staff sessions signed in on bad scans.
5. **RFID Card Workflow:** Server-side smart card registration, revocation, check-in lookup, and configurable development simulator (`ALLOW_RFID_SIMULATOR`). *(Physical turnstile hardware is unimplemented.)*
6. **Viva Mode (Dual-Gate Rapid Testing):** Combines a Global Admin switch with per-user `vivaModeAccess` synced live over SSE, enabling 0-min advance `Book Now` / `1–10` minute sessions without affecting normal students.

    </td>
    <td width="50%" valign="top">

### Resource Circulation, AI & Resilience
7. **Book & Equipment Catalog (`/catalog`):** Dynamic search/filter, Open Library ISBN autofill, bulk CSV/JSON upload, and formula-escaped CSV exports.
8. **Barcode Issue & Return Desk (`/admin/circulation`):** Multi-copy barcode issuance, return condition rating (`1–10`), and patron status lookup.
9. **14-Day Equipment Timeline & Fines:** Visual conflict-free single-unit instrument calendar plus overdue/damage penalty ledger (`UNPAID` / `PAID` internal settlement).
10. **Weighted Priority Waitlist:** Transparent 4-factor scoring formula weighting system role (`faculty` vs `student`), reliability (`0–100`), urgency, and wait time.
11. **Gemini AI Chatbot (`/assistant`):** Tool-calling orchestrator supporting search, policy evaluation, and two-step confirmed reservations (`/actions/:id/confirm`).
12. **Verified Gemini Analytics (`/admin`):** AI-generated insights over catalog, active loans, penalties, category utilization, and historical seat demand (explicitly flagging `< 5` non-Viva bookings rather than fabricating demand).

    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">

### Notifications, Auth & Security
13. **Authenticated SSE & Outbox Worker:** Durable notification outbox (`notification_events`, `library_notification_events`) with deduplicated in-app alerts, AES-256-GCM device token storage, and instant SSE updates.
14. **Simulated Overstay Voice Calls:** Overstay events trigger an interactive incoming-call modal in the browser with ringtone loop and Web Speech API prompts *(browser-side simulation, not PSTN carrier telephony)*.
15. **Brevo Email & RBAC Lifecycle:** HTTPS Brevo adapter with HTML entity escaping, temporary password expiration (`mustChangePassword`), `tokenVersion` JWT revocation, Google Sign-In OAuth verification, and 4-role RBAC (`student`, `faculty`, `lab_manager`, `admin`).

    </td>
    <td width="50%" valign="top">

### Dual-Database Architecture & UI
16. **MongoDB Atlas Primary (`DB_PRIMARY=mongodb`):** Exclusive write ownership using Mongoose ACID transactions (`session.withTransaction`), `MirrorDocument` collections, and `RouterState` persistence.
17. **Quota-Aware Firestore Secondary (`SyncJournal`):** Differential batch replication (`36` synced collections) protected by a `RESOURCE_EXHAUSTED` quota circuit breaker and blocked unsafe failover (`MODES.BLOCKED`).
18. **Dark-First Glassmorphism UI:** Synchronous Dark Mode initialization (`client/index.html`) eliminating Light Mode flash, light/dark toggle persistence, fixed sidebar layout, and Three.js `ColorBends` backdrop.

    </td>
  </tr>
</table>

---

## 3. Architecture Preview & Screenshot Capture Plan

<div align="center">
  <img src="docs/assets/resourcehub-social-preview.svg" alt="ResourceHub 2.0 Architecture & Feature Overview Card" width="94%" />
</div>

No unverified UI mockups are committed to the repository. Once capturing redacted screenshots from an isolated staging/demo session, place them under `docs/screenshots/` following [docs/screenshots/README.md](docs/screenshots/README.md):

<details>
<summary><strong>View 10-Screenshot Redacted Capture Checklist (docs/screenshots/README.md)</strong></summary>

| # | Asset Path | Route / State | Description |
| :-: | :--- | :--- | :--- |
| 1 | `docs/screenshots/01-login-dark.png` | `/auth` | Dark glassmorphism Login card, `ColorBends` shader & Google Sign-In |
| 2 | `docs/screenshots/02-student-dashboard.png` | `/` | Fixed sidebar, KPI summary & Dark Mode toggle |
| 3 | `docs/screenshots/03-smart-library-normal.png` | `/library` | 2,500-seat live occupancy, hourly demand chart & interval booking |
| 4 | `docs/screenshots/04-viva-mode-rapid-booking.png` | `/library` (Viva) | `VIVA ACTIVE` rapid controls (`Book Now`, `+1m`, `+2m`, `1–10m` durations) |
| 5 | `docs/screenshots/05-digital-qr-gate-pass.png` | `/library` (Modal) | Signed QR gate pass, Code 128 barcode & entry countdown |
| 6 | `docs/screenshots/06-simulated-overstay-call.png` | SSE Overlay | Simulated incoming browser call alert (`Answer` / `Extend` / `Dismiss`) |
| 7 | `docs/screenshots/07-admin-gemini-analytics.png` | `/admin` | System Analytics KPI cards, top borrowed & category utilization charts |
| 8 | `docs/screenshots/08-gemini-ai-chatbot.png` | `/assistant` | Multi-turn Gemini chat with two-step action confirm card |
| 9 | `docs/screenshots/09-catalog-circulation.png` | `/catalog` & `/admin/circulation` | Catalog filtering, Open Library autofill & barcode issue/return |
| 10 | `docs/screenshots/10-admin-controls-db.png` | `/admin/users` & `/admin/library` | Viva Mode access toggle, Global config & Database status panel |

</details>

---

## 4. System Architecture and Lifecycles

### 4.1 High-Level System Architecture

```mermaid
flowchart LR
    Users["Users (Student / Faculty / Staff / Admin)"] -->|"HTTPS Browser"| Client["React 18 + Vite SPA (Vercel)\nColorBends WebGL + Dark Theme"]
    Client -->|"REST JSON (Bearer JWT)"| API["Express 4.19 API Server (Render / Node 20)\nCORS + Rate Limiters + RBAC"]
    API --> SSE["Authenticated SSE Stream\n/api/notifications/stream"]
    SSE -->|"Alerts, Permissions & Overstay Calls"| Client

    API --> Services["Domain Services\nLibrary • Circulation • Waitlist • Fines\nGemini AI • Scheduler • Outbox"]
    Services --> Router["DatabaseRouter & UnifiedRepository\n(DB_PRIMARY=mongodb)"]
    Router -->|"Primary Reads, Writes & ACID Sessions"| Mongo["MongoDB Atlas (resourcehub)\nPrimary Write Owner"]
    Router -.->|"SyncJournal Batch Sync\n& Quota Circuit Breaker"| Firestore["Cloud Firestore (resourcehub-9ebef)\nQuota-Aware Secondary"]
    Client -->|"Google OAuth Popup"| FirebaseAuth["Firebase Authentication\n(ID Token Issued → Verified by Backend)"]
    Services -->|"Function Calling & Analytics"| Gemini["Google Gemini API (@google/genai)"]
    Services -->|"HTTPS Transactional Email"| Brevo["Brevo Email API"]
```

### 4.2 Database Ownership, SyncJournal & Controlled Failover Flow

```mermaid
stateDiagram-v2
    [*] --> NORMAL: DB_PRIMARY=mongodb (RouterState hydrated)
    NORMAL --> NORMAL: Write to MongoDB ACID session + enqueue SyncJournal
    NORMAL --> DEGRADED_FIRESTORE: MongoDB outage AND replicaVerified & pending=0 & quota open
    NORMAL --> BLOCKED: MongoDB outage BUT stale replica OR pending > 0 OR quota closed
    DEGRADED_FIRESTORE --> RECOVERY_REQUIRED: Atlas recovers while pending > 0
    DEGRADED_FIRESTORE --> NORMAL: Pending=0 & conflicts=0 & manual /failback
    RECOVERY_REQUIRED --> NORMAL: Incremental reconciliation complete & /failback approved
```

### 4.3 Smart Library Booking & Gate Verification Lifecycle

```mermaid
stateDiagram-v2
    [*] --> CONFIRMED: Atomic Slot Reservation + QR/Code 128 Pass Signed
    CONFIRMED --> CHECKED_IN: Gate Scanner / RFID Check-In (Attendance Started)
    CONFIRMED --> CANCELLED: User Cancellation (Slot Capacity Restored)
    CONFIRMED --> NO_SHOW: Entry Grace Expired Without Check-In
    CHECKED_IN --> CHECKED_IN: Reminders Sent / Session Extended (Jobs Rescheduled)
    CHECKED_IN --> OVERSTAY: Session End + Overstay Grace Elapsed
    OVERSTAY --> SIMULATED_CALL: SSE Outbox Triggers Browser Incoming Call Overlay
    SIMULATED_CALL --> CHECKED_IN: Valid Extension Clears Overstay State
    CHECKED_IN --> COMPLETED: Gate Exit Checkout (Capacity Restored)
    OVERSTAY --> COMPLETED: Late Exit Checkout (Cancels Pending Call)
    CANCELLED --> [*]
    NO_SHOW --> [*]
    COMPLETED --> [*]
```

<details>
<summary><strong>View 5 Additional Lifecycle Diagrams (Frontend-Backend, Auth, Gemini AI, Notifications & Cloud Deployment)</strong></summary>

#### 4.4 Frontend-to-Backend REST & SSE Synchronization
```mermaid
sequenceDiagram
    participant UI as React Pages & Contexts
    participant API as api.js (Axios + Interceptors)
    participant Srv as Express Routes & RBAC
    participant SSE as NotificationContext EventSource
    UI->>API: HTTP Request (Authorization Bearer JWT + X-Idempotency-Key)
    API->>Srv: Validate JWT + tokenVersion + RBAC role
    Srv-->>API: Domain JSON or 4xx (Scanner errors do NOT force logout)
    API-->>UI: State update
    UI->>SSE: Connect /api/notifications/stream (Exponential backoff)
    Srv-->>SSE: Push NOTIFICATION_CREATED / USER_PERMISSIONS_UPDATED / OVERSTAY_CALL
    SSE-->>UI: Update AuthContext Viva state, Notification bell & Call Overlay
```

#### 4.5 Authentication, Forced Password Reset & Google Sign-In Flow
```mermaid
flowchart TD
    Entry["/auth Login / Register / Google Popup"] --> Branch{"Auth Method"}
    Branch -->|"Email + Password"| VerifyHash["Verify bcryptjs hash"]
    VerifyHash --> TempCheck{"temporaryPasswordExpiresAt &\nmustChangePassword == true?"}
    TempCheck -->|"Expired"| RejectTemp["403 TEMP_PASSWORD_EXPIRED"]
    TempCheck -->|"Valid Temporary"| ForceReset["Issue Restricted Token → /change-password"]
    TempCheck -->|"Verified Active"| IssueJWT["Mint 7d JWT (id, role, tokenVersion)"]
    Branch -->|"Google Sign-In"| VerifyOAuth["firebaseAuth.verifyIdToken() on Backend"]
    VerifyOAuth --> IssueJWT
    ForceReset --> Rotate["Update Hash + Increment tokenVersion → Full Session"]
```

#### 4.6 Gemini AI Chatbot & Two-Step Confirmation Flow
```mermaid
sequenceDiagram
    participant U as User (/assistant)
    participant AI as assistantTools + Gemini (@google/genai)
    participant Quota as quotaManager (ai_quota_state)
    participant Act as actionConfirmationService
    U->>AI: POST /api/assistant/chat ("Book 2 seats tomorrow 10 AM")
    AI->>Quota: Check daily budget & RPM limits
    AI->>AI: Call live policy/availability tools (DB read-only)
    AI->>Act: Persist pending Action Proposal (UNCONFIRMED)
    AI-->>U: Structured response + Confirm / Cancel Card
    U->>Act: POST /api/assistant/actions/:id/confirm
    Act->>Act: Execute atomic transaction cleanly & mark CONFIRMED
```

#### 4.7 Notification Outbox & Browser Simulated Call Pipeline
```mermaid
flowchart LR
    Trig["Booking / Check-In / Scheduler / Fine"] --> Outbox["Enqueue Idempotent Event\n(notification_events / library_notification_events)"]
    Outbox --> Claim["Worker Atomic Claim + Obsolete Suppression Check"]
    Claim --> InApp["Deduplicated In-App Notification Record"]
    Claim --> Email["Brevo HTTPS API (HTML-Escaped + Quota Guard)"]
    Claim --> Push["Optional Encrypted FCM Token Push (AES-256-GCM)"]
    InApp -->|"If overstay & voiceRemindersEnabled"| SSECall["Push SSE Call Alert → Web Audio Ringtone + Speech Synthesis"]
```

#### 4.8 Production Cloud Deployment & Monitoring Topology
```mermaid
flowchart TB
    Dev["Developer Workstation\nGitHub (resourcehub-v2.0)"] -->|"Vercel Git / Deploy"| Vercel["Vercel CDN\nReact SPA (client/dist)"]
    Dev -->|"Manual Controlled Deploy"| Render["Render Web Service (Node 20)\nExpress REST + SSE + Scheduler"]
    Vercel -->|"VITE_API_URL HTTPS"| Render
    Render -->|"Mongoose Pool"| Atlas["MongoDB Atlas (Cluster0 / resourcehub)"]
    Render -->|"Quota-Aware Batch Sync"| Firebase["Firebase Project (resourcehub-9ebef)\nAuth + Firestore Secondary"]
    Render -->|"HTTPS API"| Ext["Google Gemini API & Brevo Email API"]
    Uptime["UptimeRobot Monitor"] -->|"Periodic GET /api/health"| Render
```

</details>

---

## 5. Technology Stack

Verified directly against [package.json](package.json) and [client/package.json](client/package.json):

| Layer | Technology | Manifest Range | Purpose |
| :--- | :--- | :--- | :--- |
| **Frontend UI** | `react`, `react-dom`, `react-router-dom` | `^18.3.1`, `^6.28.1` | SPA interface, lazy routes, role guards |
| **Styling & WebGL** | `tailwindcss`, `three` | `^3.4.17`, `^0.187.0` | Dark-first styling, glassmorphism, `ColorBends` shader |
| **Bundler & Charts** | `vite`, `chart.js`, `lucide-react` | `^5.4.11`, `^4.4.7`, `^0.473.0` | Production build & Admin analytics charts |
| **Pass & Scanning** | `@zxing/browser`, `qrcode`, `jsbarcode` | `^0.2.1`, `^1.5.4`, `^3.12.3` | Camera scanner, QR & Code 128 generation |
| **HTTP Client & OAuth** | `axios`, `firebase` (Web SDK) | `^1.7.9`, `^11.2.0` | Bearer REST client & Google Sign-In popup |
| **Backend Runtime** | `node` (`20.x`), `express`, `cors`, `multer` | `20.x`, `^4.19.2`, `^2.8.6`, `^2.4.0` | REST + SSE server, CORS & bulk file uploads |
| **Databases** | `mongoose` (Primary), `firebase-admin` (Secondary + Auth) | `^9.11.4`, `^13.5.0` | Atlas ACID transactions, `MirrorDocument`, Firestore sync |
| **AI & Email** | `@google/genai`, `Brevo HTTPS`, (`resend` / `nodemailer`) | `^3.7.0` | Gemini assistant/analytics & transactional emails |
| **Security & Auth** | `jsonwebtoken`, `bcryptjs` | `^9.0.2`, `^2.4.3` | `tokenVersion` JWTs, password hashing & QR pass signing |
| **Testing** | `jest`, `@testing-library/react`, `node:test` | `^30.5.2`, `^16.3.3` | UI component, auth/RBAC & integration test suites |

---

## 6. Getting Started

> Always configure `.env` against a **local Firestore Emulator** or an **isolated development database**—never point local runs at production `resourcehub` MongoDB or `resourcehub-9ebef` Firestore.

```bash
# 1. Clone the active ResourceHub 2.0 branch
git clone -b resourcehub-v2.0 https://github.com/Sarthak003khurana/ResourceHub.git
cd ResourceHub

# 2. Install root and client dependencies
npm ci
npm --prefix client ci

# 3. Copy environment templates and insert local/placeholder keys
cp .env.example .env
cp client/.env.example client/.env

# 4. Run frontend and backend concurrently (Vite :5173 -> Express :5000)
npm run dev

# 5. Build the production SPA bundle
npm run build
```

For Windows PowerShell emulator setup, Viva seed scripts, and complete variable tables, see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

---

## 7. REST & SSE API Overview

All backend route modules are mounted in [server/server.js](server/server.js) under `/api/*`. Full schemas, payloads, idempotency rules, and RBAC matrices are documented in [docs/API_REFERENCE.md](docs/API_REFERENCE.md), and an importable workspace file is provided in [ResourceHub_Postman_Collection.json](ResourceHub_Postman_Collection.json).

| Module Prefix | Route Group | Key Capabilities |
| :--- | :--- | :--- |
| `/api/health` | Liveness Probe | Service health and runtime timestamp (`GET /api/health`) |
| `/api/auth` | Authentication & Users | Login, register, Google OAuth verification, password rotation, Viva toggle (`PATCH /users/:id/viva-access`) |
| `/api/items` | Catalog Inventory | Filter items, ISBN Open Library lookup, CSV export, bulk CSV/JSON import |
| `/api/circulation` | Staff Counter Desk | Patron lookup, copy barcode registration, issue & condition-checked return |
| `/api/reservations` & `/api/waitlist` | Resource Loans & Queueing | Atomic book borrowing, 14-day equipment schedule/conflict checks, weighted priority waitlist |
| `/api/fines` | Penalty Ledger | Fetch unpaid/paid fines and record online/admin settlement |
| `/api/library` | Smart Library, Gates & RFID | Interval seat availability, booking, signed QR/barcode passes, RFID cards, walk-ins, live occupancy, analytics, CSV reports |
| `/api/notifications` | Alerts, SSE & Calls | Authenticated SSE `/stream`, inbox CRUD, channel preferences, encrypted devices, simulated call response |
| `/api/assistant` & `/api/analytics` | Gemini AI Platform | Conversational booking proposals, two-step confirmation, verified System Analytics KPI overview |
| `/api/admin/database` & `/api/mongo-demo` | Failover & Sync | Database routing status (`NORMAL` / `DEGRADED_*` / `BLOCKED`), journal sync, controlled failover/failback |

---

## 8. Automated Testing & Quality Assurance

| Runner | Scope | Command | Status / Notes |
| :--- | :--- | :--- | :--- |
| **Jest (`jest/Login.test.jsx`)** | 5 Login page functional scenarios (`TC-01`–`TC-05`) | `npm run test:login` | **5 / 5 passed** (isolated mocked API) |
| **Jest (`jest/authBackend.test.js`)** | Real `bcryptjs` hashing, `tokenVersion` revocation & RBAC | `npm run test:jest` | **8 / 8 passed** total across 2 Jest suites |
| **Node.js Runner (`test/*.test.js`)** | 41 backend/service/failover suites (`182` tests) | `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node --test --test-concurrency=1 test/*.test.js` | **182 tests** across 41 suites (**181 / 182 passed** in `2026-12-10` verification; 1 time/repository assertion in `test/stage3bRapidSession.test.js:180` documented honestly in [docs/TESTING.md](docs/TESTING.md)) |
| **Production Build** | Vite SPA bundle verification | `npm run build` | Verified clean production bundle |

- Dedicated Jest React UI suites for Smart Library and Book Management pages remain **planned** work (their backend/integration flows are covered in `test/*.test.js`). See [docs/TESTING.md](docs/TESTING.md) and [docs/JEST_TESTING.md](docs/JEST_TESTING.md).

---

## 9. Deployment & Monitoring

| Component | Service | Production Configuration Highlights |
| :--- | :--- | :--- |
| **Frontend SPA** | **Vercel** | Built from `client/` (`client/dist`) with SPA rewrites ([vercel.json](vercel.json)); `VITE_API_URL` targets Render backend. |
| **Backend API** | **Render** | Node.js `20.x` (`npm start` → `node server/server.js`) with `NODE_ENV=production`, `DB_PRIMARY=mongodb`, `CORS_ORIGIN`, `FIREBASE_SERVICE_ACCOUNT`, Gemini & Brevo keys. |
| **Primary Database** | **MongoDB Atlas (`resourcehub`)** | Authoritative read/write owner with Mongoose ACID transactions and persistent `RouterState` / `SyncJournal`. |
| **Secondary & OAuth** | **Firebase (`resourcehub-9ebef`)** | Quota-aware Firestore replication (`DB_SECONDARY=firestore`, `firestore.rules` locked to Admin SDK) + Firebase Auth Google Sign-In. |
| **Monitoring** | **UptimeRobot** | External HTTP health checks against `GET /api/health`. |

> **Operational & Free-Tier Caveats:** Free-tier Render web services spin down after inactivity, pausing in-process scheduler jobs (`librarySchedulerService`, `notificationDeliveryService`) and closing active browser SSE connections while asleep. Uninterrupted automated reminders and simulated overstay calls require an always-running backend process. Production dependency audits (`npm audit --omit=dev`) report **0 critical** vulnerabilities; remaining non-blocking findings and mitigations are documented in [docs/SECURITY_OVERVIEW.md](docs/SECURITY_OVERVIEW.md) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

---

## 10. Repository Structure & Documentation

```text
library-management-system/
├── .github/                  # CI workflow, CodeQL analysis, Dependabot, CODEOWNERS & issue/PR forms
├── client/                   # React 18 + Vite 5 + Tailwind 3 + Three.js ColorBends SPA
│   └── src/
│       ├── components/       # UI widgets, QR/barcode viewers, SimulatedCallOverlay, GlobalBackground
│       ├── context/          # AuthContext, NotificationContext (SSE), ToastContext
│       ├── layouts/          # AppLayout with fixed sidebar
│       └── pages/            # Student views + admin/ operational consoles
├── docs/                     # Complete technical documentation hub & SVG/PNG branding assets
│   ├── assets/               # Hero SVG & 1280x640 GitHub Social Preview SVG/PNG
│   ├── screenshots/          # Screenshot checklist & capture instructions
│   └── *.md                  # Architecture, API, DB, Testing, Security, Recovery, Troubleshooting, Roadmap, FAQ
├── jest/                     # Jest UI & isolated backend auth tests (Login.test.jsx, authBackend.test.js)
├── server/                   # Express 4 REST + SSE backend
│   ├── middleware/           # Auth (JWT + tokenVersion), RBAC, rate limiters, logger, errorHandler
│   ├── models/               # Mongoose schemas (Book, MirrorDocument, SyncJournal, RouterState, AuditLog)
│   ├── routes/               # 12 API route modules under /api/*
│   ├── scripts/              # Resumable Firebase/Mongo migration script
│   ├── services/             # Smart library, circulation, AI orchestrator/analytics, notifications, sync
│   └── utils/                # Brevo email adapter, Gemini client, Firestore quota guard, date/QR helpers
├── test/                     # 41 Node.js backend, security & failover test suites
├── ARCHITECTURE.md           # Full engineering manual & ERDs
├── CHANGELOG.md              # Verified Git commit & tag release history
├── CODE_OF_CONDUCT.md        # Community expectations & reporting
├── CONTRIBUTING.md           # Branch workflow, commits & verification gates
├── LICENSE                   # Proprietary license (All Rights Reserved — 2026)
├── SECURITY.md               # Private vulnerability reporting policy & audit notes
├── SUPPORT.md                # Evaluation assistance & bug reporting guide
└── THIRD_PARTY_NOTICES.md    # Open-source dependency license summary
```

Browse every guide from **[docs/README.md](docs/README.md)**.

---

## 11. Product Roadmap

- **Implemented in ResourceHub 2.0:** 2,500-seat Smart Library, Dual-Gate Viva Mode, signed QR/Barcode/RFID verification, Gemini two-step booking & verified AI analytics, real-time SSE + simulated browser calls, Brevo transactional emails, MongoDB Atlas primary cutover with quota-aware Firestore sync, Dark Mode flash-prevention theme, and full CI/security governance.
- **Short-Term Planned:** Dedicated React Testing Library (`jest/*.test.jsx`) component suites for Smart Library and Book Management pages, student-facing demand analytics, Redis/BullMQ external job queue durability, and anonymized UI screenshot captures.
- **Unimplemented Long-Term Vision:** Physical RFID/IoT turnstiles, native iOS/Android apps, carrier/VoIP phone call integration, UMS/ERP SSO sync, and payment gateway settlement.

Full milestone breakdown: [docs/ROADMAP.md](docs/ROADMAP.md).

---

## 12. Governance, Contributors & License

**Institution:** Chitkara University &nbsp;|&nbsp; **Faculty Evaluator:** Dr. Ravinder Kumar

| Contributor | Role & Verified Contributions |
| :--- | :--- |
| **Sarthak Khurana (`@Sarthak003khurana`)** | Repository Maintainer, System Architecture, MongoDB/Firestore Primary Migration & Failover, Gemini AI Assistant & Verified Analytics, Scheduler/SSE/Simulated Calls, Brevo Adapter, Jest Login/Auth Suites & Production Deployment |
| **Sahilpreet Singh Sidhu** | Early Smart Library, Authentication Modules & Root Documentation Contributions *(verified in Git history)* |
| **Shivani Jindal** | Frontend Resource/Catalog Views, Initial React Components & [Resource Management Guide](docs/RESOURCE_MANAGEMENT.md) *(verified in Git history)* |

### Copyright & License Notice

ResourceHub 2.0 is proprietary software governed by **[LICENSE](LICENSE)** (**Copyright © 2026 — All Rights Reserved**). Original copyright attribution recognizes the verified contributors above pending formal written contributor IP ownership confirmation. Public GitHub visibility and platform-native viewing/forking under GitHub Terms of Service are provided strictly for academic evaluation and portfolio review and do **not** authorize copying, modification, redistribution, or production deployment without prior written consent. Open-source dependencies remain governed by their respective licenses listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
