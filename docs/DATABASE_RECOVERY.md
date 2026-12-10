# ResourceHub 2.0 — Database Backup, Reconciliation & Recovery Runbook

This runbook documents safe recovery, synchronization, and controlled cutover procedures between **MongoDB Atlas (Primary)** and **Cloud Firestore (Secondary)**.

---

## 1. Recovery Principles & Non-Destructive Guardrails

1. **Zero Silent Overwrites:** Synchronization compares document versions/timestamps (`updatedAt`, `createdAt`, `passwordChangedAt`). Conflicting mutations are flagged explicitly in `conflictsCount` rather than blindly clobbered.
2. **Preserve Cryptographic Identity:** User UUIDs, `bcryptjs` password hashes, `tokenVersion` counters, QR gate pass tokens, and notification delivery deduplication keys must remain intact across migrations and failover switches.
3. **Never Activate Automatic Failback in Production:** Keep `DB_AUTO_FAILBACK=false` so failed-over instances never flip back until an operator inspects journal consistency (`pendingOperations === 0` and `conflictsCount === 0`).
4. **Keep Historical Archive Isolated:** The archived Firebase project (`liberary-manager`) is offline archival heritage only—never point production runtimes or sync scripts at it.

---

## 2. Backup Storage & Security Hygiene

- All database backup snapshots stored locally must remain under `server/data/backups/` or `migration-checkpoint*.json` (already excluded by `.gitignore`).
- **Never** commit database exports, user JSON dumps, or service-account files (`firebase-service-account*.json`) to Git.
- Verify Atlas automated snapshots (or `mongodump` exports stored in an encrypted vault off-repo) before running destructive maintenance.

---

## 3. Routine Incremental Synchronization

Under `DB_PRIMARY=mongodb` and `DB_SECONDARY=firestore`, normal writes commit to MongoDB and enqueue journal operations in `SyncJournal`.

Administrators can inspect or flush pending secondary sync entries safely:

```bash
# Check authoritative DB routing, pending journal entries, and quota circuit state
GET /api/admin/database/status
Authorization: Bearer <admin-jwt>

# Trigger bounded secondary batch sync (aborts cleanly if Firestore quota circuit is open)
POST /api/admin/database/sync
Authorization: Bearer <admin-jwt>
```

---

## 4. Controlled Failover & Failback Procedure

```mermaid
flowchart TD
    Normal["NORMAL: MongoDB Primary Active"] -->|"Atlas Outage Detected"| Verify{"replicaVerified == true &\npendingOperations == 0 &\nFirestore Quota Open?"}
    Verify -->|"Yes"| Degraded["DEGRADED_FIRESTORE\nFirestore Takes Write Ownership"]
    Verify -->|"No"| Blocked["BLOCKED (HTTP 503)\nPrevent Split-Brain Data Loss"]
    Degraded -->|"Atlas Restored"| Reconcile["Reconcile Reverse Changes\nConfirm conflictsCount = 0 & pending = 0"]
    Reconcile -->|"POST /api/admin/database/failback"| Normal
```

### Safe Cutover / Write-Freeze Steps (Production Maintenance)

1. **Pause Write Traffic & Schedulers:** Suspend incoming write traffic or place the backend into maintenance suspension so in-process notification/scheduler workers finish in-flight leases cleanly.
2. **Confirm Backups:** Capture an isolated pre-cutover snapshot (MongoDB + export checksum verification).
3. **Flush & Reconcile Journal:** Execute final differential reconciliation so:
   - `pendingOperations === 0`
   - `conflictsCount === 0`
   - `replicaVerified === true`
4. **Update Target Routing Env:** Verify `DB_PRIMARY`, `DB_SECONDARY`, `DB_FAILOVER_ENABLED`, and `DB_AUTO_FAILBACK` match the intended topology before restarting the backend.
5. **Verify Post-Restart Hydration:** Confirm `GET /api/health` returns `200 OK` and `GET /api/admin/database/status` reports `mode: "NORMAL"` with expected write ownership.

---

## 5. Resumable Script Reference (`server/scripts/migrateToNewFirebase.js`)

For full cross-project Firestore baseline restoration or dry-run delta audits from MongoDB, inspect `server/scripts/migrateToNewFirebase.js` (supports dry-run auditing, checkpointing, and `--skip-old-firebase` MongoDB-baseline mode without overwriting newer destination records). Always run with `--dry-run` first and never run write migrations against a live production instance without a maintenance freeze.
