// ============================================
// AUTH ROUTES
// ============================================
// ResourceHub authentication system
//
// Features:
// - Admin-created accounts
// - Role assignment
// - Temporary password generation
// - Temporary password login
// - Mandatory password change
// - Automatic account-creation email
// - Normal email/password login
// - Google login for registered users only
// - Current user
// - Admin user list
//
// IMPORTANT:
// Firestore/db.js is asynchronous.
// Every db operation MUST use await.
// ============================================

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const {
  firebaseAuth,
  firestore
} = require('../firebase');

const db = require('../db');

const {
  requireAuth,
  JWT_SECRET
} = require('../middleware/auth');

const {
  allowRoles
} = require('../middleware/rbac');

const {
  sendAccountCreationEmail,
  sendNotificationEmail,
  getEmailProvider,
  redactEmailSecrets
} = require('../utils/email');
const {
  isQuotaExhaustedError,
  tripQuotaCircuit
} = require('../utils/firestoreQuota');
const {
  getRepositoryCollection,
  executeWithFailover
} = require('../services/unifiedRepository');

const {
  createRateLimiter
} = require('../middleware/rateLimit');

const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 25,
  message: 'Too many authentication attempts. Please try again later.'
});

const adminEmailLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: 'Too many credential provisioning requests. Please try again later.'
});

const router = express.Router();


// ============================================
// UNIFIED USERS COLLECTION (FIRESTORE / MONGODB FAILOVER)
// ============================================

const usersCollection = {
  doc: (id) => getRepositoryCollection('users').doc(id),
  where: (f, op, v) => getRepositoryCollection('users').where(f, op, v),
  limit: (n) => getRepositoryCollection('users').limit(n),
  get: () => getRepositoryCollection('users').get()
};


// ============================================
// ALLOWED ROLES
// ============================================

const ALLOWED_ROLES = [
  'student',
  'faculty',
  'lab_manager',
  'admin'
];


const ADMIN_ROLES = [
  'admin'
];


// ============================================
// CREATE APPLICATION JWT
// ============================================

function signToken(user) {

  return jwt.sign(
    {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      mustChangePassword: user.mustChangePassword === true,
      tokenVersion: typeof user.tokenVersion === 'number' ? user.tokenVersion : 0
    },
    JWT_SECRET,
    {
      expiresIn: '7d'
    }
  );

}


// ============================================
// REMOVE PASSWORD FROM RESPONSE
// ============================================

function publicUser(user) {

  if (!user) {
    return null;
  }


  const {
    password,
    tokenVersion,
    ...rest
  } = user;


  return {
    ...rest,
    vivaModeAccess: Boolean(rest.vivaModeAccess)
  };

}


// ============================================
// NORMALIZE EMAIL
// ============================================

function normalizeEmail(email) {

  return String(email || '')
    .trim()
    .toLowerCase();

}


// ============================================
// FIND USER BY EMAIL
// ============================================

async function findUserByEmail(email) {

  const normalizedEmail =
    normalizeEmail(email);


  if (!normalizedEmail) {
    return null;
  }


  const snapshot = await executeWithFailover(
    () => getRepositoryCollection('users', { forceDb: 'firestore' }).where('email', '==', normalizedEmail).limit(1).get(),
    () => getRepositoryCollection('users', { forceDb: 'mongodb' }).where('email', '==', normalizedEmail).limit(1).get()
  );


  if (snapshot.empty) {
    return null;
  }


  const doc =
    snapshot.docs[0];


  return {
    id: doc.id,
    ...doc.data()
  };

}


// ============================================
// FIND USER BY FIREBASE UID
// ============================================

async function findUserByFirebaseUid(
  firebaseUid
) {

  if (!firebaseUid) {
    return null;
  }


  const snapshot = await executeWithFailover(
    () => getRepositoryCollection('users', { forceDb: 'firestore' }).where('firebaseUid', '==', firebaseUid).limit(1).get(),
    () => getRepositoryCollection('users', { forceDb: 'mongodb' }).where('firebaseUid', '==', firebaseUid).limit(1).get()
  );


  if (snapshot.empty) {
    return null;
  }


  const doc =
    snapshot.docs[0];


  return {
    id: doc.id,
    ...doc.data()
  };

}


// ============================================
// SAVE USER TO FIRESTORE
// ============================================

async function saveUser(user) {

  await executeWithFailover(
    () => getRepositoryCollection('users', { forceDb: 'firestore' }).doc(user.id).set(user),
    () => getRepositoryCollection('users', { forceDb: 'mongodb' }).doc(user.id).set(user)
  );


  return user;

}


// ============================================
// GENERATE TEMPORARY PASSWORD
// ============================================

