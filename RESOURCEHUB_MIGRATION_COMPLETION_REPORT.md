# RESOURCEHUB 2.0 — MIGRATION & RECOVERY STATUS REPORT

**Updated:** 2026-12-09T05:26Z (`10:56 IST` / `21:26 PST`)  
**Status:** **RULES & INDEXES DEPLOYED TO `resourcehub-9ebef`; LIVE MIGRATION PAUSED FOR `liberary-manager` QUOTA RESET**

> Per the strict data-preservation rules (*"If the old Firebase quota is exhausted: Stop further requests to the old project. Do not silently proceed with an incomplete MongoDB-only migration."*), live migration execution (`--execute`) is safely paused until `liberary-manager`'s Spark daily quota resets at **00:00 PST (`13:30 IST`)**.

---

## 1. Current External Blocker

- **`liberary-manager` Daily Spark Quota Exhausted:**
  - `firebase-service-account.old.json` (`project_id: "liberary-manager"`) and `firebase-service-account.json` (`project_id: "resourcehub-9ebef"`) both initialized separate named Admin SDK instances cleanly.
  - The single bounded read probe (`users` limit 1) against `resourcehub-9ebef` succeeded (`size=0`).
  - The single bounded read probe (`users` limit 1) against `liberary-manager` failed with:
    `8 RESOURCE_EXHAUSTED: Quota exceeded.`
  - **Action Needed / Options:**
    - **Option 1 (Recommended — Full Data Recovery):** Wait until `00:00 PST` (`13:30 IST`, ~2.5 hours from `10:56 IST`) when `liberary-manager` quota resets, then resume migration (`--dry-run` + `--execute`) to recover all post-`2026-12-08T04:35Z` delta records.
    - **Option 2 (Explicit Override):** Authorize migrating immediately from the verified MongoDB Atlas backup/replica only (`node server/scripts/migrateToNewFirebase.js --execute --skip-old-firebase`).

---

## 2. Verification Breakdown by Evidence Level

### A. Implemented
- Expanded `SYNC_COLLECTIONS` in [syncService.js](file:///d:/My%20Projects/library-management-system/server/services/syncService.js) to 36 collections (`38` audited collections in [migrateToNewFirebase.js](file:///d:/My%20Projects/library-management-system/server/scripts/migrateToNewFirebase.js)).
- Built resumable, conflict-safe migration script [migrateToNewFirebase.js](file:///d:/My%20Projects/library-management-system/server/scripts/migrateToNewFirebase.js) with separate `old-liberary-manager` / `new-resourcehub-9ebef` Admin SDK instances, freshness/version conflict resolution, `_rh_tx_verify`/`_connection_probe` exclusion, stale job reconciliation, and checkpoints.
- Hardened [notificationDeliveryService.js](file:///d:/My%20Projects/library-management-system/server/services/notificationDeliveryService.js), [librarySchedulerService.js](file:///d:/My%20Projects/library-management-system/server/services/librarySchedulerService.js), and [libraryService.js](file:///d:/My%20Projects/library-management-system/server/services/libraryService.js) (bounded queries, `runUnifiedTransaction`, MongoDB failover routing, 5s rapid boost, and 60s idle recovery).
- Enhanced [NotificationContext.jsx](file:///d:/My%20Projects/library-management-system/client/src/context/NotificationContext.jsx) and [SimulatedCallOverlay.jsx](file:///d:/My%20Projects/library-management-system/client/src/components/notifications/SimulatedCallOverlay.jsx) (live SSE toasts, auto-dismiss on checkout/extension, user-gesture Web Audio unlock, repeating ringtone, `Enable Audio Alerts & Play` fallback).

### B. Automated-Test Verified
- **Full Node.js Test Suite (`node --test --test-concurrency=1 test/*.test.js`):**
  - **169 / 169 passing** across **37 suites** (`0` failures, `0` skipped, `31.84s`), including [vivaAccessToggle.test.js](file:///d:/My%20Projects/library-management-system/test/vivaAccessToggle.test.js), [vivaNotificationsAndCalls.test.js](file:///d:/My%20Projects/library-management-system/test/vivaNotificationsAndCalls.test.js), and [migrationSafety.test.js](file:///d:/My%20Projects/library-management-system/test/migrationSafety.test.js).
- **Production Client Build (`npm --prefix client run build`):**
  - **Passed** (`vite build` in `5.29s`, `2186 modules transformed`).

### C. Live Backend / Cloud Verified
- **Firestore Rules & Composite Indexes Deployed to `resourcehub-9ebef`:**
  - `firebase deploy --only firestore --project resourcehub-9ebef --non-interactive` **succeeded** (`exit 0`, `15s`):
    - Released strict deny-by-default [firestore.rules](file:///d:/My%20Projects/library-management-system/firestore.rules) (`allow read, write: if false;`).
    - Deployed all 4 composite indexes in [firestore.indexes.json](file:///d:/My%20Projects/library-management-system/firestore.indexes.json) to `(default)` database.
- **New Firebase (`resourcehub-9ebef`) Probe:** Connected cleanly (`users` limit 1: `OK, size=0`).
- **MongoDB Atlas (`Cluster0 / resourcehub`):** Connected (`readyState: 1`); restorable backup saved at `server/data/backups/pre-migration-mongodb-backup.json` (`rh_documents: 207`, `rh_sync_journal: 138`, `rh_router_state: 1`, `books: 61`).

### D. Blocked or Unverified (Pending `liberary-manager` Quota Reset)
- Old Firebase delta recovery & 3-way dry-run reconciliation (blocked on `liberary-manager` `8 RESOURCE_EXHAUSTED`).
- Actual migration execution (`--execute`), post-migration data verification, `resourcehub-9ebef` primary activation, MongoDB replica re-verification, and live Phase 11–18 functional/E2E verification (APIs, Viva 2-min lifecycle, simulated call browser UI, Gemini, Brevo, failover).
