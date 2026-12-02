// Fonds actifs : composition reconstituée à partir du rapport mensuel du gérant.
//
// Un fonds actif (ex. Indépendance AM Europe Small / Mid) ne publie pas sa
// composition complète chaque jour comme un ETF. Son rapport mensuel donne en
// général : la liste des sociétés détenues, le poids des 10 premières lignes, le
// taux d'investissement et une répartition géographique résumée. Ces données
// sont enregistrées dans un fichier YAML par rapport (data/active-funds/<fonds>/
// <date>.yaml, mis à jour chaque jour par src/fund-update.js) ; le plus récent
// est utilisé. Ce module en tire une
// composition complète :
//   - les poids publiés sont repris tels quels ;
//   - le reste (taux d'investissement − 10 premières lignes) est réparti entre
//     les autres sociétés, pays par pays, pour respecter la répartition
//     géographique publiée ; à défaut, à parts égales ;
//   - aucune ligne estimée ne dépasse la plus petite ligne publiée (une société
//     hors des 10 premières pèse forcément moins que la 10e) ;
//   - les liquidités forment une ligne à part, retirée ensuite comme pour un ETF.
// Chaque ligne estimée porte `estimated: true` pour que l'interface l'indique.

import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import { countryCode } from './countries.js';
import { defaultDataDir, PROJECT_ROOT } from './data-dir.js';

const MIN_WEIGHT = 0.05; // % : plancher d'une ligne estimée (elle est détenue, donc > 0)

