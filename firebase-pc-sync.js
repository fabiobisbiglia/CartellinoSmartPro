import { FIREBASE_CONFIG, loadFirebaseModules } from './firebase-config.js';

const $ = (id) => document.getElementById(id);
const APP_NAME = 'CartellinoSmartProProvaBridgePC';
const MANUAL_CODE_TTL_MS = 3 * 60 * 1000;
const PAIR_QR_TTL_MS = 3 * 60 * 1000;
const SERVER_TIME_MARGIN_MS = 10 * 1000;
const MANUAL_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const sessionStart = $('pc-sync-start');
const sessionClose = $('pc-sync-close');
const sessionStatus = $('pc-sync-status');
const invitePanel = $('pc-sync-invite');
const inviteQr = $('pc-sync-qr');
const manualCodeLabel = $('pc-sync-code');
const manualCodeExpiry = $('pc-sync-code-expiry');
const manualCodeRenew = $('pc-sync-code-renew');
const pairCodeExpiry = $('pc-sync-qr-expiry');
const pairCodeRenew = $('pc-sync-qr-renew');
let activeSession = null;
let modulesPromise = null;
let renewingCode = false;

function randomHex(byteCount) {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function randomManualCode() {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => MANUAL_CODE_ALPHABET[byte & 31]).join('');
}

function formatManualCode(code) {
  return `${code.slice(0, 5)}-${code.slice(5)}`;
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

async function firebaseContext(setDiagnosticStage = () => {}) {
  setDiagnosticStage('Caricamento dei moduli Firebase');
  const { app: appSdk, auth, database } = await loadModulesOnce();
  const app = appSdk.getApps().find((candidate) => candidate.name === APP_NAME)
    || appSdk.initializeApp(FIREBASE_CONFIG, APP_NAME);
  const userAuth = auth.getAuth(app);
  if (!userAuth.currentUser) {
    setDiagnosticStage('Autenticazione anonima Firebase');
    await auth.signInAnonymously(userAuth);
  }
  return { auth, user: userAuth.currentUser, db: database.getDatabase(app), database };
}

async function readServerTimestamp(state, writeProbe = false) {
  if (writeProbe) {
    await state.database.update(state.metaRef, {
      serverTimeProbe: state.database.serverTimestamp()
    });
  }
  const snapshot = await state.database.get(state.metaRef);
  const serverNow = snapshot.child('serverTimeProbe').val();
  if (!Number.isFinite(serverNow)) throw new Error('Firebase non ha restituito un timestamp server valido.');
  state.serverTimeOffset = serverNow - Date.now();
  return serverNow;
}

async function createManualCode(state, secret, expiresAt, setDiagnosticStage = () => {}) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = randomManualCode();
    const ref = state.database.ref(state.db, `pairingCodes/${code}`);
    const value = { room: state.id, secret, ownerUid: state.user.uid, expiresAt };
    setDiagnosticStage('Creazione del codice manuale');
    const result = await state.database.runTransaction(
      ref,
      (current) => current === null ? value : undefined,
      { applyLocally: false }
    );
    if (!result.committed) continue;
    try {
      setDiagnosticStage('Registrazione della pulizia automatica del codice');
      await state.database.onDisconnect(ref).remove();
    } catch (error) {
      await state.database.remove(ref).catch(() => {});
      throw error;
    }
    return { code, ref };
  }
  throw new Error('Non riesco a generare un codice temporaneo univoco.');
}

function updateManualCodeCountdown() {
  if (!activeSession || !manualCodeExpiry) return;
  const serverNow = Date.now() + (activeSession.serverTimeOffset || 0);
  const secondsLeft = Math.max(0, Math.ceil((activeSession.manualCodeExpiresAt - serverNow) / 1000));
  if (secondsLeft === 0) {
    manualCodeExpiry.textContent = 'Codice scaduto: genera un nuovo codice';
    return;
  }
  const minutes = Math.floor(secondsLeft / 60);
  const seconds = String(secondsLeft % 60).padStart(2, '0');
  manualCodeExpiry.textContent = `Scade tra ${minutes}:${seconds}`;
}

function updatePairCodeCountdown() {
  if (!activeSession || !pairCodeExpiry || !pairCodeRenew) return;
  const serverNow = Date.now() + (activeSession.serverTimeOffset || 0);
  const secondsLeft = Math.max(0, Math.ceil((activeSession.pairCodeExpiresAt - serverNow) / 1000));
  if (secondsLeft === 0) {
    pairCodeExpiry.textContent = 'QR scaduto: rigenera il QR';
  } else {
    const minutes = Math.floor(secondsLeft / 60);
    const seconds = String(secondsLeft % 60).padStart(2, '0');
    pairCodeExpiry.textContent = `QR valido per ${minutes}:${seconds}`;
  }
  pairCodeRenew.disabled = renewingCode;
}

