import { FIREBASE_CONFIG, loadFirebaseModules } from './firebase-config.js';

// Deve coincidere con l'indirizzo autorizzato nelle RTDB Rules.
export const ADMIN_EMAIL = 'f.bisbiglia@ferlog.it';
const APP_NAME = 'CartellinoSmartProCatalogAdmin';
const CATALOG_PATHS = Object.freeze({ materials: 'catalogs/materials', jobs: 'catalogs/jobs' });
const BACKUP_LIMIT = 10;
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

export async function pruneCatalogBackups(kind, token, fetcher = fetch) {
  if (!Object.prototype.hasOwnProperty.call(CATALOG_PATHS, kind)) throw new Error('Tipo di catalogo non valido.');
  const baseUrl = `${FIREBASE_CONFIG.databaseURL.replace(/\/+$/, '')}/catalogBackups/${kind}`;
  const authQuery = `auth=${encodeURIComponent(token)}`;
  const listResponse = await fetcher(`${baseUrl}.json?shallow=true&${authQuery}`);
  if (!listResponse.ok) throw new Error(`Lettura elenco backup HTTP ${listResponse.status}`);
  const keys = Object.keys((await listResponse.json()) || {});
  if (keys.length <= BACKUP_LIMIT) return { removed: 0, remaining: keys.length };

  const entries = [];
  for (let offset = 0; offset < keys.length; offset += 8) {
    const batch = await Promise.all(keys.slice(offset, offset + 8).map(async (key) => {
      const response = await fetcher(`${baseUrl}/${encodeURIComponent(key)}/replacedAt.json?${authQuery}`);
      if (!response.ok) throw new Error(`Lettura timestamp backup HTTP ${response.status}`);
      const replacedAt = await response.json();
      if (!Number.isFinite(replacedAt)) throw new Error('Timestamp backup non valido');
      return { key, replacedAt };
    }));
    entries.push(...batch);
  }

  entries.sort((a, b) => a.replacedAt - b.replacedAt || a.key.localeCompare(b.key));
  const expired = entries.slice(0, entries.length - BACKUP_LIMIT);
  const patch = Object.fromEntries(expired.map(({ key }) => [key, null]));
  const deleteResponse = await fetcher(`${baseUrl}.json?${authQuery}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch)
  });
  if (!deleteResponse.ok) throw new Error(`Rimozione backup HTTP ${deleteResponse.status}`);
  return { removed: expired.length, remaining: BACKUP_LIMIT };
}

export async function publishCatalog(kind, rows) {
  const path = CATALOG_PATHS[kind];
  if (!path) throw new Error('Tipo di catalogo non valido.');
  const { app, auth, authSdk, database } = await context();
  const user = auth.currentUser;
  if (!user || user.email?.toLowerCase() !== ADMIN_EMAIL.toLowerCase()) {
    throw new Error('Accedi con l’account amministratore verificato.');
  }
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('Non è possibile pubblicare un catalogo vuoto.');

  await authSdk.reload(user);
  await authSdk.getIdToken(user, true);
  if (!user.emailVerified) throw new Error('L’account amministratore non risulta verificato da Firebase. Esci e verifica l’indirizzo email.');

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const invalid = (message) => { throw new Error(`Riga ${i + 1} non pubblicabile: ${message}`); };
    if (kind === 'materials') {
      if (!Array.isArray(row) || row.length < 3) invalid('attesi codice, descrizione e stock.');
      if (typeof row[0] !== 'string' || row[0].length < 1 || row[0].length > 100) invalid('il codice deve essere una stringa da 1 a 100 caratteri.');
      if (typeof row[1] !== 'string' || row[1].length > 300) invalid('la descrizione deve essere una stringa di massimo 300 caratteri.');
      if (typeof row[2] !== 'string' || row[2].length > 5) invalid('lo stock deve essere una stringa di massimo 5 caratteri.');
    } else {
      if (!row || typeof row !== 'object' || Array.isArray(row)) invalid('attesi codice e descrizione commessa.');
      if (typeof row.c !== 'string' || row.c.length < 1 || row.c.length > 100) invalid('il codice commessa deve essere una stringa da 1 a 100 caratteri.');
      if (typeof row.d !== 'string' || row.d.length > 300) invalid('la descrizione commessa deve essere una stringa di massimo 300 caratteri.');
    }
  }

  const payload = { schemaVersion: 1, updatedAt: { '.sv': 'timestamp' }, count: rows.length, rows };
  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload)).length;
  const sdkWriteLimit = 16 * 1024 * 1024;
  const useRest = payloadBytes >= sdkWriteLimit;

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
  if (useRest) {
    const token = await authSdk.getIdToken(user);
    const url = `${FIREBASE_CONFIG.databaseURL.replace(/\/+$/, '')}/${path}.json?auth=${encodeURIComponent(token)}`;
    const response = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!response.ok) {
      const body = await response.text();
      let message = body;
      try { message = JSON.parse(body).error || body; } catch (_) {}
      throw new Error(`Firebase ha rifiutato la pubblicazione (HTTP ${response.status}): ${message}`);
    }
  } else {
    await database.set(catalogRef, {
      schemaVersion: 1,
      updatedAt: database.serverTimestamp(),
      count: rows.length,
      rows
    });
  }
  let backupRetention = { limit: BACKUP_LIMIT, removed: 0, remaining: null, warning: false };
  try {
    const token = await authSdk.getIdToken(user);
    backupRetention = { limit: BACKUP_LIMIT, ...(await pruneCatalogBackups(kind, token)), warning: false };
  } catch (error) {
    console.warn('[CartellinoSmartPro] Catalogo pubblicato; pulizia dei backup non riuscita.', error);
    backupRetention = { limit: BACKUP_LIMIT, removed: 0, remaining: null, warning: true };
  }
  return { count: rows.length, backedUp: current.exists(), bytes: payloadBytes, transport: useRest ? 'REST' : 'SDK', backupRetention };
}
