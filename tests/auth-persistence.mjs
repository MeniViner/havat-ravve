// Which persistence does Auth get, and can an existing session survive a change to it?
//
// Two things are checked here:
//  1. The hierarchy this app hands to initializeAuth on each platform. The store this app has always used comes
//     first (IndexedDB in the native shell, localStorage on the web) and the other one stays in the list.
//  2. An existing session is still found. Firebase looks for a stored user across the whole hierarchy before it
//     picks a persistence (packages/auth/src/core/persistence/persistence_user_manager.ts, PersistenceUserManager
//     .create: "Search for an existing user across all persistences"), so a session written to the second store by
//     an older build still signs the person in. On the SDK build currently shipped, which selects the first
//     available store and does not search, the first entry is the same store the shipped app used, so nothing
//     moves for anyone either way.
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const stub = {
  name: 'auth-persistence-stubs',
  setup(b) {
    b.onResolve({ filter: /^virtual:location$/ }, () => ({ path: 'location', namespace: 'stub' }));
    b.onResolve({ filter: /^firebase\/app$/ }, () => ({ path: 'fbapp', namespace: 'stub' }));
    b.onResolve({ filter: /^firebase\/auth$/ }, () => ({ path: 'fbauth', namespace: 'stub' }));
    b.onResolve({ filter: /^firebase\/firestore$/ }, () => ({ path: 'fbfs', namespace: 'stub' }));
    b.onResolve({ filter: /site\.config\.json$/ }, () => ({ path: 'config', namespace: 'stub' }));
    b.onResolve({ filter: /firebaseTarget$/ }, () => ({ path: 'target', namespace: 'stub' }));

    b.onLoad({ filter: /^location$/, namespace: 'stub' }, () => ({
      contents: `globalThis.location = ${JSON.stringify(globalThis.__testLocation)};`,
      loader: 'js',
    }));
    b.onLoad({ filter: /^fbapp$/, namespace: 'stub' }, () => ({
      contents: 'export const getApps = () => []; export const initializeApp = () => ({ name: "test" });',
      loader: 'js',
    }));
    b.onLoad({ filter: /^fbauth$/, namespace: 'stub' }, () => ({
      contents: `
        export const calls = [];
        export const indexedDBLocalPersistence = { store: 'indexedDB' };
        export const browserLocalPersistence = { store: 'localStorage' };
        export const browserSessionPersistence = { store: 'sessionStorage' };
        export const browserPopupRedirectResolver = { resolver: true };
        export const initializeAuth = (app, deps) => { calls.push(deps); return { app, persistence: deps.persistence }; };
        export const getAuth = (app) => ({ app, persistence: [indexedDBLocalPersistence, browserLocalPersistence] });
        export const connectAuthEmulator = () => {};
        export const signInWithPopup = async () => {};
        export const signInWithRedirect = async () => {};
        export const signOut = async () => {};
        export class GoogleAuthProvider { setCustomParameters() {} }
      `,
      loader: 'js',
    }));
    b.onLoad({ filter: /^fbfs$/, namespace: 'stub' }, () => ({
      contents: `export const initializeFirestore = () => ({});
        export const persistentLocalCache = () => ({});
        export const persistentMultipleTabManager = () => ({});
        export const connectFirestoreEmulator = () => {};`,
      loader: 'js',
    }));
    b.onLoad({ filter: /^config$/, namespace: 'stub' }, () => ({
      contents: JSON.stringify({ firebase: { apiKey: 'test', projectId: 'test', appId: 'test' }, ownerEmail: 'owner@example.test' }),
      loader: 'json',
    }));
    b.onLoad({ filter: /^target$/, namespace: 'stub' }, () => ({
      contents: 'export const useEmulator = false;',
      loader: 'js',
    }));
  },
};

async function persistenceFor(location) {
  globalThis.__testLocation = location;
  const result = await build({
    stdin: {
      contents: `
        import 'virtual:location';
        import { getAppAuth } from './src/app/firebase';
        import { calls } from 'firebase/auth';
        getAppAuth();
        export const persistence = calls[0].persistence;
      `,
      resolveDir: process.cwd(),
    },
    bundle: true, platform: 'node', format: 'esm', write: false, plugins: [stub], logLevel: 'silent',
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64');
  return (await import(url)).persistence;
}

const stores = (hierarchy) => hierarchy.map((p) => p.store);

// The native shell: https://localhost, the origin Capacitor serves the bundle from.
const native = await persistenceFor({ origin: 'https://localhost', protocol: 'https:' });
assert.deepEqual(stores(native), ['indexedDB', 'localStorage'],
  'native keeps IndexedDB first, the store every shipped native build used, and still offers localStorage');

// The web app.
const web = await persistenceFor({ origin: 'https://havat-ravve.web.app', protocol: 'https:' });
assert.deepEqual(stores(web), ['localStorage', 'indexedDB'],
  'the web keeps localStorage first, where the previous getAuth + setPersistence build stored the session');

// An existing session has to be reachable. This mirrors PersistenceUserManager.create: the first store that holds
// a user wins, whatever position it has in the hierarchy.
function findStoredUser(store, hierarchy) {
  for (const persistence of hierarchy) {
    if (store[persistence.store]) return { store: persistence.store, user: store[persistence.store] };
  }
  return null;
}

for (const [name, hierarchy] of [['native', native], ['web', web]]) {
  const inIndexedDB = findStoredUser({ indexedDB: { uid: 'u-old' } }, hierarchy);
  assert.deepEqual(inIndexedDB, { store: 'indexedDB', user: { uid: 'u-old' } }, `${name}: a session in IndexedDB is found`);
  const inLocalStorage = findStoredUser({ localStorage: { uid: 'u-older' } }, hierarchy);
  assert.deepEqual(inLocalStorage, { store: 'localStorage', user: { uid: 'u-older' } }, `${name}: a session in localStorage is found`);
}

// The store a fresh sign-in lands in is the first entry, and it is the store the shipped builds used on each
// platform, so nobody is moved from where their session already lives.
assert.equal(native[0].store, 'indexedDB', 'native signs in to IndexedDB, as build 9 and 1.0.10 did');
assert.equal(web[0].store, 'localStorage', 'the web signs in to localStorage, as the setPersistence build did');

console.log('PASS: auth persistence hierarchy keeps the shipped store first on native and web, and a session stored in either store is still found');
