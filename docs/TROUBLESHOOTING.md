# ResourceHub 2.0 — Troubleshooting & Operations Guide

Diagnose common setup, database, notification, scanner, and deployment issues quickly using verified fixes from the ResourceHub engineering log.

---

## 1. Database & Quota Errors

### Symptom: `8 RESOURCE_EXHAUSTED: Quota exceeded` on Firestore
- **Cause:** Cloud Firestore Spark free-tier daily read/write quota reached, or accidental secondary sync flood.
- **Resolution:** Ensure `DB_PRIMARY=mongodb` and `DB_SECONDARY=firestore` are active in environment configuration so authoritative reads and ACID transactions serve from **MongoDB Atlas** while `firestoreQuota.js` keeps secondary writes backed off cleanly when Firestore quota is closed.
- **Never** bypass `databaseRouter.js` / `unifiedRepository.js` to write directly to Firestore.

### Symptom: `Value for argument "refOrQuery" must be a DocumentReference...` during booking
- **Cause:** Mixed Firestore vs MongoDB handle references inside a single transaction (`tx.get(...)` receiving mismatched wrapper references).
- **Resolution:** Already resolved in `libraryService.js` + `unifiedRepository.js` (`runUnifiedTransaction` guarantees every read/write binds to the single active database/session). Verify tests pass with `node --test test/vivaFailoverBooking.test.js`.

### Symptom: Failback blocked (`MODES.RECOVERY_REQUIRED` / `HTTP 409`)
- **Cause:** Pending `SyncJournal` operations or unresolved version conflicts still exist after a degraded failover window.
- **Resolution:** Run `POST /api/admin/database/sync` as administrator and confirm `GET /api/admin/database/status` reports `pendingOperations: 0` and `conflictsCount: 0` before calling `POST /api/admin/database/failback`.

---

## 2. Notifications, Scheduler & Live Deployment Caveats

### Symptom: Scheduled reminders or simulated overstay calls miss timing on deployed backend
- **Cause:** **Render Free Web Service** containers spin down after inactivity, pausing Node.js `setInterval`/`setTimeout` timers in `librarySchedulerService` and closing idle browser SSE connections.
- **Mitigation:**
  - External uptime monitors (e.g., **UptimeRobot** pinging `/api/health`) keep cold-start downtime visible, though free-tier monthly hours still limit uninterrupted execution.
  - Continuous background scheduler reliability requires an **always-on backend instance**.

### Symptom: Simulated call overlay shows visual alert but browser does not play ringtone
- **Cause:** Browser autoplay policies block `AudioContext` / Web Audio playback until a user interaction (click/tap/key press) unlocks audio in that tab.
- **Verification:** Interact once with the Smart Library page after login (`AudioUnlock` listener attaches automatically) and test via `POST /api/notifications/admin/demo-call`.

---

## 3. Authentication, Brevo Email & Google Sign-In

### Symptom: Brevo rejects emails with `HTTP 401: IP address is not authorized`
- **Cause:** Outbound request IP from your local network or dynamic Render container is not listed in **Brevo Console → Security → Authorized IPs**.
- **Fix:** Whitelist your server's static outbound IP(s) or relax Brevo API IP restrictions for dynamic PaaS environments.

### Symptom: Google Sign-In popup closes immediately or fails (`auth/unauthorized-domain`)
- **Cause:** Production domain (e.g., `your-app.vercel.app`) is missing from Firebase Console.
- **Fix:** Add the deployed frontend hostname under **Firebase Console → Authentication → Settings → Authorized domains**.

### Symptom: `test/brevoEmailAuth.test.js` fails on Windows after `git clone`
- **Cause:** Windows `core.autocrlf=true` converted LF line endings in `server/routes/auth.js` to CRLF.
- **Fix:** Ensure [.gitattributes](../.gitattributes) is respected (`git add --renormalize` if cloning cleanly with LF enforcement) or configure Git LF for the repository checkout.

---

## 4. Gate Scanner & Frontend UI

### Symptom: Old reports mention `API.patch is not a function` or automatic admin logout on QR scan
- **Status:** Fixed in ResourceHub 2.0 (`client/src/services/api.js` implements `.patch()`, and QR domain rejections return `400/404/409` cleanly without emitting `HTTP 401` token clearing).
- **Check:** Hard-refresh the frontend if a stale cached bundle was open, or confirm `VITE_API_URL` points to the current backend with no trailing slash.
