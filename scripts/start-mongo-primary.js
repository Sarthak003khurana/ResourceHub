// ============================================
// START-MONGO-PRIMARY.JS
// Starts ResourceHub backend (:5000) and Vite frontend (:5173)
// in controlled MongoDB-primary mode using existing .env MONGODB_URI.
// ============================================

const { spawn } = require('child_process');

const env = {
  ...process.env,
  DB_PRIMARY: 'mongodb',
  PORT: '5000'
};
delete env.FIRESTORE_EMULATOR_HOST;

console.log('⚡ Starting ResourceHub in CONTROLLED MONGODB-PRIMARY MODE (:5000 backend, :5173 frontend)');

const isWin = process.platform === 'win32';
const child = spawn(
  isWin ? 'cmd.exe' : 'sh',
  isWin ? ['/c', 'npm run dev'] : ['-c', 'npm run dev'],
  { env, stdio: 'inherit' }
);

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
