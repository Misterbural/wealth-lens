// Composition des fonds (Allocation › Composition de l'appli) calculée d'avance par le serveur.
//
// La composition ne dépend que des indices détenus (et de ceux de la cible) : les montants
// sont appliqués ensuite par l'appli (src/target.js, exposure). Le serveur garde donc, pour
// chaque patrimoine, le résultat du calcul pour son jeu d'indices :
// - recalculé après le téléchargement quotidien des indices (indices-data.js, refreshAll),
//   au démarrage du service, et en arrière-plan après chaque enregistrement des lignes, des
//   mouvements ou de la cible. Le calcul lit les positions des indices enregistrées en base
//   (table index_holdings) : il ne retélécharge rien ;
// - gardé sur disque à côté de la base : un redémarrage ne fait pas réattendre l'appli.
// L'appli reçoit le dernier résultat connu tout de suite ; si son jeu d'indices diffère (ligne
// ajoutée à l'instant), elle repasse par /api/compute, rapide car les compositions sont en cache.

import fs from 'node:fs';
import path from 'node:path';

import { equityLines, targetEquityLines } from './patrimoine-model.js';

/** Indices détenus et indices de la cible non détenus : ce dont dépend la composition. */
export function lensKeys(positions, targets) {
  const { lines } = equityLines(positions || []);
  const held = lines.map((l) => l.key).sort();
  const target = targetEquityLines(positions || [], targets || []);
  const candidates = target.lines.map((l) => l.key).filter((k) => !held.includes(k)).sort();
  return { held, candidates, lines };
}
export const lensSignature = ({ held, candidates }) => JSON.stringify([held, candidates]);

// Ancien recalcul programmé (heure de Paris), gardé pour dueLensSlot : le serveur recalcule
// désormais après le téléchargement quotidien des indices.
export const LENS_HOURS = [7, 19];

/**
 * store   : base du patrimoine (read, people)
 * compute : ({ positions, candidates }) => résultat de /api/compute (mêmes champs)
 * file    : fichier JSON où garder les résultats (null : en mémoire seulement)
 */
export function openLens(store, { compute, file = null, log = console.log, delay = 3_000 } = {}) {
  const entries = new Map(); // id → { sig, computedAt, result, error }
  const running = new Map(); // id → promesse du calcul en cours
  const timers = new Map();
  const again = new Set(); // ids à recalculer de nouveau à la fin du calcul en cours

  if (file) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [id, e] of Object.entries(saved || {})) if (e?.sig && e.result) entries.set(id, e);
    } catch {
      // Pas encore de fichier, ou fichier illisible : recalculé.
    }
  }
  const persist = () => {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries([...entries].filter(([, e]) => e.result))), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (e) {
      log(`composition : cache non enregistré (${e.message})`);
    }
  };

  /** Recalcule la composition d'un patrimoine (un seul calcul à la fois par patrimoine). */
  function refresh(id) {
    if (running.has(id)) {
      // Calcul déjà lancé sur des données peut-être anciennes : un autre suivra, une seule fois.
      again.add(id);
      return running.get(id);
    }
    const job = (async () => {
      const data = store.read(id);
      const keys = lensKeys(data.positions, data.targets);
      const sig = lensSignature(keys);
      if (!keys.held.length) {
        entries.set(id, { sig, computedAt: new Date().toISOString(), result: null, error: null });
        return entries.get(id);
      }
      try {
        const result = await compute({
          positions: keys.lines.map((l) => ({ kind: 'catalog', key: l.key, value: l.value })),
          candidates: keys.candidates.map((key) => ({ kind: 'catalog', key })),
        });
        entries.set(id, { sig, computedAt: new Date().toISOString(), result: slim(result), error: null });
        persist();
      } catch (e) {
        // Échec (source injoignable) : l'ancien résultat reste servi.
        const old = entries.get(id);
        entries.set(id, { ...(old || { sig: null, result: null }), error: e.message, failedAt: new Date().toISOString() });
        log(`composition ${id} : calcul en échec (${e.message})`);
      }
      return entries.get(id);
    })().finally(() => {
      running.delete(id);
      if (again.delete(id)) refresh(id).catch(() => {});
    });
    running.set(id, job);
    return job;
  }

  return {
    /** Dernier résultat connu, sa signature, s'il correspond aux indices actuels, état du recalcul. */
    get(id) {
      const data = store.read(id);
      const sig = lensSignature(lensKeys(data.positions, data.targets));
      const e = entries.get(id);
      // Rien en cache, ou indices changés sans recalcul lancé (base modifiée hors de l'appli).
      if ((!e || e.sig !== sig) && !running.has(id)) refresh(id).catch(() => {});
      return {
        // Signature des indices du résultat (l'appli le prend s'il correspond à ses lignes).
        sig: e?.result ? e.sig : null,
        fresh: e?.sig === sig,
        pending: running.has(id),
        computedAt: e?.computedAt || null,
        error: e?.error || null,
        result: e?.result || null,
      };
    },
    refresh,
    /** Lignes, mouvements ou cible enregistrés : recalcul en arrière-plan (regroupé sur quelques secondes). */
    invalidate(id) {
      clearTimeout(timers.get(id));
      const t = setTimeout(() => {
        timers.delete(id);
        try {
          const data = store.read(id);
          // Montants seuls changés (mouvement sur une ligne existante) : rien à recalculer,
          // l'appli applique les montants du jour.
          if (entries.get(id)?.sig === lensSignature(lensKeys(data.positions, data.targets)) && !entries.get(id)?.error) return;
        } catch {
          return;
        }
        refresh(id).catch(() => {});
      }, delay);
      t.unref?.();
      timers.set(id, t);
    },
    /** Recalcul de tous les patrimoines (démarrage, horaires programmés). */
    async refreshAll() {
      const done = [];
      for (const p of store.people()) {
        const e = await refresh(p.id).catch(() => null);
        if (e && !e.error) done.push(p.id);
      }
      return done;
    },
    close() {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    },
  };
}

/**
 * Créneau de recalcul programmé dû (« AAAA-MM-JJ HH ») ou null : le dernier créneau passé
 * de la journée (heure de Paris), s'il n'a pas déjà été fait.
 */
export function dueLensSlot(paris, last, hours = LENS_HOURS) {
  const hour = Number(paris.time.slice(0, 2));
  const h = [...hours].sort((a, b) => a - b).filter((x) => x <= hour).at(-1);
  if (h === undefined) return null;
  const slot = `${paris.date} ${String(h).padStart(2, '0')}`;
  return slot === last ? null : slot;
}

/** Seuls les champs lus par l'appli : le détail des compositions et des sources reste à /api/compute. */
function slim(r) {
  return {
    positions: r.positions,
    candidates: r.candidates || [],
    rows: r.rows.map(slimRow),
    candidateRows: (r.candidateRows || []).map(slimRow),
    total: r.total,
    warning: r.warning || null,
    sources: (r.sources || []).map((s) => ({ label: s.label, sourceLabel: s.sourceLabel, estimated: s.estimated, fetchedAt: s.fetchedAt })),
  };
}

/** Société : ce que lit buildModel (src/target.js), poids non nuls par ligne. */
function slimRow(r) {
  const weights = {};
  for (const [label, w] of Object.entries(r.weights || {})) if (w > 0) weights[label] = Number(w.toPrecision(8));
  return { company: r.company, tickers: r.tickers, market: r.market || null, region: r.region || null, country: r.country || null, sector: r.sector || null, currency: r.currency || null, weights };
}