function generateTemporaryPassword() {

  return crypto
    .randomBytes(9)
    .toString('base64url');

}


// ============================================
// VALIDATE EMAIL
// ============================================

function isValidEmail(email) {

  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    .test(email);

}


// ============================================
// ADMIN CREATE USER
// ============================================
//
// POST /api/auth/admin/create-user
//
// Only administrators can create accounts.
// Temporary credentials are generated and dispatched securely via
// email; they are NEVER returned as plaintext in the API response.
//
// Body:
//
// {
//   "name": "John Doe",
//   "email": "john@gmail.com",
//   "role": "student"
// }
//
// Response (Contract):
//
// {
//   "success": true,
//   "message": "User account created successfully and login details were emailed.",
//   "emailSent": true,
//   "user": { ... }
// }
//
// When email delivery fails, the user is still created, returning
// emailSent: false along with emailError, allowing admins to retry delivery.
//
// ============================================

router.post(
  '/admin/create-user',
  adminEmailLimiter,
  requireAuth,
  allowRoles('admin'),
  async (req, res) => {

    try {

      const {
        name,
        email,
        role
      } = req.body;


      // ----------------------------------------
      // Validate name
      // ----------------------------------------

      const cleanName =
        String(name || '').trim();


      if (!cleanName) {

        return res.status(400).json({
          message: 'Name is required'
        });

      }


      // ----------------------------------------
      // Validate email
      // ----------------------------------------

      const normalizedEmail =
        normalizeEmail(email);


      if (!normalizedEmail) {

        return res.status(400).json({
          message: 'Email is required'
        });

      }


      if (
        !isValidEmail(
          normalizedEmail
        )
      ) {

        return res.status(400).json({
          message:
            'Please enter a valid email address'
        });

      }


      // ----------------------------------------
      // Validate role
      // ----------------------------------------

      if (
        !role ||
        !ALLOWED_ROLES.includes(role)
      ) {

        return res.status(400).json({
          message:
            'Invalid role. Allowed roles: student, faculty, lab_manager, admin'
        });

      }


      // ----------------------------------------
      // Check Firestore
      // ----------------------------------------

      let existingUser =
        await findUserByEmail(
          normalizedEmail
        );


      // ----------------------------------------
      // Check legacy database
      // ----------------------------------------

      if (!existingUser) {

        existingUser =
          await db.findOne(
            'users',
            user =>
              user.email &&
              String(user.email)
                .trim()
                .toLowerCase() ===
              normalizedEmail
          );

      }


      // ----------------------------------------
      // Duplicate account
      // ----------------------------------------

      if (existingUser) {

        return res.status(409).json({
          message:
            'An account with this email already exists'
        });

      }


      // ----------------------------------------
      // Generate temporary password
      // ----------------------------------------

      const temporaryPassword =
        generateTemporaryPassword();


      // ----------------------------------------
      // Create user object
      // ----------------------------------------

      const temporaryPasswordExpiresAt =
        new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

      const user = {
        id: crypto.randomUUID(),
        name: cleanName,
        email: normalizedEmail,
        password: bcrypt.hashSync(temporaryPassword, 10),
        role,
        reliabilityScore: 75,
        authProvider: 'password',
        mustChangePassword: true,
        temporaryPasswordExpiresAt,
        emailDeliveryStatus: 'pending',
        emailProvider: getEmailProvider(),
        createdBy: req.user.id,
        createdAt: new Date().toISOString()
      };

      // ----------------------------------------
      // Save to Firestore
      // ----------------------------------------

      await saveUser(user);

      console.log(
        `✓ Admin ${req.user.email} created user ${normalizedEmail} with role ${role}`
      );

      // ----------------------------------------
      // SEND ACCOUNT CREATION EMAIL
      // ----------------------------------------

      const loginUrl =
        process.env.APP_LOGIN_URL ||
        `http://localhost:${process.env.PORT || 5000}`;

      try {
        const emailResult = await sendAccountCreationEmail({
          name: cleanName,
          email: normalizedEmail,
          role,
          temporaryPassword,
          loginUrl
        });

        console.log(
          `✓ Account email accepted for ${normalizedEmail}`
        );

        const resolvedProvider = emailResult?.provider || getEmailProvider();
        const resolvedMessageId = emailResult?.messageId || emailResult?.id || null;

        user.emailDeliveryStatus = 'accepted';
        user.emailProvider = resolvedProvider;
        user.emailMessageId = resolvedMessageId;
        user.emailError = null;

        await usersCollection.doc(user.id).update({
          emailDeliveryStatus: 'accepted',
          emailProvider: resolvedProvider,
          emailMessageId: resolvedMessageId,
          emailError: null
        }).catch(() => {});

        return res.status(201).json({
          success: true,
          message:
            'User account created successfully and login details were emailed.',
          emailSent: true,
          emailDeliveryStatus: 'accepted',
          emailProvider: resolvedProvider,
          emailMessageId: resolvedMessageId,
          user: publicUser(user)
        });
      }
      catch (emailError) {
        const safeErrMsg = redactEmailSecrets(emailError.message);
        console.error(
          `✕ Could not send account email to ${normalizedEmail}:`,
          safeErrMsg
        );

        user.emailDeliveryStatus = 'failed';
        user.emailError = safeErrMsg;

        await usersCollection.doc(user.id).update({
          emailDeliveryStatus: 'failed',
          emailError: safeErrMsg
        }).catch(() => {});

        return res.status(201).json({
          success: true,
          message:
            'User account created, but the temporary credentials email could not be delivered. You may retry delivery using the Resend button.',
          emailSent: false,
          emailDeliveryStatus: 'failed',
          emailError: safeErrMsg,
          user: publicUser(user)
        });
      }

    }
    catch (error) {
      console.error(
        'Admin user creation error:',
        error
      );

      return res.status(500).json({
        message:
          error.message ||
          'Could not create user account'
      });
    }
  }
);