function showInvitation(url, state) {
  inviteQr.innerHTML = invitationSvg(url);
  manualCodeLabel.textContent = formatManualCode(state.manualCode);
  invitePanel.hidden = false;
  updateManualCodeCountdown();
  updatePairCodeCountdown();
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
  const request = snapshot.val();
  const serverNow = Date.now() + (state.serverTimeOffset || 0);
  const currentQr = request?.pairCode === state.pairCode && state.pairCodeExpiresAt > serverNow;
  const currentManualCode = request?.pairCode === state.manualPairCode && state.manualCodeExpiresAt > serverNow;
  if (!currentQr && !currentManualCode) {
    await state.database.remove(snapshot.ref).catch(() => {});
    setStatus('Richiesta di pairing scaduta o non più valida. Scansiona il QR attuale o usa il codice manuale attivo.', 'warning');
    return;
  }
  try {
    const memberRef = state.database.ref(state.db, `sessions/${state.id}/members/${uid}`);
    await state.database.set(memberRef, true);
    await state.database.remove(snapshot.ref);
    setStatus('Telefono abbinato. Le scansioni compariranno qui come righe modificabili; la stampa resta manuale.', 'success');
  } catch (_) {
    setStatus('Non è riuscito l’abbinamento del telefono. Verifica la connessione e riapri il QR o usa un codice ancora valido.', 'error');
  }
}

async function openSession() {
  if (activeSession) return;
  sessionStart.disabled = true;
  setStatus('Accesso sicuro al servizio e apertura della sessione temporanea…');
  let pendingState = null;
  let diagnosticStage = 'Inizializzazione Firebase';
  try {
    const { user, db, database } = await firebaseContext((stage) => {
      diagnosticStage = stage;
    });
    const id = randomHex(16);
    const pairCode = randomHex(24);
    const manualPairCode = randomHex(24);
    const rootRef = database.ref(db, `sessions/${id}`);
    const metaRef = database.ref(db, `sessions/${id}/meta`);
    const pairUrl = new URL('./scanner.html', window.location.href);
    pairUrl.searchParams.set('room', id);
    pairUrl.searchParams.set('secret', pairCode);
    const state = {
      id, user, db, database, rootRef, metaRef, pairCode, manualPairCode,
      pairCodeExpiresAt: 0, manualCodeExpiresAt: 0, serverTimeOffset: 0,
      manualCode: '', manualCodeRef: null, imported: new Set(), importCount: 0,
      unsubscribeRequests: null, unsubscribeScans: null
    };
    pendingState = state;

    diagnosticStage = 'Scrittura dei metadati della sessione';
    await database.set(metaRef, {
      ownerUid: user.uid,
      pairCode,
      createdAt: database.serverTimestamp(),
      serverTimeProbe: database.serverTimestamp()
    });
    diagnosticStage = 'Lettura dell’ora server Firebase';
    const serverNow = await readServerTimestamp(state);
    const pairCodeExpiresAt = serverNow + PAIR_QR_TTL_MS;
    state.pairCodeExpiresAt = pairCodeExpiresAt;
    diagnosticStage = 'Impostazione della scadenza del QR';
    await database.update(metaRef, { pairCodeExpiresAt });
    const manualCodeExpiresAt = serverNow + MANUAL_CODE_TTL_MS - SERVER_TIME_MARGIN_MS;
    state.manualCodeExpiresAt = manualCodeExpiresAt;
    diagnosticStage = 'Impostazione della scadenza del codice manuale';
    await database.update(metaRef, { manualPairCode, manualCodeExpiresAt });
    diagnosticStage = 'Registrazione della pulizia automatica della sessione';
    await database.onDisconnect(rootRef).remove();
    const code = await createManualCode(state, manualPairCode, manualCodeExpiresAt, (stage) => {
      diagnosticStage = stage;
    });
    state.manualCode = code.code;
    state.manualCodeRef = code.ref;
    activeSession = state;
    showInvitation(pairUrl.href, state);
    diagnosticStage = 'Attivazione dell’ascolto delle richieste di abbinamento';
    state.unsubscribeRequests = database.onChildAdded(
      database.ref(db, `sessions/${id}/requests`),
      (snapshot) => acceptPairRequest(snapshot, state),
      () => setStatus('Permesso o collegamento non valido nella coda di abbinamento.', 'error')
    );
    diagnosticStage = 'Attivazione dell’ascolto delle scansioni';
    state.unsubscribeScans = database.onChildAdded(
      database.ref(db, `sessions/${id}/scans`),
      (snapshot) => importScan(snapshot, state),
      () => setStatus('Connessione interrotta. Le scansioni non ancora importate verranno eliminate quando la sessione si chiude.', 'warning')
    );
    sessionClose.disabled = false;
    setStatus('Sessione attiva. Scansiona il QR oppure digita il codice temporaneo sul telefono; scade entro 3 minuti e puoi rigenerarlo qui.', 'success');
  } catch (error) {
    if (pendingState) {
      if (pendingState.manualCodeRef) {
        await databaseCancelAndRemove(pendingState, pendingState.manualCodeRef);
      }
      await pendingState.database.onDisconnect(pendingState.rootRef).cancel().catch(() => {});
      await pendingState.database.remove(pendingState.rootRef).catch(() => {});
      if (pendingState.unsubscribeRequests) pendingState.unsubscribeRequests();
      if (pendingState.unsubscribeScans) pendingState.unsubscribeScans();
    }
    activeSession = null;
    invitePanel.hidden = true;
    sessionStart.disabled = false;
    sessionClose.disabled = true;
    const errorCode = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
    console.error('[CartellinoSmartPro pairing diagnostic]', { stage: diagnosticStage, code: errorCode });
    setStatus(errorCode === 'PERMISSION_DENIED'
      ? `Firebase ha negato l’accesso durante: ${diagnosticStage} (${errorCode}).`
      : `Errore durante: ${diagnosticStage} (${errorCode}). Verifica la connessione Internet e riprova.`, 'error');
  }
}

