// Suivi des rebalancements des indices MSCI (World Momentum, USA Quality…).
//
//   node src/cli.js rebalances            # relève les compositions et enregistre les changements
//   node src/cli.js rebalances --dry-run  # relève et compare, sans rien écrire
//
// Lancé chaque jour par GitHub Actions (.github/workflows/index-rebalances.yml)
// pour les indices marqués `watch_rebalances: true` dans catalog.yaml.
//
// MSCI ne publie gratuitement que la composition du jour (outil « index
// constituents », sans date ni historique) : pour voir un avant / après, il faut
// relever la composition soi-même et garder la veille du changement.
//
// Ce qui est enregistré dans data/index-history/<indice>/<date>.json :
//   - « baseline » : premier relevé, point de départ du suivi ;
//   - « before »   : dernière composition avant un changement (la veille) ;
//   - « after »    : première composition après le changement.
// Le relevé de chaque jour sans changement n'est pas versionné (il ferait un
// commit par jour) : il est gardé dans un dossier de travail (`--cache`, mis en
// cache par GitHub Actions) pour servir de « before » le jour où l'indice change.
// Sans ce relevé, l'avant est le dernier fichier enregistré (poids plus anciens).
//
// Les deux relevés sont comparés société par société, avec le même regroupement
// que la page de détail (classes d'actions, alias, noms abrégés différemment :
// voir companyDiff) : une même société sous un autre libellé n'est ni une entrée
// ni une sortie. Les lignes à poids quasi nul (reliquat d'une radiation, droits…)
// sont ignorées, et une sortie suivie d'une entrée au même poids, hors revue
// d'indice, est un changement de nom ou d'identifiant (pas un mouvement). Une ligne
// dont l'ISIN figurait la veille sous un autre libellé reprend ce libellé
// (alignNamesByIsin). Hors revue, dans un fichier d'ETF physique, les entrées et
// sorties minuscules (< ETF_MIN_MOVE_PCT) sont l'échantillonnage du fonds.
//
// Un changement = au moins une société entrée ou sortie, ou des poids qui
// bougent nettement d'un jour à l'autre (rotation ≥ 5 %, alors que la simple
// évolution des cours fait moins de 1 % par jour). Il n'est qualifié de
// « rebalancement » que si une revue de l'indice a pris effet entre les deux
// relevés (calendrier MSCI ou troisième vendredi trimestriel, voir
// reviewBetween), ou si les poids ont été revus en profondeur (rotation ≥ 5 %
// d'un relevé au suivant). Sinon, c'est un « changement de composition » :
// opération sur titre (fusion, rachat, scission, radiation…).

import fs from 'node:fs';
import path from 'node:path';

import { compareIndices } from './analyze.js';
import { companyName } from './company-name.js';
import { loadCatalog } from './catalog.js';
import { buildReference, computeBreakdown } from './portfolio.js';
import { loadSnapshot } from './reference.js';
import { isPrivateHost } from './net-guard.js';
import { cleanHoldings, companyKey, looseTokensMatch, nameTokens } from './normalize.js';
import { describeSource, fetchRaw, PROJECT_ROOT } from './sources.js';
import { recordSourceStatus } from './index-source-status.js';

export const HISTORY_DIR = process.env.PORTFOLIO_INDEX_HISTORY || path.join(PROJECT_ROOT, 'data', 'index-history');

const DAILY_TURNOVER_THRESHOLD = 5; // % : au-delà, les poids ont été revus (pas seulement les cours)
const NEGLIGIBLE_PCT = 0.001; // % : ligne ignorée en dessous (reliquat d'une radiation, droits, arrondis)
const RESIDUE_FROM_PCT = 0.01; // % : poids à partir duquel une ligne peut laisser un reliquat (voir clearResidues)
const RESIDUE_RATIO = 0.05; // part du poids d'origine au plus : un cours ne perd pas 95 % d'un relevé à l'autre
const RENAME_TOLERANCE = 0.05; // écart relatif de poids d'une sortie et d'une entrée appariées (changement de nom ; le cours bouge d'un jour à l'autre)
const RENAME_NAME_MAX_RATIO = 1.5; // poids d'une sortie et d'une entrée de noms voisins (« Shopify Subordinate Voting » / « Shopify ») : au plus ×1,5
const MAX_OFF_REVIEW_MOVES = 8; // hors revue, au-delà : fichier source incomplet ou reformaté, pas un mouvement de l'indice
const SUSPECT_REBASELINE_DAYS = 3; // téléchargements suspects de suite avant d'accepter la nouvelle composition
const SIGNIFICANT_ENTRY_PCT = 0.25; // % : entrée d'une société signalée (indices larges : seul mouvement signalé)
const SIGNIFICANT_TURNOVER_PCT = 5; // % : rotation d'un changement signalé (smart beta)
const ETF_MIN_MOVE_PCT = 0.005; // % : hors revue, une entrée / sortie plus petite dans un ETF physique est un achat / une vente de l'échantillon, pas un mouvement de l'indice
const REVIEW_LAG_DAYS = 2; // jours de décalage possibles entre la clôture d'une revue et le fichier de l'ETF
const RECENT_DAYS = 18; // âge maximal pour considérer deux relevés consécutifs (quotidien ou bimensuel 1er/15)
const CACHE_MAX_DAYS = 35; // fenêtre maximale pour promouvoir le relevé précédent en « before »
const ETF_DUST_MAX_MOVES = 2; // micro-bruit d'échantillonnage ETF physique ignoré (≤ 2 lignes)
const ETF_DUST_MAX_PCT = 0.08; // % cumulé maximal considéré comme bruit d'échantillonnage ETF

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const round = (v) => Math.round(v * 1e6) / 1e6;
const day = (d) => d.toISOString().slice(0, 10);
const daysBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

/**
 * Cadence automatique des relevés : daily (défaut : le serveur télécharge les indices chaque
 * jour, voir indices-data.js refreshAll), bimonthly (1er & 15) ou monthly (1er) pour le
 * planificateur autonome sans base d'indices.
 */
export function resolveRebalanceCadence(env = process.env) {
  const raw = String(env?.WEALTH_LENS_REBALANCE_CADENCE || 'daily').trim().toLowerCase();
  if (raw === 'daily' || raw === 'monthly' || raw === 'bimonthly') return raw;
  return 'daily';
}

/** Identifiant idempotent du créneau planifié pour une date ISO (YYYY-MM-DD). */
export function rebalanceSlotKey(dateIso, cadence = 'bimonthly') {
  const iso = String(dateIso || '').slice(0, 10);
  if (cadence === 'daily') return iso;
  if (cadence === 'monthly') return iso.slice(0, 7);
  const d = Number(iso.slice(8, 10)) || 1;
  return `${iso.slice(0, 7)}-${d < 15 ? 'H1' : 'H2'}`;
}

/**
 * Valide et normalise une URL d'ETF physique (CSV / XLSX / JSON / PDF ou page produit iShares).
 * Bloque les schémas non HTTPS et les hôtes privés/loopback (anti-SSRF).
 * Convertit automatiquement les pages produits iShares (US / UK / EU) en URL CSV de holdings.
 */
export function normalizeEtfHoldingsUrl(rawUrl, { allowInsecure = false } = {}) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) throw new Error('ETF URL is required.');
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid ETF URL.');
  }
  const okProto = parsed.protocol === 'https:' || (allowInsecure && parsed.protocol === 'http:');
  if (!okProto) throw new Error('ETF URL must use https://.');
  if (parsed.username || parsed.password) throw new Error('ETF URL must not contain credentials.');
  if (!allowInsecure && isPrivateHost(parsed.hostname)) {
    throw new Error('ETF URL must point to a public host.');
  }
  // Auto-convert iShares product pages (e.g. https://www.ishares.com/uk/individual/en/products/270054/...)
  // into their direct CSV holdings download endpoint.
  if (/(^|\.)ishares\.com$/i.test(parsed.hostname) && !/\.ajax$/i.test(parsed.pathname)) {
    const usMatch = /^\/us\/products\/(\d+)(?:\/([^/]+))?\/?$/i.exec(parsed.pathname);
    if (usMatch) {
      const slug = usMatch[2] || 'fund';
      return `https://www.ishares.com/us/products/${usMatch[1]}/${slug}/1467271812596.ajax?fileType=csv&fileName=holdings&dataType=fund`;
    }
    const euMatch = /^\/(?:[a-z]{2})\/(?:[^/]+\/){0,2}products\/(\d+)(?:\/([^/]+))?\/?$/i.exec(parsed.pathname);
    if (euMatch) {
      const slug = euMatch[2] || 'fund';
      return `https://www.ishares.com/uk/individual/en/products/${euMatch[1]}/${slug}/1506575576011.ajax?fileType=csv&fileName=holdings&dataType=fund`;
    }
  }
  // Pages produit Xtrackers (etf.dws.com / etf.deutsche-am.com, ex. /en-gb/IE00BJ0KDQ92-msci-world-ucits-etf-1c/)
  // → export Excel des positions du jour.
  if (/(^|\.)(dws\.com|deutsche-am\.com)$/i.test(parsed.hostname) && !/\/etfdata\/export\//i.test(parsed.pathname)) {
    const isin = /\b([A-Z]{2}[A-Z0-9]{9}\d)\b/.exec(parsed.pathname.toUpperCase())?.[1];
    if (isin) return `https://etf.deutsche-am.com/etfdata/export/GBR/ENG/excel/product/constituent/${isin}/`;
  }
  return parsed.toString();
}

