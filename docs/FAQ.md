# ResourceHub 2.0 — Frequently Asked Questions (FAQ)

---

### 1. Why did ResourceHub switch from Firestore Primary to MongoDB Atlas Primary?
High-frequency read endpoints (`/api/library/live`, `/api/library/availability/timeline`, `/api/library/recommended-times`) combined with secondary mirroring exhausted Cloud Firestore's free-tier daily quota (`8 RESOURCE_EXHAUSTED`). Promoting **MongoDB Atlas** (`resourcehub`, `DB_PRIMARY=mongodb`) to authoritative primary keeps reads and Mongoose ACID booking transactions unmetered on the daily Spark quota while keeping **Cloud Firestore** (`resourcehub-9ebef`) as a quota-aware secondary replica synchronized safely via `SyncJournal`.

---

### 2. Is Firebase completely removed?
No. **Firebase Authentication** remains active for Google Sign-In (`signInWithPopup` on frontend + `firebaseAuth.verifyIdToken` on backend), and **Cloud Firestore** remains configured as `DB_SECONDARY=firestore` with a quota circuit breaker protecting it from read/write spikes. The old legacy project (`liberary-manager`) is archived and removed from runtime configuration.

---

### 3. Does ResourceHub place real phone calls for overdue sessions?
No. ResourceHub uses a **browser-based simulated incoming call** triggered over Server-Sent Events (`/api/notifications/stream`) combined with a Web Audio ringtone loop and browser Web Speech API synthesis (`SimulatedCallOverlay.jsx`). Real carrier/PSTN telephony is a planned Phase 4 enhancement in [ROADMAP.md](ROADMAP.md).

---

### 4. Does ResourceHub support physical RFID turnstiles?
Not in hardware form yet. The backend implements server-side RFID card registration, duplicate/revocation checks, check-in lookup routes (`/api/library/admin/rfid/*`), and a `ALLOW_RFID_SIMULATOR` development switch so the full badge workflow can be demonstrated before integrating physical serial/TCP RFID gate hardware.

---

### 5. Why is the repository public if the `LICENSE` says "All Rights Reserved"?
Making the repository visible on GitHub supports academic evaluation, professor inspection, and technical recruiter portfolio review, and enables standard GitHub platform-native viewing and forking under GitHub Terms of Service. Public visibility **does not** grant open-source reuse, commercial hosting, modification, or redistribution rights without written authorization from the copyright holder(s) (see [../LICENSE](../LICENSE)).

---

### 6. Why did contributors list pending copyright ownership confirmation in `LICENSE`?
Git commit history shows code and documentation authored by **Sarthak Khurana**, **Sahilpreet Singh Sidhu**, and **Shivani Jindal**. Until contributors sign a written joint or single-owner IP allocation agreement, naming all verified contributors transparently avoids misrepresenting individual copyright ownership.

---

### 7. Does `.github/CODEOWNERS` automatically block unauthorized PR merges?
No. `CODEOWNERS` only documents and automatically requests review from designated owners. Actual merge blocking requires enabling **Branch Protection Rules** (including *"Require review from Code Owners"*) inside GitHub Repository Settings.

---

### 8. Can evaluators run the entire test suite without touching production databases?
Yes. Jest tests mock network boundaries (`jsdom` + mocked API/auth stores) and Node.js backend tests execute against local in-memory repositories or `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080` with synthetic placeholder secrets (`JWT_SECRET`, `QR_TOKEN_SECRET`, `FCM_TOKEN_ENCRYPTION_KEY`)—zero production Atlas or Firebase calls are made.
