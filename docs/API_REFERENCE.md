# ResourceHub 2.0 — REST & SSE API Reference

All routes are mounted under `/api` in [server/server.js](../server/server.js). An importable Postman specification is available at [../ResourceHub_Postman_Collection.json](../ResourceHub_Postman_Collection.json).

---

## 1. Conventions, Authentication & Error Semantics

- **Authentication Header:** Protected endpoints require `Authorization: Bearer <jwt>`.
- **Session Revocation:** JWT claims include `tokenVersion`; incrementing a user's `tokenVersion` on the server invalidates prior tokens immediately.
- **Forced First-Login Reset:** Users flagged `mustChangePassword: true` receive restricted access until `POST /api/auth/change-password` succeeds.
- **Idempotency:** Reservation creation routes accept optional `X-Idempotency-Key` (or request body keys) to prevent double booking on network retries.
- **Common Error Codes:**
  - `400 Bad Request` — Schema/policy/time-window validation failure
  - `401 Unauthorized` — Missing, expired, or `tokenVersion`-revoked JWT (distinct from QR pass errors so scanner mistakes do not sign out staff)
  - `403 Forbidden` — Insufficient RBAC role or `mustChangePassword` lock
  - `404 Not Found` — Missing resource or unknown `/api/*` path
  - `409 Conflict` — Capacity exhaustion, overlapping reservation, duplicate active loan, or unsafe database failback
  - `429 Too Many Requests` — Rate limit / Gemini RPM or daily budget protection
  - `503 Service Unavailable` — Temporary database unavailability when primary and failover stores cannot serve safely

---

## 2. Health & System Status

| Method | Path | Auth / Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Liveness check (`status: "ok"`, environment, ISO timestamp) |

---

## 3. Authentication & Users (`/api/auth`)

| Method | Path | Auth / Role | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/login` | Public | Email + password login returning JWT and sanitized user profile |
| `POST` | `/api/auth/register` | Public | Self-service `student` / `faculty` registration (role escalation blocked server-side) |
| `POST` | `/api/auth/google` | Public | Verifies Firebase ID token from Google Sign-In popup and issues session JWT |
| `POST` | `/api/auth/resend-onboarding` | Public | Resends verification/onboarding email via Brevo |
| `POST` | `/api/auth/change-password` | Authenticated | Rotates password, clears `mustChangePassword` & `temporaryPasswordExpiresAt`, increments `tokenVersion` |
| `GET` | `/api/auth/me` | Authenticated | Returns authoritative user profile + effective Viva permissions |
| `POST` / `GET` | `/api/auth/logout` | Authenticated | Invalidates active session state |
| `GET` | `/api/auth/users` | `admin` | Lists all accounts (password hashes omitted) |
| `POST` | `/api/auth/admin/create-user` | `admin` | Creates pre-provisioned account with temporary password & Brevo email |
| `POST` | `/api/auth/admin/resend-credentials/:id` | `admin` | Regenerates temporary credentials & resends Brevo email |
| `PATCH` | `/api/auth/users/:id/viva-access` | `admin` | Toggles individual `vivaModeAccess`, invalidates cache & pushes `USER_PERMISSIONS_UPDATED` over SSE |
| `DELETE` | `/api/auth/users/:id` | `admin` | Removes user account safely |

---

## 4. Catalog Items (`/api/items`) & Book Circulation (`/api/circulation`)

| Method | Path | Auth / Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/items` | Public / Auth | Filter catalog books & equipment by type, category, search term |
| `GET` | `/api/items/:id` | Public / Auth | Detailed book/equipment metadata |
| `GET` | `/api/items/barcode/:code` | Public / Auth | Look up book copy by Code 128 barcode / ISBN |
| `GET` | `/api/items/lookup/isbn/:isbn` | Public / Auth | Fetch metadata & cover via Open Library |
| `GET` | `/api/items/export/csv` | `admin`, `lab_manager` | Export formula-escaped catalog inventory CSV |
| `POST` | `/api/items` | `admin`, `lab_manager` | Create new catalog item |
| `PUT` | `/api/items/:id` | `admin`, `lab_manager` | Update catalog item fields/quantities |
| `DELETE` | `/api/items/:id` | `admin`, `lab_manager` | Delete catalog item |
| `POST` | `/api/items/bulk-import` | `admin`, `lab_manager` | Bulk JSON import with duplicate ISBN copy merging |
| `POST` | `/api/items/bulk-import-file` | `admin`, `lab_manager` | Multipart CSV/JSON file upload via `multer` |
| `POST` | `/api/items/migration/run` | `admin`, `lab_manager` | Trigger catalog migration verification helper |
| `GET` | `/api/circulation/patron` | `admin`, `lab_manager` | Look up patron loans and eligibility by email/ID |
| `GET` | `/api/circulation/lookup` | `admin`, `lab_manager` | Resolve item/copy barcode for desk counter circulation |
| `POST` | `/api/circulation/copies` | `admin`, `lab_manager` | Register physical copy barcodes for a book |
| `POST` | `/api/circulation/issue` | `admin`, `lab_manager` | Issue physical book copy transactionally |
| `POST` | `/api/circulation/return` | `admin`, `lab_manager` | Process copy return, overdue fine calculation & waitlist trigger |
| `GET` | `/api/circulation/recent` | `admin`, `lab_manager` | View recent circulation desk transactions |