// ============================================
// ADMIN RESEND TEMPORARY CREDENTIALS
// ============================================
//
// POST /api/auth/admin/resend-credentials/:id
//
// Generates a fresh temporary password, updates the user's
// hashed password in the database, sets mustChangePassword: true,
// and securely emails the new credentials without returning
// the plaintext password in the response.
// ============================================

router.post(
  '/admin/resend-credentials/:id',
  adminEmailLimiter,
  requireAuth,
  allowRoles('admin'),
  async (req, res) => {
    try {
      const { id } = req.params;

      // 1. Fetch user from Firestore
      const userDoc = await usersCollection.doc(id).get();
      let user = userDoc.exists ? { id: userDoc.id, ...userDoc.data() } : null;

      // Fallback to legacy db if needed
      if (!user) {
        user = await db.findById('users', id);
      }

      if (!user) {
        return res.status(404).json({ message: 'User account not found' });
      }

      // 2. Generate a new cryptographically secure temporary password
      const newTemporaryPassword = generateTemporaryPassword();
      const newPasswordHash = bcrypt.hashSync(newTemporaryPassword, 10);

      // 3. Update database record
      const temporaryPasswordExpiresAt =
        new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

      const updateData = {
        password: newPasswordHash,
        mustChangePassword: true,
        temporaryPasswordExpiresAt,
        tokenVersion: (typeof user.tokenVersion === 'number' ? user.tokenVersion : 0) + 1,
        emailDeliveryStatus: 'pending',
        emailProvider: getEmailProvider(),
        credentialsResetAt: new Date().toISOString(),
      };

      if (userDoc.exists) {
        await usersCollection.doc(id).update(updateData);
      } else {
        await db.update('users', id, updateData);
      }

      // 4. Send email
      const loginUrl =
        process.env.APP_LOGIN_URL ||
        `http://localhost:${process.env.PORT || 5000}`;

      try {
        const emailResult = await sendAccountCreationEmail({
          name: user.name,
          email: user.email,
          role: user.role,
          temporaryPassword: newTemporaryPassword,
          loginUrl,
        });

        const resolvedProvider = emailResult?.provider || getEmailProvider();
        const resolvedMessageId = emailResult?.messageId || emailResult?.id || null;

        if (userDoc.exists) {
          await usersCollection.doc(id).update({
            emailDeliveryStatus: 'accepted',
            emailProvider: resolvedProvider,
            emailMessageId: resolvedMessageId,
            emailError: null,
          }).catch(() => {});
        }

        return res.json({
          success: true,
          emailSent: true,
          emailDeliveryStatus: 'accepted',
          emailProvider: resolvedProvider,
          emailMessageId: resolvedMessageId,
          message: `Temporary login credentials successfully emailed to ${user.email}.`,
        });
      } catch (emailErr) {
        const safeErrMsg = redactEmailSecrets(emailErr.message);
        console.error(`✕ Failed to dispatch resend email to ${user.email}:`, safeErrMsg);

        if (userDoc.exists) {
          await usersCollection.doc(id).update({
            emailDeliveryStatus: 'failed',
            emailError: safeErrMsg,
          }).catch(() => {});
        }

        return res.status(500).json({
          success: false,
          emailSent: false,
          emailDeliveryStatus: 'failed',
          message: `Failed to deliver email to ${user.email}: ${safeErrMsg}`,
          emailError: safeErrMsg,
        });
      }
    } catch (err) {
      console.error('Resend credentials error:', err);
      return res.status(500).json({
        message: err.message || 'Could not reset and resend credentials',
      });
    }
  }
);


