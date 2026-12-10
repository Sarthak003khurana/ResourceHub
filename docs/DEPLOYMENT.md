# ResourceHub 2.0 — Production Deployment Guide (Vercel + Render)

This document describes the production deployment configuration for hosting the **React + Vite frontend** on **Vercel** and the **Node.js + Express backend** on **Render**.

---

## 1. Architecture Overview

- **Frontend (Vercel)**: Static SPA served from `client/dist` (`npm run build` inside `client`), with SPA fallback routing configured in [vercel.json](../vercel.json).
- **Backend (Render)**: Node.js Express service started via `npm start` (`node server/server.js`), exposing REST + SSE endpoints under `/api/*` and health checks at `GET /api/health`.
- **Primary Database**: MongoDB Atlas (`resourcehub` database, `DB_PRIMARY=mongodb`).
- **Secondary Database**: Google Cloud Firestore (`resourcehub-9ebef`, `DB_SECONDARY=firestore` with quota-aware `SyncJournal` batch sync).
- **Authentication**: Firebase Authentication retained for Google Sign-In alongside JWT + `bcryptjs`.

---

## 2. Backend Deployment (Render)

### Build & Start Configuration
- **Root Directory**: `.` (repository root)
- **Build Command**: `npm install` (or `npm ci`)
- **Start Command**: `npm start`
- **Health Check Path**: `/api/health`

### Required Backend Environment Variables (Placeholders)

| Variable | Required Value / Format |
| :--- | :--- |
| `NODE_ENV` | `production` |
| `PORT` | Assigned automatically by Render (fallback `5000`) |
| `CORS_ORIGIN` | Comma-separated allowed frontend URLs, e.g. `https://your-app.vercel.app,https://your-custom-domain.com` |
| `APP_LOGIN_URL` | Public frontend URL used in credential/onboarding emails, e.g. `https://your-app.vercel.app` |
| `JWT_SECRET` | Strong random secret (64+ hex/random characters) |
| `QR_TOKEN_SECRET` | Distinct strong random secret for signing library QR gate passes |
| `FCM_TOKEN_ENCRYPTION_KEY` | Strong random key for encrypting notification tokens |
| `FIREBASE_SERVICE_ACCOUNT` | Single-line JSON string of the Firebase Admin service account (exact variable name read by [server/firebase.js](../server/firebase.js)) |
| `DB_PRIMARY` | `mongodb` (sets MongoDB Atlas as authoritative primary database) |
| `DB_SECONDARY` | `firestore` (sets Firestore as quota-aware secondary) |
| `DB_FAILOVER_ENABLED` | `true` (enables gated failover only when replica is verified & quota open) |
| `DB_AUTO_FAILBACK` | `false` (prevents automatic failback before journal reconciliation) |
| `MONGODB_URI` | `mongodb+srv://<user>:<password>@<cluster>.mongodb.net/resourcehub` |
| `GEMINI_API_KEY` | Google Gemini API key |
| `EMAIL_PROVIDER` | `brevo` |
| `BREVO_API_KEY` | Brevo transactional API key |
| `EMAIL_FROM` | Verified sender email configured in Brevo |

> **Note on `FIREBASE_SERVICE_ACCOUNT`**: [server/firebase.js](../server/firebase.js) reads `process.env.FIREBASE_SERVICE_ACCOUNT` (not `FIREBASE_SERVICE_ACCOUNT_JSON`). Paste the minified single-line JSON directly into Render's `FIREBASE_SERVICE_ACCOUNT` environment variable.

### Production CORS Behavior
In `NODE_ENV=production`, [server/server.js](../server/server.js) splits `CORS_ORIGIN` by commas and allows requests from listed origins with `credentials: true` and `GET, POST, PUT, PATCH, DELETE, OPTIONS` methods. Ensure there are no trailing slashes on origins in `CORS_ORIGIN`.

---

## 3. Frontend Deployment (Vercel)

### Build & Routing Configuration
- **Root Directory**: `client` (or root with `npm --prefix client run build` and output `client/dist`)
- **Build Command**: `npm run build`
- **Output Directory**: `dist`
- **SPA Routing**: Handled by [vercel.json](../vercel.json) (`/(.*) -> /index.html`) so deep links such as `/library`, `/admin/users`, and `/auth` reload without HTTP 404.