/** Trie les sources de rebalancement en privilégiant les ETF physiques / officiels avant MSCI (souvent décalé). */
export function prioritizeRebalanceSources(sources = []) {
  const usable = (sources || []).filter((s) => s && s.type && s.type !== 'report');
  const priority = (s) => (s.type === 'http' ? 0 : s.type === 'nasdaq' ? 1 : s.type === 'msci' ? 2 : 3);
  return [...usable].sort((a, b) => priority(a) - priority(b));
}

function sourceKindOf(spec) {
  if (!spec) return 'msci';
  if (spec.type === 'msci') return 'msci';
  if (spec.type === 'nasdaq' || /euronext\.com/i.test(spec.url || '')) return 'official';
  return 'etf';
}

/** Indices suivis par défaut : `watch_rebalances: true` avec au moins une source exploitable (ETF physique en priorité, MSCI en secours). */
export function watchedIndices(catalog = loadCatalog()) {
  return Object.values(catalog.indices)
    .filter((e) => e.watchRebalances && e.kind !== 'active')
    .map((e) => {
      const sources = prioritizeRebalanceSources(e.sources);
      return { ...e, sources, msci: (e.sources || []).find((s) => s.type === 'msci') || null };
    })
    .filter((e) => e.sources.length > 0);
}

// ------------------------------------------------------------------ fichiers

/** Une ligne par société : les commits montrent clairement ce qui a changé. */
export function serializeSnapshot(s) {
  const { constituents, ...meta } = s;
  const head = JSON.stringify(meta, null, 2).replace(/\n}$/, '');
  const rows = constituents.map((c) => `    ${JSON.stringify(c)}`).join(',\n');
  return `${head},\n  "constituents": [\n${rows}\n  ]\n}\n`;
}

function writeJson(file, snapshot) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, serializeSnapshot(snapshot));
  return file;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Relevés enregistrés d'un indice, du plus ancien au plus récent. */
export function listSnapshots(key, dir = HISTORY_DIR) {
  const folder = path.join(dir, key);
  if (!fs.existsSync(folder)) return [];
  return fs
    .readdirSync(folder)
    .filter((f) => DATE_RE.test(f.replace(/\.json$/, '')) && f.endsWith('.json'))
    .sort()
    .map((f) => readJson(path.join(folder, f)))
    .filter((s) => s?.constituents?.length);
}

export function loadSnapshotOf(key, date, dir = HISTORY_DIR) {
  if (!DATE_RE.test(String(date))) return null;
  return readJson(path.join(dir, key, `${date}.json`));
}

// ------------------------------------------------------------------ comparaison

// ------------------------------------------------------------------ calendrier des revues
//
// MSCI : revues trimestrielles effectives à la clôture du dernier jour ouvré de
// février, mai, août et novembre. S&P 500, Nasdaq-100, STOXX, FTSE, CAC 40… :
// à la clôture du troisième vendredi de mars, juin, septembre et décembre.

const isoDay = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);

function lastBusinessDay(y, m) {
  const d = new Date(Date.UTC(y, m + 1, 0));
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function thirdFriday(y, m) {
  const first = new Date(Date.UTC(y, m, 1)).getUTCDay();
  return isoDay(y, m, 1 + ((5 - first + 7) % 7) + 14);
}

/** Famille de calendrier d'un indice : « msci » ou « quarterly » (troisième vendredi). */
export function reviewFamily(snapshot = {}) {
  const text = `${snapshot.index || ''} ${snapshot.label || ''}`;
  return /msci/i.test(text) || String(snapshot.index_code || '').trim() ? 'msci' : 'quarterly';
}

/** Dates de prise d'effet des revues trimestrielles d'une année (clôture du jour indiqué). */
export function reviewDates(year, family = 'msci') {
  if (family === 'msci') return [1, 4, 7, 10].map((m) => lastBusinessDay(year, m));
  return [2, 5, 8, 11].map((m) => thirdFriday(year, m));
}

const shiftDay = (iso, days) => day(new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000));

/**
 * Revue d'indice ayant pris effet entre deux relevés, ou null. Le relevé du jour J
 * reflète la clôture de J − 1 (parfois J − 2 avec la publication de l'ETF) : la revue
 * effective à la clôture E apparaît dans un relevé après E et pas dans un relevé
 * antérieur à E + 1 (à REVIEW_LAG_DAYS jours près).
 */
export function reviewBetween(beforeDate, afterDate, family = 'msci') {
  if (!DATE_RE.test(String(beforeDate)) || !DATE_RE.test(String(afterDate))) return null;
  const from = shiftDay(beforeDate, -REVIEW_LAG_DAYS);
  const to = shiftDay(afterDate, -1);
  const years = new Set([from.slice(0, 4), to.slice(0, 4)].map(Number));
  const dates = [...years].flatMap((y) => reviewDates(y, family)).sort();
  return dates.find((d) => d >= from && d <= to) || null;
}

// ------------------------------------------------------------------ comparaison

let sharedReferenceCache;
/** Copie de référence intégrée (la même que celle de la page de détail), chargée une fois. */
function sharedReference() {
  if (sharedReferenceCache === undefined) {
    try {
      const snap = loadSnapshot();
      sharedReferenceCache = snap?.rows?.length ? buildReference(snap.rows) : null;
    } catch {
      sharedReferenceCache = null;
    }
  }
  return sharedReferenceCache;
}

const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
/** ISIN valide (12 caractères) ou null. */
export function cleanIsin(value) {
  const v = String(value || '').trim().toUpperCase();
  return ISIN_RE.test(v) ? v : null;
}

/**
 * Même titre, autre libellé : une ligne de l'« après » dont l'ISIN figurait dans
 * l'« avant » sous un autre nom reprend ce nom (l'émetteur a réécrit le libellé,
 * « UNIBAIL-RODAMCO-WESTFIELD SE STAPLED SECS… » → « UNIBAIL-RODAMCO-WESTFIELD »).
 * Relevés sans ISIN (anciens, outil MSCI) : inchangés.
 */
export function alignNamesByIsin(before, after) {
  const names = new Map();
  for (const [name, , , , isin] of before?.constituents || []) if (isin && !names.has(isin)) names.set(isin, name);
  if (!names.size) return after;
  let changed = false;
  const constituents = (after?.constituents || []).map((row) => {
    const prev = row[4] && names.get(row[4]);
    if (!prev || prev === row[0]) return row;
    changed = true;
    return [prev, ...row.slice(1)];
  });
  return changed ? { ...after, constituents } : after;
}

/** Lignes significatives d'un relevé (poids quasi nuls retirés). */
const significant = (snapshot) => (snapshot?.constituents || []).filter(([, w]) => Number(w) >= NEGLIGIBLE_PCT);

/**
 * Nom d'usage et raison sociale d'une même société : premier mot (« LVMH » / « LVMH Moet Hennessy
 * Louis Vuitton ») ou initiales (« BMW » / « Bayerische Motoren Werke »).
 */
function isShortName(a, b) {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length !== 1 || long.length < 3 || short[0].length < 3) return false;
  return short[0] === long[0] || short[0] === long.map((w) => w[0]).join('');
}

/**
 * Sépare les sociétés en entrées, sorties et maintenues. Une sortie et une entrée de noms
 * voisins et de poids comparables sont une même société sous un autre libellé. Avec
 * `pairRenames` (hors revue), un poids quasi identique suffit (changement de nom, nouvelle
 * ligne d'ISIN). Elles sont appariées et ne comptent pas comme mouvements. rows : [{ company, beforePct, afterPct }].
 */