// ============================================
// PUBLIC USER REGISTRATION
// ============================================
// Covers Syllabus:
// - Point 37: Express Routing & Request Body Parsing
// - Point 39: Request Validation, bcrypt Password Hashing, JWT
// - Security: Role escalation protection (cannot register as admin)
// ============================================

router.post(
  '/register',
  authLimiter,
  async (req, res) => {
    try {
      const { name, email, password, role } = req.body;

      const cleanName = String(name || '').trim();
      if (!cleanName) {
        return res.status(400).json({ message: 'Full name is required' });
      }

      const normalizedEmail = normalizeEmail(email);
      if (!normalizedEmail || !isValidEmail(normalizedEmail)) {
        return res.status(400).json({ message: 'A valid email address is required' });
      }

      if (!password || String(password).length < 8) {
        return res.status(400).json({ message: 'Password must be at least 8 characters long' });
      }

      // Role escalation protection: public registration cannot provision admin or lab manager
      let assignedRole = 'student';
      if (role === 'faculty') {
        assignedRole = 'faculty';
      } else if (role === 'admin' || role === 'lab_manager') {
        return res.status(403).json({
          message: 'Public registration cannot provision administrative roles. Contact an administrator.'
        });
      }

      // Duplicate account verification
      let existingUser = await findUserByEmail(normalizedEmail);
      if (!existingUser) {
        existingUser = await db.findOne(
          'users',
          u => u.email && String(u.email).trim().toLowerCase() === normalizedEmail
        );
      }

      if (existingUser) {
        return res.status(409).json({ message: 'An account with this email address already exists' });
      }

      const hashedPassword = bcrypt.hashSync(String(password), 10);

      const user = {
        id: crypto.randomUUID(),
        name: cleanName,
        email: normalizedEmail,
        password: hashedPassword,
        role: assignedRole,
        reliabilityScore: 75,
        authProvider: 'password',
        mustChangePassword: false,
        emailDeliveryStatus: 'pending',
        emailProvider: getEmailProvider(),
        createdAt: new Date().toISOString()
      };

      await saveUser(user);

      let emailSent = false;
      let emailError = null;
      let emailMessageId = null;
      let emailDeliveryStatus = 'pending';

      try {
        const emailResult = await sendNotificationEmail({
          to: normalizedEmail,
          subject: 'Welcome to ResourceHub — Account Ready',
          title: `Welcome, ${cleanName}!`,
          message: `Your ResourceHub ${assignedRole} account is active and ready. You can now sign in to reserve library study sessions, borrow books, and access campus resources.`,
          actionUrl: '/login',
          actionLabel: 'Sign In to ResourceHub',
          category: 'student_onboarding',
          isEssential: true
        });
        emailSent = true;
        emailDeliveryStatus = 'accepted';
        emailMessageId = emailResult?.messageId || null;
        user.emailDeliveryStatus = 'accepted';
        user.emailMessageId = emailMessageId;
        await usersCollection.doc(user.id).update({
          emailDeliveryStatus: 'accepted',
          emailMessageId,
          emailError: null
        }).catch(() => {});
      } catch (onboardingErr) {
        emailError = redactEmailSecrets(onboardingErr.message);
        emailDeliveryStatus = 'failed';
        user.emailDeliveryStatus = 'failed';
        user.emailError = emailError;
        await usersCollection.doc(user.id).update({
          emailDeliveryStatus: 'failed',
          emailError
        }).catch(() => {});
      }

      const token = signToken(user);

      return res.status(201).json({
        success: true,
        message: emailSent
          ? 'Account registered successfully and confirmation email sent.'
          : 'Account registered successfully, but confirmation email could not be delivered.',
        emailSent,
        emailDeliveryStatus,
        emailMessageId,
        emailError,
        token,
        user: publicUser(user)
      });
    } catch (err) {
      console.error('Registration error:', err);
      if (isQuotaExhaustedError(err)) {
        tripQuotaCircuit(err);
        return res.status(503).json({
          message: 'Database daily quota temporarily exhausted. Please retry later or use the local Viva Emulator.',
          code: 'FIRESTORE_QUOTA_EXCEEDED'
        });
      }
      return res.status(500).json({ message: err.message || 'Registration failed' });
    }
  }
);


// ============================================
// RESEND ONBOARDING EMAIL (AUTHENTICATED USER)
// ============================================

