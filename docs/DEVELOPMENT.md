# ResourceHub 2.0 — Local Development Guide

This guide covers cloning, configuring, running, and safely developing **ResourceHub 2.0** locally without connecting to live production databases.

---

## 1. Prerequisites

- **Node.js `20.x`** (`"engines": { "node": "20.x" }` in [../package.json](../package.json)) & **npm `10.x`**
- **Git** configured cleanly with LF checkout discipline (see [../.gitattributes](../.gitattributes))
- **Firebase CLI** (optional, for running the local Firestore Emulator via `npm run emulator:firestore`)
- **Isolated Database Backend:** Either a local Firestore Emulator (`127.0.0.1:8080`) or a dedicated non-production MongoDB Atlas/local development URI (e.g., `resourcehub_dev`, **never** the production `resourcehub` database).

---

## 2. Installation & Environment Setup

```bash
# 1. Clone the active ResourceHub 2.0 branch
git clone -b resourcehub-v2.0 https://github.com/Sarthak003khurana/ResourceHub.git
cd ResourceHub

# 2. Install backend/root and frontend SPA dependencies cleanly
npm ci
npm --prefix client ci

# 3. Copy environment templates
cp .env.example .env
cp client/.env.example client/.env
```

*(Windows PowerShell uses `Copy-Item .env.example .env` and `Copy-Item client/.env.example client/.env`.)*

---

## 3. Environment Configuration (Placeholders Only)

Edit `.env` at repository root using synthetic values for local testing or isolated staging keys:

| Variable | Recommended Local Value | Purpose |
| :--- | :--- | :--- |
| `NODE_ENV` | `development` | Enables relaxed dev CORS & emulator helpers |
| `PORT` | `5000` | Express backend HTTP + SSE port |
| `CORS_ORIGIN` / `APP_LOGIN_URL` | `http://localhost:5173` | Frontend dev server origin |
| `JWT_SECRET` | Random 64-char hex string | Signs 7-day user session JWTs |
| `QR_TOKEN_SECRET` | Distinct random 64-char hex | Signs QR gate pass tokens cleanly |
| `FCM_TOKEN_ENCRYPTION_KEY` | Random 32-char key | AES-256-GCM device token encryption key |
| `DB_PRIMARY` | `mongodb` (or `firestore` in emulator mode) | Selects authoritative primary store |
| `DB_SECONDARY` | `firestore` | Quota-aware secondary store |
| `MONGODB_URI` | Isolated staging URI only | Never run local dev against production Atlas DB |
| `FIREBASE_PROJECT_ID` | `your-dev-project-id` (or `resourcehub-viva-local` in emulator) | Firebase Admin project ID |
| `FIREBASE_SERVICE_ACCOUNT_PATH` | `./firebase-service-account.json` | Ignored by Git; omit when using emulator |
| `EMAIL_PROVIDER` / `BREVO_API_KEY` | `brevo` + dev/mock key | Brevo HTTP transactional adapter |
| `AI_PROVIDER` / `GEMINI_API_KEY` | `gemini` + dev key | Optional locally; deterministic fallback activates cleanly when absent |

In `client/.env`:
```env
# Leave blank locally so Vite proxies /api requests seamlessly to http://localhost:5000
VITE_API_URL=
```

---

## 4. Available npm Scripts (`package.json` & `client/package.json`)

| Command | Location | Action |
| :--- | :--- | :--- |
| `npm run dev` | Root | Launches backend (`node --watch server/server.js`) and Vite dev server concurrently |
| `npm run dev:server` | Root | Backend API only on `http://localhost:5000` |
| `npm run dev:client` | Root | Vite SPA dev server on `http://localhost:5173` |
| `npm start` | Root | Production Express entrypoint (`node server/server.js`) |
| `npm run build` | Root | Builds production React bundle into `client/dist/` |
| `npm run emulator:firestore` | Root | Starts local Firestore Emulator (`127.0.0.1:8080`, project `resourcehub-viva-local`) |
| `npm run seed:viva` | Root | Seeds isolated emulator data via `scripts/seed-viva-emulator.js` |
| `npm run dev:viva` | Root | Orchestrates local Viva Mode dev workflow via `scripts/start-viva-dev.js` |
| `npm run test:jest` | Root | Runs Jest UI + backend auth/RBAC tests (`jest/*.test.*`) |
| `npm run test:login` | Root | Runs the 5 Login page Jest functional test cases (`jest/Login.test.jsx`) |
| `npm run test:coverage` | Root | Runs Jest with code coverage output under `coverage/` |

---

## 5. Theme & UI Notes for Contributors

- **Default Dark Mode (`client/index.html`):** An inline IIFE in `<head>` reads `localStorage.getItem('theme')` synchronously before React mounts and defaults to adding `class="dark"` unless `'light'` is explicitly saved. Preserve this script so Light-flash regressions never return.
- **Background Shader:** `GlobalBackground.jsx` renders the Three.js `ColorBends` backdrop independently behind `AppLayout` routes; avoid heavy synchronous computations in top-level contexts (`AuthContext`, `ToastContext`, `NotificationContext`) and preserve memoized context values so active SSE connections never disconnect unnecessarily.