---

## 5. Reservations, Waitlist & Fines (`/api/reservations`, `/api/waitlist`, `/api/fines`)

| Method | Path | Auth / Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/reservations/equipment-schedule` | Public / Auth | 14-day timeline schedule for conflict-free equipment booking |
| `GET` | `/api/reservations` | Authenticated | List personal reservations (or institution-wide for staff) |
| `POST` | `/api/reservations` | Authenticated | Atomic book loan decrement (`> 0`) or equipment overlap-checked booking |
| `POST` | `/api/reservations/:id/return` | Authenticated | Return book / complete reservation with condition audit & automatic fine assessment |
| `POST` | `/api/reservations/:id/cancel` | Authenticated | Cancel reservation & restore stock atomically |
| `GET` | `/api/waitlist` | Authenticated | View weighted priority waitlist queues |
| `POST` | `/api/waitlist` | Authenticated | Join waitlist when resource copies/slots are unavailable |
| `DELETE` | `/api/waitlist/:id` | Authenticated | Leave waitlist entry |
| `GET` | `/api/fines` | Authenticated | Retrieve unpaid/paid fine ledger (scoped to user unless staff) |
| `POST` | `/api/fines/:id/pay` | Authenticated | Record fine settlement (`paid: true`, `status: 'paid'`) |

---

## 6. Smart Library, Gates, RFID & Library Analytics (`/api/library`)

### Student & General Library Endpoints

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/library/config` | Authenticated | Effective booking policy (Global Viva flag × user eligibility, hours, capacities) |
| `GET` | `/api/library/availability` | Authenticated | Interval capacity snapshot across requested date/window |
| `GET` | `/api/library/live` | Authenticated | Real-time occupancy, available seats, active/overstay counts |
| `GET` | `/api/library/availability/timeline` | Authenticated | Hourly seat demand breakdown |
| `GET` | `/api/library/recommended-times` | Authenticated | AI/historical quiet-time recommendations (flags insufficient non-Viva samples) |
| `GET` | `/api/library/realtime/backfill` | Authenticated | Replay missed SSE events after transient reconnect |
| `GET` | `/api/library/occupancy` | Authenticated | Current inside headcount summary |
| `POST` | `/api/library/bookings` | Authenticated | Atomic transaction reserving capacity slots, creating booking, QR pass & scheduler jobs |
| `GET` | `/api/library/bookings/me` | Authenticated | User's seat reservations |
| `GET` | `/api/library/bookings/:id` | Authenticated | Booking details + pass metadata |
| `POST` | `/api/library/bookings/:id/cancel` | Authenticated | Cancel booking & release slot capacity atomically |
| `GET` | `/api/library/bookings/:id/pass` | Authenticated | Signed QR token & Code 128 credential payload |
| `POST` | `/api/library/bookings/:id/pass/refresh` | Authenticated | Rotate QR credential cleanly |
| `GET` | `/api/library/bookings/:id/session` | Authenticated | Server-synchronized remaining timer, status & extension eligibility |
| `POST` | `/api/library/bookings/:id/extend` | Authenticated | Extend active session, reschedule reminder jobs & clear overstay call state |
| `GET` | `/api/library/attendance/me` | Authenticated | Personal library visit & attendance log |
| `GET` / `POST` / `DELETE` | `/api/library/waitlist/*` | Authenticated | Join/view/leave seat capacity waitlist + accept/decline temporary holds (`:id/accept`, `:id/decline`) |

