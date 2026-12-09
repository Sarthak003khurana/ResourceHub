// ============================================
// SEED-VIVA-EMULATOR.JS
// Seeds isolated synthetic demo data into the local Firestore Emulator.
// REFUSES to run unless FIRESTORE_EMULATOR_HOST is explicitly set.
// ============================================

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  console.error('ABORTED: FIRESTORE_EMULATOR_HOST is not set. Refusing to seed non-emulator Firestore.');
  process.exit(1);
}

const bcrypt = require('bcryptjs');
const { firestore } = require('../server/firebase');
const { DEFAULT_LIBRARY_CONFIG, DEFAULT_TESTING_MODE } = require('../server/services/libraryService');

async function seedVivaEmulator() {
  const nowIso = new Date().toISOString();

  const demoAdmin = {
    id: 'viva-admin-demo',
    name: 'Viva Administrator',
    email: 'viva-admin@resourcehub.local',
    password: bcrypt.hashSync('VivaAdmin!234', 10),
    role: 'admin',
    reliabilityScore: 100,
    authProvider: 'password',
    mustChangePassword: false,
    emailDeliveryStatus: 'accepted',
    createdAt: nowIso
  };

  const demoStudent = {
    id: 'viva-student-demo',
    name: 'Viva Demo Student',
    email: 'viva-student@resourcehub.local',
    password: bcrypt.hashSync('VivaStudent!234', 10),
    role: 'student',
    reliabilityScore: 95,
    authProvider: 'password',
    mustChangePassword: false,
    emailDeliveryStatus: 'accepted',
    createdAt: nowIso
  };

  await firestore.collection('users').doc(demoAdmin.id).set(demoAdmin);
  await firestore.collection('users').doc(demoStudent.id).set(demoStudent);

  await firestore.collection('library_config').doc('main-library').set({
    ...DEFAULT_LIBRARY_CONFIG,
    totalCapacity: 2500,
    isOpen: true,
    testingMode: {
      ...DEFAULT_TESTING_MODE,
      enabled: true,
      overstayGraceSeconds: 10,
      allowedUserIds: [demoStudent.id]
    },
    updatedAt: nowIso
  });

  await firestore.collection('library_occupancy').doc('main-library').set({
    libraryId: 'main-library',
    currentInsideCount: 0,
    revision: 0,
    updatedAt: nowIso
  });

  const sampleBooks = [
    {
      id: 'viva-book-1',
      title: 'Distributed Systems: Principles and Paradigms',
      author: 'Andrew S. Tanenbaum',
      isbn: '978-0132392273',
      category: 'Computer Science',
      totalQuantity: 5,
      availableQuantity: 5,
      status: 'available',
      createdAt: nowIso
    },
    {
      id: 'viva-book-2',
      title: 'Designing Data-Intensive Applications',
      author: 'Martin Kleppmann',
      isbn: '978-1449373320',
      category: 'Software Engineering',
      totalQuantity: 4,
      availableQuantity: 4,
      status: 'available',
      createdAt: nowIso
    }
  ];

  for (const b of sampleBooks) {
    await firestore.collection('books').doc(b.id).set(b);
  }

  const sampleEquipment = [
    {
      id: 'viva-equip-1',
      name: 'Oscilloscope Tektronix TBS1052B',
      category: 'Electronics Lab',
      status: 'available',
      location: 'Lab A-101',
      createdAt: nowIso
    },
    {
      id: 'viva-equip-2',
      name: 'NVIDIA Jetson Orin Nano Kit',
      category: 'AI & Robotics Lab',
      status: 'available',
      location: 'AI Lab 204',
      createdAt: nowIso
    }
  ];

  for (const eq of sampleEquipment) {
    await firestore.collection('equipment').doc(eq.id).set(eq);
  }

  console.log('✓ Local Viva Emulator seeded successfully!');
  console.log('  - Demo Admin  : viva-admin@resourcehub.local / VivaAdmin!234');
  console.log('  - Demo Student: viva-student@resourcehub.local / VivaStudent!234');
  console.log('  - Library Cap : 2500 (Viva Mode enabled, 10s overstay grace)');
}

seedVivaEmulator()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('✕ Failed to seed Viva Emulator:', err);
    process.exit(1);
  });