export function splitMoves(rows, { pairRenames = false, minMovePct = 0, isFlicker = null } = {}) {
  let entries = rows.filter((r) => r.afterPct > 0 && !(r.beforePct > 0)).sort((x, y) => y.afterPct - x.afterPct);
  let exits = rows.filter((r) => r.beforePct > 0 && !(r.afterPct > 0)).sort((x, y) => y.beforePct - x.beforePct);
  const renamed = [];
  // Lignes minuscules d'un ETF physique hors revue : l'échantillon du fonds bouge, pas l'indice.
  const minor = [];
  if (minMovePct > 0) {
    minor.push(...entries.filter((r) => r.afterPct < minMovePct), ...exits.filter((r) => r.beforePct < minMovePct));
    entries = entries.filter((r) => r.afterPct >= minMovePct);
    exits = exits.filter((r) => r.beforePct >= minMovePct);
  }
  // Ligne absente d'un seul fichier (sortie puis retour, ou apparition d'un jour) : voir flickerTest.
  const returned = [];
  if (isFlicker) {
    returned.push(...entries.filter((r) => isFlicker(r, 'entry')), ...exits.filter((r) => isFlicker(r, 'exit')));
    entries = entries.filter((r) => !isFlicker(r, 'entry'));
    exits = exits.filter((r) => !isFlicker(r, 'exit'));
  }
  if (entries.length && exits.length) {
    const used = new Set();
    for (const out of pairRenames ? exits : []) {
      let best = null;
      for (const inn of entries) {
        if (used.has(inn)) continue;
        const gap = Math.abs(inn.afterPct - out.beforePct) / Math.max(inn.afterPct, out.beforePct);
        if (gap <= RENAME_TOLERANCE && (!best || gap < best.gap)) best = { inn, gap };
      }
      if (best) {
        used.add(best.inn);
        renamed.push({ from: out, to: best.inn });
      }
    }
    // Libellé réécrit (« Shopify Subordinate Voting » → « Shopify », « Arm Holdings American
    // Depositary » → « Arm Holdings PLC ADR », « Take-Two Interactive Software » → « … Softwre ») :
    // noms voisins (mots identiques, abrégés ou en moins, sigle) et poids comparables. Vaut aussi
    // pendant une revue : une société ne sort pas de l'indice pour y entrer le même jour.
    for (const out of exits) {
      if (renamed.some((p) => p.from === out)) continue;
      const outTokens = nameTokens(out.company);
      let best = null;
      for (const inn of entries) {
        if (used.has(inn)) continue;
        const ratio = Math.max(inn.afterPct, out.beforePct) / Math.max(Math.min(inn.afterPct, out.beforePct), 1e-9);
        if (ratio > RENAME_NAME_MAX_RATIO) continue;
        const innTokens = nameTokens(inn.company);
        const score = looseTokensMatch(outTokens, innTokens) || (isShortName(outTokens, innTokens) ? 1 : 0);
        if (score && (!best || score > best.score || (score === best.score && ratio < best.ratio))) best = { inn, score, ratio };
      }
      if (best) {
        used.add(best.inn);
        renamed.push({ from: out, to: best.inn });
      }
    }
    const paired = new Set(renamed.flatMap((p) => [p.from, p.to]));
    entries = entries.filter((r) => !paired.has(r));
    exits = exits.filter((r) => !paired.has(r));
  }
  const kept = rows.filter((r) => r.beforePct > 0 && r.afterPct > 0);
  return { entries, exits, kept, renamed, minor, returned };
}

/**
 * Lignes « clignotantes » : une société absente d'un seul fichier de l'émetteur (le 9 décembre
 * 2026, des foncières manquaient dans les fichiers Xtrackers et sont revenues le 10) n'est ni
 * sortie ni entrée. Avec le relevé précédant l'« avant » (prior) et celui suivant l'« après »
 * (next), hors revue d'indice et à moins de RECENT_DAYS jours :
 *   - une entrée déjà présente dans prior est un retour, une entrée absente de next un passage ;
 *   - une sortie absente de prior était un passage, une sortie présente dans next revient.
 * Renvoie (row, 'entry' | 'exit') → booléen, ou null sans voisin exploitable.
 */
export function flickerTest(before, after, { prior = null, next = null, reference } = {}) {
  const family = reviewFamily(after);
  const usable = (from, to, other) =>
    other?.constituents?.length && !sourceChanged(other, after) && daysBetween(from, to) <= RECENT_DAYS && !reviewBetween(from, to, family);
  const usePrior = usable(prior?.date, after.date, prior) && prior.date < before.date;
  const useNext = usable(before.date, next?.date, next) && next.date > after.date;
  if (!usePrior && !useNext) return null;
  const opts = reference === undefined ? {} : { reference };
  // Sociétés présentes dans `snap`, d'après sa comparaison avec `other` (même regroupement).
  const presence = (a, b, side) => {
    const set = new Set();
    for (const r of companyRows(a, b, opts)) if ((side === 'a' ? r.beforePct : r.afterPct) > 0) set.add(companyKey(r.company));
    return set;
  };
  const priorVsAfter = usePrior ? presence(prior, after, 'a') : null;
  const priorVsBefore = usePrior ? presence(prior, before, 'a') : null;
  const nextVsBefore = useNext ? presence(before, next, 'b') : null;
  const nextVsAfter = useNext ? presence(after, next, 'b') : null;
  return (row, side) => {
    const k = companyKey(row.company);
    if (side === 'entry') return Boolean((priorVsAfter && priorVsAfter.has(k)) || (nextVsAfter && !nextVsAfter.has(k)));
    return Boolean((priorVsBefore && !priorVsBefore.has(k)) || (nextVsBefore && nextVsBefore.has(k)));
  };
}

/**
 * Règles de comparaison de deux relevés : appariement des changements de nom et seuil
 * des petites lignes, seulement entre relevés rapprochés et hors revue d'indice.
 */
function moveOptions(before, after, review) {
  const consecutive = daysBetween(before.date, after.date) <= RECENT_DAYS;
  const offReview = consecutive && !review;
  return { pairRenames: offReview, minMovePct: offReview && isEtfSnapshot(after) ? ETF_MIN_MOVE_PCT : 0 };
}

/**
 * Rotation affichée. Lors d'un rebalancement (revue ou poids revus en profondeur) :
 * l'écart total des poids, ½ Σ |écarts|. Sinon, la part de l'indice entrée ou sortie
 * (½ des poids entrés + sortis) : hors revue, l'écart total des poids n'est que
 * l'évolution des cours d'une séance à l'autre (souvent 1 à 2 % sur un indice large).
 */
function rotationOf(kind, entriesPct, exitsPct, weightShiftPct) {
  if (kind === 'rebalancement' || entriesPct + exitsPct <= 0) return weightShiftPct;
  return (entriesPct + exitsPct) / 2;
}

/**
 * Qualifie un changement : « rebalancement » si une revue a pris effet entre les deux
 * relevés, ou si les poids ont été revus en profondeur d'un relevé au suivant ;
 * « changement ponctuel » sinon (opération sur titre).
 */
export function classifyChange(before, after, { moves, weightShiftPct }) {
  const review = reviewBetween(before.date, after.date, reviewFamily(after));
  const consecutive = daysBetween(before.date, after.date) <= RECENT_DAYS;
  const deep = consecutive && weightShiftPct >= DAILY_TURNOVER_THRESHOLD;
  const kind = (review && (moves > 0 || deep)) || deep ? 'rebalancement' : 'changement ponctuel';
  return { kind, review };
}

/**
 * Comparaison société par société de deux relevés, avec le regroupement de la page
 * de détail (computeBreakdown : nom normalisé, classes d'actions, alias, noms abrégés,
 * copie de référence) et les poids ramenés à 100 % hors lignes quasi nulles.
 * Renvoie les lignes { company, beforePct, afterPct } (poids en % de l'indice).
 */
export function companyRows(before, rawAfter, { reference = sharedReference() } = {}) {
  const after = alignNamesByIsin(before, rawAfter);
  const toHoldings = (s) => {
    const rows = significant(s);
    const total = rows.reduce((t, [, w]) => t + Number(w), 0) || 1;
    return rows.map(([name, w, country, sector]) => ({ name, weight: Number(w) / total, country: country || null, sector: sector || null }));
  };
  const positions = [
    { key: 'before', label: 'before', amount: 1 },
    { key: 'after', label: 'after', amount: 1 },
  ];
  const { rows } = computeBreakdown(positions, { before: toHoldings(before), after: toHoldings(after) }, reference);
  return clearResidues(rows.map((r) => ({ company: r.company, beforePct: (r.byPosition.before || 0) * 100, afterPct: (r.byPosition.after || 0) * 100 })));
}

/**
 * Reliquat d'une radiation : le jour d'une revue, l'ETF garde souvent quelques titres de la société
 * sortie (Nasdaq-100 du 22/12/2026 : CoreWeave 0,100 % → 0,0013 %). Un poids réduit à presque rien
 * d'un relevé à l'autre vaut 0 : la société est sortie. Symétrique pour une entrée préparée la veille.
 */
function clearResidues(rows) {
  const residue = (small, big) => small > 0 && big >= RESIDUE_FROM_PCT && small <= big * RESIDUE_RATIO;
  return rows.map((r) => {
    if (residue(r.afterPct, r.beforePct)) return { ...r, afterPct: 0, ...('diffPct' in r && { diffPct: -r.beforePct }) };
    if (residue(r.beforePct, r.afterPct)) return { ...r, beforePct: 0, ...('diffPct' in r && { diffPct: r.afterPct }) };
    return r;
  });
}

/** Comparaison de deux relevés (mêmes chiffres que la page de détail). */
export function quickDiff(before, after, options = {}) {
  const { prior = null, next = null, ...rowOptions } = options;
  const rows = companyRows(before, after, rowOptions);
  const review = reviewBetween(before.date, after.date, reviewFamily(after));
  const isFlicker = prior || next ? flickerTest(before, after, { prior, next, ...rowOptions }) : null;
  const { entries, exits, renamed, minor, returned } = splitMoves(rows, { ...moveOptions(before, after, review), isFlicker });
  const weightShiftPct = rows.reduce((s, r) => s + Math.abs(r.afterPct - r.beforePct), 0) / 2;
  const moves = entries.length + exits.length;
  const entriesPct = entries.reduce((s, r) => s + r.afterPct, 0);
  const exitsPct = exits.reduce((s, r) => s + r.beforePct, 0);
  const change = classifyChange(before, after, { moves, weightShiftPct });
  return {
    suspect: isSuspect(before, after, review, { moves, entriesPct, exitsPct }),
    bigEntries: entries.filter((r) => r.afterPct >= SIGNIFICANT_ENTRY_PCT).map((r) => ({ company: companyName(r.company), pct: r.afterPct })),
    entries: entries.length,
    exits: exits.length,
    renamed: renamed.length,
    minor: minor.length,
    returned: returned.length,
    entriesPct,
    exitsPct,
    turnoverPct: rotationOf(change.kind, entriesPct, exitsPct, weightShiftPct),
    weightShiftPct,
    countBefore: rows.filter((r) => r.beforePct > 0).length,
    countAfter: rows.filter((r) => r.afterPct > 0).length,
    ...change,
  };
}

