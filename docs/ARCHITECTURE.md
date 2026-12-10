# ResourceHub 2.0 — System Architecture

> For the complete 1,200+ line historical engineering specification, ERDs, and early v1–v2 notes, see [../ARCHITECTURE.md](../ARCHITECTURE.md). This document provides the concise, updated **ResourceHub 2.0** production reference reflecting **MongoDB Atlas Primary (`DB_PRIMARY=mongodb`)** and **Cloud Firestore Quota-Aware Secondary (`DB_SECONDARY=firestore`)**.

---

## 1. High-Level Architectural Layers

1. **Client Layer (`client/`) — React 18 SPA**
   - Built with **Vite 5.4**, **React Router 6.28**, and **Tailwind CSS 3.4**.
   - **Dark Mode Default (`client/index.html`):** Early inline boot script initializes dark styling prior to React hydration (preventing Light Mode flash) while preserving user preference switching (`localStorage`).
   - **Visual Engine:** Three.js `ColorBends` animated WebGL backdrop (`GlobalBackground.jsx`) behind glassmorphic cards and a fixed navigation sidebar (`AppLayout.jsx`).
   - **Real-Time Client Infrastructure:** Authenticated `EventSource` SSE client inside `NotificationContext.jsx` drives live occupancy updates, notification badge counts, automatic `USER_PERMISSIONS_UPDATED` Viva Mode refreshes, and `SimulatedCallOverlay.jsx` (Web Speech API + looping browser ringtone).
2. **API & Middleware Layer (`server/server.js`, `server/middleware/`)**
   - Express `4.19` HTTP + SSE server exposing 12 modular route groups under `/api/*` plus `GET /api/health`.
   - Enforces origin allowlisting (`CORS_ORIGIN` in production), request logging (`logger.js`), targeted rate limiting (`rateLimit.js`), Bearer JWT verification + authoritative `tokenVersion` checks (`auth.js`), RBAC role guards (`rbac.js`), and centralized JSON error serialization (`errorHandler.js`).
3. **Domain Service Layer (`server/services/`)**
   - **Smart Library & Gates:** `libraryService.js`, `libraryAccessService.js`, `librarySessionService.js`, `libraryWaitlistService.js`, `librarySchedulerService.js`, `libraryAlertService.js`, `libraryAnalyticsService.js`, `libraryRealtimeService.js`, `rfidService.js`.
   - **Books & Equipment Circulation:** `circulationService.js`, `announcementService.js`.
   - **Notifications & Calls:** `notificationService.js`, `notificationOutboxService.js`, `notificationDeliveryService.js`.
   - **AI Subsystems (`server/services/ai/`):** `@google/genai` function-calling assistant (`assistantTools.js`, `assistantContextService.js`, `conversationService.js`), two-step confirmation (`actionConfirmationService.js`), quota circuit protection (`quotaManager.js`), seat recommendation engine (`recommendationService.js`), and verified analytics (`analyticsAiService.js`).
4. **Data & Failover Layer (`server/services/databaseRouter.js`, `unifiedRepository.js`, `syncService.js`)**
   - Authoritative primary store: **MongoDB Atlas (`resourcehub`)** using Mongoose sessions and ACID transactions.
   - Secondary store: **Google Cloud Firestore (`resourcehub-9ebef`)** maintained through `SyncJournal` differential batch sync with automatic `RESOURCE_EXHAUSTED` quota circuit-breaker backoff.

---

## 2. Frontend Route & Role Access Map (`client/src/App.jsx`)

| Route | View Component | Required Access |
| :--- | :--- | :--- |
| `/auth` | `AuthPage` | Public (Login, Register, Google Sign-In, Temporary Password Change) |
| `/` | `DashboardPage` | Authenticated (`student`, `faculty`, `lab_manager`, `admin`) |
| `/catalog`, `/catalog/:id` | `CatalogPage`, `ItemDetailPage` | Authenticated |
| `/timeline` | `TimelinePage` | Authenticated (14-day equipment schedule & personal loans) |
| `/waitlist` | `WaitlistPage` | Authenticated (Weighted priority waitlist queue) |
| `/fines` | `FinesPage` | Authenticated (Overdue/condition penalty ledger & settlement) |
| `/library` | `SmartLibraryPage` | Authenticated (2,500-seat booking, Viva Mode rapid controls, QR pass, live waitlists) |
| `/notifications` | `NotificationsPage` | Authenticated (Inbox, delivery preferences, simulated call alerts) |
| `/assistant` | `AssistantPage` | Authenticated (Gemini conversational assistant + two-step confirm cards) |
| `/profile` | `ProfileSettingsPage` | Authenticated (Password rotation, notification channels) |
| `/admin` | `AdminDashboardPage` | `admin`, `lab_manager` (Gemini AI System Analytics & KPIs) |
| `/admin/library` | `AdminLibraryPage` | `admin`, `lab_manager` (Global Viva controls, live attendance, exports, alerts) |
| `/admin/library/scanner` | `GateScannerPage` | `admin`, `lab_manager` (Camera QR/Barcode & RFID gate scanner) |
| `/admin/notifications` | `AdminNotificationsPage` | `admin`, `lab_manager` (Outbox monitor, announcements, demo call) |
| `/admin/circulation` | `AdminCirculationPage` | `admin`, `lab_manager` (Copy barcode issue/return lookup) |
| `/admin/items` | `AdminItemsPage` | `admin`, `lab_manager` (Catalog CRUD, Open Library ISBN autofill, bulk CSV/JSON import) |
| `/admin/users` | `AdminUsersPage` | `admin` only (Provision users, resend credentials, toggle Viva access, delete accounts) |
