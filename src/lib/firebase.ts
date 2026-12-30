import { initializeApp, getApps, getApp } from "firebase/app";
import { getAuth, connectAuthEmulator } from "firebase/auth";
import {
  initializeFirestore,
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  connectFirestoreEmulator,
  Firestore,
} from "firebase/firestore";
import { getFunctions, connectFunctionsEmulator } from "firebase/functions";
import { getStorage } from "firebase/storage";

// Public Firebase Web config pinned to `hecho-srl-free`.
// IMPORTANT: Do NOT read process.env.NEXT_PUBLIC_FIREBASE_* here while Vercel still has
// legacy `hecho-nexus-v3` values configured in its Environment Variables.
const firebaseConfig = {
  apiKey: "AIzaSyCZKE9ZRLhNJGxf-PNdbR6IjgMCl5xvkbA",
  authDomain: "hecho-srl-free.firebaseapp.com",
  projectId: "hecho-srl-free",
  storageBucket: "hecho-srl-free.firebasestorage.app",
  messagingSenderId: "216623683956",
  appId: "1:216623683956:web:7b7de0220203978c6db421",
  measurementId: "G-XHS77PK8HC",
};

// Initialize Firebase
const isNewApp = !getApps().length;
const app = isNewApp ? initializeApp(firebaseConfig) : getApp();
const auth = getAuth(app);

let db: Firestore;
try {
  db = initializeFirestore(app, {
    ignoreUndefinedProperties: true,
    ...(typeof window !== "undefined"
      ? {
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
        }
      : {}),
  });
} catch {
  // Already initialized (HMR) or browser restricts IndexedDB persistence
  try {
    db = getFirestore(app);
  } catch {
    db = initializeFirestore(app, { ignoreUndefinedProperties: true });
  }
}

const functions = getFunctions(app);
const storage = getStorage(app);

// Connect to Emulators if configured
if (process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR === "true" && isNewApp) {
  console.warn("⚠️ Using Local Firebase Emulators");
  connectAuthEmulator(auth, "http://127.0.0.1:9099");
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
  connectFunctionsEmulator(functions, "127.0.0.1", 5001);
}

export { app, auth, db, functions, storage, firebaseConfig };
