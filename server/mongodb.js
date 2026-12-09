// ============================================
// MONGODB.JS - MongoDB Atlas / Mongoose Connector
// Manages database connection to MongoDB Atlas (Cluster0)
// Supports MONGODB_URI (standard) and MONGO_URI (legacy)
// Safe error handling: never exposes connection secrets.
// Explicitly targets the 'resourcehub' database.
// ============================================

const mongoose = require('mongoose');

let isConnected = false;
let connectionError = null;

// Helper to sanitize any error strings so credentials/URIs can never leak
function sanitizeCredentials(str) {
  if (!str) return '';
  return String(str)
    .replace(/mongodb(\+srv)?:\/\/[^:]+:[^@]+@/gi, 'mongodb$1://<redacted-credentials>@')
    .replace(/mongodb(\+srv)?:\/\/[^\s@]+@[^\s/]+/gi, 'mongodb$1://<redacted-credentials>@<cluster>')
    .replace(/:\/\/.*@/gi, '://<redacted-credentials>@');
}

// Safely normalize connection string: handles quotes, prefixes, and unencoded characters
function normalizeMongoUri(raw) {
  if (!raw) return '';
  let uri = String(raw).trim();
  // Strip surrounding quotes
  uri = uri.replace(/^['"]|['"]$/g, '').trim();
  // Strip accidental MONGODB_URI= prefix
  uri = uri.replace(/^MONGODB_URI=\s*/i, '').trim();

  const schemeMatch = uri.match(/^(mongodb(?:\+srv)?:\/\/)(.*)$/i);
  if (!schemeMatch) return uri;

  const scheme = schemeMatch[1];
  const rest = schemeMatch[2];
  const lastAt = rest.lastIndexOf('@');
  if (lastAt === -1) return uri;

  const userinfo = rest.slice(0, lastAt);
  const hostAndBeyond = rest.slice(lastAt + 1);

  const firstColon = userinfo.indexOf(':');
  if (firstColon === -1) return uri;

  const rawUser = userinfo.slice(0, firstColon);
  const rawPass = userinfo.slice(firstColon + 1);

  let decodedUser;
  try { decodedUser = decodeURIComponent(rawUser); } catch { decodedUser = rawUser; }

  let decodedPass;
  try { decodedPass = decodeURIComponent(rawPass); } catch { decodedPass = rawPass; }

  const encodedUser = encodeURIComponent(decodedUser);
  const encodedPass = encodeURIComponent(decodedPass);

  return `${scheme}${encodedUser}:${encodedPass}@${hostAndBeyond}`;
}

function extractDbNameFromUri(uri) {
  if (!uri) return process.env.MONGODB_DB_NAME || 'resourcehub';
  const idx = uri.lastIndexOf('@');
  const after = idx >= 0 ? uri.slice(idx + 1) : uri;
  const slash = after.indexOf('/');
  if (slash === -1) return process.env.MONGODB_DB_NAME || 'resourcehub';
  const dbPart = after.slice(slash + 1).split('?')[0].trim();
  if (!dbPart || dbPart.toLowerCase() === 'test') {
    return process.env.MONGODB_DB_NAME || 'resourcehub';
  }
  return dbPart;
}

async function initMongoDB() {
  const rawUri = process.env.MONGODB_URI || process.env.MONGO_URI;

  if (!rawUri) {
    console.log('ℹ️ MongoDB Atlas connector: MONGODB_URI not configured. Operating in Firestore-only mode.');
    return { isConnected: false, status: 'disabled' };
  }

  const uri = normalizeMongoUri(rawUri);
  const targetDbName = extractDbNameFromUri(uri);

  // Reuse active connection if already connected
  if (mongoose.connection.readyState === 1) {
    isConnected = true;
    connectionError = null;
    return { isConnected: true, status: 'connected', dbName: mongoose.connection.name || targetDbName };
  }

  const maxAttempts = 3;
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await mongoose.connect(uri, {
        dbName: targetDbName, // Uses URI db name or 'resourcehub' (never 'test')
        serverSelectionTimeoutMS: 10000,
        connectTimeoutMS: 10000,
        socketTimeoutMS: 45000
      });

      isConnected = true;
      connectionError = null;
      const targetDb = mongoose.connection.name || 'resourcehub';
      console.log(`✓ MongoDB Atlas connected successfully (Cluster0 / Database: ${targetDb})`);
      try {
        const { ensureBooksMigrated } = require('./migrate-books-to-mongo');
        ensureBooksMigrated().catch(err => {
          console.warn('Post-connect migration check notice:', err.message);
        });
      } catch { }
      return { isConnected: true, status: 'connected', dbName: targetDb };
    } catch (err) {
      lastErr = err;
      const isTransient =
        err?.name === 'MongooseServerSelectionError' ||
        err?.name === 'MongoNetworkTimeoutError' ||
        /timed out/i.test(String(err?.message || ''));
      if (isTransient && attempt < maxAttempts) {
        try { await mongoose.disconnect(); } catch { }
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      break;
    }
  }

  isConnected = false;
  const safeError = sanitizeCredentials(`${lastErr?.name || 'Error'}: ${lastErr?.message || 'Connection failed'}`);
  connectionError = safeError;
  console.warn(`⚠️ MongoDB Atlas connection notice: ${safeError}. Core services continue.`);
  return { isConnected: false, status: 'error', error: safeError };
}

function getMongoStatus() {
  const uriConfigured = !!(process.env.MONGODB_URI || process.env.MONGO_URI);
  const readyState = mongoose.connection.readyState;
  const stateNames = ['disconnected', 'connected', 'connecting', 'disconnecting'];
  const targetDb = extractDbNameFromUri(normalizeMongoUri(process.env.MONGODB_URI || process.env.MONGO_URI || ''));

  return {
    isConfigured: uriConfigured,
    isConnected: readyState === 1,
    targetDatabase: targetDb,
    activeDatabase: mongoose.connection.name || (readyState === 1 ? targetDb : null),
    error: connectionError,
    readyState,
    readyStateName: stateNames[readyState] || 'unknown'
  };
}

function isMongoConnected() {
  return mongoose.connection.readyState === 1;
}

module.exports = {
  mongoose,
  initMongoDB,
  getMongoStatus,
  isMongoConnected,
  extractDbNameFromUri,
  sanitizeCredentials,
  normalizeMongoUri
};
