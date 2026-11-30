import { FIREBASE_CONFIG, loadFirebaseModules } from './firebase-config.js';

const APP_NAME = 'CartellinoSmartProPublicCatalogs';
const CACHE_KEY = 'cartellinosmartpro-catalogs-v1';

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

function normalizeCatalogs(materialData, jobData) {
  const materialRows = listFromRealtimeDatabase(materialData && materialData.rows)
    .filter((row) => Array.isArray(row) && row.length >= 2)
    .map((row) => [String(row[0] ?? '').trim(), String(row[1] ?? '').trim(), String(row[2] ?? '').trim().toUpperCase()]);
  const jobRows = listFromRealtimeDatabase(jobData && jobData.rows)
    .filter((row) => row && typeof row === 'object')
    .map((row) => ({ c: String(row.c ?? '').trim().toUpperCase(), d: String(row.d ?? '').trim() }))
    .filter((row) => row.c);

  if (!materialData || materialRows.length === 0) throw new Error('Il catalogo materiali non è presente o è vuoto.');
  if (!jobData || jobRows.length === 0) throw new Error('Il catalogo commesse non è presente o è vuoto.');

  return {
    materials: { rows: materialRows, updatedAt: materialData.updatedAt || null, updatedLabel: dateLabel(materialData.updatedAt) },
    jobs: { rows: jobRows, updatedAt: jobData.updatedAt || null, updatedLabel: dateLabel(jobData.updatedAt) }
  };
}

function cacheCatalogs(catalogs) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(catalogs)); } catch (_) {}
}

function readCachedCatalogs() {
  try {
    const value = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (!value || !value.materials || !Array.isArray(value.materials.rows) || !value.jobs || !Array.isArray(value.jobs.rows)) return null;
    return value;
  } catch (_) { return null; }
}

export async function fetchCatalogsFromFirebase() {
  const { app: appSdk, database } = await loadFirebaseModules();
  const app = appSdk.getApps().find((candidate) => candidate.name === APP_NAME)
    || appSdk.initializeApp(FIREBASE_CONFIG, APP_NAME);
  const db = database.getDatabase(app);
  const [materialsSnapshot, jobsSnapshot] = await Promise.all([
    database.get(database.ref(db, 'catalogs/materials')),
    database.get(database.ref(db, 'catalogs/jobs'))
  ]);
  const catalogs = normalizeCatalogs(materialsSnapshot.val(), jobsSnapshot.val());
  cacheCatalogs(catalogs);
  return { ...catalogs, source: 'firebase' };
}

export async function loadCatalogs() {
  try {
    return await fetchCatalogsFromFirebase();
  } catch (error) {
    const cached = readCachedCatalogs();
    if (cached) return { ...cached, source: 'cache', loadError: error };
    throw error;
  }
}

export { CACHE_KEY as CATALOG_CACHE_KEY };
