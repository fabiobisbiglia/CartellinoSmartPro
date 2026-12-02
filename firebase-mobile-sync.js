import { FIREBASE_CONFIG, loadFirebaseModules } from './firebase-config.js';

const APP_NAME = 'CartellinoSmartProProvaBridgeMobile';
const STORAGE_KEY = 'cartellinosmartpro-mobile-pair-v1';
const $ = (id) => document.getElementById(id);
const statusBox = $('sync-status');
const codeInput = $('sync-code');
const connectButton = $('sync-connect');
const retryButton = $('sync-retry');
const disconnectButton = $('sync-disconnect');
const uploadButton = $('sync-upload-pending');
let modulesPromise = null;
let active = null;
let connecting = false;
let resolvingCode = false;
const queued = new Map();

function setStatus(message, kind = '') {
  statusBox.textContent = message;
  if (kind) statusBox.dataset.kind = kind;
  else delete statusBox.dataset.kind;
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
  return { user: userAuth.currentUser, db: database.getDatabase(app), database };
}

function savePair(room, secret) {
  try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ room, secret })); } catch (_) {}
}

function clearPairStorage() {
  try { sessionStorage.removeItem(STORAGE_KEY); } catch (_) {}
}

function cleanInviteFromAddress() {
  const url = new URL(window.location.href);
  url.searchParams.delete('room');
  url.searchParams.delete('secret');
  window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
}

function parseInvite(value) {
  const url = new URL(value, window.location.href);
  if (url.origin !== window.location.origin || url.pathname !== window.location.pathname) {
    throw new Error('Il link deve appartenere alla pagina Scanner di CartellinoSmartPro.');
  }
  const room = url.searchParams.get('room') || '';
  const secret = url.searchParams.get('secret') || '';
  if (!/^[a-f0-9]{32}$/.test(room) || !/^[a-f0-9]{48}$/.test(secret)) {
    throw new Error('Il link non contiene un codice di abbinamento valido. Scansiona di nuovo il QR mostrato sul PC.');
  }
  return { room, secret };
}

function normalizeManualCode(value) {
  const code = String(value || '').replace(/[\s-]/g, '').toUpperCase();
  if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}$/.test(code)) {
    throw new Error('Inserisci il codice di 10 caratteri mostrato sul PC, nel formato AAAAA-AAAAA.');
  }
  return code;
}

async function lookupManualCode(value) {
  const code = normalizeManualCode(value);
  const { db, database } = await firebaseContext();
  const snapshot = await database.get(database.ref(db, `pairingCodes/${code}`));
  const invitation = snapshot.val();
  if (!invitation || !/^[a-f0-9]{32}$/.test(invitation.room || '') || !/^[a-f0-9]{48}$/.test(invitation.secret || '')) {
    throw new Error('Codice non valido o scaduto. Controlla quello mostrato sul PC oppure rigeneralo.');
  }
  if (!Number.isFinite(invitation.expiresAt) || invitation.expiresAt <= Date.now()) {
    throw new Error('Il codice è scaduto. Generane uno nuovo dal PC e riprova.');
  }
  return { room: invitation.room, secret: invitation.secret };
}

function currentScans() {
  return window.CartellinoScanner ? window.CartellinoScanner.list() : [];
}

function isSentToCurrentSession(record) {
  return !!(active && Array.isArray(record.sentSessions) && record.sentSessions.includes(active.room));
}

function refreshActions() {
  const sent = active ? currentScans().filter(isSentToCurrentSession).length : 0;
  const pending = active ? currentScans().length - sent : 0;
  uploadButton.disabled = !active || !active.paired || pending === 0;
  uploadButton.textContent = pending > 0 ? `Invia ${pending} ${pending === 1 ? 'scansione già raccolta' : 'scansioni già raccolte'}` : 'Nessuna scansione in attesa';
  disconnectButton.disabled = !active;
  retryButton.hidden = !active || active.paired;
  connectButton.disabled = connecting || resolvingCode;
}

async function sendOne(record) {
  if (!active || !active.paired || !record || isSentToCurrentSession(record)) return false;
  if (!record.id || typeof record.material !== 'string' || !record.material.trim()) return false;
  queued.set(record.id, record);
  refreshActions();
  try {
    await active.database.set(
      active.database.ref(active.db, `sessions/${active.room}/scans/${record.id}`),
      {
        id: record.id,
        material: record.material,
        job: record.job || '',
        location: record.location || '',
        payload: record.payload || '',
        createdAt: active.database.serverTimestamp(),
        senderUid: active.user.uid
      }
    );
    queued.delete(record.id);
    window.CartellinoScanner.markSent(record.id, active.room);
    setStatus('Collegato al PC. Le scansioni inviate appariranno nell’elenco del PC per essere controllate e modificate prima della stampa.', 'success');
    refreshActions();
    return true;
  } catch (_) {
    setStatus('Invio non riuscito: la scansione resta salvata sul telefono. Riprova quando la connessione è disponibile.', 'error');
    refreshActions();
    return false;
  }
}

async function sendPending() {
  if (!active || !active.paired) return;
  const list = currentScans().filter((record) => !isSentToCurrentSession(record));
  if (!list.length) {
    setStatus('Non ci sono scansioni precedenti da inviare a questa sessione PC.', 'success');
    return;
  }
  uploadButton.disabled = true;
  let sent = 0;
  for (const record of list) {
    if (await sendOne(record)) sent += 1;
  }
  if (sent) setStatus(`Inviate ${sent} ${sent === 1 ? 'scansione' : 'scansioni'} precedenti al PC.`, 'success');
  refreshActions();
}