### Staff & Admin Library Operations (`admin`, `lab_manager`)

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/library/admin/bookings` | Inspect all library reservations |
| `PUT` | `/api/library/admin/config` | Toggle Global Viva Mode, adjust capacities, hours, grace windows & allowlist |
| `GET` | `/api/library/admin/overview` | Operational occupancy & alert overview |
| `POST` | `/api/library/access/check-in` | Gate check-in via signed QR, barcode, RFID card UID, or booking ID |
| `POST` | `/api/library/access/check-out` | Gate checkout restoring capacity & cancelling active overstay call state |
| `GET` | `/api/library/admin/attendance` & `/api/library/admin/access-logs` | Audit gate check-in/out logs |
| `GET` / `POST` | `/api/library/admin/rfid/*` | Register/revoke/list RFID smart cards (`cards`, `register`, `revoke`) |
| `POST` | `/api/library/admin/walk-in`, `/admin/manual-checkout`, `/admin/cleanup-expired` | Walk-in issuance & staff administrative override tools |
| `GET` | `/api/library/admin/sessions`, `/overstays`, `/no-shows`, `/waitlist` | Live active session monitors |
| `GET` / `POST` | `/api/library/admin/scheduler`, `/admin/scheduler/run`, `/admin/reconcile` | Scheduler introspection, manual tick trigger & capacity drift reconciliation |
| `GET` | `/api/library/analytics/*` | `overview`, `occupancy`, `visitors`, `heatmap`, `peak-hours`, `bookings`, `overstays`, `waitlist` |
| `POST` | `/api/library/admin/snapshots/capture` | Capture 15-minute occupancy snapshot |
| `GET` / `POST` | `/api/library/admin/alerts/*` | Evaluate and resolve operational capacity/overstay alerts |
| `GET` | `/api/library/admin/reports/export` | Export formula-safe CSV/JSON library reports |

---

## 7. Notifications, SSE Stream & Simulated Calls (`/api/notifications`)

| Method | Path | Auth / Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/notifications/stream` | Authenticated | Long-lived authenticated SSE channel pushing alerts, Viva permission updates & overstay call triggers |
| `GET` | `/api/notifications` & `/unread-count` | Authenticated | Fetch user inbox & unread badge count |
| `PATCH` | `/api/notifications/:id/read` & `/:id/archive` | Authenticated | Update message read/archive status |
| `POST` | `/api/notifications/read-all` | Authenticated | Mark all inbox messages read |
| `POST` | `/api/notifications/:id/call-response` | Authenticated | Acknowledge or respond to browser simulated overstay call |
| `GET` / `PUT` | `/api/notifications/preferences` | Authenticated | Manage in-app, email, push & voice call channel preferences |
| `GET` / `POST` / `DELETE` | `/api/notifications/devices` | Authenticated | Manage AES-256-GCM encrypted FCM device tokens |
| `GET` / `POST` | `/api/notifications/admin/*` | `admin`, `lab_manager` | Inspect outbox `deliveries` / `health`, `retry/:id`, trigger `process`, manage `announcements`, or test `demo-call` |

---

## 8. Gemini AI Assistant (`/api/assistant`) & Admin Analytics (`/api/analytics`)

| Method | Path | Auth / Role | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/assistant/chat` | Authenticated | Send message to `@google/genai` function-calling orchestrator |
| `GET` / `POST` | `/api/assistant/conversations` | Authenticated | List or create AI chat sessions |
| `GET` / `PATCH` / `DELETE` | `/api/assistant/conversations/:id` | Authenticated | Load, rename, or delete a conversation |
| `POST` | `/api/assistant/actions/:id/confirm` | Authenticated | Explicitly confirm a proposed reservation/loan/extension action |
| `POST` | `/api/assistant/actions/:id/cancel` | Authenticated | Cancel an unconfirmed AI proposal |
| `GET` | `/api/assistant/status` & `/suggestions` | Authenticated | Provider availability, remaining daily budget & quick prompts |
| `GET` | `/api/assistant/admin/health` | `admin`, `lab_manager` | Quota telemetry and AI health summary |
| `GET` | `/api/analytics/overview` | `admin`, `lab_manager` | Gemini-analyzed & deterministically verified catalog, loan, penalty & category analytics (`?refresh=true` rate-limited) |

---

## 9. Database Routing & Diagnostics (`/api/admin/database`, `/api/mongo-demo`)

| Method | Path | Auth / Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/admin/database/status` | `admin` | Live active DB, write owner, mode, `pendingOperations`, `conflictsCount`, `replicaVerified`, quota circuit state |
| `POST` | `/api/admin/database/sync` | `admin` | Execute controlled differential batch sync (`syncPendingBatchSafe`) |
| `POST` | `/api/admin/database/failover` | `admin` | Manually initiate gated failover when replica verification passes |
| `POST` | `/api/admin/database/failback` | `admin` | Fail back cleanly to configured primary once pending journal entries reach `0` |
| `GET` / `POST` / `PUT` / `DELETE` | `/api/mongo-demo/*` | Public / Dev Diagnostic | Standalone Mongoose demo CRUD (`/status`, `/categories`, `/items`, `/seed`) |

---

## 10. Example Request & Response Contract (Placeholders)

```http
POST /api/library/bookings HTTP/1.1
Authorization: Bearer <jwt-token>
X-Idempotency-Key: bk-demo-20261210-001
Content-Type: application/json

{
  "date": "2026-12-10",
  "startTime": "10:00",
  "durationMinutes": 120
}
```

```json
{
  "booking": {
    "id": "booking-uuid",
    "libraryId": "main-library",
    "status": "CONFIRMED",
    "bookingMode": "NORMAL",
    "date": "2026-12-10",
    "startTime": "10:00",
    "endTime": "12:00",
    "entryGraceMinutes": 15
  },
  "pass": {
    "qrToken": "RH2.<signed-credential-payload>",
    "barcodeText": "RH2-BK-SAMPLE"
  }
}
```
