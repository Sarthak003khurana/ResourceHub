#!/usr/bin/env node
/**
 * Resumable, conflict-safe migration script for ResourceHub:
 * Reconciles MongoDB Atlas (rh_documents + rh_sync_journal) and optional
 * old Firebase delta (liberary-manager) into the new Firebase project (resourcehub-9ebef).
 *
 * Defaults to --dry-run (read-only). Pass --execute only after explicit authorization.
 */
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const admin = require('firebase-admin');
const { initMongoDB, mongoose } = require('../mongodb');
const { SYNC_COLLECTIONS } = require('../services/syncService');

const ALL_APP_COLLECTIONS = Array.from(new Set([...SYNC_COLLECTIONS, 'waitlist', 'rfid_cards']));
const EXCLUDED_COLLECTIONS = new Set(['_rh_tx_verify', '_connection_probe']);

function parseArgs(argv) {
  const args = new Set(argv.slice(2));
  const checkpointArg = argv.find((a) => a.startsWith('--checkpoint-file='));
  return {
    execute: args.has('--execute'),
    dryRun: !args.has('--execute') || args.has('--dry-run'),
    skipOldFirebase: args.has('--skip-old-firebase'),
    checkpointFile: checkpointArg
      ? checkpointArg.split('=')[1]
      : path.join(__dirname, '..', '..', 'migration-checkpoint.json'),
  };
}

function loadServiceAccount(filePath, envVarName) {
  if (process.env[envVarName]) {
    return JSON.parse(process.env[envVarName]);
  }
  if (fs.existsSync(filePath)) {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
  return null;
}

function toMs(val) {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val?.toDate === 'function') return val.toDate().getTime();
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function extractFreshness(doc) {
  if (!doc || typeof doc !== 'object') return { version: 0, tsMs: 0 };
  const version = Number(doc.version || doc.lifecycleRevision || 0);
  const tsMs = Math.max(
    toMs(doc.updatedAtMs),
    toMs(doc.updatedAt),
    toMs(doc.checkedOutAt),
    toMs(doc.checkedInAt),
    toMs(doc.completedAt),
    toMs(doc.createdAtMs),
    toMs(doc.createdAt)
  );
  return { version, tsMs };
}

function pickNewerRecord(a, b, labelA, labelB, conflicts, key) {
  if (!a && !b) return null;
  if (!a) return { data: b, source: labelB };
  if (!b) return { data: a, source: labelA };

  const fa = extractFreshness(a);
  const fb = extractFreshness(b);
  if (fb.tsMs > fa.tsMs) return { data: b, source: labelB };
  if (fa.tsMs > fb.tsMs) return { data: a, source: labelA };
  if (fb.version > fa.version) return { data: b, source: labelB };
  if (fa.version > fb.version) return { data: a, source: labelA };

  // Tie-breaker: report if payloads differ meaningfully
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    conflicts.push({
      key,
      reason: `Equal freshness between ${labelA} and ${labelB}; kept ${labelB}`,
      tsMs: fb.tsMs,
    });
    return { data: b, source: labelB };
  }
  return { data: a, source: labelA };
}

function normalizeForFirestore(value) {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return admin.firestore.Timestamp.fromDate(value);
  if (typeof value.toDate === 'function') return value;
  if (Array.isArray(value)) return value.map(normalizeForFirestore);
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) out[k] = normalizeForFirestore(v);
  }
  return out;
}