router.post(
  '/resend-onboarding',
  adminEmailLimiter,
  requireAuth,
  async (req, res) => {
    try {
      const snapshot = await usersCollection.doc(req.user.id).get();
      let user = snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : await db.findById('users', req.user.id);
      if (!user) {
        return res.status(404).json({ message: 'User account not found' });
      }

      try {
        const emailResult = await sendNotificationEmail({
          to: user.email,
          subject: 'Welcome to ResourceHub — Account Confirmation',
          title: `Welcome, ${user.name || 'Member'}!`,
          message: `Your ResourceHub ${user.role || 'student'} account is active. You can use this account to access the library, reserve study seats, and manage loans.`,
          actionUrl: '/login',
          actionLabel: 'Open ResourceHub',
          category: 'student_onboarding',
          isEssential: true
        });

        const resolvedMessageId = emailResult?.messageId || null;
        if (snapshot.exists) {
          await usersCollection.doc(user.id).update({
            emailDeliveryStatus: 'accepted',
            emailMessageId: resolvedMessageId,
            emailError: null
          }).catch(() => {});
        }

        return res.json({
          success: true,
          emailSent: true,
          emailDeliveryStatus: 'accepted',
          emailMessageId: resolvedMessageId,
          message: `Onboarding confirmation email sent to ${user.email}.`
        });
      } catch (emailErr) {
        const safeErrMsg = redactEmailSecrets(emailErr.message);
        if (snapshot.exists) {
          await usersCollection.doc(user.id).update({
            emailDeliveryStatus: 'failed',
            emailError: safeErrMsg
          }).catch(() => {});
        }
        return res.status(500).json({
          success: false,
          emailSent: false,
          emailDeliveryStatus: 'failed',
          message: `Failed to deliver onboarding email: ${safeErrMsg}`,
          emailError: safeErrMsg
        });
      }
    } catch (err) {
      return res.status(500).json({ message: err.message || 'Could not resend onboarding email' });
    }
  }
);


// ============================================
// NORMAL EMAIL / PASSWORD LOGIN
// ============================================
//
// Temporary passwords also work here.
//
// If mustChangePassword === true,
// frontend must show password-change screen.
//
// ============================================

router.post(
  '/login',
  authLimiter,
  async (req, res) => {

    try {

      const {
        email,
        password
      } = req.body;


      const normalizedEmail =
        normalizeEmail(email);


      // ----------------------------------------
      // Validate
      // ----------------------------------------

      if (
        !normalizedEmail ||
        !password
      ) {

        return res.status(400).json({
          message:
            'Email and password are required'
        });

      }


      // ----------------------------------------
      // Find Firestore user
      // ----------------------------------------

      let user =
        await findUserByEmail(
          normalizedEmail
        );


      // ----------------------------------------
      // Legacy fallback
      // ----------------------------------------

      if (!user) {

        const legacyUser =
          await db.findOne(
            'users',
            u =>
              u.email &&
              String(u.email)
                .trim()
                .toLowerCase() ===
              normalizedEmail
          );


        if (legacyUser) {

          user =
            legacyUser;


          // Move legacy account
          // into Firestore

          await saveUser(
            user
          );

        }

      }


      // ----------------------------------------
      // User does not exist
      // ----------------------------------------

      if (!user) {

        return res.status(401).json({
          message:
            'Invalid email or password'
        });

      }


      // ----------------------------------------
      // Validate password
      // ----------------------------------------

      if (
        !user.password ||
        !bcrypt.compareSync(
          password,
          user.password
        )
      ) {

        return res.status(401).json({
          message:
            'Invalid email or password'
        });

      }


      // ----------------------------------------
      // Check temporary password expiry
      // ----------------------------------------

      if (
        user.mustChangePassword === true &&
        user.temporaryPasswordExpiresAt &&
        new Date(user.temporaryPasswordExpiresAt).getTime() <= Date.now()
      ) {

        return res.status(403).json({
          message:
            'Your temporary password has expired. Please contact an administrator to resend credentials.',
          code: 'TEMP_PASSWORD_EXPIRED'
        });

      }


      // ----------------------------------------
      // Create JWT
      // ----------------------------------------

      const token =
        signToken(user);


      // ----------------------------------------
      // Login response
      // ----------------------------------------

      return res.json({

        token,

        user:
          publicUser(user),

        mustChangePassword:
          user.mustChangePassword === true

      });

    }
    catch (error) {

      console.error(
        'Login error:',
        error
      );

      if (isQuotaExhaustedError(error)) {
        tripQuotaCircuit(error);
        return res.status(503).json({
          message:
            'Database daily quota temporarily exhausted. Please retry later or use the local Viva Emulator.',
          code: 'FIRESTORE_QUOTA_EXCEEDED'
        });
      }

      return res.status(500).json({
        message:
          error.message ||
          'Login failed'
      });

    }

  }
);


// ============================================
// CHANGE PASSWORD
// ============================================
//
// POST /api/auth/change-password
//
// Requires application JWT.
//
// Body:
//
// {
//   "currentPassword": "...",
//   "newPassword": "..."
// }
//
// ============================================

