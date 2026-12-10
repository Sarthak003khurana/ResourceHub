# ResourceHub 2.0 — Database Architecture & Synchronization

ResourceHub 2.0 operates an **exclusive-write-owner dual-database architecture** designed to combine strong transactional consistency with strict Firebase free-tier quota protection.

---

## 1. Authoritative Role Separation

| Store / Service | Production Env Setting | Authoritative Responsibility |
| :--- | :--- | :--- |
| **MongoDB Atlas (`resourcehub`)** | `DB_PRIMARY=mongodb` | Authoritative primary database and single write owner for all 36 synced collections, serving REST API reads, library booking transactions, attendance, notifications, and analytics. |
| **Google Cloud Firestore (`resourcehub-9ebef`)** | `DB_SECONDARY=firestore` | Quota-aware secondary replica synchronized asynchronously/batch-wise from `SyncJournal` (`syncService.js`) with failover allowed **only** when replica freshness, `pendingOperations === 0`, and open quota are verified. |
| **Firebase Authentication** | Active (Web + Admin SDK) | Retained continuously for Google Sign-In OAuth popup authentication (`firebaseAuth.verifyIdToken` in `POST /api/auth/google`), independent of which database owns writes. |

> **Important Historical Context:** Earlier ResourceHub `2.0.0-rc.1` iterations operated with Firestore primary and MongoDB secondary (`resourcehub-9ebef` replacing the archived `liberary-manager` project). After repeated daily `8 RESOURCE_EXHAUSTED` quota exhaustion on high-read `/api/library/live` and timeline paths, commit `8f727b7` promoted MongoDB Atlas (`resourcehub`) to authoritative primary. Zero runtime code connects to the archived `liberary-manager` project.

---

## 2. Database Router & Ownership Modes (`server/services/databaseRouter.js`)

The router persists operational state cleanly in MongoDB (`RouterState` model, key `primary_router`) so restarts hydrate safely rather than falling back to unsafe dual writes.

| Router Mode | `activeDb` / `writeOwner` | Operational Behavior |
| :--- | :--- | :--- |
| `NORMAL` | `mongodb` / `mongodb` | Normal production operation (`DB_PRIMARY=mongodb`). All reads, queries, and ACID transactions run against MongoDB Atlas; mutations enqueue compact entries in `SyncJournal`. |
| `DEGRADED_FIRESTORE` | `firestore` / `firestore` | Activated only via controlled failover when `MONGODB_URI` / Atlas fails availability checks AND `replicaVerified === true`, `pendingOperations === 0`, and Firestore quota circuit is closed. |
| `DEGRADED_MONGODB` | `mongodb` / `mongodb` | Symmetric degraded state used when `DB_PRIMARY=firestore` fails over to MongoDB Atlas (retained for backward compatibility and regression suites). |
| `RECOVERY_REQUIRED` | Active fallback DB | Failback requested while `pendingOperations > 0` or `conflictsCount > 0`; failback is blocked until reconciliation finishes cleanly. |
| `BLOCKED` | No unsafe switch | Explicit guardrail state rejecting failover to an unverified, stale, or quota-exhausted secondary database instead of risking split-brain data loss (`HTTP 503`). |

---

## 3. Unified Transaction & Query Repository (`server/services/unifiedRepository.js`)

Services do **not** construct raw database-specific queries inconsistently. Instead, they invoke:

- **`getRepositoryCollection(collectionName)`** — Returns a unified Firestore-compatible collection query builder (`.doc()`, `.where()`, `.orderBy()`, `.limit()`, `.get()`, `.set()`, `.update()`, `.delete()`) backed either by **MongoDB (`MirrorDocument` collection wrapper)** or **Firestore Admin SDK** matching the active primary.
- **`runUnifiedTransaction(async (tx) => ...)`** — Guarantees that every read and write inside a critical reservation, cancellation, check-in, checkout, extension, or job-claim transaction targets the **same database instance** and (on MongoDB) binds operations to a **single Mongoose ACID ClientSession** (`session.withTransaction`). This permanently prevents the mixed-handle bug (`refOrQuery must be a DocumentReference...`) when failover or routing state changes.

---

## 4. Core Mongoose Schemas & Synchronized Collections (`server/models/`)

- `Book.js` — Native structured book inventory collection with atomic `$inc` / `$gt: 0` conditional decrements.
- `MirrorDocument.js` — Generalized, indexed document store preserving Firestore-compatible string IDs (`collectionName` + `docId` compound uniqueness + flexible `data` payload + `updatedAt`) for unified repository queries across all domain collections.
- `SyncJournal.js` — Durable mutation outbox tracking pending secondary replication entries (`upsert`, `delete`, timestamps, status, retry count).
- `RouterState.js` — Persistent singleton (`primary_router`) recording `activeDb`, `mode`, `replicaVerified`, `pendingOperations`, and `conflictsCount`.
- `AuditLog.js` — Immutable operational security and administrative action log.
- `DemoCategory.js` & `DemoItem.js` — Diagnostic schema collections backing `/api/mongo-demo`.

### Synchronized Collections Inventory (36 Collections in `server/services/syncService.js`)

- **Users & Auth:** `users`
- **Catalog & Circulation:** `items`, `books`, `book_copies`, `book_copy_barcodes`, `book_loans`, `equipment`, `reservations`
- **Smart Library & Gates:** `library_config`, `library_bookings`, `library_capacity_slots`, `library_occupancy`, `library_attendance`, `library_access_logs`, `library_activity_logs`, `library_waitlist`, `library_jobs`, `library_rfid_cards`, `library_operational_alerts`, `library_occupancy_snapshots`, `library_analytics_daily`, `library_analytics_hourly`, `library_realtime_events`
- **Fines, Notifications & Announcements:** `fines`, `notifications`, `notification_events`, `library_notification_events`, `notification_deliveries`, `notification_preferences`, `notification_devices`, `announcements`
- **Gemini AI & Quotas:** `ai_conversations`, `assistant_conversations`, `assistant_messages`, `assistant_action_proposals`, `ai_quota_state`

---

## 5. Quota Circuit Breaker & Security Rules

- **`server/utils/firestoreQuota.js`:** Detects gRPC code `8` (`RESOURCE_EXHAUSTED` / `"Quota exceeded"`), trips an exponential/cooldown quota circuit breaker immediately, halts secondary batch pushes without tight retry loops, and allows `/api/library/live`, timelines, and quiet-time recommendations to continue serving cleanly from MongoDB Atlas primary.
- **`firestore.rules`:** Denies all direct browser/Client SDK reads and writes (`allow read, write: if false;`), forcing every database operation through the authenticated Express API gateway.
- **`firestore.indexes.json`:** Defines the 4 composite indexes supporting secondary Firestore queries (`reservations` by `itemId + status` and `userId + status`; `library_jobs` by `status + scheduledAtMs`; `notifications` by `userId + createdAt`).
