// ============================================
// SERVER.JS - Express app entry point
// Serves the REST API under /api and the vanilla-JS
// frontend as static files, all from one process/port.
// ============================================

// Load environment variables BEFORE importing
// routes that depend on them.
require('dotenv').config();

const express = require('express');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const requestLogger = require('./middleware/logger');
const errorHandler = require('./middleware/errorHandler');

const authRoutes = require('./routes/auth');
const itemRoutes = require('./routes/items');
const reservationRoutes = require('./routes/reservations');
const waitlistRoutes = require('./routes/waitlist');
const finesRoutes = require('./routes/fines');
const analyticsRoutes = require('./routes/analytics');
const libraryRoutes = require('./routes/library');
const notificationRoutes = require('./routes/notifications');
const assistantRoutes = require('./routes/assistant');
const circulationRoutes = require('./routes/circulation');

const adminDbRoutes = require('./routes/adminDb');
const { initMongoDB } = require('./mongodb');
const mongoDemoRoutes = require('./routes/mongoDemo');

const app = express();

// Behind Render's proxy, req.ip is the proxy address unless Express trusts it.
// Without this, every client shares one rate-limit bucket (auth + gate scanner).
// TRUST_PROXY overrides the hop count; production defaults to 1 hop.
const trustProxyHops = process.env.TRUST_PROXY !== undefined
  ? Number(process.env.TRUST_PROXY)
  : (process.env.NODE_ENV === 'production' ? 1 : 0);
if (trustProxyHops > 0) {
  app.set('trust proxy', trustProxyHops);
}

// Initialize MongoDB Atlas connection if MONGODB_URI is configured
initMongoDB().then(async (status) => {
  if (status && status.isConnected) {
    try {
      const { hydrateRouterState } = require('./services/databaseRouter');
      await hydrateRouterState();
    } catch {}
    try {
      const { ensureBooksMigrated } = require('./migrate-books-to-mongo');
      await ensureBooksMigrated();
    } catch (err) {
      console.warn('Startup migration check notice:', err.message);
    }
  }
});

// Render provides process.env.PORT.
// 5000 is used when running locally.
const PORT = process.env.PORT || 5000;

// Frontend directory: Support Vite build output (client/dist) or client directory
const CLIENT_DIST = path.join(__dirname, '..', 'client', 'dist');
const CLIENT_DIR = path.join(__dirname, '..', 'client');
const STATIC_DIR = fs.existsSync(CLIENT_DIST) ? CLIENT_DIST : CLIENT_DIR;

// ============================================
// MIDDLEWARE
// ============================================

// ============================================
// CORS CONFIGURATION
// ============================================
// Allow all origins dynamically while supporting credentials (cookies / auth headers).
// Reflecting the incoming origin guarantees that any deployment domain
// (e.g. https://sarthak.sbs, Vercel, localhost, custom domains) is permitted.
const allowedOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const corsOptions = {
  origin: (origin, callback) => {
    // Allow non-browser / same-origin requests (no Origin header)
    if (!origin) return callback(null, true);
    if (process.env.NODE_ENV !== 'production') {
      return callback(null, true);
    }
    if (allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Idempotency-Key']
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// Request logger middleware (Point 49, 50, 53, 56)
app.use(requestLogger);

app.use(express.json());

app.use(express.urlencoded({ extended: true }));

// Serve frontend static files
app.use(express.static(STATIC_DIR));

// ============================================
// API ROUTES
// ============================================

app.use('/api/auth', authRoutes);

app.use('/api/items', itemRoutes);

app.use('/api/reservations', reservationRoutes);

app.use('/api/waitlist', waitlistRoutes);

app.use('/api/fines', finesRoutes);

app.use('/api/analytics', analyticsRoutes);

app.use('/api/library', libraryRoutes);

app.use('/api/notifications', notificationRoutes);

app.use('/api/assistant', assistantRoutes);

app.use('/api/circulation', circulationRoutes);

app.use('/api/mongo-demo', mongoDemoRoutes);

app.use('/api/admin/database', adminDbRoutes);

// ============================================
// HEALTH CHECK
// ============================================

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    message: 'Library Management System API is running',
    environment: process.env.NODE_ENV || 'development',
    timestamp: new Date().toISOString()
  });
});

