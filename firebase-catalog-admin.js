import { FIREBASE_CONFIG, loadFirebaseModules } from './firebase-config.js';

// Deve coincidere con l'indirizzo autorizzato nelle RTDB Rules.
export const ADMIN_EMAIL = 'f.bisbiglia@ferlog.it';
const APP_NAME = 'CartellinoSmartProCatalogAdmin';
const CATALOG_PATHS = Object.freeze({ materials: 'catalogs/materials', jobs: 'catalogs/jobs' });
let contextPromise;

async function context() {
  if (!contextPromise) {
    contextPromise = (async () => {
      const { app: appSdk, auth: authSdk, database } = await loadFirebaseModules();
      const app = appSdk.getApps().find((candidate) => candidate.name === APP_NAME)
        || appSdk.initializeApp(FIREBASE_CONFIG, APP_NAME);
      return { app, auth: authSdk.getAuth(app), authSdk, database, appSdk };
    })();
  }
  return contextPromise;
}

function checkAdminEmail(email) {
  const normalized = String(email || '').trim().toLowerCase();
  if (ADMIN_EMAIL.startsWith('__') || normalized !== ADMIN_EMAIL.toLowerCase()) {
    throw new Error('Questo indirizzo non è abilitato come amministratore.');
  }
  return normalized;
}

export async function registerAdmin(email, password) {
  const normalized = checkAdminEmail(email);
  const { auth, authSdk } = await context();
  const credential = await authSdk.createUserWithEmailAndPassword(auth, normalized, password);
  await authSdk.sendEmailVerification(credential.user);
  await authSdk.signOut(auth);
  return normalized;
}

export async function signInAdmin(email, password) {
  const normalized = checkAdminEmail(email);
  const { auth, authSdk } = await context();
  const credential = await authSdk.signInWithEmailAndPassword(auth, normalized, password);
  await authSdk.reload(credential.user);
  if (credential.user.email?.toLowerCase() !== ADMIN_EMAIL.toLowerCase()) {
    await authSdk.signOut(auth);
    throw new Error('L’account non è autorizzato.');
  }
  if (!credential.user.emailVerified) {
    await authSdk.signOut(auth);
    throw new Error('Prima verifica l’indirizzo email dal messaggio inviato da Firebase, poi accedi di nuovo.');
  }
  return credential.user;
}

export async function sendAdminPasswordReset(email) {
  const normalized = checkAdminEmail(email);
  const { auth, authSdk } = await context();
  await authSdk.sendPasswordResetEmail(auth, normalized);
}

export async function signOutAdmin() {
  const { auth, authSdk } = await context();
  await authSdk.signOut(auth);
}

export async function observeAdmin(callback) {
  const { auth, authSdk } = await context();
  return authSdk.onAuthStateChanged(auth, async (user) => {
    if (!user) { callback(null); return; }
    try { await authSdk.reload(user); } catch (_) {}
    if (user.email?.toLowerCase() !== ADMIN_EMAIL.toLowerCase() || !user.emailVerified) {
      await authSdk.signOut(auth).catch(() => {});
      callback(null);
      return;
    }
    callback(user);
  });
}

export async function readCatalog(kind) {
  const path = CATALOG_PATHS[kind];
  if (!path) throw new Error('Tipo di catalogo non valido.');
  const { app, auth, database } = await context();
  if (!auth.currentUser || !auth.currentUser.emailVerified || auth.currentUser.email?.toLowerCase() !== ADMIN_EMAIL.toLowerCase()) {
    throw new Error('Accedi con l’account amministratore verificato.');
  }
  const db = database.getDatabase(app);
  const snapshot = await database.get(database.ref(db, path));
  return snapshot.val();
}

export async function publishCatalog(kind, rows) {
  const path = CATALOG_PATHS[kind];
  if (!path) throw new Error('Tipo di catalogo non valido.');
  const { app, auth, database } = await context();
  if (!auth.currentUser || !auth.currentUser.emailVerified || auth.currentUser.email?.toLowerCase() !== ADMIN_EMAIL.toLowerCase()) {
    throw new Error('Accedi con l’account amministratore verificato.');
  }
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('Non è possibile pubblicare un catalogo vuoto.');

  const db = database.getDatabase(app);
  const catalogRef = database.ref(db, path);
  const current = await database.get(catalogRef);
  if (current.exists()) {
    const backupRef = database.push(database.ref(db, `catalogBackups/${kind}`));
    await database.set(backupRef, {
      replacedAt: database.serverTimestamp(),
      data: current.val()
    });
  }
  await database.set(catalogRef, {
    schemaVersion: 1,
    updatedAt: database.serverTimestamp(),
    count: rows.length,
    rows
  });
  return { count: rows.length, backedUp: current.exists() };
}
