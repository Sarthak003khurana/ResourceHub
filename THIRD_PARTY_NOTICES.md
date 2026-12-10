# Third-Party Notices

ResourceHub 2.0 is proprietary software ([LICENSE](LICENSE)), built on top of third-party open-source libraries installed via npm. Each open-source package remains licensed to you solely under its own applicable open-source license terms; those licenses apply only to the respective third-party components and do not relicense ResourceHub's original code, documentation, or branding.

The table below reflects the direct runtime and development dependencies verified from [package.json](package.json) and [client/package.json](client/package.json). Complete transitive dependency trees and integrity checksums are recorded in `package-lock.json` and `client/package-lock.json`, and full license texts are included inside each installed package directory under `node_modules/` and `client/node_modules/`.

---

## 1. Backend & Root Runtime Dependencies (`package.json`)

| Package | Manifest Version Range | Verified SPDX License | Purpose in ResourceHub |
| :--- | :--- | :--- | :--- |
| `@google/genai` | `^3.7.0` | `Apache-2.0` | Official Google Gemini SDK (Assistant tools & AI analytics) |
| `bcryptjs` | `^2.4.3` | `MIT` | Salted password hashing and constant-time verification |
| `concurrently` | `^10.0.6` | `MIT` | Concurrent local development launcher (`npm run dev`) |
| `cors` | `^2.8.6` | `MIT` | Configurable Express CORS origin allowlisting |
| `dotenv` | `^16.4.7` | `BSD-2-Clause` | Local `.env` environment variable loader |
| `express` | `^4.19.2` | `MIT` | REST API & SSE backend HTTP framework |
| `firebase` | `^12.17.1` | `Apache-2.0` | Firebase SDK runtime dependency |
| `firebase-admin` | `^13.5.0` | `Apache-2.0` | Authoritative Firestore secondary sync & Firebase ID token verification |
| `jsonwebtoken` | `^9.0.2` | `MIT` | HS256 JWT signing/verification & QR pass credential signing |
| `mongoose` | `^9.11.4` | `MIT` | MongoDB Atlas ODM, ACID sessions, and models |
| `multer` | `^2.4.0` | `MIT` | Multipart CSV/JSON upload parsing for bulk catalog import |
| `nodemailer` | `^9.0.5` | `MIT-0` | Optional fallback SMTP transport adapter |
| `resend` | `^6.22.1` | `MIT` | Optional secondary email HTTP adapter |

---

## 2. Frontend Runtime Dependencies (`client/package.json`)

| Package | Manifest Version Range | Verified SPDX License | Purpose in ResourceHub |
| :--- | :--- | :--- | :--- |
| `@zxing/browser` | `^0.2.1` | `MIT` | Camera-based QR code and Code 128 barcode scanner |
| `axios` | `^1.7.9` | `MIT` | HTTP API client with Bearer token and 401/403 interceptors |
| `chart.js` | `^4.4.7` | `MIT` | Bar, doughnut, and line charts on the Analytics Dashboard |
| `firebase` | `^11.2.0` | `Apache-2.0` | Firebase Web Auth SDK (Google Sign-In popup) |
| `jsbarcode` | `^3.12.3` | `MIT` | Code 128 barcode SVG/canvas rendering |
| `lucide-react` | `^0.473.0` | `ISC` | Icon set across dashboards, library cards, and controls |
| `qrcode` | `^1.5.4` | `MIT` | Digital QR gate pass image generation |
| `react` | `^18.3.1` | `MIT` | Core declarative UI library |
| `react-dom` | `^18.3.1` | `MIT` | React DOM renderer |
| `react-router-dom` | `^6.28.1` | `MIT` | Client-side SPA routing and role-based route guards |
| `three` | `^0.187.0` | `MIT` | WebGL rendering for the `ColorBends` animated background |

---

## 3. Development & Testing Dependencies (`package.json` & `client/package.json`)

| Package | Scope | Manifest Version Range | Verified SPDX License | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `@babel/core` | Root | `^8.1.5` | `MIT` | JavaScript/JSX compiler for Jest |
| `@babel/preset-env` | Root | `^8.1.5` | `MIT` | ES module & Node syntax transpilation for Jest |
| `@babel/preset-react` | Root | `^8.1.5` | `MIT` | React JSX transform for Jest |
| `@testing-library/jest-dom` | Root | `^8.0.0` | `MIT` | Custom DOM matchers for React Testing Library |
| `@testing-library/react` | Root | `^16.3.3` | `MIT` | Component rendering and DOM queries in tests |
| `@testing-library/user-event` | Root | `^14.6.14` | `MIT` | Realistic user interaction simulation in `Login.test.jsx` |
| `babel-jest` | Root | `^30.5.2` | `MIT` | Jest transformer |
| `identity-obj-proxy` | Root | `^3.0.0` | `MIT` | CSS module stubbing in Jest |
| `jest` | Root | `^30.5.2` | `MIT` | Unit & UI automated test runner (`npm run test:jest`) |
| `jest-environment-jsdom` | Root | `^30.5.2` | `MIT` | Browser DOM environment for Jest React tests |
| `nodemon` | Root | `^3.1.14` | `MIT` | Optional development file watcher |
| `@vitejs/plugin-react` | Client | `^4.3.4` | `MIT` | Vite Fast Refresh and React JSX build plugin |
| `autoprefixer` | Client | `^10.4.20` | `MIT` | PostCSS vendor prefixing |
| `postcss` | Client | `^8.5.1` | `MIT` | CSS processing pipeline |
| `tailwindcss` | Client | `^3.4.17` | `MIT` | Utility-first CSS framework |
| `vite` | Client | `^5.4.11` | `MIT` | Frontend dev server and production bundler |

---

## 4. Transitive Dependencies & Hosted Services

Transitive packages resolved inside `package-lock.json` and `client/package-lock.json` carry standard open-source licenses (`MIT`, `Apache-2.0`, `ISC`, `BSD-2-Clause`, `BSD-3-Clause`, `0BSD`, `MIT-0`). You can inspect the complete machine-readable license inventory locally after running `npm ci` and `npm --prefix client ci` by checking each dependency's `package.json` or `LICENSE` file in `node_modules/`.

External cloud platforms integrated at runtime—**MongoDB Atlas**, **Google Cloud Firestore & Firebase Authentication**, **Google Gemini API**, **Brevo**, **Vercel**, **Render**, and **UptimeRobot**—are governed by their respective provider terms of service and API usage policies.
