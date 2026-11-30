import { FIREBASE_CONFIG, loadFirebaseModules } from './firebase-config.js';

const APP_NAME = 'CartellinoSmartProPublicCatalogs';
const LEGACY_CACHE_KEY = 'cartellinosmartpro-catalogs-v1';
const CACHE_DB_NAME = 'cartellinosmartpro-catalog-cache';
const CACHE_DB_VERSION = 1;
const CACHE_STORE = 'catalogs';
const CACHE_RECORD = 'current';
let databaseContextPromise;

async function databaseContext() {
  if (!databaseContextPromise) {
    databaseContextPromise = (async () => {
      const { app: appSdk, database } = await loadFirebaseModules();
      const app = appSdk.getApps().find((candidate) => candidate.name === APP_NAME)
        || appSdk.initializeApp(FIREBASE_CONFIG, APP_NAME);
      return { database, db: database.getDatabase(app) };
    })().catch((error) => {
      databaseContextPromise = null;
      throw error;
    });
  }
  return databaseContextPromise;
}

function listFromRealtimeDatabase(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object') return [];
  return Object.keys(value)
    .filter((key) => /^(0|[1-9]\d*)$/.test(key))
    .sort((a, b) => Number(a) - Number(b))
    .map((key) => value[key]);
}

function dateLabel(value) {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 'data non disponibile';
  return new Date(timestamp).toLocaleString('it-IT', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  });
}

function normalizeMaterials(materialData) {
  const rows = listFromRealtimeDatabase(materialData && materialData.rows)
    .filter((row) => Array.isArray(row) && row.length >= 2)
    .map((row) => [String(row[0] ?? '').trim(), String(row[1] ?? '').trim(), String(row[2] ?? '').trim().toUpperCase()]);

  if (!materialData || rows.length === 0) throw new Error('Il catalogo materiali non è presente o è vuoto.');
  return { rows, updatedAt: materialData.updatedAt || null, updatedLabel: dateLabel(materialData.updatedAt) };
}

function normalizeJobs(jobData) {
  const rows = listFromRealtimeDatabase(jobData && jobData.rows)
    .filter((row) => row && typeof row === 'object')
    .map((row) => ({ c: String(row.c ?? '').trim().toUpperCase(), d: String(row.d ?? '').trim() }))
    .filter((row) => row.c);

  if (!jobData || rows.length === 0) throw new Error('Il catalogo commesse non è presente o è vuoto.');
  return { rows, updatedAt: jobData.updatedAt || null, updatedLabel: dateLabel(jobData.updatedAt) };
}

function normalizeCatalogs(materialData, jobData) {
  return { materials: normalizeMaterials(materialData), jobs: normalizeJobs(jobData) };
}

function validCache(value) {
  return Boolean(value
    && value.materials && Array.isArray(value.materials.rows)
    && value.jobs && Array.isArray(value.jobs.rows));
}

function openCacheDatabase() {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB non disponibile.'));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(CACHE_DB_NAME, CACHE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(CACHE_STORE)) db.createObjectStore(CACHE_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Impossibile aprire la cache locale.'));
    request.onblocked = () => reject(new Error('Apertura della cache locale bloccata.'));
  });
}

async function readIndexedCache() {
  const db = await openCacheDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(CACHE_STORE, 'readonly');
    const request = transaction.objectStore(CACHE_STORE).get(CACHE_RECORD);
    let value = null;
    request.onsuccess = () => { value = request.result || null; };
    request.onerror = () => { db.close(); reject(request.error || new Error('Lettura della cache locale non riuscita.')); };
    transaction.oncomplete = () => { db.close(); resolve(value); };
    transaction.onerror = () => { db.close(); reject(transaction.error || new Error('Lettura della cache locale non riuscita.')); };
    transaction.onabort = () => { db.close(); reject(transaction.error || new Error('Lettura della cache locale interrotta.')); };
  });
}

