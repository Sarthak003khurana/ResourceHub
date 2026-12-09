# RESOURCEHUB 2.0 — MONGODB ATLAS INTEGRATION & AUTOMATIC DATABASE FAILOVER REPORT

## 1. MongoDB Connectivity Result
- **`MONGODB_URI`:** Configured in backend `.env` (never printed or exposed).
- **Connection Normalization (`server/mongodb.js`):** `normalizeMongoUri()` successfully parses and URL-encodes the configured URI.
- **Live Atlas Connectivity Check (`initMongoDB()` / `test-mongo-connection.js`):** Returned **`MongooseServerSelectionError`** — Atlas Network Access IP Allowlist is currently blocking this machine's IP (`Could not connect to any servers in your MongoDB Atlas cluster. Make sure your current IP address is on your Atlas cluster's IP whitelist`).

## 2. Selected Database Name
- **`MONGODB_URI` Path Inspection:** The URI path has no database suffix (`<empty>`).
- **Selected Database (`extractDbNameFromUri` in `server/mongodb.js`):** Explicitly resolves to **`resourcehub`** (or the URI's database name if non-empty and not `'test'`), preventing accidental access to `'test'` or any unrelated database on the shared cluster.

## 3. Existing Firestore Accessibility
- **Live Cloud Firestore Probe:** `firestore.collection('users').limit(1).get()` returned **`8 RESOURCE_EXHAUSTED: Quota exceeded.`** (Spark free-plan daily read quota exhausted until Firebase resets at midnight Pacific Time / 1:30 PM IST).
- **Local Viva Fallback:** Local Firestore Emulator (`127.0.0.1:8080`, project `resourcehub-viva-local`) is running and verified.

## 4. Account Migration Results
- **Live Migration Status:** Blocked until Cloud Firestore daily quota resets AND MongoDB Atlas IP Access List allows this host's IP. No production accounts were fabricated, modified, or reset.
- **Implemented Migration Script (`scripts/sync-firestore-to-mongo.js` & `server/services/syncService.js`):** Preserves exact Firestore document IDs, original user UUIDs, email addresses, bcrypt password hashes, `role`, `tokenVersion`, `mustChangePassword`, `temporaryPasswordExpiresAt`, and timestamps across all 20 ResourceHub collections, with version conflict detection (`summary.conflicts`).

## 5. Data Synchronization Status
- **Durable Mutation Journal (`server/models/SyncJournal.js` + `server/services/syncService.js`):** Tracks every failover write with unique `opId`, `version`, `sourceDb`, `targetDb`, `status` (`PENDING` / `APPLIED` / `CONFLICT` / `FAILED`), duplicate `opId` prevention, and idempotent replay (`reconcilePendingToFirestore`).
- **Mirror Store (`server/models/MirrorDocument.js`):** Indexed by `{ collectionName, docId }` unique compound index + `data.email` index inside the `resourcehub` database (`rh_documents` & `rh_sync_journal` collections).

## 6. Database Router Implementation (`server/services/databaseRouter.js`)
- Supports `DB_PRIMARY=firestore`, `DB_SECONDARY=mongodb`, `DB_FAILOVER_ENABLED=true`, `DB_AUTO_FAILBACK=false`.
- **Availability Error Detection (`isDbAvailabilityError`):** Triggers ONLY on `RESOURCE_EXHAUSTED` (8), `UNAVAILABLE` (14), `DEADLINE_EXCEEDED` (4), network timeouts (`ETIMEDOUT`, `ECONNRESET`, `ECONNREFUSED`), or `MongooseServerSelectionError` / `MongoNetworkError`. Never triggers on `401`, `403`, `400`, or `404`.
- **Unified Repository (`server/services/unifiedRepository.js`):** Routes `auth.js`, `middleware/auth.js`, and `libraryService.js` collections seamlessly between Firestore and MongoDB `MirrorDocument` (with Mongoose transactions when replica set is active).

## 7. Failover and Recovery Safety
- Failover to MongoDB activates **only** when `isMongoConnected() === true` and `replicaVerified === true` (with exclusive `writeOwner`).
- Failback (`approveFailback`) is blocked while `pendingRemaining > 0` or `conflictsCount > 0`, ensuring zero silent overwrites.

## 8. Existing Account Login Verification & Duplicate Toast Fix
- Fixed duplicate login submissions and repeated error toasts in `client/src/pages/AuthPage.jsx` (`inFlightRef`) and `client/src/context/ToastContext.jsx` (active toast deduplication).
- Cloud Firestore original accounts cannot authenticate until Cloud Firestore quota resets (or until synced into Atlas once Atlas IP allowlist is updated). Returning HTTP `503` (`FIRESTORE_QUOTA_EXCEEDED`) when DB is unavailable.
- Local Viva Emulator accounts verified live (`viva-admin@resourcehub.local` `200`, `viva-student@resourcehub.local` `200`).

## 9–11. Two-Minute Reservation, Live Vacancy & Automated Simulated Call Results
- Verified live against Express + Local Firestore Emulator (`scripts/verify-viva-emulator-e2e.js`):
  - `+1m`, `+2m`, `Book Now (2m)` bookings (`201`), cancel restoration (`2500 -> 2499 -> 2500`), QR check-in (`200`, inside `1`), duplicate scan rejection (`401`), 10s overstay scheduler + automated simulated call notification (`callRequired: true`), ACK (`200`), QR check-out (`200`, `2500` restored).

## 12–13. Automated Tests & Production Build Results
- **`node --test test/*.test.js`:** **150 passed, 0 failed, 0 skipped** across **32** test suites (including `test/mongoFailover.test.js` with mocked/in-memory stores).
- **`server/test-mongo-connection.js` (live Atlas probe):** Fails with `MongooseServerSelectionError` due to Atlas IP Access List not whitelisting this machine's IP.
- **`npm run build`:** Vite production bundle built cleanly in **2.87s** with zero warnings.

## 14. Remaining Blockers
1. **MongoDB Atlas IP Allowlist:** Add your current IP (or `0.0.0.0/0` for Render/dynamic IPs if appropriate) in MongoDB Atlas **Network Access → IP Access List**.
2. **Cloud Firestore Spark Quota:** Wait for daily Spark quota reset (midnight PT / 1:30 PM IST), then run `node scripts/sync-firestore-to-mongo.js` (or click **Sync Replica** in the new Admin Dashboard **Database & Failover Status** panel).

## 15. Exact Startup Instructions
- **For Immediate Local Viva Testing (Firestore Emulator):**
  1. `java -jar "$env:USERPROFILE\.cache\firebase\emulators\cloud-firestore-emulator-v1.22.0.jar" --host=127.0.0.1 --port=8080 --project=resourcehub-viva-local`
  2. `npm run seed:viva`
  3. `npm run dev:viva`
- **For Cloud Firestore + MongoDB Atlas Failover (once Atlas IP & Firestore quota are unblocked):**
  1. `node scripts/sync-firestore-to-mongo.js`
  2. `npm run dev`
