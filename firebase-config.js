// Configurazione client pubblica dell'app Firebase CartellinoSmartPro-Prova.
// Non contiene credenziali amministrative; le autorizzazioni sono imposte dalle RTDB Rules.
export const FIREBASE_SDK_VERSION = '13.4.0';
export const FIREBASE_CONFIG = Object.freeze({
  apiKey: 'AIzaSyCYFemHmqDkzUJ78oDJ3XqdeKSNXqtF6I4',
  authDomain: 'cartellinosmartpro-prova.firebaseapp.com',
  databaseURL: 'https://cartellinosmartpro-prova-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'cartellinosmartpro-prova',
  storageBucket: 'cartellinosmartpro-prova.firebasestorage.app',
  messagingSenderId: '588552054621',
  appId: '1:588552054621:web:de0a2d60faecee6003aab4'
});

export async function loadFirebaseModules() {
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;
  const [app, auth, database] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-auth.js`),
    import(`${base}/firebase-database.js`)
  ]);
  return { app, auth, database };
}