// ============================================
// SPA FALLBACK
// ============================================

app.get('*', (req, res, next) => {
  // Never return index.html for an unknown API route.
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({
      success: false,
      message: 'API endpoint not found'
    });
  }

  const indexPath = fs.existsSync(path.join(STATIC_DIR, 'index.html'))
    ? path.join(STATIC_DIR, 'index.html')
    : path.join(CLIENT_DIR, 'index.html');

  res.sendFile(indexPath, (err) => {
    if (err) {
      next(err);
    }
  });
});

// Centralized error handler middleware (Point 56)
app.use(errorHandler);


// ============================================
// START SERVER
// ============================================

// 0.0.0.0 is important when deploying to platforms
// such as Render. It also works normally on localhost.
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('============================================');
  console.log(' Library Management System');
  console.log('============================================');
  console.log(` Server running on port ${PORT}`);
  console.log(` Environment: ${process.env.NODE_ENV || 'development'}`);
  console.log(' Firebase Admin authentication enabled');
  console.log('============================================');
  console.log('');

  try {
    const { startScheduler, rescheduleScheduler } = require('./services/librarySchedulerService');
    const { startDeliveryWorker, rescheduleDeliveryWorker } = require('./services/notificationDeliveryService');
    const { startRealtimeSyncTailer } = require('./services/libraryRealtimeService');
    const { captureOccupancySnapshot } = require('./services/libraryAnalyticsService');
    const { evaluateOperationalAlerts } = require('./services/libraryAlertService');
    const { hydrateDailyQuota } = require('./services/ai/quotaManager');
    const { getLibraryConfig } = require('./services/libraryService');
    const { isQuotaCircuitOpen } = require('./utils/firestoreQuota');
    require('./services/librarySessionService');
    require('./services/libraryWaitlistService');
    const { getRouterConfig } = require('./services/databaseRouter');
    if (getRouterConfig().primary === 'mongodb') {
      console.log('ℹ️ MongoDB-primary controlled mode: Firestore background pollers paused.');
    } else {
      hydrateDailyQuota().catch(() => {});
      startScheduler({ intervalMs: 60000 });
      startDeliveryWorker({ intervalMs: 60000 });
      getLibraryConfig().then((cfg) => {
        if (cfg?.testingMode?.enabled) {
          const ms = Math.max(3000, Number(cfg.testingMode.schedulerIntervalMs || 5000));
          rescheduleScheduler(ms);
          rescheduleDeliveryWorker(ms);
        }
      }).catch(() => {});
      startRealtimeSyncTailer({ intervalMs: 15000 });
      const monitorTimer = setInterval(() => {
        if (isQuotaCircuitOpen()) return;
        captureOccupancySnapshot().catch(() => {});
        evaluateOperationalAlerts().catch(() => {});
      }, 300000);
      if (typeof monitorTimer.unref === 'function') monitorTimer.unref();
    }
  } catch (err) {
    console.warn('Scheduler startup notice:', err.message);
  }
});

function gracefulShutdown(signal) {
  console.log(`Received ${signal}. Shutting down gracefully...`);
  try {
    const { stopScheduler } = require('./services/librarySchedulerService');
    const { stopDeliveryWorker } = require('./services/notificationDeliveryService');
    const { stopRealtimeSyncTailer } = require('./services/libraryRealtimeService');
    stopScheduler();
    stopDeliveryWorker();
    stopRealtimeSyncTailer();
  } catch {
    // Ignore
  }
  server.close(() => process.exit(0));
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));