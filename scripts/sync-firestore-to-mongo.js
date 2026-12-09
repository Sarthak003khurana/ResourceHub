// ============================================
// SYNC-FIRESTORE-TO-MONGO.JS
// Controlled, quota-conscious initial synchronization from Cloud Firestore
// into MongoDB Atlas (only the ResourceHub database in MONGODB_URI).
// Preserves IDs, hashes, roles, timestamps, and detects conflicts.
// ============================================

require('dotenv').config();
const { initMongoDB, mongoose } = require('../server/mongodb');
const { runInitialSyncFromFirestore } = require('../server/services/syncService');
const { hydrateRouterState, persistRouterState } = require('../server/services/databaseRouter');

async function main() {
  const mongo = await initMongoDB();
  if (!mongo.isConnected) {
    console.error('Cannot sync: MongoDB Atlas is not connected:', mongo.error || mongo.status);
    process.exit(1);
  }
  console.log(`Target MongoDB database: ${mongo.dbName}`);
  await hydrateRouterState();
  const summary = await runInitialSyncFromFirestore({ resume: true });
  await persistRouterState();
  console.log('✓ Synchronization complete:', JSON.stringify(summary, null, 2));
  await mongoose.disconnect();
  process.exit(0);
}

main().catch((err) => {
  console.error('✕ Sync aborted:', err.message);
  process.exit(1);
});
