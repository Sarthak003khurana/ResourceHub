# Application Screenshot Capture Guide (`docs/screenshots/`)

No unverified mockups or synthetic UI screenshots are committed to this folder. Use this checklist when capturing live application views (either against an isolated local dev stack with synthetic sample accounts or an authorized demo deployment).

---

## Redaction & Quality Rules

1. **Mask Confidential & Personal Data:** Blur or replace real student/faculty email addresses, institutional roll numbers, JWT bearer tokens, signed QR raw payloads if sensitive, `.env` values, and API keys before saving images.
2. **Preferred Desktop Viewport:** `1440x900` (Dark Mode default — capture matching Light Mode variant where helpful).
3. **Preferred Mobile Viewport:** `390x844` (for responsive sidebar drawer and Smart Library mobile layout checks).
4. **File Format & Naming:** Crisp `.png` files matching the exact target filenames below so `README.md` renders them directly once added.

---

## Required 10-Screenshot Checklist

| # | Target File | Route / Context | Key Elements to Frame |
| :-: | :--- | :--- | :--- |
| 1 | `01-login-dark.png` | `/auth` | Dark glassmorphism Login/Register card + WebGL `ColorBends` background + Google Sign-In button |
| 2 | `02-student-dashboard.png` | `/` (Student) | Fixed left sidebar, dark backdrop, quick stat cards, theme toggle, recent bookings |
| 3 | `03-smart-library-normal.png` | `/library` | Real-time 2,500-seat availability meter, hourly timeline, normal duration booking controls |
| 4 | `04-viva-mode-rapid-booking.png` | `/library` (Viva Active) | `VIVA ACTIVE` badge, Book Now / +1m / +2m quick triggers, 1–10 minute selectors |
| 5 | `05-digital-qr-gate-pass.png` | `/library` (Pass Modal) | Signed QR gate pass, Code 128 barcode, live entry countdown timer |
| 6 | `06-simulated-overstay-call.png` | Overlay (SSE trigger) | Simulated incoming overstay call overlay with answer/dismiss/extend options |
| 7 | `07-admin-gemini-analytics.png` | `/admin` | System Analytics & Intelligence KPI cards, Top Borrowed bar chart, Category Utilization doughnut chart |
| 8 | `08-gemini-ai-chatbot.png` | `/assistant` | Multi-turn conversation with structured reservation card & two-step Confirm/Cancel action bar |
| 9 | `09-catalog-circulation.png` | `/catalog` & `/admin/circulation` | Book/equipment filter view, Open Library ISBN autofill, staff barcode circulation panel |
| 10 | `10-admin-controls-db.png` | `/admin/users`, `/admin/library`, `/admin/library/scanner` | Viva Mode access toggle, Global Viva settings, Database Router status (`MongoDB Primary`) |
