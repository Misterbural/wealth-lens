// Lance monteCarlo() dans un Web Worker (public/mc-worker.js), pour la page /patrimoine
// et l'appli mobile. Une nouvelle demande arrête le calcul en cours (paramètre modifié
// entre-temps) : la demande abandonnée se résout à null. Sans Worker, calcul sur place.
import { monteCarlo } from '/patrimoine-model.js';

let worker = null;
let broken = typeof Worker === 'undefined';
let current = null; // { id, args, resolve, reject }
let seq = 0;
let last = null; // { key, result } : dernier résultat, réutilisé tel quel (changement d'unité, nouvel affichage)

function stop() {
  worker?.terminate();
  worker = null;
}

function start() {
  if (worker || broken) return worker;
  try {
    worker = new Worker('/mc-worker.js', { type: 'module' });
  } catch {
    broken = true;
    return null;
  }
  worker.onmessage = (event) => {
    const job = current;
    if (!job || event.data.id !== job.id) return;
    current = null;
    if (event.data.error) job.reject(new Error(event.data.error));
    else job.resolve(event.data.result);
  };
  // Worker impossible à charger (module refusé…) : calcul sur place, une fois pour toutes.
  worker.onerror = (event) => {
    event.preventDefault?.();
    broken = true;
    stop();
    const job = current;
    current = null;
    if (job) {
      try {
        job.resolve(monteCarlo(job.args));
      } catch (err) {
        job.reject(err);
      }
    }
  };
  return worker;
}

/** monteCarlo(args) sans figer la page. Promesse du résultat, ou de null si une demande plus récente l'a remplacée. */
export function runMonteCarlo(args) {
  const key = JSON.stringify(args);
  if (current) {
    // Calcul périmé : on l'arrête plutôt que d'attendre sa fin.
    current.resolve(null);
    current = null;
    stop();
  }
  if (last && last.key === key) return Promise.resolve(last.result);
  const keep = (result) => {
    if (result) last = { key, result };
    return result;
  };
  const w = start();
  if (!w) return Promise.resolve().then(() => keep(monteCarlo(args)));
  return new Promise((resolve, reject) => {
    current = { id: ++seq, args, resolve, reject };
    w.postMessage({ id: current.id, args });
  }).then(keep);
}