async function joinSession(room, secret) {
  if (connecting) return;
  connecting = true;
  savePair(room, secret);
  cleanInviteFromAddress();
  setStatus('Autenticazione anonima e richiesta di abbinamento al PC…');
  refreshActions();
  try {
    const { user, db, database } = await firebaseContext();
    if (active && active.unsubscribeMember) active.unsubscribeMember();
    const state = { room, secret, user, db, database, paired: false, unsubscribeMember: null, unsubscribeConnection: null };
    active = state;
    const memberRef = database.ref(db, `sessions/${room}/members/${user.uid}`);
    state.unsubscribeMember = database.onValue(memberRef, (snapshot) => {
      if (snapshot.val() === true) {
        state.paired = true;
        setStatus('Telefono abbinato al PC. Le nuove scansioni vengono inviate automaticamente; quelle precedenti restano locali finché non scegli di inviarle.', 'success');
        if (window.CartellinoScanner) window.CartellinoScanner.render();
        refreshActions();
        queued.forEach((record) => sendOne(record));
      } else if (state.paired) {
        state.paired = false;
        active = null;
        queued.clear();
        clearPairStorage();
        setStatus('La sessione PC è terminata. Le scansioni già trasferite sono state rimosse dal database; quelle locali restano sul telefono.', 'warning');
        if (window.CartellinoScanner) window.CartellinoScanner.render();
        refreshActions();
      }
    }, () => {
      state.paired = false;
      setStatus('Sessione PC non più disponibile. Le nuove scansioni restano salvate sul telefono.', 'warning');
      refreshActions();
    });
    state.unsubscribeConnection = database.onValue(database.ref(db, '.info/connected'), (snapshot) => {
      if (snapshot.val() === true && active === state && state.paired) {
        queued.forEach((record) => sendOne(record));
      }
    });

    const memberSnapshot = await database.get(memberRef);
    if (memberSnapshot.val() !== true) {
      const requestRef = database.ref(db, `sessions/${room}/requests/${user.uid}`);
      try {
        await database.set(requestRef, { pairCode: secret, createdAt: database.serverTimestamp() });
        setStatus('Richiesta inviata. Attendi che il PC confermi l’abbinamento…');
      } catch (_) {
        setStatus('Richiesta inviata oppure sessione non valida/scaduta. Se il PC non conferma, riapri il QR della sessione attiva.', 'warning');
      }
    }
    if (state.paired) setStatus('Telefono abbinato al PC. Le nuove scansioni vengono inviate automaticamente.', 'success');
  } catch (_) {
    setStatus('Connessione non riuscita. Verifica Internet, autenticazione anonima Firebase e validità del QR di abbinamento.', 'error');
  } finally {
    connecting = false;
    refreshActions();
  }
}

async function unpair() {
  const state = active;
  if (!state) return;
  active = null;
  clearPairStorage();
  if (state.unsubscribeMember) state.unsubscribeMember();
  if (state.unsubscribeConnection) state.unsubscribeConnection();
  try {
    const memberRef = state.database.ref(state.db, `sessions/${state.room}/members/${state.user.uid}`);
    const requestRef = state.database.ref(state.db, `sessions/${state.room}/requests/${state.user.uid}`);
    await Promise.all([state.database.remove(memberRef), state.database.remove(requestRef)]);
    setStatus('Telefono scollegato. La sessione PC rimane attiva; le scansioni già importate restano nelle righe del PC.', 'success');
  } catch (_) {
    setStatus('Telefono scollegato da questa pagina. Se non era online, il PC terminerà comunque la sessione alla sua chiusura.', 'warning');
  }
  refreshActions();
}

window.CartellinoMobileSync = {
  isPaired: () => !!(active && active.paired),
  currentSessionId: () => active && active.paired ? active.room : null
};

connectButton.addEventListener('click', async () => {
  if (connecting || resolvingCode) return;
  let code;
  try {
    code = normalizeManualCode(codeInput.value);
  } catch (error) {
    setStatus(error.message, 'error');
    return;
  }
  resolvingCode = true;
  setStatus('Verifico il codice temporaneo…');
  refreshActions();
  try {
    const invitation = await lookupManualCode(code);
    codeInput.value = '';
    await joinSession(invitation.room, invitation.secret);
  } catch (error) {
    setStatus(error && error.message ? error.message : 'Codice non valido o scaduto. Controlla quello mostrato sul PC.', 'error');
  } finally {
    resolvingCode = false;
    refreshActions();
  }
});
retryButton.addEventListener('click', () => {
  if (active) joinSession(active.room, active.secret);
});
disconnectButton.addEventListener('click', unpair);
uploadButton.addEventListener('click', sendPending);
window.addEventListener('cartellinosmart:scan-added', (event) => {
  if (active && active.paired && event.detail) sendOne(event.detail);
});

(async function restorePairing() {
  let invite = null;
  const params = new URLSearchParams(window.location.search);
  const room = params.get('room');
  const secret = params.get('secret');
  if (room || secret) {
    try { invite = parseInvite(window.location.href); }
    catch (error) { setStatus(error.message, 'error'); }
  }
  if (!invite) {
    try { invite = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null'); } catch (_) {}
  }
  if (invite && /^[a-f0-9]{32}$/.test(invite.room || '') && /^[a-f0-9]{48}$/.test(invite.secret || '')) {
    await joinSession(invite.room, invite.secret);
  }
  refreshActions();
})();
