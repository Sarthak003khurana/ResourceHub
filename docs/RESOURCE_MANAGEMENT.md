# ResourceHub — Book, Equipment, Circulation & Fines Guide

This guide documents the **Resource Management** modules of ResourceHub: Book & Equipment Catalog, Borrowing & Returning workflows, Waitlist, and Fines & Announcements.

---

## 1. Book & Equipment Catalog
- **Primary UI:** `client/src/pages/CatalogPage.jsx`, `client/src/pages/ItemDetailPage.jsx`
- **Supporting Components:** `client/src/components/catalog/ItemCard.jsx`, `client/src/components/catalog/BarcodeScanModal.jsx`
- **Key Features:**
  - Search and filter resources by **type** (`book`, `equipment`), **category**, and **availability**, with filter state persisted in `SessionStorage`.
  - Quick barcode/ISBN scanning via `BarcodeScanModal` to look up or jump directly to a resource.
  - Item detail view displaying stock counts (`availableQuantity` / `totalQuantity`), category metadata, and direct borrow/reserve actions.
  - CSV export of catalog inventory for reporting.

---

## 2. Borrowing, Returning & Waitlist Workflows
- **Primary UI:** `client/src/pages/TimelinePage.jsx`, `client/src/pages/WaitlistPage.jsx`, `client/src/pages/admin/`
- **Backend Endpoints:**
  - `GET /api/items` — List all catalog books and lab equipment.
  - `POST /api/reservations` — Borrow or reserve an available book or equipment item.
  - `GET /api/reservations/me` — View active loans, due dates, and historical returns.
  - `POST /api/reservations/:id/return` — Return a borrowed item and restore available quantity.
  - `GET /api/waitlist` & `POST /api/waitlist` — Join and track priority waitlist queues when an item has zero available copies.

### Circulation Lifecycle
1. **Reserve / Borrow:** Student selects an available item from the catalog and submits a reservation (`POST /api/reservations`).
2. **Active Loan:** Item appears in the student's active reservations/timeline with its due date.
3. **Return:** Upon return (`POST /api/reservations/:id/return`), available stock is incremented and the next eligible waitlist entry can be notified.

---

## 3. Fines & Announcements
- **Primary UI:** `client/src/pages/FinesPage.jsx`, `client/src/pages/DashboardPage.jsx`, `client/src/pages/NotificationsPage.jsx`
- **Backend Endpoints:**
  - `GET /api/fines` — Fetch overdue or damage fines for the signed-in user.
  - `POST /api/fines/:id/pay` — Settle an unpaid fine and update outstanding balance.
  - `GET /api/announcements` — Retrieve campus library and lab resource announcements.

### Fine Settlement Flow
- `FinesPage` calculates the **Total Outstanding** balance across all unpaid records (`!fine.paid && fine.status !== 'paid'`).
- Each fine row displays the reason/item, reference ID, amount, assessed date, status badge (`UNPAID` / `PAID`), and a **Pay Online** action that triggers `POST /api/fines/:id/pay` and refreshes account balances.
