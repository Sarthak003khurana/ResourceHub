// ============================================
// FIREBASE.JS - Firebase Admin + Firestore
// Central Firebase configuration for backend
// Supports local development and production
// deployment through environment variables.
// ============================================

const admin = require('firebase-admin');

// ============================================
// INITIALIZE FIREBASE ADMIN
// ============================================

if (!admin.apps.length) {
  try {
    if (process.env.FIRESTORE_EMULATOR_HOST) {
      const emulatorProjectId = process.env.FIREBASE_PROJECT_ID || 'resourcehub-viva-local';
      admin.initializeApp({
        projectId: emulatorProjectId
      });
      console.log(
        `⚡ Firebase Admin connected to LOCAL FIRESTORE EMULATOR (${process.env.FIRESTORE_EMULATOR_HOST}, project: ${emulatorProjectId})`
      );
    } else {
      let credential;

      if (process.env.FIREBASE_SERVICE_ACCOUNT) {
        const serviceAccount =
          JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);

        credential = admin.credential.cert(serviceAccount);
      } else {
        const path = require('path');

        const serviceAccountPath = path.join(
          __dirname,
          '..',
          'firebase-service-account.json'
        );

        credential = admin.credential.cert(
          require(serviceAccountPath)
        );
      }

      admin.initializeApp({
        credential
      });

      console.log(
        '✓ Firebase Admin initialized successfully'
      );
    }

  } catch (error) {
    console.error(
      '✕ Firebase Admin initialization failed:'
    );

    console.error(error.message);

    throw error;
  }
}

// ============================================
// FIREBASE SERVICES
// ============================================

const firebaseAuth = admin.auth();

const firestore = admin.firestore();

// ============================================
// EXPORT
// ============================================

module.exports = {
  admin,
  firebaseAuth,
  firestore
};