# ResourceHub — Jest & React Testing Library Guide

## 1. What Jest Is
**Jest** is a JavaScript testing framework that provides a test runner, assertion library (`expect(...)`), mocking utilities (`jest.fn()`, `jest.mock()`), JSDOM browser simulation, and built-in code coverage reporting (`--coverage`).

## 2. Why Jest Is Used in ResourceHub
ResourceHub already uses Node's built-in `node --test` runner for its 176 backend/integration tests (across 39 suites). Jest is added alongside it specifically to test **React UI components** (`AuthPage.jsx`, `AuthContext.jsx`, `ToastContext.jsx`, and React Router navigation) in a simulated browser DOM (`jsdom`) plus 3 isolated backend auth/RBAC tests (`jest/authBackend.test.js`) without touching production Firestore, MongoDB, or Gemini/Brevo services. Together, the repository has **184 unique automated tests** (`176` Node.js + `8` Jest, where the `5` Login page tests are part of the `8` Jest tests).

## 3. Jest vs. React Testing Library (RTL)
- **Jest** is the **test runner & assertion engine**: it discovers `*.test.jsx` files, runs `describe`/`test` blocks, mocks network modules (`API`), and evaluates `expect(...)`.
- **React Testing Library (`@testing-library/react` + `@testing-library/user-event`)** renders real React components into JSDOM, queries elements the way a user sees them (`getByPlaceholderText`, `getByRole`, `findByText`), and dispatches realistic user typing and clicks.

## 4. Login Page Test Cases (`jest/Login.test.jsx`)

| Test Case | Scenario | Expected Result | Actual Result |
| :--- | :--- | :--- | :--- |
| **TC-01** | Valid Administrator Login | Sends `POST /api/auth/login` with admin credentials and navigates to `/admin`. | **Passed** |
| **TC-02** | Valid Student Login | Sends `POST /api/auth/login` with student credentials and navigates to `/dashboard`. | **Passed** |
| **TC-03** | Incorrect Password | Displays `"Invalid email or password"`, keeps `localStorage.token` null, stays on `/auth`. | **Passed** |
| **TC-04** | Unregistered Email | Rejects login without creating a session and supports switching to `"Create an Account"`. | **Passed** |
| **TC-05** | Empty Credentials | HTML5 `required` validation catches empty fields (`valueMissing === true`) and `API.post` is never called. | **Passed** |

### Why Negative Tests Pass When Credentials Are Rejected
In **TC-03** and **TC-04**, the goal is to verify that invalid logins are **blocked**. When the application rejects the login, displays an error toast, and prevents dashboard navigation, the assertion confirms that security worked — so the test **passes** (green).

### Mocked Frontend Tests vs. Real Backend Authentication Tests
- **Frontend Jest Tests (`jest/Login.test.jsx`):** Mock `API.post` so UI validation, error handling, token storage, and routing are tested quickly in isolation without network or database side effects.
- **Backend Jest Tests (`jest/authBackend.test.js`):** Run in `@jest-environment node` against real `bcryptjs` hashing, `jsonwebtoken` signing, `requireAuth`, and `allowRoles` using an isolated in-memory user store (zero live Firestore/MongoDB calls).

## 5. Commands for Demonstration

```bash
# Run the 5 Login page test cases (verbose)
npm run test:login

# Run all Jest suites (Login + Backend Auth/RBAC)
npm run test:jest

# Generate Jest statement, branch, function, and line coverage
npm run test:coverage

# Run the existing 176 Node.js backend & integration tests
node --test --test-concurrency=1 test/*.test.js
```

## 6. Demonstrating a Deliberate Failure (Viva Demo)
1. In `jest/Login.test.jsx` (`TC-01`), temporarily change `findByTestId('admin-dashboard')` to `findByTestId('student-dashboard')`.
2. Run `npm run test:login`.
3. Jest exits with code `1` showing **4 passed, 1 failed**, expected `[data-testid="student-dashboard"]`, and actual rendered `<div data-testid="admin-dashboard">Admin Dashboard</div>`.
4. Restore `findByTestId('admin-dashboard')` and re-run `npm run test:login` to confirm **5/5 passing**.