/** Target directory inside runtime WEALTH_LENS_DATA_DIR for storing hydrated active-fund YAML reports. */
export function targetReportDir(p, dataDir = defaultDataDir()) {
  if (path.isAbsolute(p)) return p;
  const rel = String(p).replace(/^\.?\//, '');
  if (rel.startsWith('data/')) return path.join(dataDir, rel.slice('data/'.length));
  return path.join(dataDir, rel);
}

function candidateReportPaths(p, dataDir = defaultDataDir()) {
  if (path.isAbsolute(p)) return [p];
  const rel = String(p).replace(/^\.?\//, '');
  const list = [];
  if (dataDir) list.push(targetReportDir(rel, dataDir));
  list.push(path.join(PROJECT_ROOT, rel));
  return [...new Set(list)];
}

/** Rapports enregistrés dans un dossier (fichiers AAAA-MM-JJ.yaml), du plus ancien au plus récent. */
export function reportFiles(dir, { dataDir = defaultDataDir() } = {}) {
  const byName = new Map();
  // Read bundled/legacy fallback first so runtime dataDir wins on filename collision.
  for (const full of candidateReportPaths(dir, dataDir).reverse()) {
    if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) continue;
    for (const f of fs.readdirSync(full)) {
      if (/^\d{4}-\d{2}-\d{2}\.ya?ml$/.test(f)) byName.set(f, path.join(full, f));
    }
  }
  return [...byName.keys()].sort().map((f) => byName.get(f));
}

export const latestReportFile = (dir, opts) => reportFiles(dir, opts).at(-1) || null;

/** Rapport d'un fichier, ou le plus récent d'un dossier. */
export function loadReport(fileOrDir, { dataDir = defaultDataDir() } = {}) {
  for (const full of candidateReportPaths(fileOrDir, dataDir)) {
    if (!fs.existsSync(full)) continue;
    if (fs.statSync(full).isFile()) return YAML.parse(fs.readFileSync(full, 'utf8'));
  }
  const latest = latestReportFile(fileOrDir, { dataDir });
  if (!latest) throw new Error(`aucun rapport dans ${fileOrDir}`);
  return YAML.parse(fs.readFileSync(latest, 'utf8'));
}

const codeOf = (country) => countryCode(country) || String(country ?? '').trim().toLowerCase();

/** Répartit `total` entre des lignes de poids de départ `base`, chacune bornée à [lo, hi]. */
function waterFill(base, total, lo, hi) {
  const w = base.map((b) => Math.max(b, 1e-9));
  const fixed = new Array(w.length).fill(false);
  for (let iter = 0; iter < 50; iter++) {
    const fixedSum = w.reduce((s, x, i) => s + (fixed[i] ? x : 0), 0);
    const freeSum = w.reduce((s, x, i) => s + (fixed[i] ? 0 : x), 0);
    if (freeSum <= 0) break;
    const k = (total - fixedSum) / freeSum;
    let changed = false;
    for (let i = 0; i < w.length; i++) {
      if (fixed[i]) continue;
      w[i] *= k;
      if (w[i] > hi) { w[i] = hi; fixed[i] = true; changed = true; }
      else if (w[i] < lo) { w[i] = lo; fixed[i] = true; changed = true; }
    }
    if (!changed) break;
  }
  return w;
}

/**
 * Composition complète (poids en %) à partir des données du rapport :
 * [{ name, country, sector, weight, estimated }] + une ligne de liquidités.
 */
export function holdingsFromReport(report) {
  const holdings = report.holdings || [];
  if (!holdings.length) throw new Error('Aucune société dans le rapport.');
  const invested = Number(report.invested_pct ?? 100);
  const known = holdings.filter((h) => h.weight != null);
  const unknown = holdings.filter((h) => h.weight == null);
  const knownSum = known.reduce((s, h) => s + Number(h.weight), 0);
  const remaining = Math.max(invested - knownSum, 0);

  let base = unknown.map(() => 1);
  const countries = report.countries || null;
  if (countries && unknown.length) {
    // Poids publiés par pays, ramenés au taux d'investissement (la répartition
    // géographique porte sur les actions seules et totalise 100 %).
    const listed = Object.entries(countries).filter(([k]) => k !== 'rest');
    const published = Object.values(countries).reduce((s, v) => s + Number(v), 0);
    const scale = published > 0 ? invested / published : 1;
    const listedCodes = new Set(listed.map(([k]) => codeOf(k)));
    const bucketOf = (h) => (listedCodes.has(codeOf(h.country)) ? codeOf(h.country) : 'rest');
    const target = new Map(Object.entries(countries).map(([k, v]) => [k === 'rest' ? 'rest' : codeOf(k), Number(v) * scale]));
    const left = new Map([...target].map(([b, v]) => [b, v - known.filter((h) => bucketOf(h) === b).reduce((s, h) => s + Number(h.weight), 0)]));
    const counts = new Map();
    for (const h of unknown) counts.set(bucketOf(h), (counts.get(bucketOf(h)) || 0) + 1);
    base = unknown.map((h) => Math.max(left.get(bucketOf(h)) ?? 0, 0) / counts.get(bucketOf(h)));
    // Pays dont il ne reste rien à répartir (arrondis, classement différent) :
    // les lignes gardent un poids, au plancher.
    if (!base.some((b) => b > 0)) base = unknown.map(() => 1);
  }
  const cap = known.length ? Math.min(...known.map((h) => Number(h.weight))) : Infinity;
  const floor = Math.min(MIN_WEIGHT, remaining / Math.max(unknown.length, 1));
  const estimates = unknown.length ? waterFill(base, remaining, floor, Math.max(cap, floor)) : [];

  const rows = [
    ...known.map((h) => ({ name: h.name, country: h.country, sector: h.sector, weight: Number(h.weight), estimated: false })),
    ...unknown.map((h, i) => ({ name: h.name, country: h.country, sector: h.sector, weight: estimates[i], estimated: true })),
  ];
  if (invested < 100) rows.push({ name: 'Liquidités', weight: 100 - invested, estimated: false });
  return rows;
}

export function describeReport(report) {
  const known = (report.holdings || []).filter((h) => h.weight != null).length;
  const date = report.as_of ? ` au ${new Date(report.as_of).toLocaleDateString('fr-FR')}` : '';
  return `${report.report || 'Rapport du gérant'}${date} (${known} premières lignes publiées, autres poids estimés)`;
}