router.post(
  '/change-password',
  authLimiter,
  requireAuth,
  async (req, res) => {

    try {

      const {
        currentPassword,
        newPassword
      } = req.body;


      // ----------------------------------------
      // Validate input
      // ----------------------------------------

      if (
        !currentPassword ||
        !newPassword
      ) {

        return res.status(400).json({
          message:
            'Current password and new password are required'
        });

      }


      // ----------------------------------------
      // Password strength
      // ----------------------------------------

      if (
        String(newPassword).length < 8
      ) {

        return res.status(400).json({
          message:
            'New password must be at least 8 characters long'
        });

      }


      if (
        currentPassword ===
        newPassword
      ) {

        return res.status(400).json({
          message:
            'New password must be different from the current password'
        });

      }


      // ----------------------------------------
      // Find Firestore user
      // ----------------------------------------

      const snapshot = await usersCollection.doc(req.user.id).get();
      let user = null;

      if (snapshot.exists) {
        user = {
          id: snapshot.id,
          ...snapshot.data()
        };
      } else {
        const legacyUser = await db.findById('users', req.user.id);
        if (legacyUser) {
          user = legacyUser;
        }
      }

      // ----------------------------------------
      // User not found
      // ----------------------------------------

      if (!user) {

        return res.status(404).json({
          message:
            'User not found'
        });

      }


      // ----------------------------------------
      // Verify current password
      // ----------------------------------------

      if (
        !user.password ||
        !bcrypt.compareSync(
          currentPassword,
          user.password
        )
      ) {

        return res.status(401).json({
          message:
            'Current password is incorrect'
        });

      }


      // ----------------------------------------
      // Hash new password
      // ----------------------------------------

      const newPasswordHash =
        bcrypt.hashSync(
          newPassword,
          10
        );


      // ----------------------------------------
      // Update user
      // ----------------------------------------

      const updatedUser = {

        ...user,

        password:
          newPasswordHash,

        mustChangePassword:
          false,

        temporaryPasswordExpiresAt:
          null,

        tokenVersion:
          (typeof user.tokenVersion === 'number' ? user.tokenVersion : 0) + 1,

        passwordChangedAt:
          new Date().toISOString()

      };


      await saveUser(
        updatedUser
      );


      // ----------------------------------------
      // Create fresh JWT
      // ----------------------------------------

      const token =
        signToken(
          updatedUser
        );


      // ----------------------------------------
      // Response
      // ----------------------------------------

      return res.json({

        message:
          'Password changed successfully',

        token,

        user:
          publicUser(
            updatedUser
          ),

        mustChangePassword:
          false

      });

    }
    catch (error) {

      console.error(
        'Change password error:',
        error
      );


      return res.status(500).json({
        message:
          error.message ||
          'Could not change password'
      });

    }

  }
);


// ============================================
// GOOGLE LOGIN
// ============================================
//
// Google accounts MUST already exist.
//
// Google login NEVER creates a new account.
//
// Admin first creates:
//
// Gmail + role
//
// Then the user can login using Google.
//
// ============================================

router.post(
  '/google',
  authLimiter,
  async (req, res) => {

    try {

      const {
        firebaseToken
      } = req.body;


      // ----------------------------------------
      // Validate token
      // ----------------------------------------

      if (!firebaseToken) {

        return res.status(400).json({
          message:
            'Firebase authentication token is required'
        });

      }


      // ----------------------------------------
      // Verify Firebase token
      // ----------------------------------------

      const decodedToken =
        await firebaseAuth.verifyIdToken(
          firebaseToken
        );


      const firebaseUid =
        decodedToken.uid;


      const email =
        decodedToken.email;


      const name =
        decodedToken.name ||
        decodedToken.email?.split('@')[0] ||
        'Google User';


      const picture =
        decodedToken.picture ||
        null;


      // ----------------------------------------
      // Require verified email
      // ----------------------------------------

      if (
        !email ||
        decodedToken.email_verified !== true
      ) {

        return res.status(401).json({
          message:
            'Google account email could not be verified'
        });

      }


      const normalizedEmail =
        normalizeEmail(email);


      // ----------------------------------------
      // Find by Firebase UID
      // ----------------------------------------

      let user =
        await findUserByFirebaseUid(
          firebaseUid
        );


      // ----------------------------------------
      // Find by email
      // ----------------------------------------

      if (!user) {

        user =
          await findUserByEmail(
            normalizedEmail
          );

      }


      // ----------------------------------------
      // Google account not registered
      // ----------------------------------------

      if (!user) {

        return res.status(403).json({
          message:
            'This Google account has not been registered by an administrator. Please contact your administrator.'
        });

      }


      // ----------------------------------------
      // Link Firebase account
      // ----------------------------------------

      const updates = {};


      if (!user.firebaseUid) {

        updates.firebaseUid =
          firebaseUid;

      }


      updates.photoURL =
        picture;


      updates.authProvider =
        'google';


      if (
        Object.keys(updates).length > 0
      ) {

        user = {

          ...user,

          ...updates

        };


        await saveUser(
          user
        );

      }


      // ----------------------------------------
      // IMPORTANT
      //
      // Never change the role here.
      // ----------------------------------------

      const token =
        signToken(
          user
        );


      return res.json({

        token,

        user:
          publicUser(user),

        mustChangePassword:
          user.mustChangePassword === true

      });

    }
    catch (error) {

      console.error(
        'Google authentication error:',
        error
      );


      if (
        error.code ===
          'auth/id-token-expired' ||

        error.code ===
          'auth/id-token-revoked' ||

        error.code ===
          'auth/argument-error' ||

        error.code ===
          'auth/invalid-id-token'
      ) {

        return res.status(401).json({
          message:
            'Invalid or expired Google authentication token'
        });

      }


      return res.status(500).json({
        message:
          error.message ||
          'Google authentication failed'
      });

    }

  }
);


