import { initializeApp } from "firebase/app";
import { getAnalytics, isSupported } from "firebase/analytics";
import { connectAuthEmulator, getAuth, User } from "firebase/auth";
import { connectFunctionsEmulator, getFunctions } from "firebase/functions";
import { clearIndexedDbPersistence, getFirestore, terminate } from "firebase/firestore";
import {
  CACHE_SIZE_UNLIMITED, enablePersistentCacheIndexAutoCreation, getPersistentCacheIndexManager, initializeFirestore, persistentLocalCache,
  persistentMultipleTabManager,
} from 'firebase/firestore';

import { ProjectStorage } from '@utils/ProjectStorage';

declare global {
  interface Window { isDevelopment: boolean; isSsl: boolean; port: number }
}

const firebaseConfig = {
  apiKey: "AIzaSyBq_VVIcA00Tc9kc_Ew8Ve5dh9R98LICb8",
  authDomain: "goldenunicornfc.firebaseapp.com",
  projectId: "goldenunicornfc",
  storageBucket: "goldenunicornfc.firebasestorage.app",
  messagingSenderId: "171192137987",
  appId: "1:171192137987:web:f1b86ad72b7d26a0c3d136",
  measurementId: "G-BXJVEM952W"
};

export const app = initializeApp(firebaseConfig);
// Where it is not supported, as in tests, starting it fails later without anyone to handle the error
isSupported()
  .then((supported) => { if (supported) getAnalytics(app); })
  .catch((error) => console.warn("Analytics not started", error));
export const functions = getFunctions(app);
export const auth = getAuth();

let firestoreAddConfig = {};
if (window.isDevelopment) {
  const port = window.port;
  const { protocol, hostname } = window.location;

  firestoreAddConfig = {
    host: `${hostname}:${port}`,
    ssl: window.isSsl,
  };

  connectAuthEmulator(auth, `https://${hostname}:${port}`, { disableWarnings: true });
  connectFunctionsEmulator(functions, hostname, port);
  (functions as any).emulatorOrigin = `${protocol}//${hostname}:${port}`;
}


if (typeof window !== 'undefined' && window.isDevelopment) {
  try {
  } catch (error) {
    console.warn('Failed to connect to Functions emulator', error);
  }
}


const firestore = initializeFirestore(app, {
  localCache: persistentLocalCache({ cacheSizeBytes: CACHE_SIZE_UNLIMITED, tabManager: persistentMultipleTabManager() }),
  ...firestoreAddConfig,
});

// Queries on the device otherwise read the whole collection. The SDK fills the indexes by itself,
// 50 documents a minute while the app is open, and gives no way to do it faster.
const indexes = getPersistentCacheIndexManager(firestore);
if (indexes) enablePersistentCacheIndexAutoCreation(indexes);

export async function clearFirestore() {
  const db = getFirestore(app);
  await terminate(db)
  await clearIndexedDbPersistence(db);
}

auth.useDeviceLanguage();
export const AUTH_CACHE_KEY = 'firebase:authUser:synccache';
export function getCurrentUser(): User | null {
  return auth.currentUser || JSON.parse(
    ProjectStorage.get(AUTH_CACHE_KEY) || 'null'
  );
}

export function saveUser(user?: User | null) {
  ProjectStorage.set(AUTH_CACHE_KEY, JSON.stringify(user || null));
}