async function writeIndexedCache(catalogs) {
  const db = await openCacheDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(CACHE_STORE, 'readwrite');
    transaction.objectStore(CACHE_STORE).put(catalogs, CACHE_RECORD);
    transaction.oncomplete = () => { db.close(); resolve(); };
    transaction.onerror = () => { db.close(); reject(transaction.error || new Error('Scrittura della cache locale non riuscita.')); };
    transaction.onabort = () => { db.close(); reject(transaction.error || new Error('Scrittura della cache locale interrotta.')); };
  });
}

function readLegacyCache() {
  try {
    const value = JSON.parse(localStorage.getItem(LEGACY_CACHE_KEY) || 'null');
    return validCache(value) ? value : null;
  } catch (_) { return null; }
}

async function cacheCatalogs(catalogs) {
  try {
    await writeIndexedCache(catalogs);
    try { localStorage.removeItem(LEGACY_CACHE_KEY); } catch (_) {}
  } catch (error) {
    // Mantiene il vecchio fallback quando IndexedDB non è disponibile o non ha spazio.
    try { localStorage.setItem(LEGACY_CACHE_KEY, JSON.stringify(catalogs)); } catch (_) {}
    console.warn('Cache IndexedDB dei cataloghi non disponibile; usato il fallback locale.', error);
  }
}

async function readCachedCatalogs() {
  try {
    const value = await readIndexedCache();
    if (validCache(value)) return value;
  } catch (_) {}

  const legacy = readLegacyCache();
  if (legacy) await cacheCatalogs(legacy);
  return legacy;
}

function versionNumber(value) {
  const version = Number(value);
  return Number.isFinite(version) && version > 0 ? version : null;
}

async function readCatalogVersions(database, db) {
  const [materialsSnapshot, jobsSnapshot] = await Promise.all([
    database.get(database.ref(db, 'catalogs/materials/updatedAt')),
    database.get(database.ref(db, 'catalogs/jobs/updatedAt'))
  ]);
  const versions = {
    materials: versionNumber(materialsSnapshot.val()),
    jobs: versionNumber(jobsSnapshot.val())
  };
  if (!versions.materials || !versions.jobs) throw new Error('Versione dei cataloghi Firebase non disponibile.');
  return versions;
}

export async function fetchCatalogsFromFirebase() {
  const { database, db } = await databaseContext();
  const [materialsSnapshot, jobsSnapshot] = await Promise.all([
    database.get(database.ref(db, 'catalogs/materials')),
    database.get(database.ref(db, 'catalogs/jobs'))
  ]);
  const catalogs = normalizeCatalogs(materialsSnapshot.val(), jobsSnapshot.val());
  await cacheCatalogs(catalogs);
  return { ...catalogs, source: 'firebase' };
}

async function fetchCatalogFromFirebase(kind, database, db) {
  const snapshot = await database.get(database.ref(db, `catalogs/${kind}`));
  return kind === 'materials' ? normalizeMaterials(snapshot.val()) : normalizeJobs(snapshot.val());
}

export async function loadCatalogs() {
  const cached = await readCachedCatalogs();
  if (!cached) return fetchCatalogsFromFirebase();

  try {
    const { database, db } = await databaseContext();
    const versions = await readCatalogVersions(database, db);
    const materialVersion = versionNumber(cached.materials.updatedAt);
    const jobVersion = versionNumber(cached.jobs.updatedAt);
    const materialsChanged = materialVersion !== versions.materials;
    const jobsChanged = jobVersion !== versions.jobs;

    if (!materialsChanged && !jobsChanged) return { ...cached, source: 'verified-cache' };

    const [materials, jobs] = await Promise.all([
      materialsChanged ? fetchCatalogFromFirebase('materials', database, db) : Promise.resolve(cached.materials),
      jobsChanged ? fetchCatalogFromFirebase('jobs', database, db) : Promise.resolve(cached.jobs)
    ]);
    const catalogs = { materials, jobs };
    await cacheCatalogs(catalogs);
    return { ...catalogs, source: 'firebase' };
  } catch (error) {
    return { ...cached, source: 'cache', loadError: error };
  }
}

export { LEGACY_CACHE_KEY as CATALOG_CACHE_KEY };
