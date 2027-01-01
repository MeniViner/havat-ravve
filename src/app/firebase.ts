import { initializeApp, getApps } from 'firebase/app';
import { initializeAuth, GoogleAuthProvider, browserLocalPersistence, indexedDBLocalPersistence, browserPopupRedirectResolver, signInWithPopup, signInWithRedirect, signOut, connectAuthEmulator, type Auth, type User } from 'firebase/auth';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator } from 'firebase/firestore';
import config from '../../site.config.json';
import { nowIso, todayKey, dateKeyOf, hoursAgoIso } from './clock';

import { useEmulator } from './firebaseTarget';
export const emulatorMode = useEmulator;
export const app = getApps()[0] || initializeApp(config.firebase);
export const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
export const ownerEmail = config.ownerEmail;

// Local development against the Firebase emulators: http://localhost:5000/app?emulator
if (useEmulator) {
  connectFirestoreEmulator(db, 'localhost', 8080);
}
export { config };

// The native shell runs the bundle from https://localhost (see survey/native.ts). There, an Auth instance that is
// created first and given its persistence afterwards (getAuth + setPersistence) can stay pending forever: the promise
// never settles, onAuthStateChanged is never attached, and the app waits on the splash for good. Choosing the
// persistence when the instance is created is what Firebase documents for WebView builds, and it behaves the same on the web.
const nativeShell = () => location.origin === 'https://localhost' || location.protocol === 'capacitor:';

let appAuth: Auth | undefined;
/**
 * Both stores stay in the hierarchy on both platforms, and the one this app has always used comes first:
 * IndexedDB in the native shell, localStorage on the web. A single store would be a one-way door. Sessions
 * written by an older build, or a WebView where IndexedDB is unavailable, are still found: Firebase searches
 * the whole hierarchy for an existing user before it picks one, and falls through to the next entry when a
 * store cannot be opened. With one entry, an unavailable store silently means "in memory" and every launch
 * starts signed out. Tests: tests/auth-persistence.mjs.
 */
export const persistenceHierarchy = () =>
  nativeShell() ? [indexedDBLocalPersistence, browserLocalPersistence] : [browserLocalPersistence, indexedDBLocalPersistence];

export function getAppAuth() {
  if (!appAuth) {
    appAuth = initializeAuth(app, {
      persistence: persistenceHierarchy(),
      popupRedirectResolver: browserPopupRedirectResolver,
    });
    if (useEmulator) connectAuthEmulator(appAuth, 'http://localhost:9099', { disableWarnings: true });
  }
  return appAuth;
}

/** The instance is ready as soon as it exists; kept async so every existing caller is unchanged. */
export async function readyAuth() {
  return getAppAuth();
}

/** Browsers inside other apps (a link opened from WhatsApp, Instagram, Facebook). Google refuses to sign in there, so the screen says so instead of offering a button that cannot work. */
export const inAppBrowser = () => /FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Line\/|MicroMessenger|Snapchat|; wv\)/i.test(navigator.userAgent);

const POPUP_UNAVAILABLE = ['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/cancelled-popup-request', 'auth/web-storage-unsupported'];
/** Popup first (the page and a half-filled form stay as they are). Where a popup cannot open, an installed app on iPhone for one, the whole page goes to Google and comes back. */
export async function signIn() {
  const auth = getAppAuth();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  if (useEmulator) { await signInWithRedirect(auth, provider); return; }
  try { await signInWithPopup(auth, provider); }
  catch (e) {
    if (!POPUP_UNAVAILABLE.includes((e as { code?: string })?.code || '')) throw e;
    await signInWithRedirect(auth, provider);
  }
}

export async function signOutUser() {
  const auth = getAppAuth();
  if (auth.currentUser) {
    const { disconnectSurvey } = await import('./survey/native');
    await disconnectSurvey(auth.currentUser.uid);
  }
  await signOut(auth);
}

export function isGoogleUser(user: User | null) {
  return !!user && !!user.email && user.providerData.some((p) => p.providerId === 'google.com');
}

export { nowIso, todayKey, dateKeyOf, hoursAgoIso };

export const authErrorMessage = (e: any) =>
  ({
    'auth/unauthorized-domain': 'דומיין האתר עדיין אינו מאושר ב־Firebase.',
    'auth/popup-blocked': 'אפשרו חלוניות קופצות לאתר ונסו שוב.',
    'auth/popup-closed-by-user': 'חלונית Google נסגרה. אפשר לנסות שוב.',
    'permission-denied': 'אין לך הרשאה לפעולה הזו.',
    'auth/network-request-failed': 'אין חיבור כרגע. נסו שוב כשיש קליטה.',
  })[e?.code as string] || e?.message || 'הפעולה לא הושלמה';

/** Who is using the app right now: a real Google account, or a demo persona. */
export type Session = { uid: string; email: string; displayName: string };