// ============================================
// CURRENT USER
// ============================================
//
// GET /api/auth/me
//
// ============================================

router.get(
  '/me',
  requireAuth,
  async (req, res) => {

    try {

      // ----------------------------------------
      // Firestore
      // ----------------------------------------

      const snapshot = await executeWithFailover(
        () => getRepositoryCollection('users', { forceDb: 'firestore' }).doc(req.user.id).get(),
        () => getRepositoryCollection('users', { forceDb: 'mongodb' }).doc(req.user.id).get()
      );


      if (snapshot.exists) {

        return res.json(
          publicUser({

            id:
              snapshot.id,

            ...snapshot.data()

          })
        );

      }


      // ----------------------------------------
      // Legacy fallback
      // ----------------------------------------

      const legacyUser =
        await db.findById(
          'users',
          req.user.id
        );


      if (!legacyUser) {

        return res.status(404).json({
          message:
            'User not found'
        });

      }


      // ----------------------------------------
      // Move legacy account to Firestore
      // ----------------------------------------

      await saveUser(
        legacyUser
      );


      return res.json(
        publicUser(
          legacyUser
        )
      );

    }
    catch (error) {

      console.error(
        'Current user error:',
        error
      );


      return res.status(500).json({
        message:
          error.message ||
          'Could not retrieve current user'
      });

    }

  }
);


// ============================================
// GET ALL USERS
// ============================================
//
// GET /api/auth/users
//
// ADMIN ONLY
//
// ============================================

router.get(
  '/users',
  requireAuth,
  allowRoles('admin'),
  async (req, res) => {

    try {

      const snapshot =
        await usersCollection.get();


      const users =
        snapshot.docs.map(
          doc => {

            const user = {

              id:
                doc.id,

              ...doc.data()

            };


            return publicUser(
              user
            );

          }
        );


      // ----------------------------------------
      // Sort alphabetically
      // ----------------------------------------

      users.sort(
        (a, b) => {

          const nameA =
            String(a.name || '')
              .toLowerCase();


          const nameB =
            String(b.name || '')
              .toLowerCase();


          return nameA.localeCompare(
            nameB
          );

        }
      );


      return res.json(
        users
      );

    }
    catch (error) {

      console.error(
        'Get users error:',
        error
      );


      return res.status(500).json({
        message:
          error.message ||
          'Could not retrieve users'
      });

    }

  }
);

