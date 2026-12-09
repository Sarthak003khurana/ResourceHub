// ============================================
// FIREBASE.JS - Client Firebase Authentication Setup
// ============================================
import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';

const firebaseConfig = {
  apiKey: "AIzaSyB4ZPw32gGgwfFcdFXt1HHql0YGO9LN7d4",
  authDomain: "resourcehub-9ebef.firebaseapp.com",
  projectId: "resourcehub-9ebef",
  storageBucket: "resourcehub-9ebef.firebasestorage.app",
  messagingSenderId: "772173347393",
  appId: "1:772173347393:web:ed4bfd55f67ef9842fe4c0",
  measurementId: "G-04ZL2YXGTT"
};

// Initialize Firebase App
const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.addScope('profile');
googleProvider.addScope('email');

export { app, auth, googleProvider, signInWithPopup, signOut };
