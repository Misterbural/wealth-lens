// Calcul du Monte-Carlo hors de la page (Web Worker) : 10 000 trajectoires prennent
// environ une seconde, la page reste fluide pendant ce temps.
import { monteCarlo } from '/patrimoine-model.js';

self.onmessage = (event) => {
  const { id, args } = event.data;
  try {
    self.postMessage({ id, result: monteCarlo(args) });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
