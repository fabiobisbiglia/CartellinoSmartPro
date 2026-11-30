import { ADMIN_EMAIL, observeAdmin, registerAdmin, sendAdminPasswordReset, signInAdmin, signOutAdmin } from './firebase-catalog-admin.js';

const $ = (id) => document.getElementById(id);

export async function initCatalogAdminUi(onUserChanged = () => {}) {
  const email = $('admin-email');
  const password = $('admin-password');
  const status = $('admin-auth-status');
  const loginForm = $('admin-login-form');
  const signedInPanel = $('admin-signed-in');
  const signInButton = $('admin-sign-in');
  const registerButton = $('admin-register');
  const resetButton = $('admin-reset');
  const signOutButton = $('admin-sign-out');

  function showMessage(message, kind = '') {
    status.textContent = message;
    status.dataset.kind = kind;
  }
  function currentEmail() { return String(email.value || '').trim().toLowerCase(); }
  function currentPassword() { return password.value || ''; }
  function setBusy(busy) {
    [signInButton, registerButton, resetButton, signOutButton].forEach((button) => { button.disabled = busy; });
  }
  function explainError(error) {
    const code = error && error.code;
    if (code === 'auth/operation-not-allowed') return 'Accesso email/password non ancora abilitato nel progetto Firebase.';
    if (code === 'auth/email-already-in-use') return 'Questo account esiste già: usa Accedi.';
    if (code === 'auth/weak-password') return 'Scegli una password più lunga (almeno 8 caratteri).';
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') return 'Email o password non corretti.';
    if (code === 'auth/too-many-requests') return 'Troppi tentativi. Attendi qualche minuto e riprova.';
    if (code === 'auth/network-request-failed') return 'Connessione non disponibile. Controlla Internet e riprova.';
    if (code === 'auth/invalid-email') return 'L’indirizzo email non è valido.';
    return error && error.message ? error.message : 'Operazione non riuscita. Riprova.';
  }

  signInButton.addEventListener('click', async () => {
    setBusy(true);
    try {
      await signInAdmin(currentEmail(), currentPassword());
      password.value = '';
      showMessage('Accesso amministratore verificato.', 'success');
    } catch (error) { showMessage(explainError(error), 'error'); }
    finally { setBusy(false); }
  });

  registerButton.addEventListener('click', async () => {
    if (currentPassword().length < 8) { showMessage('Scegli una password di almeno 8 caratteri.', 'error'); return; }
    setBusy(true);
    try {
      const address = await registerAdmin(currentEmail(), currentPassword());
      password.value = '';
      showMessage(`Account creato per ${address}. Apri l’email di verifica inviata da Firebase; poi torna qui e accedi.`, 'success');
    } catch (error) { showMessage(explainError(error), 'error'); }
    finally { setBusy(false); }
  });

  resetButton.addEventListener('click', async () => {
    setBusy(true);
    try {
      await sendAdminPasswordReset(currentEmail());
      showMessage('Se l’account esiste, Firebase ha inviato un link per reimpostare la password.', 'success');
    } catch (error) { showMessage(explainError(error), 'error'); }
    finally { setBusy(false); }
  });

  signOutButton.addEventListener('click', async () => {
    setBusy(true);
    try { await signOutAdmin(); showMessage('Disconnessione completata.'); }
    catch (error) { showMessage(explainError(error), 'error'); }
    finally { setBusy(false); }
  });

  email.addEventListener('keydown', (event) => { if (event.key === 'Enter') signInButton.click(); });
  password.addEventListener('keydown', (event) => { if (event.key === 'Enter') signInButton.click(); });

  return observeAdmin((user) => {
    loginForm.hidden = !!user;
    signedInPanel.hidden = !user;
    if (user) {
      $('admin-user-email').textContent = user.email || ADMIN_EMAIL;
      showMessage('Account amministratore attivo e verificato.', 'success');
    }
    onUserChanged(user);
  });
}
