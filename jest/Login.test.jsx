import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Navigate, Route, Routes } from 'react-router-dom';
import AuthPage from '../client/src/pages/AuthPage.jsx';
import { AuthProvider, useAuth } from '../client/src/context/AuthContext.jsx';
import { ToastProvider } from '../client/src/context/ToastContext.jsx';
import { API } from '../client/src/services/api.js';

jest.mock('../client/src/services/firebase.js', () => ({
  app: {},
  auth: {},
  googleProvider: {},
  signInWithPopup: jest.fn(),
  signOut: jest.fn()
}));

jest.mock('../client/src/services/api.js', () => {
  const mockApi = {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    patch: jest.fn(),
    delete: jest.fn()
  };
  return { __esModule: true, default: mockApi, API: mockApi };
});

// Test-only credential store used by the mocked /api/auth/login handler
const TEST_ACCOUNTS = {
  'admin.test@university.edu': {
    password: 'AdminTestPass!123',
    user: {
      id: 'test-admin-uuid',
      name: 'Test Admin',
      email: 'admin.test@university.edu',
      role: 'admin',
      tokenVersion: 0
    }
  },
  'student.test@university.edu': {
    password: 'StudentTestPass!123',
    user: {
      id: 'test-student-uuid',
      name: 'Test Student',
      email: 'student.test@university.edu',
      role: 'student',
      tokenVersion: 0
    }
  }
};

function makeTestJwt(payload) {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = btoa(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 3600 }));
  return `${header}.${body}.test-signature`;
}

function RoleHomeRedirect() {
  const { isAuthenticated, isAdmin } = useAuth();
  if (!isAuthenticated) return <Navigate to="/auth" replace />;
  return <Navigate to={isAdmin ? '/admin' : '/dashboard'} replace />;
}

function renderLoginFlow() {
  return render(
    <AuthProvider>
      <ToastProvider>
        <MemoryRouter initialEntries={['/auth']}>
          <Routes>
            <Route path="/auth" element={<AuthPage />} />
            <Route path="/" element={<RoleHomeRedirect />} />
            <Route path="/admin" element={<div data-testid="admin-dashboard">Admin Dashboard</div>} />
            <Route path="/dashboard" element={<div data-testid="student-dashboard">Student Dashboard</div>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </AuthProvider>
  );
}

describe('Login Page (AuthPage) Functional Test Suite', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    jest.clearAllMocks();
    API.get.mockResolvedValue(null);

    API.post.mockImplementation(async (url, body) => {
      if (url === '/api/auth/login') {
        const email = String(body?.email || '').trim().toLowerCase();
        const password = String(body?.password || '');
        const record = TEST_ACCOUNTS[email];
        if (!record || record.password !== password || String(record.user?.email || '').trim().toLowerCase() !== email) {
          throw new Error('Invalid email or password');
        }
        const token = makeTestJwt(record.user);
        return { token, user: record.user };
      }
      throw new Error(`Unexpected POST ${url}`);
    });
  });

  test('TC-01: Successful administrator login authenticates and navigates to administrator dashboard', async () => {
    const user = userEvent.setup();
    renderLoginFlow();

    await user.type(screen.getByPlaceholderText('alex@university.edu'), 'admin.test@university.edu');
    await user.type(screen.getByPlaceholderText('••••••••'), 'AdminTestPass!123');
    await user.click(screen.getByRole('button', { name: /Sign In to ResourceHub/i }));

    await waitFor(() => {
      expect(API.post).toHaveBeenCalledWith('/api/auth/login', {
        email: 'admin.test@university.edu',
        password: 'AdminTestPass!123'
      });
    });

    expect(await screen.findByTestId('admin-dashboard')).toBeInTheDocument();
    expect(screen.queryByTestId('student-dashboard')).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('user'))).toMatchObject({
      id: 'test-admin-uuid',
      email: 'admin.test@university.edu',
      role: 'admin'
    });
  });

  test('TC-02: Successful student login authenticates and navigates to student dashboard', async () => {
    const user = userEvent.setup();
    renderLoginFlow();

    await user.type(screen.getByPlaceholderText('alex@university.edu'), 'student.test@university.edu');
    await user.type(screen.getByPlaceholderText('••••••••'), 'StudentTestPass!123');
    await user.click(screen.getByRole('button', { name: /Sign In to ResourceHub/i }));

    await waitFor(() => {
      expect(API.post).toHaveBeenCalledWith('/api/auth/login', {
        email: 'student.test@university.edu',
        password: 'StudentTestPass!123'
      });
    });

    expect(await screen.findByTestId('student-dashboard')).toBeInTheDocument();
    expect(screen.queryByTestId('admin-dashboard')).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('user'))).toMatchObject({
      id: 'test-student-uuid',
      email: 'student.test@university.edu',
      role: 'student'
    });
  });

  test('TC-03: Incorrect password displays error message, stays unauthenticated, and blocks dashboard navigation', async () => {
    const user = userEvent.setup();
    renderLoginFlow();

    await user.type(screen.getByPlaceholderText('alex@university.edu'), 'student.test@university.edu');
    await user.type(screen.getByPlaceholderText('••••••••'), 'WrongPassword!999');
    await user.click(screen.getByRole('button', { name: /Sign In to ResourceHub/i }));

    expect(await screen.findByText('Invalid email or password')).toBeInTheDocument();
    expect(localStorage.getItem('token')).toBeNull();
    expect(screen.queryByTestId('admin-dashboard')).not.toBeInTheDocument();
    expect(screen.queryByTestId('student-dashboard')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Welcome Back/i })).toBeInTheDocument();
  });

  test('TC-04: Unregistered email is rejected without creating a session and supports registration mode toggle', async () => {
    const user = userEvent.setup();
    renderLoginFlow();

    await user.type(screen.getByPlaceholderText('alex@university.edu'), 'unregistered.user@university.edu');
    await user.type(screen.getByPlaceholderText('••••••••'), 'AnyPassword!123');
    await user.click(screen.getByRole('button', { name: /Sign In to ResourceHub/i }));

    expect(await screen.findByText('Invalid email or password')).toBeInTheDocument();
    expect(localStorage.getItem('token')).toBeNull();
    expect(screen.queryByTestId('student-dashboard')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Create an Account/i }));
    expect(screen.getByRole('heading', { name: /Create an Account/i })).toBeInTheDocument();
  });

  test('TC-05: Empty credentials trigger required-field validation and prevent login API requests', async () => {
    const user = userEvent.setup();
    renderLoginFlow();

    const emailInput = screen.getByPlaceholderText('alex@university.edu');
    const passwordInput = screen.getByPlaceholderText('••••••••');
    expect(emailInput).toBeRequired();
    expect(passwordInput).toBeRequired();

    await user.click(screen.getByRole('button', { name: /Sign In to ResourceHub/i }));

    expect(emailInput.validity.valueMissing).toBe(true);
    expect(passwordInput.validity.valueMissing).toBe(true);
    expect(API.post).not.toHaveBeenCalled();
    expect(localStorage.getItem('token')).toBeNull();
    expect(screen.queryByTestId('admin-dashboard')).not.toBeInTheDocument();
    expect(screen.queryByTestId('student-dashboard')).not.toBeInTheDocument();
  });
});