/**
 * Hors revue d'indice, entre deux relevés rapprochés, un indice ne perd ni ne gagne des
 * dizaines de sociétés d'un coup : une opération sur titre en touche une à trois. Au-delà
 * de MAX_OFF_REVIEW_MOVES, le fichier source est incomplet ou a changé de format (lignes
 * immobilières absentes, libellés réécrits) : ce n'est pas un changement de l'indice.
 * Exception, les indices smart beta : MSCI Momentum peut être rebalancé n'importe quel mois
 * quand la volatilité bondit. Un vrai rebalancement remplace des sociétés par d'autres (du poids
 * entre et sort), un fichier incomplet n'en perd ou n'en retrouve que d'un côté.
 */
export function isSuspect(before, after, review, { moves, entriesPct = 0, exitsPct = 0 }) {
  if (review || daysBetween(before.date, after.date) > RECENT_DAYS || moves <= MAX_OFF_REVIEW_MOVES) return false;
  const replaced = Math.min(entriesPct, exitsPct) >= SIGNIFICANT_TURNOVER_PCT / 2;
  return !(replaced && trackingMode(`${after.index || ''} ${after.label || ''}`) === 'changes');
}

/**
 * Suivi d'un indice : « changes » (smart beta : World Momentum, Quality…, changement
 * significatif détaillé) ou « entries » (indices larges : seule l'entrée d'une société
 * à un poids significatif est signalée ; les fonds actifs ont leurs rapports mensuels).
 * Le catalogue le précise (rebalance_tracking) ; sinon, d'après le nom de l'indice.
 */
export function trackingMode(label = '', catalogMode = null) {
  if (catalogMode === 'changes' || catalogMode === 'entries') return catalogMode;
  return /momentum|quality|value|min(imum)?\s*vol|low\s*vol|dividend|high\s*div|factor|equal\s*weight|multi[-\s]?factor|esg|sri|climate|paris/i.test(String(label))
    ? 'changes'
    : 'entries';
}

/** Changement à signaler selon le suivi de l'indice (voir trackingMode). */
export function isSignificant(diff, mode = 'entries') {
  if (!diff || diff.suspect) return false;
  const bigEntry = (diff.bigEntries || []).length > 0;
  if (mode === 'changes') return bigEntry || (diff.kind === 'rebalancement' && diff.turnoverPct >= SIGNIFICANT_TURNOVER_PCT);
  return bigEntry;
}

/**
 * L'indice a-t-il changé entre deux relevés ?
 * - `consecutive` : relevés espacés d'au plus RECENT_DAYS (quotidien ou bimensuel).
 * - `isEtf` : ignore le micro-bruit d'échantillonnage d'un ETF physique (≤ 2 micro-lignes totalisant < 0,08 %).
 */
export function hasChanged(diff, consecutive, { isEtf = false } = {}) {
  const moves = diff.entries + diff.exits;
  if (diff.suspect) return false;
  if (consecutive && (diff.weightShiftPct ?? diff.turnoverPct) >= DAILY_TURNOVER_THRESHOLD) return true;
  if (moves <= 0) return false;
  if (isEtf && moves <= ETF_DUST_MAX_MOVES && (diff.entriesPct + diff.exitsPct) < ETF_DUST_MAX_PCT) return false;
  return true;
}

/**
 * Deux relevés venant de sources différentes ne se comparent pas : chaque émetteur
 * écrit les noms à sa façon (« NVIDIA » / « NVIDIA CORP ») et n'a pas la même liste
 * de lignes (échantillonnage). Relevés anciens sans source connue : comparables.
 */
export function sourceChanged(previous, current) {
  const a = String(previous?.source_label || '').trim();
  const b = String(current?.source_label || '').trim();
  return Boolean(a && b && a !== b);
}

/** Le relevé vient-il d'un ETF physique (échantillonnage, micro-lignes) plutôt que de MSCI ? */
const isEtfSnapshot = (s) => (s?.source_kind ? s.source_kind !== 'msci' : !/^MSCI\b/i.test(String(s?.source_label || '')));

/**
 * Changements enregistrés : chaque relevé « after » et celui qui le précède. Un
 * changement enregistré avant que la comparaison regroupe les sociétés (même société
 * sous un autre libellé, poids nul) et qui n'en est plus un est écarté.
 */
const diffMemo = new Map();
const checksum = (snap) => {
  let h = 0;
  for (const [n, w] of snap.constituents || []) h = (h * 31 + String(n).length * 7 + Math.round(Number(w) * 1e6)) % 2_147_483_647;
  return `${snap.constituents?.length || 0}:${h}`;
};
function memoDiff(before, after, { prior = null, next = null } = {}) {
  const key = [after.index, after.label, before.date, after.date, checksum(before), checksum(after), prior ? `${prior.date}:${checksum(prior)}` : '', next ? `${next.date}:${checksum(next)}` : ''].join('|');
  if (!diffMemo.has(key)) {
    if (diffMemo.size > 500) diffMemo.clear();
    diffMemo.set(key, quickDiff(before, after, { prior, next }));
  }
  return diffMemo.get(key);
}

export function eventsFromSnapshots(snaps) {
  const events = [];
  snaps.forEach((s, i) => {
    if (s.role !== 'after' || i === 0) return;
    const before = snaps[i - 1];
    const diff = memoDiff(before, s, { prior: snaps[i - 2] || null, next: snaps[i + 1] || null });
    const consecutive = daysBetween(before.date, s.date) <= RECENT_DAYS;
    if (!hasChanged(diff, consecutive, { isEtf: isEtfSnapshot(s) })) return;
    events.push({ before: before.date, after: s.date, beforeRole: before.role, ...diff });
  });
  return events.reverse();
}

export function listEvents(key, dir = HISTORY_DIR) {
  return eventsFromSnapshots(listSnapshots(key, dir));
}

const asEntry = (key, label, snapshot) => ({
  key,
  label,
  sources: [
    {
      type: 'file',
      filename: `${snapshot.date}.json`,
      label: snapshot.source_label || `Relevé du ${snapshot.date}`,
      data: Buffer.from(
        JSON.stringify({
          constituents: significant(snapshot).map(([name, weight, country, sector]) => ({
            security_name: name,
            security_weight: weight,
            ...(country ? { country } : {}),
            ...(sector ? { sector } : {}),
          })),
        }),
      ),
    },
  ],
});

/**
 * Détail d'un changement, société par société (classes d'actions regroupées,
 * pays et secteur repris de l'ETF physique ou complétés par la copie de référence) :
 * entrées, sorties, variations de poids, répartition par pays et par secteur avant / après.
 * Tous les poids en % de l'indice ; diffPct = après − avant.
 */
export async function rebalanceDetail(before, rawAfter, references = [], { prior = null, next = null } = {}) {
  const after = alignNamesByIsin(before, rawAfter);
  const label = after.label || after.index;
  const cmp = await compareIndices(asEntry('after', `${label} (après)`, after), asEntry('before', `${label} (avant)`, before), references);
  const rows = clearResidues(cmp.companies.map((c) => ({
    company: companyName(c.company),
    country: c.country,
    sector: c.sector,
    beforePct: c.bPct,
    afterPct: c.aPct,
    diffPct: c.diffPct,
  })));
  const sum = (list, f) => list.reduce((s, x) => s + x[f], 0);
  const review = reviewBetween(before.date, after.date, reviewFamily(after));
  const isFlicker = prior || next ? flickerTest(before, after, { prior, next }) : null;
  const { entries, exits, kept, renamed, minor, returned } = splitMoves(rows, { ...moveOptions(before, after, review), isFlicker });
  const weightShiftPct = sum(rows.map((r) => ({ v: Math.abs(r.diffPct) })), 'v') / 2;
  const { kind } = classifyChange(before, after, { moves: entries.length + exits.length, weightShiftPct });
  const top = (f) => [...rows].filter((r) => r[f] > 0).sort((x, y) => y[f] - x[f]).slice(0, 10);
  const groups = (list) => list.map((g) => ({ label: g.label, beforePct: g.bPct, afterPct: g.aPct, diffPct: g.diffPct }));
  return {
    index: after.index,
    label,
    sourceLabel: after.source_label || before.source_label || null,
    before: { date: before.date, role: before.role, count: rows.filter((r) => r.beforePct > 0).length },
    after: { date: after.date, role: after.role, count: rows.filter((r) => r.afterPct > 0).length },
    // Rotation : part de l'indice entrée ou sortie (voir rotationOf) ; weightShiftPct : écart total des poids, cours compris.
    turnoverPct: rotationOf(kind, sum(entries, 'afterPct'), sum(exits, 'beforePct'), weightShiftPct),
    weightShiftPct,
    minor: minor.map((r) => ({ company: r.company, beforePct: r.beforePct, afterPct: r.afterPct })),
    returned: returned.map((r) => ({ company: r.company, beforePct: r.beforePct, afterPct: r.afterPct })),
    kind,
    review,
    suspect: isSuspect(before, after, review, { moves: entries.length + exits.length, entriesPct: sum(entries, 'afterPct'), exitsPct: sum(exits, 'beforePct') }),
    entries,
    exits,
    renamed: renamed.map((p) => ({ from: p.from.company, to: p.to.company, beforePct: p.from.beforePct, afterPct: p.to.afterPct })),
    entriesPct: sum(entries, 'afterPct'),
    exitsPct: sum(exits, 'beforePct'),
    kept: kept.length + renamed.length,
    changes: [...kept].sort((x, y) => Math.abs(y.diffPct) - Math.abs(x.diffPct)),
    topBefore: top('beforePct'),
    topAfter: top('afterPct'),
    byCountry: groups(cmp.byCountry),
    bySector: groups(cmp.bySector),
    rows,
  };
}