async function databaseCancelAndRemove(state, ref) {
  await state.database.onDisconnect(ref).cancel().catch(() => {});
  await state.database.remove(ref).catch(() => {});
}

async function renewManualCode() {
  const state = activeSession;
  if (!state || renewingCode) return;
  renewingCode = true;
  manualCodeRenew.disabled = true;
  sessionClose.disabled = true;
  setStatus('Genero un nuovo codice temporaneo…');
  const previous = { code: state.manualCode, ref: state.manualCodeRef, secret: state.manualPairCode, expiresAt: state.manualCodeExpiresAt };
  const nextSecret = randomHex(24);
  pairCodeRenew.disabled = true;
  try {
    const serverNow = await readServerTimestamp(state, true);
    const nextExpiresAt = serverNow + MANUAL_CODE_TTL_MS - SERVER_TIME_MARGIN_MS;
    await state.database.update(state.metaRef, {
      manualPairCode: nextSecret,
      manualCodeExpiresAt: nextExpiresAt
    });
    const next = await createManualCode(state, nextSecret, nextExpiresAt);
    state.manualCode = next.code;
    state.manualCodeRef = next.ref;
    state.manualPairCode = nextSecret;
    state.manualCodeExpiresAt = nextExpiresAt;
    manualCodeLabel.textContent = formatManualCode(next.code);
    updateManualCodeCountdown();
    if (previous.ref) await databaseCancelAndRemove(state, previous.ref);
    setStatus('Nuovo codice manuale attivo per meno di 3 minuti. Il QR ha una scadenza separata.', 'success');
  } catch (_) {
    await state.database.update(state.metaRef, {
      manualPairCode: previous.secret,
      manualCodeExpiresAt: previous.expiresAt
    }).catch(() => {});
    setStatus('Non riesco a rigenerare il codice. La sessione e il QR restano attivi; riprova tra poco.', 'error');
  } finally {
    renewingCode = false;
    manualCodeRenew.disabled = false;
    updatePairCodeCountdown();
    if (activeSession === state) sessionClose.disabled = false;
  }
}

async function renewPairCode() {
  const state = activeSession;
  if (!state || renewingCode) return;
  renewingCode = true;
  pairCodeRenew.disabled = true;
  manualCodeRenew.disabled = true;
  sessionClose.disabled = true;
  setStatus('Genero un nuovo QR temporaneo…');
  const nextSecret = randomHex(24);
  try {
    const serverNow = await readServerTimestamp(state, true);
    const nextExpiresAt = serverNow + PAIR_QR_TTL_MS;
    await state.database.update(state.metaRef, {
      pairCode: nextSecret,
      pairCodeExpiresAt: nextExpiresAt
    });
    state.pairCode = nextSecret;
    state.pairCodeExpiresAt = nextExpiresAt;
    const pairUrl = new URL('./scanner.html', window.location.href);
    pairUrl.searchParams.set('room', state.id);
    pairUrl.searchParams.set('secret', nextSecret);
    inviteQr.innerHTML = invitationSvg(pairUrl.href);
    updatePairCodeCountdown();
    setStatus('Nuovo QR valido per meno di 3 minuti. I telefoni già abbinati restano collegati.', 'success');
  } catch (_) {
    setStatus('Non riesco a rigenerare il QR. I telefoni già abbinati restano collegati; riprova tra poco.', 'error');
  } finally {
    renewingCode = false;
    manualCodeRenew.disabled = false;
    updatePairCodeCountdown();
    if (activeSession === state) sessionClose.disabled = false;
  }
}

async function closeSession() {
  if (!activeSession) return;
  const state = activeSession;
  sessionClose.disabled = true;
  setStatus('Chiusura sessione e cancellazione delle scansioni temporanee…');
  try {
    if (state.manualCodeRef) await databaseCancelAndRemove(state, state.manualCodeRef);
    await state.database.remove(state.rootRef);
    await state.database.onDisconnect(state.rootRef).cancel().catch(() => {});
    if (state.unsubscribeRequests) state.unsubscribeRequests();
    if (state.unsubscribeScans) state.unsubscribeScans();
    activeSession = null;
    invitePanel.hidden = true;
    inviteQr.replaceChildren();
    manualCodeLabel.textContent = '—';
    pairCodeExpiry.textContent = 'QR valido per 3 minuti';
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
manualCodeRenew.addEventListener('click', renewManualCode);
pairCodeRenew.addEventListener('click', renewPairCode);
setInterval(() => { updateManualCodeCountdown(); updatePairCodeCountdown(); }, 1000);
