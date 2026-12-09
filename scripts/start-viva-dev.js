// ============================================
// START-VIVA-DEV.JS
// Starts the ResourceHub backend + Vite frontend connected ONLY to the
// local Firestore Emulator (127.0.0.1:8080) — zero production writes.
// ============================================

const { spawn } = require('child_process');

const env = {
  ...process.env,
  FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080',
  FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID || 'resourcehub-viva-local'
};

console.log(`⚡ Starting ResourceHub in LOCAL VIVA EMULATOR MODE (Firestore: ${env.FIRESTORE_EMULATOR_HOST})`);

const isWin = process.platform === 'win32';
const child = spawn(
  isWin ? 'cmd.exe' : 'sh',
  isWin ? ['/c', 'npm run dev'] : ['-c', 'npm run dev'],
  { env, stdio: 'inherit' }
);

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
