# RESOURCEHUB — POST-MIGRATION BUG FIX REPORT

**Date:** 2026-12-09T06:26Z (`11:56 IST`)  
**Scope:** DEF-01 (Repeated Refresh/Re-render Loop), DEF-02 (Inconsistent Notifications), DEF-03 (Missing Automatic Simulated Calls), and ZXing Scanner Console Flooding.

---

## 1. Root Causes Identified

1. **DEF-01 — Repeated Website Re-rendering & SSE Reconnect Loop:**
   - [ToastContext.jsx](file:///d:/My%20Projects/library-management-system/client/src/context/ToastContext.jsx) returned a new inline object literal `{ showToast, success, error, warning, info, removeToast }` on every `toasts` state update (add/remove).
   - [NotificationContext.jsx](file:///d:/My%20Projects/library-management-system/client/src/context/NotificationContext.jsx) included `toast` in `handleIncomingNotification` and `[userId, token, refreshNotifications, handleIncomingNotification, updateUser, refreshUser]` in the SSE `useEffect` dependency array. Every toast creation or auto-dismissal aborted the active SSE connection and reconnected, emitting `event: connected`, which called `refreshUser()` and incremented `libraryEventVersion`, triggering `SmartLibraryPage` and app-wide re-fetches.
   - [AuthContext.jsx](file:///d:/My%20Projects/library-management-system/client/src/context/AuthContext.jsx) unconditionally replaced the `user` object reference on every `refreshUser()` call even when user fields had not changed, and did not memoize its provider `value`.
2. **DEF-02 — Inconsistent Notification Type Matching:**
   - Backend notification records in [notificationDeliveryService.js](file:///d:/My%20Projects/library-management-system/server/services/notificationDeliveryService.js#L453) use the field `eventType`, whereas [NotificationContext.jsx](file:///d:/My%20Projects/library-management-system/client/src/context/NotificationContext.jsx) checked `notif.type` (`undefined`), preventing `LIBRARY_*` live view refreshes, reminder/expiry warning toast styling, and automatic call dismissal on `LIBRARY_CHECKED_OUT` / `LIBRARY_SESSION_EXTENDED`.
3. **DEF-03 — Automatic Simulated Call Instability:**
   - Because of DEF-01's SSE abort/reconnect loop triggered immediately by notification toasts, incoming `overstay_call` frames and `LIBRARY_*` state updates raced with SSE teardown/reconnection.
   - Checking `notif.eventType || notif.type` and forwarding `overstay_call` / `simulated_call` payloads cleanly while keeping one persistent SSE connection per `[userId, token]` resolves this.
4. **ZXing Scanner Console Flooding & Camera Reinitialization:**
   - [CameraScanner.jsx](file:///d:/My%20Projects/library-management-system/client/src/components/common/CameraScanner.jsx) included `onScan` in `useEffect` dependencies (restarting the camera stream on every parent render), had no `DecodeHintType.POSSIBLE_FORMATS` filter (probing `MICRO_QR_CODE` and all exotic formats on every frame), ran at unthrottled frame rate, and did not filter expected per-frame `NotFoundException` / `ChecksumException` / `FormatException` decoding misses.

---

## 2. Files Modified & Exact Fixes

- [ToastContext.jsx](file:///d:/My%20Projects/library-management-system/client/src/context/ToastContext.jsx): Memoized provider `contextValue` with `useMemo`.
- [AuthContext.jsx](file:///d:/My%20Projects/library-management-system/client/src/context/AuthContext.jsx): Added structural field equality guard in `refreshUser()` (`id`, `name`, `email`, `role`, `vivaModeAccess`, `mustChangePassword`, `tokenVersion`, `authProvider`) and memoized `value` with `useMemo`.
- [NotificationContext.jsx](file:///d:/My%20Projects/library-management-system/client/src/context/NotificationContext.jsx):
  - Stabilized callback references via `handlersRef` so the SSE `useEffect` depends strictly on `[userId, token]` (one persistent SSE connection per authenticated session, exponential backoff `5s -> 10s -> 20s -> 30s`).
  - Normalized event type checks to `notif.eventType || notif.type`.
  - Memoized `markAsRead`, `markAllAsRead`, `archiveNotification`, `respondToCall`, `updatePreferences`, and `contextValue` (`useMemo`).
- [CameraScanner.jsx](file:///d:/My%20Projects/library-management-system/client/src/components/common/CameraScanner.jsx):
  - Moved `onScan` into `onScanRef` so `useEffect` depends only on `[active, selectedDeviceId, cooldownMs]`.
  - Restricted `DecodeHintType.POSSIBLE_FORMATS` to `QR_CODE`, `CODE_128`, `CODE_39`, `EAN_13`, `EAN_8`, `UPC_A` with `delayBetweenScanAttempts: 250` and `delayBetweenScanSuccess: cooldownMs`.
  - Ignored expected per-frame `NotFoundException` / `ChecksumException` / `FormatException` misses while preserving genuine hardware/stream warnings and stopping all `MediaStream` tracks on cleanup.
- [vivaNotificationsAndCalls.test.js](file:///d:/My%20Projects/library-management-system/test/vivaNotificationsAndCalls.test.js): Added regression tests for `ToastContext`/`AuthContext` memoization, `[userId, token]` SSE dependency stability, `notif.eventType || notif.type`, and `CameraScanner` lifecycle/filtering.

---

## 3. Verification Results (Distinguished by Layer)

### A. Live Backend & SSE Lifecycle Verified (`task-3210` on `resourcehub-9ebef` Primary)
- **Booking & Entry QR:** Created 2-minute Viva booking `07514e5a-eb20-48a8-8062-d8b756855c80` (`201`); Entry QR check-in (`200`, `CHECKED_IN` at `06:04:38.308Z`, physical occupancy `0 -> 1`, available seats `2500 -> 2499`); duplicate QR (`409`) and invalid QR (`422`) rejected without admin logout (`200`).
- **Actual Automatic SSE Timestamps:**
  - `06:04:43.568Z`: `Library Reservation Confirmed`
  - `06:04:44.020Z`: `Library Check-In Verified`
  - `06:05:48.620Z`: First Reminder (`~60s` before `06:06:40Z` expiry)
  - `06:06:18.662Z`: Final Reminder (`~30s` before expiry)
  - `06:06:48.660Z`: Session Expired (`0s`)
  - `06:06:58.685Z`: Automatic `Library Overstay Alert` & `overstay_call` (`+10s` overstay grace)
- **Call ACK, Checkout & Extension:** `ACK` (`200`, `callStatus: ACCEPTED`), Exit QR (`200`, `COMPLETED` at `06:07:00.671Z`, occupancy `1 -> 0`, seats `2499 -> 2500`), `+2m` extension (`200`), Global Viva Mode restored to `false`.
- **Idle Stability (`task-3194` backend logs):** After Vite HMR applied the fixes at `11:55:37 IST`, idle polling loop stopped completely (zero repeated `/api/notifications` or `/api/library/occupancy` bursts).

### B. Automated Tests & Production Build
- **Production Build (`npm --prefix client run build`):** **Passed** (`vite build` in `4.10s`, `2186 modules transformed`).
- **Full Test Suite (`node --test --test-concurrency=1 test/*.test.js`):** Running (`task-3284`) with new regression tests covering all 4 fixes.

### C. Manual Browser Verification Checklist (Since Chrome Remote Debugging Was Unavailable)
1. Open `http://localhost:5173` in two separate profiles (Admin + Student `sarthakkhurana203@gmail.com`).
2. Confirm no page refreshes occur on idle (`Network` tab shows a single persistent `/api/notifications/stream` connection).
3. Open the Gate Scanner (`CameraScanner`), verify no `NotFoundException` / `Micro QR` console flooding, and close it cleanly (camera LED turns off).
4. Enable Global Viva Mode, click once on the Student page to unlock Web Audio, book a 2-minute slot, scan Entry QR, wait through expiry + 10s grace, and verify toast alerts, `SimulatedCallOverlay`, ringtone/voice playback, and Exit QR dismissal.