// ------------------------------------------------------------------ relevé (ETF physique en priorité, secours MSCI)

function packConstituents(holdings) {
  return holdings
    .map((h) => {
      const isin = cleanIsin(h.isin);
      if (isin) return [h.name, round(h.weight * 100), h.country || null, h.sector || null, isin];
      return h.country || h.sector ? [h.name, round(h.weight * 100), h.country || null, h.sector || null] : [h.name, round(h.weight * 100)];
    })
    .sort((x, y) => y[1] - x[1]);
}

async function fetchFromSources(sources, fetchRawFn = fetchRaw) {
  const ordered = prioritizeRebalanceSources(sources);
  if (!ordered.length) throw new Error('Aucune source configurée pour cet indice.');
  const errs = [];
  for (const spec of ordered) {
    const label = describeSource(spec);
    try {
      const { holdings } = cleanHoldings(await fetchRawFn(spec));
      if (!holdings.length) throw new Error('composition vide');
      return { holdings, spec, sourceLabel: label, sourceKind: sourceKindOf(spec), errors: errs };
    } catch (e) {
      errs.push(`${label}: ${e.message}`);
    }
  }
  const err = new Error(errs.join(' ; '));
  err.sourceErrors = errs;
  throw err;
}

async function fetchSnapshot(entry, now, fetchRawFn = fetchRaw) {
  const sources = entry.sources?.length ? entry.sources : entry.msci ? [entry.msci] : [];
  const { holdings, spec, sourceLabel, sourceKind } = await fetchFromSources(sources, fetchRawFn);
  const msciSpec = sources.find((s) => s.type === 'msci') || entry.msci;
  return {
    index: entry.key,
    label: entry.label,
    index_code: msciSpec?.index_code ? String(msciSpec.index_code) : '',
    source_label: sourceLabel,
    source_kind: sourceKind,
    date: day(now),
    fetched_at: now.toISOString(),
    count: holdings.length,
    constituents: packConstituents(holdings),
    _specType: spec.type,
  };
}

/**
 * Relève un indice (ETF physique en priorité, MSCI en secours) et le compare au relevé précédent.
 * Renvoie { status: 'baseline' | 'unchanged' | 'changed', … } ; avec `dryRun`, n'écrit rien.
 */
export async function checkIndex(entry, { dir = HISTORY_DIR, cacheDir = null, now = new Date(), dryRun = false, fetchRawFn = fetchRaw } = {}) {
  const { _specType, ...current } = await fetchSnapshot(entry, now, fetchRawFn);
  const stored = listSnapshots(entry.key, dir);
  const last = stored.at(-1);
  const cacheFile = cacheDir ? path.join(cacheDir, `${entry.key}.json`) : null;
  const saveCache = () => !dryRun && cacheFile && writeJson(cacheFile, { ...current, role: 'daily' });
  const base = { index: entry.key, label: entry.label, date: current.date, count: current.count, sourceLabel: current.source_label };

  if (!last) {
    const file = dryRun ? null : writeJson(path.join(dir, entry.key, `${current.date}.json`), { ...current, role: 'baseline' });
    saveCache();
    return { ...base, status: 'baseline', file };
  }

  // Relevé précédent (dossier de travail), s'il est plus récent que le dernier fichier enregistré.
  let previous = last;
  const cached = cacheFile ? readJson(cacheFile) : null;
  if (
    cached?.constituents?.length &&
    cached.index === entry.key &&
    cached.date > last.date &&
    cached.date < current.date &&
    daysBetween(cached.date, current.date) <= CACHE_MAX_DAYS
  ) {
    previous = cached;
  }
  // Déjà enregistré aujourd'hui (relance manuelle) : rien de plus à faire.
  if (last.date >= current.date) return { ...base, status: 'unchanged', previous: last.date };
  // Source changée : nouveau point de départ (voir sourceChanged).
  if (sourceChanged(previous, current)) {
    const file = dryRun ? null : writeJson(path.join(dir, entry.key, `${current.date}.json`), { ...current, role: 'baseline' });
    saveCache();
    return { ...base, status: 'rebaselined', previous: previous.date, previousSource: previous.source_label, file };
  }

  // Garde-fou : une liste soudain réduite de moitié est plus probablement une réponse partielle.
  if (current.count < previous.constituents.length / 2) {
    throw new Error(`${entry.label} : ${current.count} sociétés au lieu de ${previous.constituents.length}, relevé ignoré`);
  }

  const consecutive = daysBetween(previous.date, current.date) <= RECENT_DAYS;
  const diff = quickDiff(previous, current);
  const isEtf = _specType !== 'msci';
  if (diff.suspect) {
    saveCache();
    return { ...base, status: 'suspect', previous: previous.date, entries: diff.entries, exits: diff.exits };
  }
  if (!hasChanged(diff, consecutive, { isEtf })) {
    saveCache();
    return { ...base, status: 'unchanged', previous: previous.date, turnoverPct: diff.turnoverPct };
  }

  const files = [];
  if (!dryRun) {
    if (previous === cached) files.push(writeJson(path.join(dir, entry.key, `${previous.date}.json`), { ...cached, role: 'before' }));
    files.push(writeJson(path.join(dir, entry.key, `${current.date}.json`), { ...current, role: 'after' }));
  }
  saveCache();
  return { ...base, status: 'changed', previous: previous.date, previousRole: previous === cached ? 'before' : previous.role, files, ...diff };
}

/** Relève tous les indices suivis ; une erreur sur un indice n'empêche pas les autres. */
export async function checkRebalances(options = {}) {
  const results = [];
  for (const entry of options.indices || watchedIndices()) {
    try {
      results.push(await checkIndex(entry, options));
    } catch (e) {
      results.push({ index: entry.key, label: entry.label, status: 'error', error: e.message });
    }
  }
  return results;
}

// ------------------------------------------------------------------ alerte

const fmt = (v, d = 2) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const frDate = (d) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }).replace(/^1 /, '1er ');
const pts = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmt(Math.abs(v))} pt`;

/** Texte Markdown du ticket d'alerte (récapitulatif d'un changement). */
export function alertMarkdown(detail, { pageUrl = null, max = 15 } = {}) {
  const list = (rows, f) =>
    rows.slice(0, max).map((r) => `| ${r.company} | ${r.country || '–'} | ${r.sector || '–'} | ${fmt(r[f])} % |`);
  const more = (rows) => (rows.length > max ? [`| … et ${rows.length - max} autres | | | |`] : []);
  const lines = [
    `## ${detail.label} : ${detail.entries.length} entrée(s), ${detail.exits.length} sortie(s)`,
    '',
    `Composition du ${frDate(detail.before.date)} comparée à celle du ${frDate(detail.after.date)}` +
      (detail.before.role === 'before' ? ' (veille du changement).' : ' (dernier relevé enregistré : les poids ont aussi bougé avec les cours).'),
    '',
    `- Sociétés : ${detail.before.count} → ${detail.after.count}`,
    `- Rotation : ${fmt(detail.turnoverPct, 1)} % de l'indice`,
    `- Entrées : ${detail.entries.length} (${fmt(detail.entriesPct, 1)} % du nouvel indice)`,
    `- Sorties : ${detail.exits.length} (${fmt(detail.exitsPct, 1)} % de l'ancien indice)`,
    '',
  ];
  if (detail.entries.length) {
    lines.push('### Entrées', '', '| Société | Pays | Secteur | Poids après |', '|---|---|---|---:|', ...list(detail.entries, 'afterPct'), ...more(detail.entries), '');
  }
  if (detail.exits.length) {
    lines.push('### Sorties', '', '| Société | Pays | Secteur | Poids avant |', '|---|---|---|---:|', ...list(detail.exits, 'beforePct'), ...more(detail.exits), '');
  }
  const moved = detail.changes.filter((r) => Math.abs(r.diffPct) >= 0.1).slice(0, 10);
  if (moved.length) {
    lines.push('### Plus fortes variations de poids', '', '| Société | Avant | Après | Écart |', '|---|---:|---:|---:|');
    lines.push(...moved.map((r) => `| ${r.company} | ${fmt(r.beforePct)} % | ${fmt(r.afterPct)} % | ${pts(r.diffPct)} |`), '');
  }
  const sectors = detail.bySector.filter((g) => Math.abs(g.diffPct) >= 0.5).sort((x, y) => Math.abs(y.diffPct) - Math.abs(x.diffPct));
  if (sectors.length) {
    lines.push('### Secteurs', '', '| Secteur | Avant | Après | Écart |', '|---|---:|---:|---:|');
    lines.push(...sectors.map((g) => `| ${g.label} | ${fmt(g.beforePct, 1)} % | ${fmt(g.afterPct, 1)} % | ${pts(g.diffPct)} |`), '');
  }
  if (pageUrl) lines.push(`Détail complet (avant / après, pays, secteurs) : ${pageUrl}`);
  return lines.join('\n');
}