// ============================================
// TOGGLE USER VIVA MODE ACCESS (ADMIN ONLY)
// ============================================
router.patch(
  '/users/:id/viva-access',
  requireAuth,
  allowRoles('admin'),
  async (req, res) => {
    try {
      const userId = String(req.params.id || '').trim();
      if (!userId) {
        return res.status(400).json({ message: 'User ID is required' });
      }
      const doc = await executeWithFailover(
        () => getRepositoryCollection('users', { forceDb: 'firestore' }).doc(userId).get(),
        () => getRepositoryCollection('users', { forceDb: 'mongodb' }).doc(userId).get()
      );
      if (!doc.exists) {
        return res.status(404).json({ message: 'User not found' });
      }
      if (typeof req.body?.vivaModeAccess !== 'boolean') {
        return res.status(400).json({ message: 'vivaModeAccess boolean is required' });
      }
      const nextAccess = req.body.vivaModeAccess;
      const updatedAt = new Date().toISOString();
      const patch = { vivaModeAccess: nextAccess, updatedAt };
      await executeWithFailover(
        () => getRepositoryCollection('users', { forceDb: 'firestore' }).doc(userId).update(patch),
        () => getRepositoryCollection('users', { forceDb: 'mongodb' }).doc(userId).update(patch)
      );
      // Record in durable SyncJournal and keep secondary MongoDB replica synchronized
      const mergedUser = { id: doc.id, ...doc.data(), ...patch };
      try {
        const { recordMutation } = require('../services/syncService');
        await recordMutation({
          collectionName: 'users',
          docId: userId,
          operation: 'update',
          data: mergedUser,
          sourceDb: 'firestore'
        });
      } catch {
        // Non-blocking if journal model unavailable in unit tests
      }
      try {
        const { isMongoConnected } = require('../mongodb');
        if (isMongoConnected()) {
          await getRepositoryCollection('users', { forceDb: 'mongodb' }).doc(userId).update(patch);
        }
      } catch {
        // Primary write already succeeded; failover journal handles offline replica
      }

      // Publish authenticated, user-specific permission update to all active SSE sessions of this user
      try {
        const { emitSseToUser } = require('../services/notificationService');
        emitSseToUser(userId, 'USER_PERMISSIONS_UPDATED', {
          type: 'USER_PERMISSIONS_UPDATED',
          userId,
          vivaModeAccess: nextAccess,
          updatedAt
        });
      } catch {
        // Ignore SSE emission failures
      }

      const updatedUser = publicUser(mergedUser);
      return res.json({
        success: true,
        message: `Viva Mode access ${nextAccess ? 'enabled' : 'disabled'} for ${updatedUser.email || updatedUser.name}`,
        user: updatedUser
      });
    } catch (error) {
      console.error('Toggle viva access error:', error);
      return res.status(500).json({
        message: error.message || 'Could not update Viva Mode access'
      });
    }
  }
);

// ============================================
// DELETE USER
// ============================================
//
// DELETE /api/auth/users/:id
//
// ADMIN ONLY
//
// Prevents an administrator from deleting
// their own account.
//
// ============================================

router.delete(
  '/users/:id',
  requireAuth,
  allowRoles('admin'),
  async (req, res) => {

    try {

      const userId = req.params.id;


      // ----------------------------------------
      // Validate ID
      // ----------------------------------------

      if (!userId) {

        return res.status(400).json({
          message: 'User ID is required'
        });

      }


      // ----------------------------------------
      // Prevent admin from deleting themselves
      // ----------------------------------------

      if (userId === req.user.id) {

        return res.status(400).json({
          message:
            'You cannot delete your own account'
        });

      }


      // ----------------------------------------
      // Check if user exists
      // ----------------------------------------

      const userRef =
        usersCollection.doc(userId);

      const userSnapshot =
        await userRef.get();


      if (!userSnapshot.exists) {

        return res.status(404).json({
          message:
            'User not found'
        });

      }


      const user = {

        id:
          userSnapshot.id,

        ...userSnapshot.data()

      };


      // ----------------------------------------
      // Delete from Firestore
      // ----------------------------------------

      await userRef.delete();


      console.log(
        `✓ Admin ${req.user.email} deleted user ${user.email}`
      );


      // ----------------------------------------
      // Success response
      // ----------------------------------------

      return res.json({

        message:
          'User deleted successfully',

        deletedUser: {

          id:
            user.id,

          name:
            user.name,

          email:
            user.email,

          role:
            user.role

        }

      });

    }
    catch (error) {

      console.error(
        'Delete user error:',
        error
      );


      return res.status(500).json({

        message:
          error.message ||
          'Could not delete user'

      });

    }

  }
);

// ============================================
// LOGOUT
// ============================================
//
// POST /api/auth/logout
// GET  /api/auth/logout
//
// Safe signout endpoint. Allowed even if mustChangePassword === true.
// ============================================

async function revokeSessionFromHeader(req) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return;
    const payload = jwt.verify(token, JWT_SECRET);
    if (!payload?.id) return;
    const doc = await usersCollection.doc(payload.id).get();
    if (doc.exists) {
      const currentVersion = typeof doc.data()?.tokenVersion === 'number' ? doc.data().tokenVersion : 0;
      await usersCollection.doc(payload.id).update({ tokenVersion: currentVersion + 1 });
    }
  } catch {
    // Best-effort revocation; logout must always succeed cleanly
  }
}

router.post(
  '/logout',
  async (req, res) => {
    await revokeSessionFromHeader(req);
    return res.json({
      success: true,
      message: 'Logged out successfully'
    });
  }
);

router.get(
  '/logout',
  async (req, res) => {
    await revokeSessionFromHeader(req);
    return res.json({
      success: true,
      message: 'Logged out successfully'
    });
  }
);

// ============================================
// EXPORT
// ============================================

module.exports = router;