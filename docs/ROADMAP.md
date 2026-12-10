# ResourceHub 2.0 — Product Roadmap

This roadmap accurately separates **implemented, verified capabilities** from **in-progress tasks** and **unimplemented future concepts**.

---

## Phase 1: Completed in ResourceHub 2.0

- [x] **2,500-Seat Smart Library Engine:** Half-hour interval capacity slots, concurrency-safe transactions, cancellation, walk-ins, waitlist temporary holds, and occupancy reconciliation.
- [x] **Viva Mode (Rapid Testing):** Dual-gate controls combining Global Admin Viva settings with per-user `vivaModeAccess`, real-time SSE `USER_PERMISSIONS_UPDATED` propagation, and 1–10 minute rapid booking workflows.
- [x] **Digital Credentials & Gate Operations:** Signed QR passes (`QR_TOKEN_SECRET`), Code 128 barcodes, simulated/admin-registered RFID card records, camera scanner page (`/admin/library/scanner`), check-in/out attendance ledger, and `NO_SHOW`/overstay lifecycle.
- [x] **Google Gemini AI Suite:** `@google/genai` multi-turn assistant with two-step action proposal confirmation (`POST /api/assistant/actions/:id/confirm`), quota circuit-breaker, plus Gemini-powered administrative System Analytics verified against database records.
- [x] **Real-Time SSE & Browser Simulated Overstay Calls:** Persistent authenticated SSE stream (`/api/notifications/stream`), in-app inbox, Brevo HTTPS transactional email delivery with HTML escaping, AES-256-GCM device token storage, and interactive incoming-call overlay + Web Speech API voice alerts.
- [x] **Resource & Circulation Desk:** Multi-copy book inventory, Open Library ISBN lookup, bulk CSV/JSON import, staff barcode copy issue/return (`/admin/circulation`), 14-day conflict-free equipment timeline, weighted priority waitlist, and fine settlement ledger.
- [x] **MongoDB Primary + Firestore Quota-Aware Secondary:** Full cutover to MongoDB Atlas primary (`DB_PRIMARY=mongodb`) with Mongoose ACID transactions, `SyncJournal`, quota circuit breaker, and gated failover (`MODES.BLOCKED` protection).
- [x] **Dark Mode Default & Flash Prevention:** Instant pre-paint theme bootstrap (`client/index.html`) paired with Three.js `ColorBends` backdrop and light/dark switcher.
- [x] **Industry-Grade Governance & CI/CD:** Proprietary license (`LICENSE`), third-party notices, community governance files, GitHub Actions CI + CodeQL, Dependabot, issue/PR templates, `.editorconfig`, `.gitattributes`, and full documentation portal.

---

## Phase 2: In Progress / Verification Milestones

- [ ] **Smart Library & Book Management Jest UI Suites:** Dedicated React Testing Library (`jest/*.test.jsx`) component test files complementing existing Node.js integration tests (currently `Login.test.jsx` + `authBackend.test.js` cover Jest UI/auth).
- [ ] **Stage 3B Time-Window Stabilization:** Investigate and stabilize the single observed failure in `test/stage3bRapidSession.test.js:180` (`callNotifs.length`) under the post-migration MongoDB-primary mock layer without modifying runtime logic prematurely.
- [ ] **Academic Screenshot Gallery & Final PDF Bundle:** Capture redacted live UI screenshots into `docs/screenshots/` once production deployment cutover stabilizes.

---

## Phase 3: Planned Enhancements (Short-Term)

- [ ] **Student-Facing AI Seat Analytics:** Personalized peak-hour forecasts and quiet-time suggestions backed by sufficient historical non-Viva sample data (`>= 5` bookings).
- [ ] **Persistent External Job Queue (Redis / BullMQ):** Move `librarySchedulerService` timers out of Node.js process memory so scheduled reminders survive container restarts or horizontal scaling cleanly.
- [ ] **Always-On Production Hosting & Observability:** Upgrade backend API hosting beyond free-tier sleep limits with structured latency/error telemetry alongside existing UptimeRobot health checks.

---

## Phase 4: Long-Term Architectural Vision (Unimplemented)

> **Transparency Note:** The items below are **not currently implemented** in ResourceHub 2.0 and represent potential future institutional integrations.

- [ ] **Physical IoT Turnstile & Hardware RFID Readers:** Hardware TCP/MQTT gate controllers replacing software-registered RFID card/simulator entry flows.
- [ ] **Real PSTN / VoIP Telephony Voice Reminders:** Cloud carrier calling (e.g., Twilio/Programmable Voice) replacing the current browser-only SSE + Web Speech API simulated incoming call.
- [ ] **Native Mobile Applications (Android / iOS):** Dedicated mobile clients with OS native push notifications and offline QR pass caching.
- [ ] **University Management System (UMS) / ERP SSO:** SAML/OIDC enterprise student roster synchronization and institutional single sign-on.
- [ ] **Online Payment Gateway Integration:** Verified UPI/Stripe/Razorpay settlement replacing the current internal fine-ledger settlement marker.