// ------------------------------------------------------------------ self-hosted SQLite store

const REBALANCE_SCHEMA = `
CREATE TABLE IF NOT EXISTS rebalance_watches (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  index_code TEXT NOT NULL DEFAULT '',
  etfs TEXT,
  source_url TEXT,
  source_label TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rebalance_snapshots (
  index_key TEXT NOT NULL,
  date TEXT NOT NULL,
  role TEXT NOT NULL,
  label TEXT NOT NULL,
  index_code TEXT NOT NULL DEFAULT '',
  source_label TEXT,
  fetched_at TEXT NOT NULL,
  count INTEGER NOT NULL,
  constituents TEXT NOT NULL,
  PRIMARY KEY (index_key, date, role)
);
CREATE TABLE IF NOT EXISTS rebalance_daily_cache (
  index_key TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  payload TEXT NOT NULL
);
`;

const ROLE_ORDER = { baseline: 0, before: 1, after: 2 };

function ensureColumn(db, table, col, typeDef) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${typeDef}`);
  }
}

function slugKey(label, url) {
  const base = String(label || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  if (base) return `etf_${base}`;
  try {
    const u = new URL(url);
    const id = `${u.hostname}${u.pathname}`.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
    return `etf_${id || 'custom'}`;
  } catch {
    return `etf_${Date.now().toString(36)}`;
  }
}

/**
 * Self-hosted SQLite store for index rebalance tracking (physical ETF holdings prioritized,
 * with MSCI constituents tool kept as an automatic fallback).
 * Seeds MSCI World by default on first open; users can add or remove any catalog index
 * (S&P 500, Nasdaq-100, MSCI World/Quality/Momentum/ACWI/EM/USA, STOXX, CAC 40…),
 * attach any custom physical ETF URL (including iShares product pages), or enter a custom MSCI code.
 */
export function openRebalances(store, { fetchRawFn = fetchRaw, loadCatalogFn = loadCatalog, env = process.env } = {}) {
  const { db } = store;
  db.exec(REBALANCE_SCHEMA);
  ensureColumn(db, 'rebalance_watches', 'source_url', 'TEXT');
  ensureColumn(db, 'rebalance_watches', 'source_label', 'TEXT');
  ensureColumn(db, 'rebalance_snapshots', 'source_label', 'TEXT');
  ensureColumn(db, 'rebalance_snapshots', 'source_kind', 'TEXT');
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');

  if (!db.prepare('SELECT 1 FROM meta WHERE key = ?').get('rebalances:seeded')) {
    const defaults = watchedIndices(loadCatalogFn());
    const toSeed = defaults.length
      ? defaults
      : [{ key: 'msci_world', label: 'MSCI World', etfs: 'iShares Core MSCI World (SWDA / IWDA), Amundi MSCI World (CW8)', msci: { index_code: '990100' }, sources: [] }];
    const ins = db.prepare('INSERT OR IGNORE INTO rebalance_watches (key, label, index_code, etfs, source_url, source_label, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const nowIso = new Date().toISOString();
    toSeed.forEach((e, i) => {
      const primary = (e.sources || [])[0];
      ins.run(
        e.key,
        e.label,
        e.msci?.index_code ? String(e.msci.index_code) : '',
        e.etfs || null,
        null,
        primary ? describeSource(primary) : null,
        i,
        nowIso,
      );
    });
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('rebalances:seeded', nowIso);
  }

  const catalogWatchOptions = () =>
    Object.values(loadCatalogFn().indices || {})
      .filter((e) => e.kind !== 'active')
      .map((e) => {
        const sources = prioritizeRebalanceSources(e.sources);
        if (!sources.length) return null;
        const msci = (e.sources || []).find((s) => s.type === 'msci');
        const primary = sources[0];
        return {
          key: e.key,
          label: e.label,
          etfs: e.etfs || '',
          indexCode: msci?.index_code ? String(msci.index_code) : '',
          primarySourceLabel: describeSource(primary),
          sourceKind: sourceKindOf(primary),
        };
      })
      .filter(Boolean);

  const sourcesForWatch = (w) => {
    const out = [];
    if (w.source_url) {
      let hostLabel = w.source_label || w.etfs || '';
      if (!hostLabel) {
        try {
          hostLabel = new URL(w.source_url).host;
        } catch {
          hostLabel = 'Physical ETF';
        }
      }
      out.push({ type: 'http', url: w.source_url, label: hostLabel });
    }
    const cat = loadCatalogFn().indices || {};
    const catEntry = cat[w.key];
    if (catEntry?.sources?.length) {
      for (const s of prioritizeRebalanceSources(catEntry.sources)) {
        if (w.source_url && s.type === 'http' && s.url === w.source_url) continue;
        out.push(s);
      }
    }
    if (w.index_code && !out.some((s) => s.type === 'msci' && String(s.index_code) === String(w.index_code))) {
      out.push({ type: 'msci', index_code: String(w.index_code) });
    }
    return prioritizeRebalanceSources(out);
  };

  // Relevés d'un indice gardés en mémoire tant qu'aucun n'est ajouté, modifié ou retiré : sans cela,
  // chaque ouverture d'une fiche d'indice relisait et redécodait tous les relevés de tous les indices
  // suivis (des milliers de lignes chacun), et recalculait leurs différences.
  const snapMemo = new Map();
  const snapSig = (key) => {
    const r = db.prepare('SELECT COUNT(*) AS n, MAX(date) AS d, MAX(fetched_at) AS f, SUM(count) AS c, SUM(length(constituents)) AS l FROM rebalance_snapshots WHERE index_key = ?').get(key);
    return `${r.n}|${r.d}|${r.f}|${r.c}|${r.l}`;
  };
  const loadSnaps = (key) => {
    const sig = snapSig(key);
    const hit = snapMemo.get(key);
    if (hit && hit.sig === sig) return hit.snaps;
    const snaps = readSnaps(key);
    snapMemo.set(key, { sig, snaps, events: new Map() });
    return snaps;
  };
  const readSnaps = (key) =>
    db
      .prepare('SELECT index_key, date, role, label, index_code, source_label, source_kind, fetched_at, count, constituents FROM rebalance_snapshots WHERE index_key = ? ORDER BY date ASC')
      .all(key)
      .sort((a, b) => a.date.localeCompare(b.date) || (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9))
      .map((r) => ({
        index: r.index_key,
        date: r.date,
        role: r.role,
        label: r.label,
        index_code: r.index_code || '',
        source_label: r.source_label || null,
        source_kind: r.source_kind || null,
        fetched_at: r.fetched_at,
        count: r.count,
        constituents: JSON.parse(r.constituents || '[]'),
      }));

  const modeOf = (w) => trackingMode(w?.label, (loadCatalogFn().indices || {})[w?.key]?.rebalanceTracking);
  // Seuls les changements à signaler sont listés (indices larges : entrée significative ;
  // smart beta : changement significatif). Les relevés restent enregistrés.
  const eventsFromSnaps = (snaps, w) => {
    const mode = modeOf(w);
    const memo = snapMemo.get(w?.key);
    if (memo && memo.snaps === snaps && memo.events.has(mode)) return memo.events.get(mode);
    const events = eventsFromSnapshots(snaps).filter((e) => isSignificant(e, mode)).map((e) => ({ ...e, tracking: mode }));
    if (memo && memo.snaps === snaps) memo.events.set(mode, events);
    return events;
  };

  // Nettoyage (une fois) : relevés « après » enregistrés sur un fichier source incomplet ou
  // reformaté (des dizaines de sorties hors revue, voir isSuspect). Ils fausseraient aussi la
  // comparaison suivante : retirés, l'« avant » redevient le relevé précédent.
  if (!db.prepare('SELECT 1 FROM meta WHERE key = ?').get('rebalances:cleanup:suspect-v1')) {
    const del = db.prepare("DELETE FROM rebalance_snapshots WHERE index_key = ? AND date = ? AND role = 'after'");
    for (const { key } of db.prepare('SELECT DISTINCT index_key AS key FROM rebalance_snapshots').all()) {
      const kept = [];
      for (const snap of loadSnaps(key)) {
        const prev = kept.at(-1);
        if (snap.role === 'after' && prev && quickDiff(prev, snap).suspect) {
          del.run(key, snap.date);
          continue;
        }
        kept.push(snap);
      }
    }
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('rebalances:cleanup:suspect-v1', new Date().toISOString());
  }

  // Alertes à ne plus montrer : faux changement (fichier source incomplet, ligne revenue le
  // lendemain) ou micro-changement sous le seuil de signalement (isSignificant). L'historique des
  // alertes dit ainsi la même chose que la page Rebalancements. Sans relevé plus ancien que
  // l'alerte, rien n'est jugé.
  const pruneAlerts = (onlyKey = null) => {
    const has = (t) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    const PREFIX = 'index:rebalance:';
    const rows = [
      ...(has('alerts') ? db.prepare("SELECT DISTINCT key FROM alerts WHERE key LIKE 'index:rebalance:%'").all().map((r) => r.key) : []),
      ...(has('index_events') ? db.prepare("SELECT index_key, date FROM index_events WHERE kind = 'rebalance'").all().map((r) => `${PREFIX}${r.index_key}:${r.date}`) : []),
    ];
    for (const alertKey of new Set(rows)) {
      const date = alertKey.slice(-10);
      const key = alertKey.slice(PREFIX.length, -11);
      if (onlyKey && key !== onlyKey) continue;
      const w = db.prepare('SELECT key, label FROM rebalance_watches WHERE key = ?').get(key);
      const snaps = w ? loadSnaps(key) : [];
      if (!snaps.length || snaps[0].date >= date || eventsFromSnaps(snaps, w).some((e) => e.after === date)) continue;
      if (has('alerts')) db.prepare('DELETE FROM alerts WHERE key = ?').run(alertKey);
      if (has('index_events')) db.prepare("DELETE FROM index_events WHERE kind = 'rebalance' AND index_key = ? AND date = ?").run(key, date);
    }
  };
  // v2 : rejoué en 1.3.11, les libellés changés pendant une revue ne sont plus des entrées.
  if (!db.prepare('SELECT 1 FROM meta WHERE key = ?').get('rebalances:cleanup:alerts-v2')) {
    pruneAlerts();
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('rebalances:cleanup:alerts-v2', new Date().toISOString());
  }

  const getWatches = () =>
    db.prepare('SELECT key, label, index_code, etfs, source_url, source_label, sort, created_at FROM rebalance_watches ORDER BY sort ASC, created_at ASC').all();

  const saveSnap = (snap) => {
    db.prepare(
      'INSERT OR REPLACE INTO rebalance_snapshots (index_key, date, role, label, index_code, source_label, source_kind, fetched_at, count, constituents) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      snap.index,
      snap.date,
      snap.role,
      snap.label,
      snap.index_code || '',
      snap.source_label || null,
      snap.source_kind || null,
      snap.fetched_at,
      snap.count,
      JSON.stringify(snap.constituents),
    );
  };

  const saveDailyCache = (snap) => {
    db.prepare('INSERT OR REPLACE INTO rebalance_daily_cache (index_key, date, payload) VALUES (?, ?, ?)').run(
      snap.index,
      snap.date,
      JSON.stringify({ ...snap, role: 'daily' }),
    );
  };

  /** Date et taille du dernier téléchargement comparé (sans décoder la composition). */
  const lastCheck = (key) => db.prepare("SELECT date, json_extract(payload, '$.count') AS count, json_extract(payload, '$.source_label') AS sourceLabel, json_extract(payload, '$.fetched_at') AS fetchedAt FROM rebalance_daily_cache WHERE index_key = ?").get(key) || null;

  /**
   * Nombre de sociétés de la composition affichée dans Données des indices (index_composition_cache,
   * indices-data.js) : le relevé compte les lignes du fonds, donc deux fois une société qui a deux
   * types d'actions, et peut dater d'un téléchargement plus ancien. Null si l'indice n'y est pas.
   */
  const companyCount = (key) => {
    try {
      const row = db.prepare("SELECT json_extract(payload, '$.count') AS count FROM index_composition_cache WHERE index_key = ?").get(key);
      return row?.count > 0 ? row : null;
    } catch {
      return null; // table absente (base sans page des indices)
    }
  };

  const readDailyCache = (key) => {
    const row = db.prepare('SELECT payload FROM rebalance_daily_cache WHERE index_key = ?').get(key);
    try {
      return row ? JSON.parse(row.payload) : null;
    } catch {
      return null;
    }
  };

  async function checkWatch(w, { dryRun = false, now = new Date() } = {}) {
    const sources = sourcesForWatch(w);
    let fetched;
    try {
      fetched = await fetchFromSources(sources, fetchRawFn);
    } catch (e) {
      if (!dryRun) recordSourceStatus(db, { key: w.key, label: w.label, errors: e.sourceErrors || [e.message], now });
      throw e;
    }
    if (!dryRun) recordSourceStatus(db, { key: w.key, label: w.label, usedSource: fetched.sourceLabel, errors: fetched.errors, now });
    return compareWith(w, fetched, { dryRun, now });
  }

  /** Compares freshly downloaded holdings with the last snapshot of the index (no download). */
  function compareWith(w, { holdings, spec, sourceLabel, sourceKind }, { dryRun = false, now = new Date() } = {}) {
    const current = {
      index: w.key,
      label: w.label,
      index_code: String(w.index_code || ''),
      source_label: sourceLabel,
      source_kind: sourceKind,
      date: day(now),
      fetched_at: now.toISOString(),
      count: holdings.length,
      constituents: packConstituents(holdings),
    };
    const snaps = loadSnaps(w.key);
    const last = snaps.at(-1);
    const base = { index: w.key, label: w.label, date: current.date, count: current.count, sourceLabel, sourceKind };

    if (!dryRun && sourceLabel && sourceLabel !== w.source_label) {
      db.prepare('UPDATE rebalance_watches SET source_label = ? WHERE key = ?').run(sourceLabel, w.key);
    }

    if (!last) {
      if (!dryRun) {
        saveSnap({ ...current, role: 'baseline' });
        saveDailyCache(current);
      }
      return { ...base, status: 'baseline' };
    }

    let previous = last;
    const cached = readDailyCache(w.key);
    if (
      cached?.constituents?.length &&
      cached.index === w.key &&
      cached.date > last.date &&
      cached.date < current.date &&
      daysBetween(cached.date, current.date) <= CACHE_MAX_DAYS
    ) {
      previous = cached;
    }
    if (last.date >= current.date) return { ...base, status: 'unchanged', previous: last.date };
    // Source changée (ex. MSCI → ETF physique, ou bascule sur la source de secours) :
    // les noms des sociétés diffèrent d'une source à l'autre, la comparaison verrait
    // de fausses entrées / sorties. Nouveau point de départ, sans événement.
    if (sourceChanged(previous, current)) {
      if (!dryRun) {
        saveSnap({ ...current, role: 'baseline' });
        saveDailyCache(current);
      }
      return { ...base, status: 'rebaselined', previous: previous.date, previousSource: previous.source_label };
    }
    if (current.count < previous.constituents.length / 2) {
      throw new Error(`${w.label}: ${current.count} constituents instead of ${previous.constituents.length}, snapshot ignored`);
    }

    const consecutive = daysBetween(previous.date, current.date) <= RECENT_DAYS;
    // Relevé précédant l'« avant » : pour reconnaître une ligne qui revient (voir flickerTest).
    const prior = previous === cached ? last : snaps.at(-2) || null;
    const diff = quickDiff(previous, current, { prior });
    const isEtf = spec.type !== 'msci';
    const suspectKey = `rebalances:suspect:${w.key}`;
    if (diff.suspect) {
      // Fichier incomplet ou reformaté (le 9 décembre 2026, fichiers Xtrackers sans la plupart
      // des foncières) : pas d'événement, et le relevé précédent reste la référence, pour que
      // le bon fichier du lendemain ne soit pas lui-même pris pour un écart. Si l'écart persiste
      // SUSPECT_REBASELINE_DAYS téléchargements de suite, la source a vraiment changé : nouveau
      // point de départ, sans événement.
      const streak = Number(db.prepare('SELECT value FROM meta WHERE key = ?').get(suspectKey)?.value || 0) + 1;
      if (streak >= SUSPECT_REBASELINE_DAYS) {
        if (!dryRun) {
          saveSnap({ ...current, role: 'baseline' });
          saveDailyCache(current);
          db.prepare('DELETE FROM meta WHERE key = ?').run(suspectKey);
        }
        return { ...base, status: 'rebaselined', previous: previous.date, previousSource: previous.source_label };
      }
      if (!dryRun) db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(suspectKey, String(streak));
      return { ...base, status: 'suspect', previous: previous.date, entries: diff.entries, exits: diff.exits };
    }
    if (!dryRun) db.prepare('DELETE FROM meta WHERE key = ?').run(suspectKey);
    if (!hasChanged(diff, consecutive, { isEtf })) {
      if (!dryRun) {
        // Des lignes absentes du relevé précédent sont revenues : ce relevé est gardé, pour que
        // l'écart du relevé précédent soit lui aussi reconnu comme passager (voir flickerTest).
        if (diff.returned > 0) {
          if (previous === cached) saveSnap({ ...cached, role: 'before' });
          saveSnap({ ...current, role: 'after' });
          pruneAlerts(w.key);
        }
        saveDailyCache(current);
      }
      return { ...base, status: 'unchanged', previous: previous.date, turnoverPct: diff.turnoverPct, returned: diff.returned };
    }

    if (!dryRun) {
      if (previous === cached) saveSnap({ ...cached, role: 'before' });
      saveSnap({ ...current, role: 'after' });
      saveDailyCache(current);
    }
    // Enregistré dans tous les cas ; signalé (status « changed » : alerte, notification) seulement
    // s'il est significatif pour le suivi de cet indice.
    const tracking = modeOf(w);
    const status = isSignificant(diff, tracking) ? 'changed' : 'recorded';
    return { ...base, status, tracking, previous: previous.date, previousRole: previous === cached ? 'before' : previous.role, ...diff };
  }

  // Rebalance tracking is automatic for every index downloaded by the daily refresh
  // (indices-data.js, refreshAll). Turning tracking off for an index is remembered here.
  const optOutKey = (key) => `rebalances:off:${key}`;
  const isOptedOut = (key) => Boolean(db.prepare('SELECT 1 FROM meta WHERE key = ?').get(optOutKey(key)));

  return {
    catalogWatchOptions,
    isOptedOut,
    /**
     * Rebalance check of holdings the daily refresh just downloaded (no second download).
     * The index is tracked automatically unless tracking was turned off for it.
     * entry: { key, label, indexCode, etfs }; fetched: { holdings, sourceLabel, sourceKind }.
     */
    checkFetched(entry, fetched, { dryRun = false, now = new Date() } = {}) {
      if (!entry?.key || !fetched?.holdings?.length || isOptedOut(entry.key)) return null;
      let w = db.prepare('SELECT key, label, index_code, etfs, source_url, source_label, sort, created_at FROM rebalance_watches WHERE key = ?').get(entry.key);
      if (!w && !dryRun) {
        const sort = (db.prepare('SELECT MAX(sort) AS m FROM rebalance_watches').get()?.m ?? -1) + 1;
        db.prepare('INSERT INTO rebalance_watches (key, label, index_code, etfs, source_url, source_label, sort, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)')
          .run(entry.key, entry.label || entry.key, String(entry.indexCode || ''), entry.etfs || null, fetched.sourceLabel || null, sort, now.toISOString());
        w = db.prepare('SELECT key, label, index_code, etfs, source_url, source_label, sort, created_at FROM rebalance_watches WHERE key = ?').get(entry.key);
      }
      if (!w) return null;
      const spec = { type: fetched.sourceKind === 'msci' ? 'msci' : 'http' };
      return compareWith(w, { holdings: fetched.holdings, spec, sourceLabel: fetched.sourceLabel, sourceKind: fetched.sourceKind }, { dryRun, now });
    },
    catalogMsciOptions: catalogWatchOptions,
    listWatches() {
      const watches = getWatches();
      const watchedSet = new Set(watches.map((w) => w.key));
      return {
        cadence: resolveRebalanceCadence(env),
        indices: watches.map((w) => {
          const snaps = loadSnaps(w.key);
          const sources = sourcesForWatch(w);
          const primary = sources[0] || null;
          const latestSnap = snaps.at(-1) || null;
          // Relevé enregistré seulement en cas de changement : la dernière vérification est plus récente.
          const check = lastCheck(w.key);
          const companies = companyCount(w.key);
          const checked = check && latestSnap && check.count > 0 && check.date > latestSnap.date ? check : null;
          return {
            key: w.key,
            label: w.label,
            etfs: w.etfs || '',
            indexCode: String(w.index_code || ''),
            sourceUrl: w.source_url || null,
            sourceLabel: latestSnap?.source_label || w.source_label || (primary ? describeSource(primary) : ''),
            sourceKind: sourceKindOf(primary),
            since: snaps[0]?.date || null,
            latest: checked ? { date: checked.date, count: companies?.count ?? checked.count, sourceLabel: checked.sourceLabel || null, fetchedAt: checked.fetchedAt || null }
              : latestSnap ? { date: latestSnap.date, count: companies?.count ?? latestSnap.count, sourceLabel: latestSnap.source_label || null, fetchedAt: latestSnap.fetched_at || null } : null,
            tracking: modeOf(w),
            events: eventsFromSnaps(snaps, w),
          };
        }),
        availableCatalog: catalogWatchOptions().filter((c) => !watchedSet.has(c.key)),
      };
    },
    latestSnapshot(key) {
      const k = String(key || '').trim();
      if (!k) return null;
      const snaps = loadSnaps(k);
      const last = snaps.at(-1) || null;
      const cached = readDailyCache(k);
      if (cached?.constituents?.length && (!last || (cached.fetched_at || cached.date) >= (last.fetched_at || last.date))) {
        return cached;
      }
      return last;
    },
    addWatch({ key = null, etfUrl = null, code = null, label = null, etfs = null, allowInsecure = false } = {}) {
      const cat = catalogWatchOptions();
      const cleanUrl = etfUrl ? normalizeEtfHoldingsUrl(etfUrl, { allowInsecure }) : null;
      const cleanCode = code ? String(code).trim() : '';
      if (cleanCode && !/^\d{3,10}$/.test(cleanCode)) {
        throw new Error('Invalid MSCI index code (digits only, e.g. 990100).');
      }

      let entry = key ? cat.find((c) => c.key === String(key).trim()) : null;
      if (!entry && cleanCode) {
        const byCatCode = cat.find((c) => c.indexCode === cleanCode);
        if (byCatCode && !cleanUrl) {
          entry = byCatCode;
        } else {
          const cleanLabel = String(label || '').trim().slice(0, 120) || byCatCode?.label || `MSCI ${cleanCode}`;
          entry = {
            key: byCatCode?.key || `msci_${cleanCode}`,
            label: cleanLabel,
            indexCode: cleanCode,
            etfs: String(etfs || byCatCode?.etfs || '').trim().slice(0, 200),
            primarySourceLabel: cleanUrl ? (String(etfs || '').trim() || new URL(cleanUrl).host) : `MSCI ${cleanCode}`,
          };
        }
      }
      if (!entry && cleanUrl) {
        const cleanLabel = String(label || '').trim().slice(0, 120) || new URL(cleanUrl).hostname.replace(/^www\./, '');
        entry = {
          key: slugKey(cleanLabel, cleanUrl),
          label: cleanLabel,
          indexCode: cleanCode,
          etfs: String(etfs || '').trim().slice(0, 200),
          primarySourceLabel: String(etfs || '').trim().slice(0, 200) || new URL(cleanUrl).host,
        };
      }
      if (!entry) {
        throw new Error('Select a catalog index, provide a physical ETF URL, or enter a numeric MSCI index code.');
      }

      const finalLabel = String(label || '').trim().slice(0, 120) || entry.label;
      const finalEtfs = String(etfs || '').trim().slice(0, 200) || entry.etfs || null;
      const finalSourceLabel = cleanUrl
        ? (String(etfs || '').trim().slice(0, 200) || `Physical ETF (${new URL(cleanUrl).hostname.replace(/^www\./, '')})`)
        : entry.primarySourceLabel || null;

      db.prepare('DELETE FROM meta WHERE key = ?').run(optOutKey(entry.key));
      const existing = db.prepare('SELECT sort FROM rebalance_watches WHERE key = ?').get(entry.key);
      const sort = existing ? existing.sort : (db.prepare('SELECT MAX(sort) AS m FROM rebalance_watches').get()?.m ?? -1) + 1;
      db.prepare(
        'INSERT OR REPLACE INTO rebalance_watches (key, label, index_code, etfs, source_url, source_label, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        entry.key,
        finalLabel,
        cleanCode || entry.indexCode || '',
        finalEtfs,
        cleanUrl,
        finalSourceLabel,
        sort,
        new Date().toISOString(),
      );
      return this.listWatches();
    },
    removeWatch(key, { optOut = true } = {}) {
      const k = String(key || '').trim();
      if (!k) throw new Error('Missing index key.');
      if (optOut) db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(optOutKey(k), new Date().toISOString());
      db.prepare('DELETE FROM rebalance_watches WHERE key = ?').run(k);
      db.prepare('DELETE FROM rebalance_snapshots WHERE index_key = ?').run(k);
      db.prepare('DELETE FROM rebalance_daily_cache WHERE index_key = ?').run(k);
      return this.listWatches();
    },
    async detail(key, afterDate = null) {
      const w = db.prepare('SELECT key, label FROM rebalance_watches WHERE key = ?').get(String(key || ''));
      if (!w) throw new Error(`Index not watched: ${key || '(none)'}`);
      const snaps = loadSnaps(w.key);
      const events = eventsFromSnaps(snaps, w);
      const ev = (afterDate && events.find((e) => e.after === afterDate)) || events[0];
      if (!ev) throw new Error(`No rebalance event recorded yet for ${w.label}.`);
      const afterSnap = snaps.find((s) => s.date === ev.after && s.role === 'after');
      const idx = snaps.indexOf(afterSnap);
      const beforeSnap = idx > 0 ? snaps[idx - 1] : null;
      if (!beforeSnap || !afterSnap) throw new Error(`Snapshot pair missing for ${w.label}.`);
      return rebalanceDetail(beforeSnap, afterSnap, [], { prior: idx > 1 ? snaps[idx - 2] : null, next: snaps[idx + 1] || null });
    },
    async checkAll({ dryRun = false, now = new Date(), onlyKey = null } = {}) {
      const watches = getWatches().filter((w) => !onlyKey || w.key === onlyKey);
      const results = [];
      for (const w of watches) {
        try {
          results.push(await checkWatch(w, { dryRun, now }));
        } catch (e) {
          results.push({ index: w.key, label: w.label, status: 'error', error: e.message });
        }
      }
      const changes = results.filter((r) => r.status === 'changed');
      return { results, changes, watches: this.listWatches() };
    },
  };
}


