const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { SYNC_COLLECTIONS } = require('../server/services/syncService');

describe('Migration Safety, Collection Inventory & Scheduler Idle Recovery', () => {
  it('includes notification outboxes, activity logs, and AI collections in SYNC_COLLECTIONS', () => {
    for (const required of [
      'users',
      'books',
      'reservations',
      'library_config',
      'library_bookings',
      'library_jobs',
      'library_activity_logs',
      'notification_events',
      'library_notification_events',
      'notification_deliveries',
      'assistant_conversations',
      'assistant_messages',
    ]) {
      assert.ok(SYNC_COLLECTIONS.includes(required), `Missing ${required} in SYNC_COLLECTIONS`);
    }
  });

  it('enforces project identity guards and excludes probe records in migrateToNewFirebase.js', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'server', 'scripts', 'migrateToNewFirebase.js'),
      'utf8'
    );
    assert.match(src, /newSa\.project_id !== 'resourcehub-9ebef'/);
    assert.match(src, /oldSa\.project_id !== 'liberary-manager'/);
    assert.match(src, /_rh_tx_verify/);
    assert.match(src, /_connection_probe/);
    assert.match(src, /staleJobsReconciled/);
    assert.match(src, /pickNewerRecord/);
  });

  it('restores idle 60s scheduler and delivery intervals when rapid sessions finish', () => {
    const schedSrc = fs.readFileSync(
      path.join(__dirname, '..', 'server', 'services', 'librarySchedulerService.js'),
      'utf8'
    );
    assert.match(schedSrc, /consecutiveIdleCycles/);
    assert.match(schedSrc, /rescheduleScheduler\(60000\)/);
    assert.match(schedSrc, /rescheduleDeliveryWorker\(60000\)/);
  });

  it('keeps strict deny-by-default firestore.rules and composite indexes', () => {
    const rulesSrc = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
    const idxJson = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'firestore.indexes.json'), 'utf8')
    );
    assert.match(rulesSrc, /allow read, write: if false;/);
    assert.ok(Array.isArray(idxJson.indexes) && idxJson.indexes.length >= 4);
  });
});
