import { FIREBASE_CONFIG, loadFirebaseModules } from './firebase-config.js';

const $ = (id) => document.getElementById(id);
const APP_NAME = 'CartellinoSmartProProvaBridgePC';
const sessionStart = $('pc-sync-start');
const sessionClose = $('pc-sync-close');
const sessionStatus = $('pc-sync-status');
const invitePanel = $('pc-sync-invite');
const inviteQr = $('pc-sync-qr');
const inviteUrl = $('pc-sync-link');
const copyButton = $('pc-sync-copy');
let activeSession = null;
let modulesPromise = null;

function randomHex(byteCount) {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function setStatus(message, kind = '') {
  sessionStatus.textContent = message;
  if (kind) sessionStatus.dataset.kind = kind;
  else delete sessionStatus.dataset.kind;
}

function loadModulesOnce() {
  if (!modulesPromise) modulesPromise = loadFirebaseModules();
  return modulesPromise;
}

async function firebaseContext() {
  const { app: appSdk, auth, database } = await loadModulesOnce();
  const app = appSdk.getApps().find((candidate) => candidate.name === APP_NAME)
    || appSdk.initializeApp(FIREBASE_CONFIG, APP_NAME);
  const userAuth = auth.getAuth(app);
  if (!userAuth.currentUser) await auth.signInAnonymously(userAuth);
  return { auth, user: userAuth.currentUser, db: database.getDatabase(app), database };
}

function invitationSvg(text) {
  if (typeof window.qrcode !== 'function') throw new Error('La libreria QR non è disponibile.');
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const quiet = 4;
  const total = count + quiet * 2;
  const cells = [];
  for (let y = 0; y < count; y += 1) {
    for (let x = 0; x < count; x += 1) {
      if (qr.isDark(y, x)) cells.push(`M${x + quiet} ${y + quiet}h1v1h-1z`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="QR per abbinare il telefono al PC" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#fff"/><path d="${cells.join('')}" fill="#000"/></svg>`;
}

function showInvitation(url) {
  inviteQr.innerHTML = invitationSvg(url);
  inviteUrl.value = url;
  invitePanel.hidden = false;
}

function findEmptyRow() {
  return Array.from(document.querySelectorAll('#rows .rw'))
    .find((row) => !row.querySelector('.f-c').value.trim());
}

function importScan(snapshot, state) {
  const scan = snapshot.val();
  if (!scan || state.imported.has(snapshot.key)) return;
  if (typeof scan.material !== 'string' || !scan.material.trim()) {
    state.imported.add(snapshot.key);
    state.database.remove(snapshot.ref).catch(() => {});
    return;
  }

  if (typeof window.addRow !== 'function' || typeof window.refresh !== 'function') {
    setStatus('Non riesco a importare la scansione nella scheda Cartellini. Riapri la pagina e riprova.', 'error');
    return;
  }

  const row = findEmptyRow() || window.addRow(false);
  row.querySelector('.f-c').value = scan.material;
  row.querySelector('.f-m').value = typeof scan.job === 'string' ? scan.job : '';
  row.querySelector('.f-u').value = typeof scan.location === 'string' ? scan.location : '';
  state.imported.add(snapshot.key);
  window.refresh();
  state.importCount += 1;
  setStatus(`Telefono abbinato. Importate ${state.importCount} ${state.importCount === 1 ? 'scansione' : 'scansioni'}: controlla o modifica le righe prima di stampare.`, 'success');
  state.database.remove(snapshot.ref).catch(() => {
    setStatus('La scansione è stata importata, ma il server non ha confermato la rimozione temporanea. Chiudi la sessione per cancellare tutti i dati.', 'warning');
  });
}

async function acceptPairRequest(snapshot, state) {
  const uid = snapshot.key;
  if (!uid || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) return;
  try {
    const memberRef = state.database.ref(state.db, `sessions/${state.id}/members/${uid}`);
    await state.database.set(memberRef, true);
    await state.database.remove(snapshot.ref);
    setStatus('Telefono abbinato. Le scansioni compariranno qui come righe modificabili; la stampa resta manuale.', 'success');
  } catch (_) {
    setStatus('Non è riuscito l’abbinamento del telefono. Verifica la connessione e riapri il QR di questa sessione.', 'error');
  }
}

async function openSession() {
  if (activeSession) return;
  sessionStart.disabled = true;
  setStatus('Accesso sicuro al servizio e apertura della sessione temporanea…');
  try {
    const { user, db, database } = await firebaseContext();
    const id = randomHex(16);
    const pairCode = randomHex(24);
    const rootRef = database.ref(db, `sessions/${id}`);
    const metaRef = database.ref(db, `sessions/${id}/meta`);
    const pairUrl = new URL('./scanner.html', window.location.href);
    pairUrl.searchParams.set('room', id);
    pairUrl.searchParams.set('secret', pairCode);
    const state = { id, user, db, database, rootRef, pairCode, imported: new Set(), importCount: 0, unsubscribeRequests: null, unsubscribeScans: null };

    await database.set(metaRef, { ownerUid: user.uid, pairCode, createdAt: database.serverTimestamp() });
    await database.onDisconnect(rootRef).remove();
    activeSession = state;
    showInvitation(pairUrl.href);
    state.unsubscribeRequests = database.onChildAdded(
      database.ref(db, `sessions/${id}/requests`),
      (snapshot) => acceptPairRequest(snapshot, state),
      () => setStatus('Permesso o collegamento non valido nella coda di abbinamento.', 'error')
    );
    state.unsubscribeScans = database.onChildAdded(
      database.ref(db, `sessions/${id}/scans`),
      (snapshot) => importScan(snapshot, state),
      () => setStatus('Connessione interrotta. Le scansioni non ancora importate verranno eliminate quando la sessione si chiude.', 'warning')
    );
    sessionClose.disabled = false;
    setStatus('Sessione attiva. Dal telefono usa la fotocamera del dispositivo per aprire il QR qui sotto.', 'success');
  } catch (error) {
    sessionStart.disabled = false;
    setStatus(error && error.code === 'PERMISSION_DENIED'
      ? 'Firebase ha negato l’accesso. Verifica le regole del database e l’autenticazione anonima.'
      : 'Impossibile aprire la sessione. Verifica la connessione Internet e riprova.', 'error');
  }
}

async function closeSession() {
  if (!activeSession) return;
  const state = activeSession;
  sessionClose.disabled = true;
  setStatus('Chiusura sessione e cancellazione delle scansioni temporanee…');
  try {
    await state.database.remove(state.rootRef);
    await state.database.onDisconnect(state.rootRef).cancel().catch(() => {});
    if (state.unsubscribeRequests) state.unsubscribeRequests();
    if (state.unsubscribeScans) state.unsubscribeScans();
    activeSession = null;
    invitePanel.hidden = true;
    inviteQr.replaceChildren();
    inviteUrl.value = '';
    sessionClose.disabled = true;
    sessionStart.disabled = false;
    setStatus('Sessione chiusa. Le scansioni rimaste nel database sono state eliminate.', 'success');
  } catch (_) {
    sessionClose.disabled = false;
    setStatus('Non riesco a confermare la chiusura online. La cancellazione automatica al distacco del PC resta attiva; riprova appena torna la connessione.', 'error');
  }
}

sessionStart.addEventListener('click', openSession);
sessionClose.addEventListener('click', closeSession);
copyButton.addEventListener('click', async () => {
  if (!inviteUrl.value) return;
  try {
    await navigator.clipboard.writeText(inviteUrl.value);
    setStatus('Link di abbinamento copiato. Condividilo solo con l’operatore del telefono.', 'success');
  } catch (_) {
    inviteUrl.focus();
    inviteUrl.select();
    setStatus('Seleziona e copia il link di abbinamento. Condividilo solo con l’operatore del telefono.', 'warning');
  }
});
