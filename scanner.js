'use strict';

(function () {
  const STORAGE_KEY = 'cartellinosmartpro-qr-mobile-scans-v1';
  const $ = (id) => document.getElementById(id);
  const video = $('camera-video');
  const videoFrame = $('video-frame');
  const canvas = $('scan-canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const statusBox = $('camera-status');
  let cameraStream = null;
  let scanTimer = null;
  let scanning = false;
  let scans = loadScans();
  let lastRejectedText = '';

  function decodeField(value) {
    try { return decodeURIComponent(value); }
    catch (_) { throw new Error('Il QR contiene un valore con codifica non valida.'); }
  }

  function parsePayload(raw) {
    if (typeof raw !== 'string' || !raw.startsWith('CS1|')) {
      throw new Error('Questo QR non è un cartellino CartellinoSmart (formato CS1).');
    }
    const fields = Object.create(null);
    for (const part of raw.split('|').slice(1)) {
      const equalAt = part.indexOf('=');
      if (equalAt < 1) throw new Error('Il contenuto del QR non rispetta il formato atteso.');
      const key = part.slice(0, equalAt);
      if (!['M', 'C', 'U'].includes(key) || Object.prototype.hasOwnProperty.call(fields, key)) {
        throw new Error('Il contenuto del QR contiene un campo inatteso o ripetuto.');
      }
      fields[key] = decodeField(part.slice(equalAt + 1));
    }
    if (!Object.prototype.hasOwnProperty.call(fields, 'M') || !fields.M.trim()) {
      throw new Error('Nel QR manca il codice materiale.');
    }
    if (!Object.prototype.hasOwnProperty.call(fields, 'C') || !Object.prototype.hasOwnProperty.call(fields, 'U')) {
      throw new Error('Nel QR devono essere presenti codice materiale, commessa e ubicazione.');
    }
    return { material: fields.M, job: fields.C, location: fields.U, payload: raw };
  }

  function loadScans() {
    try {
      const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      if (!Array.isArray(value)) return [];
      return value.filter((item) => item && typeof item.id === 'string' && typeof item.material === 'string' && typeof item.job === 'string' && typeof item.location === 'string');
    } catch (_) {
      return [];
    }
  }

  function persistScans() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(scans));
      return true;
    } catch (_) {
      setStatus('La memoria locale del browser non è disponibile o è piena. Esporta la raccolta per conservarla.', 'error');
      return false;
    }
  }

  function newId() {
    return (window.crypto && typeof window.crypto.randomUUID === 'function')
      ? window.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function setStatus(message, kind) {
    statusBox.textContent = message;
    if (kind) statusBox.dataset.kind = kind;
    else delete statusBox.dataset.kind;
  }

  function exportObject() {
    return {
      format: 'CartellinoSmartPro-QR-MOBILE-v1',
      scans: scans.map(({ material, job, location, payload }) => ({ material, job, location, payload }))
    };
  }

  function addScan(data, source) {
    const record = { id: newId(), material: data.material, job: data.job, location: data.location, payload: data.payload, sentSessions: [] };
    scans.unshift(record);
    const saved = persistScans();
    renderCollection();
    renderLastScan(record);
    window.dispatchEvent(new CustomEvent('cartellinosmart:scan-added', { detail: record }));
    setStatus(saved
      ? (source === 'camera' ? 'QR acquisito e salvato su questo dispositivo. La fotocamera è stata fermata.' : 'Cartellino aggiunto alla raccolta locale.')
      : 'Cartellino acquisito, ma la memoria locale non è riuscita a salvarlo. Esporta i dati prima di chiudere la pagina.', 'warning');
  }

  function makeDataLine(label, value) {
    const row = document.createElement('div');
    row.className = 'data-line';
    const name = document.createElement('span');
    const content = document.createElement('span');
    name.textContent = label;
    content.textContent = value || '—';
    row.append(name, content);
    return row;
  }

  function renderLastScan(record) {
    const container = $('last-scan-data');
    container.replaceChildren(
      makeDataLine('Codice', record.material),
      makeDataLine('Commessa', record.job),
      makeDataLine('Ubicazione', record.location)
    );
    $('last-scan').hidden = false;
    $('scan-next').focus({ preventScroll: true });
  }

  function renderCollection() {
    const list = $('collection-list');
    list.replaceChildren();
    scans.forEach((record, index) => {
      const card = document.createElement('article');
      card.className = 'scan-item';
      const main = document.createElement('div');
      main.className = 'scan-item-main';
      const code = document.createElement('h3');
      code.className = 'scan-code';
      code.textContent = record.material;
      const meta = document.createElement('div');
      meta.className = 'scan-meta';
      const job = document.createElement('div');
      const jobLabel = document.createElement('strong');
      jobLabel.textContent = 'Commessa: ';
      job.append(jobLabel, document.createTextNode(record.job || '—'));
      const location = document.createElement('div');
      const locationLabel = document.createElement('strong');
      locationLabel.textContent = 'Ubicazione: ';
      location.append(locationLabel, document.createTextNode(record.location || '—'));
      const transfer = document.createElement('div');
      const sync = window.CartellinoMobileSync;
      const sessionId = sync && sync.currentSessionId ? sync.currentSessionId() : null;
      const sentSessions = Array.isArray(record.sentSessions) ? record.sentSessions : [];
      transfer.textContent = sessionId && sentSessions.includes(sessionId)
        ? 'Trasferito alla sessione PC attiva'
        : (sentSessions.length ? 'Trasferito in una sessione precedente' : 'Salvato solo sul telefono');
      meta.append(job, location, transfer);
      main.append(code, meta);

      const remove = document.createElement('button');
      remove.className = 'delete-scan';
      remove.type = 'button';
      remove.setAttribute('aria-label', `Rimuovi cartellino ${record.material}`);
      remove.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 14h10l1-14M9 7V4h6v3"/></svg>';
      remove.addEventListener('click', () => {
        scans = scans.filter((item) => item.id !== record.id);
        persistScans();
        renderCollection();
      });
      card.append(main, remove);
      card.setAttribute('aria-posinset', String(index + 1));
      list.append(card);
    });

    const count = scans.length;
    $('collection-count').textContent = `${count} ${count === 1 ? 'cartellino' : 'cartellini'}`;
    $('empty-state').hidden = count > 0;
    $('copy-export').disabled = count === 0;
    $('download-export').disabled = count === 0;
    $('clear-collection').disabled = count === 0;
  }

  function stopCamera(updateStatus) {
    scanning = false;
    if (scanTimer !== null) {
      window.clearTimeout(scanTimer);
      scanTimer = null;
    }
    if (cameraStream) {
      cameraStream.getTracks().forEach((track) => track.stop());
      cameraStream = null;
    }
    video.pause();
    video.srcObject = null;
    videoFrame.hidden = true;
    $('camera-start').disabled = false;
    $('camera-stop').disabled = true;
    if (updateStatus) setStatus('Fotocamera spenta. Premi “Attiva fotocamera” per continuare.', '');
  }

  async function startCamera() {
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setStatus('Il browser non consente la fotocamera da questo indirizzo. Apri la pagina tramite HTTPS o da un’origine locale sicura.', 'error');
      return;
    }
    lastRejectedText = '';
    $('camera-start').disabled = true;
    setStatus('Richiesta accesso alla fotocamera…', '');
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }
      });
      video.srcObject = cameraStream;
      videoFrame.hidden = false;
      await video.play();
      scanning = true;
      $('camera-stop').disabled = false;
      setStatus('Inquadra il QR nel riquadro. Dopo ogni lettura la fotocamera si ferma.', '');
      scanFrame();
    } catch (error) {
      stopCamera(false);
      const messages = {
        NotAllowedError: 'Accesso alla fotocamera negato. Consenti la fotocamera nelle impostazioni del browser e riprova.',
        NotFoundError: 'Non è stata trovata una fotocamera utilizzabile su questo dispositivo.',
        NotReadableError: 'La fotocamera è occupata o non è disponibile. Chiudi le altre app che la stanno usando e riprova.'
      };
      setStatus(messages[error && error.name] || 'Impossibile avviare la fotocamera. Riprova o inserisci il contenuto del QR manualmente.', 'error');
    }
  }

  function scanFrame() {
    if (!scanning || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      if (scanning) scanTimer = window.setTimeout(scanFrame, 180);
      return;
    }
    const sourceWidth = video.videoWidth;
    const sourceHeight = video.videoHeight;
    if (!sourceWidth || !sourceHeight) {
      scanTimer = window.setTimeout(scanFrame, 180);
      return;
    }
    const scale = Math.min(1, 960 / sourceWidth);
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    canvas.width = width;
    canvas.height = height;
    context.drawImage(video, 0, 0, width, height);
    try {
      const frame = context.getImageData(0, 0, width, height);
      const found = window.jsQR(frame.data, frame.width, frame.height, { inversionAttempts: 'dontInvert' });
      if (found && found.data) {
        try {
          const data = parsePayload(found.data);
          stopCamera(false);
          addScan(data, 'camera');
          return;
        } catch (error) {
          if (lastRejectedText !== found.data) {
            lastRejectedText = found.data;
            setStatus(error.message, 'warning');
          }
        }
      }
    } catch (_) {
      stopCamera(false);
      setStatus('Non è stato possibile leggere il fotogramma. Riprova con una migliore illuminazione.', 'error');
      return;
    }
    if (scanning) scanTimer = window.setTimeout(scanFrame, 160);
  }

  $('camera-start').addEventListener('click', startCamera);
  $('camera-stop').addEventListener('click', () => stopCamera(true));
  $('scan-next').addEventListener('click', () => {
    $('last-scan').hidden = true;
    startCamera();
  });
  $('manual-add').addEventListener('click', () => {
    try {
      const data = parsePayload($('manual-payload').value.trim());
      $('manual-payload').value = '';
      addScan(data, 'manual');
    } catch (error) {
      setStatus(error.message, 'error');
    }
  });
  $('copy-export').addEventListener('click', async () => {
    const text = JSON.stringify(exportObject(), null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setStatus('Raccolta JSON copiata negli appunti.', 'success');
    } catch (_) {
      setStatus('Il browser non ha consentito la copia. Usa “Esporta” per scaricare il file JSON.', 'error');
    }
  });
  $('download-export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(exportObject(), null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `cartellinosmart-qr-mobile-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  $('clear-collection').addEventListener('click', () => {
    if (!window.confirm(`Vuoi eliminare tutti i ${scans.length} cartellini salvati su questo dispositivo?`)) return;
    scans = [];
    const saved = persistScans();
    $('last-scan').hidden = true;
    renderCollection();
    setStatus(saved ? 'Raccolta svuotata.' : 'Raccolta rimossa dalla sessione, ma non è stato possibile aggiornare la memoria locale.', saved ? 'success' : 'warning');
  });

  $('theme-toggle').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('cartellinosmartpro-theme', next); } catch (_) {}
    $('theme-toggle').setAttribute('aria-label', next === 'dark' ? 'Attiva tema chiaro' : 'Attiva tema scuro');
  });

  renderCollection();
  $('theme-toggle').setAttribute('aria-label', document.documentElement.dataset.theme === 'dark' ? 'Attiva tema chiaro' : 'Attiva tema scuro');
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('./service-worker.js').catch(() => {});
  }
  window.addEventListener('pagehide', () => stopCamera(false));
  window.CartellinoScanner = {
    list: () => scans.slice(),
    markSent: (id, sessionId) => {
      const record = scans.find((item) => item.id === id);
      if (!record) return;
      if (!Array.isArray(record.sentSessions)) record.sentSessions = [];
      if (!record.sentSessions.includes(sessionId)) record.sentSessions.push(sessionId);
      persistScans();
      renderCollection();
    },
    render: renderCollection
  };
})();