### Required Frontend Environment Variable

| Variable | Value |
| :--- | :--- |
| `VITE_API_URL` | Deployed Render backend base URL with no trailing slash (e.g., `https://your-backend.onrender.com`) |

---

## 4. Third-Party Service Configuration

1. **Firebase Authorized Domains**:
   - In **Firebase Console → Authentication → Settings → Authorized domains**, add your Vercel deployment domain (and custom domain if used) so `signInWithPopup` Google Sign-In works in production.
   - Ensure `firestore.rules` and `firestore.indexes.json` are deployed to the active Firebase project.
2. **MongoDB Atlas Network Access**:
   - Add Render's static outbound IPs (if available on your plan) or configure Atlas Network Access appropriately so `server/mongodb.js` can connect to the `resourcehub` database for secondary sync and failover.
3. **Brevo Outbound IP Authorization**:
   - In **Brevo → Security → Authorized IPs**, authorize the outbound IP addresses used by your Render backend service (or disable IP restriction if using dynamic free-tier outbound IPs). Brevo rejects unauthorized IPs with HTTP `401`.

---

## 5. Background Scheduler, Monitoring & Free Hosting Sleep Limitations

- ResourceHub's `librarySchedulerService` (entry `NO_SHOW` checks, session expiry, reminder scheduling, overstay call triggers) and `notificationDeliveryService` (outbox processing and SSE delivery) run **inside the Node.js backend process**.
- **Availability Monitoring (UptimeRobot):** External HTTP monitors (e.g., **UptimeRobot** polling `GET /api/health`) track API availability and cold-start incidents without mutating application databases.
- **Free-tier sleeping limitation**: On free hosting tiers (such as Render Free Web Services) that spin down after inactivity, in-process timers pause while the container is asleep and active SSE connections disconnect. **Sleeping backend instances do not guarantee uninterrupted scheduled notifications or timely simulated overstay calls.** External health pings help surface outages but do not replace an always-running backend instance for continuous real-time scheduler execution.

---

## 6. Residual Dependency Risks & Assessment Assumptions

The pre-deployment security audit (`npm audit --omit=dev`) verified **0 critical** vulnerabilities in both root and client dependency trees. Remaining non-blocking high/moderate advisories require SemVer-major upgrades or prohibited downgrades and are assessed under the following production assumptions:

- **`nodemailer` (`<=10.1.3`, High — Root)**: Mitigated because production email delivery uses `EMAIL_PROVIDER=brevo` (Brevo HTTPS API). Legacy `nodemailer.createTransport({ service: 'gmail' })` is not invoked in production.
- **`@grpc/grpc-js` (`<=1.13.5`, High — Root & Client via `firebase` web SDK)**: Mitigated because `client/src/services/firebase.js` only imports `firebase/app` and `firebase/auth` (not `firebase/firestore`), and backend Firestore uses `firebase-admin` (`@grpc/grpc-js@1.14.7`).
- **`react-router` / `react-router-dom` (`6.30.6`, High/Moderate — Client)**: Mitigated because ResourceHub is a client-side SPA and does not use React Router SSR hydration (`deserializeErrors()`), server `redirect()`, or `matchPath`/`matchRoutes`.

---

## 7. Production Verification Checklist

- [ ] `GET https://<backend-domain>/api/health` returns HTTP `200`.
- [ ] Frontend loads cleanly at `https://<frontend-domain>` and direct route reloads (`/library`, `/admin/users`) succeed without 404.
- [ ] Administrator login, student login, and Google Sign-In succeed with valid CORS headers.
- [ ] `GET /api/admin/database/status` confirms MongoDB Atlas primary connectivity (`DB_PRIMARY=mongodb`) and quota-aware Firestore secondary sync state.
- [ ] Creating a user or resending credentials dispatches via Brevo without HTTP 401 IP errors.
- [ ] Smart Library seat reservation, QR gate pass check-in, SSE live notification delivery, and Gemini chatbot/analytics respond as expected.
