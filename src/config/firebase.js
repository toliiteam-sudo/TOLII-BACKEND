const fs = require('fs');
const admin = require('firebase-admin');
const { env } = require('./env');

let firebaseApp = null;
let mockFirebase = null;

function getFirebaseApp() {
  if (firebaseApp) return firebaseApp;
  if (!env.FIREBASE_SERVICE_ACCOUNT) return null;

  try {
    let serviceAccount;
    const raw = env.FIREBASE_SERVICE_ACCOUNT.trim();
    if (raw.startsWith('{')) {
      serviceAccount = JSON.parse(raw);
    } else if (fs.existsSync(raw)) {
      serviceAccount = JSON.parse(fs.readFileSync(raw, 'utf8'));
    } else {
      return null;
    }

    if (admin.apps.length > 0) {
      firebaseApp = admin.apps[0];
    } else {
      firebaseApp = admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
      });
    }
    return firebaseApp;
  } catch (err) {
    console.warn('Failed to initialize Firebase Admin:', err.message);
    return null;
  }
}

function setMockFirebase(mockImpl) {
  mockFirebase = mockImpl;
}

async function verifyGoogleIdToken(idToken) {
  if (mockFirebase && typeof mockFirebase.verifyIdToken === 'function') {
    return mockFirebase.verifyIdToken(idToken);
  }
  const app = getFirebaseApp();
  if (!app) {
    const err = new Error('Firebase Admin is not configured on this server');
    err.code = 'FIREBASE_NOT_CONFIGURED';
    err.statusCode = 503;
    throw err;
  }
  return app.auth().verifyIdToken(idToken, true);
}

async function sendMulticastPush(message) {
  if (mockFirebase && typeof mockFirebase.sendEachForMulticast === 'function') {
    return mockFirebase.sendEachForMulticast(message);
  }
  const app = getFirebaseApp();
  if (!app) {
    return { successCount: 0, failureCount: 0, responses: [] };
  }
  return app.messaging().sendEachForMulticast(message);
}

module.exports = {
  getFirebaseApp,
  verifyGoogleIdToken,
  sendMulticastPush,
  setMockFirebase,
};
