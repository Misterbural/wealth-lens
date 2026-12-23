// Copie du patrimoine gardée sur l'appareil par l'appli mobile (/app) pour s'ouvrir hors ligne :
// données dans localStorage, dernières réponses de l'API dans le cache du service worker.
// Elle ne doit pas survivre à la session : effacée à la déconnexion, et dès que le serveur
// refuse la session (téléphone perdu, mot de passe changé, appareil déconnecté à distance).

const API_CACHE = 'wealth-lens-app-api-v1'; // le même nom que dans sw.js
let forgotten = false;

/** Vrai une fois la copie effacée : la page qui se ferme ne doit pas la réécrire. */
export const copyForgotten = () => forgotten;

export function forgetLocalCopy() {
  forgotten = true;
  try {
    for (const k of Object.keys(localStorage)) {
      if (k === 'patrimoine-app-people' || k.startsWith('patrimoine-app-data-')) localStorage.removeItem(k);
    }
    sessionStorage.removeItem('patrimoine-app-person');
  } catch {}
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: 'logout' });
  } catch {}
  try {
    caches.delete(API_CACHE).catch(() => {});
  } catch {}
}