async function main() {
  const opts = parseArgs(process.argv);
  const rootDir = path.join(__dirname, '..', '..');

  // 1. Load New & Old Firebase service accounts separately
  const newSa = loadServiceAccount(
    path.join(rootDir, 'firebase-service-account.json'),
    'FIREBASE_SERVICE_ACCOUNT'
  );
  if (!newSa || newSa.project_id !== 'resourcehub-9ebef') {
    throw new Error(
      `New Firebase service account must belong to resourcehub-9ebef (found: ${newSa?.project_id || 'MISSING'}).`
    );
  }

  const oldSa = loadServiceAccount(
    path.join(rootDir, 'firebase-service-account.old.json'),
    'OLD_FIREBASE_SERVICE_ACCOUNT'
  );

  const newApp = admin.initializeApp(
    { credential: admin.credential.cert(newSa), projectId: newSa.project_id },
    'new-resourcehub-9ebef'
  );
  const newDb = newApp.firestore();

  let oldApp = null;
  let oldDb = null;
  let oldFirebaseStatus = 'MISSING_CREDENTIALS';
  if (opts.skipOldFirebase) {
    oldFirebaseStatus = 'SKIPPED_BY_FLAG';
  } else if (oldSa) {
    if (oldSa.project_id !== 'liberary-manager') {
      oldFirebaseStatus = `PROJECT_MISMATCH (${oldSa.project_id})`;
    } else {
      oldApp = admin.initializeApp(
        { credential: admin.credential.cert(oldSa), projectId: oldSa.project_id },
        'old-liberary-manager'
      );
      oldDb = oldApp.firestore();
      oldFirebaseStatus = 'INITIALIZED';
    }
  }

  // 2. Connect MongoDB Atlas (resourcehub)
  await initMongoDB();
  const mongoDb = mongoose.connection.db;

  const mirrorDocs = await mongoDb.collection('rh_documents').find({}).toArray();
  const journalDocs = await mongoDb
    .collection('rh_sync_journal')
    .find({ status: 'PENDING' })
    .sort({ createdAtMs: 1 })
    .toArray();

  // Group MongoDB snapshots
  const mergedMap = new Map(); // key: `${col}::${docId}` -> { col, docId, data, source, deleted }
  const mongoCounts = {};
  for (const m of mirrorDocs) {
    if (EXCLUDED_COLLECTIONS.has(m.collectionName)) continue;
    mongoCounts[m.collectionName] = (mongoCounts[m.collectionName] || 0) + 1;
    mergedMap.set(`${m.collectionName}::${m.docId}`, {
      col: m.collectionName,
      docId: m.docId,
      data: m.data,
      source: 'mongodb_mirror',
      deleted: false,
    });
  }

  // 3. Read Old Firebase Delta (if available)
  const oldCounts = {};
  const newlyRecoveredCounts = {};
  let oldReadsEstimate = 0;
  const conflicts = [];
  if (oldDb) {
    try {
      for (const col of ALL_APP_COLLECTIONS) {
        const snap = await oldDb.collection(col).get();
        oldReadsEstimate += Math.max(1, snap.size);
        oldCounts[col] = snap.size;
        for (const doc of snap.docs) {
          const key = `${col}::${doc.id}`;
          const existing = mergedMap.get(key);
          const oldData = doc.data();
          if (!existing) {
            mergedMap.set(key, {
              col,
              docId: doc.id,
              data: oldData,
              source: 'old_firebase',
              deleted: false,
            });
            newlyRecoveredCounts[col] = (newlyRecoveredCounts[col] || 0) + 1;
          } else {
            const chosen = pickNewerRecord(
              existing.data,
              oldData,
              existing.source,
              'old_firebase',
              conflicts,
              key
            );
            if (chosen.source === 'old_firebase') {
              newlyRecoveredCounts[col] = (newlyRecoveredCounts[col] || 0) + 1;
            }
            mergedMap.set(key, {
              col,
              docId: doc.id,
              data: chosen.data,
              source: chosen.source,
              deleted: false,
            });
          }
        }
      }
      oldFirebaseStatus = 'READ_SUCCEEDED';
    } catch (err) {
      oldFirebaseStatus = `READ_FAILED (${err.code || 'ERR'}: ${err.message})`;
    }
  }

  // 4. Reconcile 138 PENDING sync journal entries safely (newer snapshot wins)
  const journalReport = {
    totalPending: journalDocs.length,
    excludedProbeEntries: 0,
    appliedOrNewer: 0,
    skippedOlderThanSnapshot: 0,
    deletions: 0,
  };

  for (const j of journalDocs) {
    if (EXCLUDED_COLLECTIONS.has(j.collectionName)) {
      journalReport.excludedProbeEntries += 1;
      continue;
    }
    const key = `${j.collectionName}::${j.docId}`;
    const current = mergedMap.get(key);
    const jTs = Number(j.createdAtMs || 0);
    const curTs = current ? extractFreshness(current.data).tsMs : 0;

    if (j.action === 'DELETE') {
      if (!current || jTs >= curTs) {
        mergedMap.set(key, {
          col: j.collectionName,
          docId: j.docId,
          data: null,
          source: 'sync_journal_delete',
          deleted: true,
        });
        journalReport.deletions += 1;
      } else {
        journalReport.skippedOlderThanSnapshot += 1;
      }
      continue;
    }

    // SET or UPDATE: only apply if journal entry is newer than snapshot or doc missing
    if (!current) {
      mergedMap.set(key, {
        col: j.collectionName,
        docId: j.docId,
        data: j.payload,
        source: 'sync_journal_new',
        deleted: false,
      });
      journalReport.appliedOrNewer += 1;
    } else if (jTs > curTs && j.action === 'SET') {
      mergedMap.set(key, {
        col: j.collectionName,
        docId: j.docId,
        data: j.payload,
        source: 'sync_journal_set',
        deleted: false,
      });
      journalReport.appliedOrNewer += 1;
    } else if (jTs > curTs && j.action === 'UPDATE') {
      const mergedData = { ...(current.data || {}), ...(j.payload || {}) };
      mergedMap.set(key, {
        col: j.collectionName,
        docId: j.docId,
        data: mergedData,
        source: 'sync_journal_update',
        deleted: false,
      });
      journalReport.appliedOrNewer += 1;
    } else {
      journalReport.skippedOlderThanSnapshot += 1;
    }
  }

  // 5. Overdue job reconciliation check (prevent obsolete calls on startup)
  const nowMs = Date.now();
  let staleJobsReconciled = 0;
  for (const [key, entry] of mergedMap.entries()) {
    if (entry.col !== 'library_jobs' || entry.deleted || !entry.data) continue;
    const job = entry.data;
    if (job.status === 'PENDING' || job.status === 'PROCESSING') {
      const bookingEntry = mergedMap.get(`library_bookings::${job.bookingId}`);
      const bStatus = bookingEntry?.data?.status;
      const isTerminalBooking = ['COMPLETED', 'CANCELLED', 'NO_SHOW', 'CHECKED_OUT'].includes(bStatus);
      const isLongExpired = Number(job.scheduledAtMs || 0) < nowMs - 5 * 60 * 1000;
      if (isTerminalBooking || isLongExpired) {
        staleJobsReconciled += 1;
        entry.data = {
          ...job,
          status: 'CANCELLED',
          lastError: isTerminalBooking
            ? `Reconciled on migration (booking ${bStatus})`
            : 'Reconciled stale overdue job on migration',
          updatedAt: new Date(nowMs).toISOString(),
        };
      }
    }
  }

  // 6. Summary & Writes Estimation (including 3-way count check on new Firebase)
  const newFirebaseCounts = {};
  for (const col of ALL_APP_COLLECTIONS) {
    try {
      const aggSnap = await newDb.collection(col).count().get();
      newFirebaseCounts[col] = aggSnap.data().count || 0;
    } catch {
      newFirebaseCounts[col] = null;
    }
  }

  const targetCounts = {};
  const adminAccounts = [];
  const schedulerJobStatuses = {};
  const outboxStats = {
    notifications: 0,
    notification_events: 0,
    library_notification_events: 0,
    notification_deliveries: 0,
  };
  let totalWrites = 0;
  for (const entry of mergedMap.values()) {
    if (!entry.deleted) {
      targetCounts[entry.col] = (targetCounts[entry.col] || 0) + 1;
      totalWrites += 1;
      if (entry.col === 'users' && entry.data?.role === 'admin') {
        adminAccounts.push({
          id: entry.docId,
          email: entry.data.email,
          hasPasswordHash: Boolean(entry.data.password || entry.data.passwordHash),
          tokenVersion: entry.data.tokenVersion ?? 0,
          mustChangePassword: Boolean(entry.data.mustChangePassword),
          source: entry.source,
        });
      }
      if (entry.col === 'library_jobs') {
        const st = entry.data?.status || 'UNKNOWN';
        schedulerJobStatuses[st] = (schedulerJobStatuses[st] || 0) + 1;
      }
      if (Object.prototype.hasOwnProperty.call(outboxStats, entry.col)) {
        outboxStats[entry.col] += 1;
      }
    }
  }

  const summary = {
    mode: opts.dryRun ? 'DRY_RUN' : 'EXECUTE',
    newFirebaseProject: newSa.project_id,
    oldFirebaseStatus,
    oldReadsEstimate,
    totalCollectionsAudited: ALL_APP_COLLECTIONS.length,
    mongoCounts,
    oldFirebaseCounts: oldCounts,
    newFirebaseCounts,
    newlyRecoveredCounts,
    targetCounts,
    totalPlannedWritesToNewFirestore: totalWrites,
    journalReport,
    staleJobsReconciled,
    adminAccounts,
    schedulerJobStatuses,
    outboxStats,
    conflictsCount: conflicts.length,
    conflicts: conflicts.slice(0, 20),
  };

  if (opts.dryRun) {
    console.log('=== MIGRATION DRY-RUN SUMMARY ===');
    console.log(JSON.stringify(summary, null, 2));
  } else {
    // Load checkpoint if resuming
    let checkpoint = { completedKeys: [] };
    if (fs.existsSync(opts.checkpointFile)) {
      checkpoint = JSON.parse(fs.readFileSync(opts.checkpointFile, 'utf8'));
    }
    const doneSet = new Set(checkpoint.completedKeys || []);

    let written = 0;
    const entries = [...mergedMap.entries()].filter(([k, e]) => !e.deleted && !doneSet.has(k));
    const BATCH_SIZE = 400;
    for (let i = 0; i < entries.length; i += BATCH_SIZE) {
      const slice = entries.slice(i, i + BATCH_SIZE);
      const batch = newDb.batch();
      for (const [, entry] of slice) {
        const ref = newDb.collection(entry.col).doc(entry.docId);
        batch.set(ref, normalizeForFirestore(entry.data), { merge: false });
      }
      await batch.commit();
      for (const [k] of slice) {
        doneSet.add(k);
      }
      written += slice.length;
      fs.writeFileSync(
        opts.checkpointFile,
        JSON.stringify({ updatedAt: new Date().toISOString(), completedKeys: [...doneSet] }, null, 2)
      );
    }

    console.log('=== MIGRATION EXECUTION COMPLETE ===');
    console.log(JSON.stringify({ ...summary, newlyWritten: written, totalCheckpointed: doneSet.size }, null, 2));
  }

  await newApp.delete().catch(() => {});
  if (oldApp) await oldApp.delete().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  process.exit(0);
}

main().catch((err) => {
  console.error('MIGRATION SCRIPT ERROR:', err.message);
  process.exit(1);
});
