// Calcul de l'exposition du portefeuille par société, pays, secteur et devise,
// comparaison avec un indice de référence et chevauchement entre ETF.

import { currencyOfCountry, marketOfCountry, normalizeCountry, regionOfCountry } from './countries.js';
import { COMPANY_ALIASES, REFERENCE_ALIASES } from './aliases.js';
import { companyName } from './company-name.js';
import { companyKey, FuzzyIndex, nameTokens } from './normalize.js';

const ALIAS_KEYS = new Map(Object.entries(REFERENCE_ALIASES).map(([k, v]) => [companyKey(k), companyKey(v)]));
// Noms d'une même société d'une source à l'autre (aliases.js), fusionnés au regroupement.
const SAME_COMPANY_KEYS = new Map(
  Object.entries({ ...REFERENCE_ALIASES, ...COMPANY_ALIASES }).map(([k, v]) => [companyKey(k), companyKey(v)]),
);

const SECTORS_FR = {
  'information technology': 'Technologies de l’information',
  'communication services': 'Services de communication',
  communication: 'Services de communication',
  'consumer discretionary': 'Consommation discrétionnaire',
  'consumer staples': 'Consommation de base',
  'health care': 'Santé',
  healthcare: 'Santé',
  financials: 'Finance',
  industrials: 'Industrie',
  energy: 'Énergie',
  materials: 'Matériaux',
  utilities: 'Services aux collectivités',
  'real estate': 'Immobilier',
  // Classification ICB (Euronext, STOXX)
  'basic materials': 'Matériaux',
  technology: 'Technologies de l’information',
  telecommunications: 'Services de communication',
  'consumer services': 'Consommation discrétionnaire',
  'consumer goods': 'Consommation de base',
  'oil & gas': 'Énergie',
};

// Secteur absent du fichier de l'émetteur, écrit en toutes lettres : traité comme vide (complété
// par la copie de référence, sinon « Non renseigné »).
const NO_SECTOR = /^(unknown|unassigned|unclassified|undefined|not available|none|n\/?a|-+)$/i;

export function normalizeSector(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (!text || NO_SECTOR.test(text)) return null;
  return SECTORS_FR[text.toLowerCase()] || text;
}

/** Convertit des pourcentages en montants ; renormalise si la somme ≠ 100 %. */
export function amountsFromPercentages(percentages, total) {
  const entered = Object.values(percentages).reduce((s, v) => s + v, 0);
  if (entered <= 0) throw new Error('La somme des pourcentages doit être positive.');
  const amounts = Object.fromEntries(Object.entries(percentages).map(([k, v]) => [k, (total * v) / entered]));
  return { amounts, entered };
}

class UnionFind {
  constructor() {
    this.parent = new Map();
  }
  find(x) {
    if (!this.parent.has(x)) this.parent.set(x, x);
    let root = x;
    while (this.parent.get(root) !== root) root = this.parent.get(root);
    while (this.parent.get(x) !== root) {
      const next = this.parent.get(x);
      this.parent.set(x, root);
      x = next;
    }
    return root;
  }
  union(a, b) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

// Les classes d'actions étant regroupées, le libellé affiché n'en garde pas la trace.
// Casse : voir company-name.js (« GE AEROSPACE » → « GE Aerospace »).
export function displayName(name) {
  return companyName(stripLegalForm(stripClass(name)));
}

function stripClass(name) {
  return String(name).replace(/\s+(CLASS|CL|SERIES|SER)\.?\s+[A-Z]$/i, '').replace(/\s+[A-Z]$/, '').trim() || name;
}

// Forme juridique en fin de nom, retirée à l'affichage : selon l'indice (donc
// l'émetteur de l'ETF), la même société s'appelle « NVIDIA », « NVIDIA CORP » ou
// « NVIDIA Corporation ». Sans elle, le nom affiché est le même partout.
// KGaA est gardé (« Merck KGaA » n'est pas « Merck & Co »).
const LEGAL_SUFFIX = new RegExp(
  '[\\s,]+(INC|INCORPORATED|CORP|CORPORATION|CO|LTD|LIMITED|PLC|S\\.?A|AG|N\\.?V|SE|S\\.?P\\.?A|OYJ|ASA|AB|A\\/S|' +
    'S\\.?A\\.?B\\.?(\\s+DE\\s+C\\.?V)?|LLC|L\\.?P|REG|REGISTERED|SHS|ORD|NPV)\\.?$',
  'i',
);

export function stripLegalForm(name) {
  let text = String(name ?? '').trim();
  for (let i = 0; i < 4; i++) {
    const next = text.replace(LEGAL_SUFFIX, '').trim();
    // « MERCK & CO » reste « Merck & Co » (et non « Merck & »).
    if (next === text || !/[\p{L}\p{N}]{2,}/u.test(next) || /[&+-]$/.test(next)) break;
    text = next;
  }
  return text || String(name ?? '');
}

const validIsin = (isin) => typeof isin === 'string' && /^[A-Z]{2}[A-Z0-9]{9}\d$/i.test(isin.trim());

/** Index de référence (nom normalisé, ISIN, ticker) → { country, sector }. */
export function buildReference(rows) {
  const byKey = new Map();
  const byIsin = new Map();
  const byTicker = new Map();
  const byTickerAll = new Map();
  const infos = [];
  const fuzzy = new FuzzyIndex();
  // Règle de cohérence : une société n'a qu'un pays et qu'un secteur, quel que soit
  // l'indice. Les lignes classées par MSCI (ETF répliquant un indice MSCI) passent
  // en premier, et la première ligne trouvée pour une société l'emporte : en cas
  // de désaccord (S&P, STOXX…), c'est la classification MSCI qui est retenue.
  const ordered = rows
    .map((r, i) => [r, i])
    .sort(([a, i], [b, j]) => classificationRank(a) - classificationRank(b) || i - j)
    .map(([r]) => r);
  for (const r of ordered) {
    const info = {
      country: r.country,
      sector: r.sector,
      ticker: r.ticker?.trim().toUpperCase() || null,
      name: r.name || null,
      msci: r.classification === 'msci',
    };
    if (!info.country && !info.sector) continue;
    infos.push(info);
    fuzzy.add(infos.length - 1, r.name);
    const key = companyKey(r.name);
    if (key && !byKey.has(key)) byKey.set(key, info);
    if (validIsin(r.isin) && !byIsin.has(r.isin.toUpperCase())) byIsin.set(r.isin.toUpperCase(), info);
    const t = r.ticker?.trim().toUpperCase();
    if (t && !byTicker.has(t)) byTicker.set(t, info);
    if (t) byTickerAll.set(t, [...(byTickerAll.get(t) || []), info]);
  }
  return { byKey, byIsin, byTicker, byTickerAll, infos, fuzzy };
}

/** 0 : pays / secteur classés par MSCI ; 1 : autre classification (S&P, STOXX, émetteur…). */
export const classificationRank = (row) => (row?.classification === 'msci' ? 0 : 1);

const BENCHMARK = Symbol('benchmark');

/**
 * Agrège les positions ETF en exposition par société.
 *
 * positions : [{ key, label, amount }]
 * holdings  : { [key]: lignes nettoyées (poids ramenés à 1) }
 * reference : index optionnel (buildReference) pour compléter pays / secteur
 *             quand la source d'un ETF ne les fournit pas.
 * benchmark : indice de comparaison optionnel { label, holdings }. Ses lignes
 *             passent par le même regroupement que le portefeuille, pour que
 *             chaque société soit comparée à elle-même.
 */
export function computeBreakdown(positions, holdings, reference = null, benchmark = null) {
  const total = positions.reduce((s, p) => s + p.amount, 0);
  if (!(total > 0)) throw new Error('Le montant total investi doit être positif.');

  const lines = [];
  for (const p of positions) {
    for (const h of holdings[p.key]) lines.push({ ...h, position: p.label, amount: h.weight * p.amount });
  }
  if (benchmark) {
    for (const h of benchmark.holdings) lines.push({ ...h, position: BENCHMARK, amount: 0 });
  }

  // Regroupement : même nom normalisé ou même ISIN → même société.
  const uf = new UnionFind();
  for (const l of lines) {
    l.nameKey = `N:${companyKey(l.name)}`;
    uf.find(l.nameKey);
    if (validIsin(l.isin)) uf.union(l.nameKey, `I:${l.isin.trim().toUpperCase()}`);
    const alias = SAME_COMPANY_KEYS.get(companyKey(l.name));
    if (alias) uf.union(l.nameKey, `N:${alias}`);
  }

  if (reference) tickerMerge(uf, lines, reference);
  fuzzyMerge(uf, lines);

  const groups = new Map();
  for (const l of lines) {
    const g = uf.find(l.nameKey);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(l);
  }

  const all = [];
  for (const members of groups.values()) {
    const held = members.filter((m) => m.position !== BENCHMARK).sort((a, b) => b.amount - a.amount);
    const bench = members.filter((m) => m.position === BENCHMARK).sort((a, b) => b.weight - a.weight);
    const ordered = [...held, ...bench];
    const nameScores = new Map();
    const tickerCounts = new Map();
    const byPosition = Object.fromEntries(positions.map((p) => [p.label, 0]));
    // Poids de la société dans chaque ligne (fraction de la ligne) : sert à
    // simuler un autre montant par ligne (allocation cible), y compris pour une
    // ligne envisagée mais pas encore détenue (montant nul).
    const weights = {};
    for (const m of held) {
      nameScores.set(m.name, (nameScores.get(m.name) || 0) + (m.amount || m.weight * 1e-9));
      byPosition[m.position] += m.amount;
      weights[m.position] = (weights[m.position] || 0) + m.weight;
    }
    if (!held.length) for (const m of bench) nameScores.set(m.name, (nameScores.get(m.name) || 0) + m.weight);
    for (const m of ordered) {
      const t = m.ticker?.trim();
      if (t) tickerCounts.set(t, (tickerCounts.get(t) || 0) + 1);
    }
    const amount = held.reduce((s, m) => s + m.amount, 0);
    // Pays et secteur : d'abord une ligne classée par MSCI, sinon la première renseignée.
    const first = (field) =>
      (ordered.find((m) => m[field] && m.classification === 'msci') || ordered.find((m) => m[field]))?.[field] ?? null;
    let country = first('country');
    let sector = first('sector');
    let enriched = false;
    let canonicalName = null;
    if (reference) {
      // Règle de cohérence entre indices : quand la société est identifiée sans
      // ambiguïté dans la référence (ISIN, nom normalisé, alias connu), son pays,
      // son secteur et son nom viennent de la référence (MSCI en priorité), quelle
      // que soit la source de l'indice affiché. Seule exception : une ligne classée
      // par MSCI n'est pas remplacée par une référence qui ne l'est pas.
      const strict = lookupReferenceStrict(reference, ordered);
      const ownMsci = ordered.some((m) => m.classification === 'msci' && (m.country || m.sector));
      if (strict && (strict.msci || !ownMsci)) {
        if (strict.country && strict.country !== country) { country = strict.country; enriched = true; }
        if (strict.sector && strict.sector !== sector) { sector = strict.sector; enriched = true; }
        canonicalName = strict.name;
      }
      if (!country || !sector) {
        const info = strict || lookupReference(reference, ordered);
        if (info) {
          if (!country && info.country) { country = info.country; enriched = true; }
          if (!sector && info.sector) { sector = info.sector; enriched = true; }
        }
      }
    }
    const row = {
      company: displayName(canonicalName || [...nameScores].sort((a, b) => b[1] - a[1])[0][0]),
      tickers: [...tickerCounts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([t]) => t).join(', '),
      isin: ordered.map((m) => m.isin).find(validIsin) ?? null,
      country: normalizeCountry(country),
      sector: normalizeSector(sector),
      // Devise économique : celle du pays de la société (un ADR coté en dollars
      // d'une société européenne reste une exposition à l'euro). À défaut, la
      // devise de cotation fournie par la source.
      currency: currencyOfCountry(country) || first('currency')?.toUpperCase() || null,
      market: marketOfCountry(country),
      region: regionOfCountry(country),
      enriched,
      amount,
      weightPct: (amount / total) * 100,
      byPosition,
      weights,
    };
    if (benchmark) {
      row.benchmarkPct = bench.reduce((s, m) => s + m.weight, 0) * 100;
      row.diffPct = row.weightPct - row.benchmarkPct;
    }
    all.push(row);
  }
  const rows = all.filter((r) => r.amount > 0).sort((a, b) => b.amount - a.amount);
  const result = { rows, total, positions: positions.map((p) => ({ ...p })) };
  // Sociétés présentes uniquement dans des lignes envisagées (montant nul).
  const candidateRows = all.filter((r) => !(r.amount > 0) && Object.values(r.weights).some((w) => w > 0));
  if (candidateRows.length) result.candidateRows = candidateRows;
  if (benchmark) {
    result.comparison = {
      label: benchmark.label,
      companies: all
        .filter((r) => r.amount > 0 || r.benchmarkPct > 0)
        .sort((a, b) => b.weightPct + b.benchmarkPct - (a.weightPct + a.benchmarkPct)),
    };
  }
  return result;
}

/**
 * Second passage : fusionne les sociétés dont les noms ne diffèrent que par des
 * abréviations (voir fuzzyTokensMatch). Garde-fous :
 * - seulement entre groupes provenant de sources différentes (deux lignes d'un
 *   même ETF sont par construction deux sociétés distinctes) ;
 * - seulement si la meilleure correspondance (le plus de mots en commun) est
 *   unique dans les deux sens : le meilleur choix de A est B, et celui de B est A.
 */
function fuzzyMerge(uf, lines) {
  const groups = new Map(); // racine → { names, positions }
  for (const l of lines) {
    const root = uf.find(l.nameKey);
    if (!groups.has(root)) groups.set(root, { names: new Set(), positions: new Set() });
    groups.get(root).names.add(l.name);
    groups.get(root).positions.add(l.position);
  }
  if (groups.size < 2) return;
  const index = new FuzzyIndex();
  for (const [root, { names }] of groups) for (const n of names) index.add(root, n);

  // Relation symétrique : chaque paire est trouvée depuis son nom le plus court.
  // Score = nombre de mots du nom le plus court : « COCA COLA EUROPAC » (3 mots)
  // l'emporte sur « COCA COLA » (2 mots) pour « Coca-Cola Europacific Partners ».
  const matches = new Map([...groups.keys()].map((r) => [r, new Map()]));
  const record = (a, b, score) => {
    if (!(matches.get(a).get(b) >= score)) matches.get(a).set(b, score);
  };
  for (const [root, { names, positions }] of groups) {
    for (const n of names) {
      const score = nameTokens(n).length;
      for (const other of index.find(n)) {
        if (other === root) continue;
        if ([...groups.get(other).positions].some((p) => positions.has(p))) continue;
        record(root, other, score);
        record(other, root, score);
      }
    }
  }
  // Pour chaque groupe, seules comptent les correspondances au meilleur score ;
  // fusion si ce meilleur choix est unique et réciproque.
  const best = new Map();
  for (const [root, found] of matches) {
    const top = Math.max(0, ...found.values());
    best.set(root, [...found].filter(([, sc]) => sc === top).map(([o]) => o));
  }
  for (const [root, found] of best) {
    if (found.length !== 1) continue;
    const [other] = found;
    const back = best.get(other);
    if (back.length === 1 && back[0] === root) uf.union(root, other);
  }
}

// ------------------------------------------------------------------ code boursier
// Une société renommée garde son code boursier : « GENERAL ELECTRIC CO » (SPDR,
// code GE) et « GE AEROSPACE » (MSCI, sans code) sont la même société. MSCI ne
// donnant pas de code, celui-ci est retrouvé dans la référence par le nom exact
// (ou un rapprochement strict sans ambiguïté). Garde-fous :
// - codes américains seulement : sans place de cotation, « SAN » désigne aussi
//   bien Santander (Madrid) que Sanofi (Paris) ; un code n'est retenu que si
//   toutes les lignes de la référence qui le portent sont des sociétés américaines,
//   et si la ligne elle-même n'annonce pas un autre pays ;
// - fusion seulement entre groupes de sources différentes (deux lignes d'un même
//   fonds sont deux sociétés distinctes).
const US = 'United States';
const isUs = (country) => !country || normalizeCountry(country) === normalizeCountry(US);

function usTicker(reference, ticker) {
  const t = ticker?.trim().toUpperCase();
  if (!t || !/^[A-Z][A-Z.\-/]{0,6}$/.test(t)) return null;
  const all = reference.byTickerAll.get(t);
  return all?.length && all.every((i) => isUs(i.country) && i.country) ? t : null;
}

function bridgeTicker(reference, line) {
  if (!isUs(line.country)) return null;
  if (line.ticker) return usTicker(reference, line.ticker);
  const byName = reference.byKey.get(companyKey(line.name)) || reference.byKey.get(ALIAS_KEYS.get(companyKey(line.name)));
  if (byName) return usTicker(reference, byName.ticker);
  // Noms abrégés ou réduits (« SEMPRA ENERGY » / « SEMPRA », « JABIL CIRCUIT » /
  // « JABIL ») : seulement si tous les candidats portent le même code.
  for (const ids of [reference.fuzzy?.find(line.name), reference.fuzzy?.findLoose(line.name)]) {
    const tickers = new Set((ids || []).map((i) => reference.infos[i].ticker));
    if (tickers.size === 1) return usTicker(reference, [...tickers][0]);
    if (tickers.size > 1) return null;
  }
  return null;
}

function tickerMerge(uf, lines, reference) {
  const groups = new Map(); // racine → positions
  const byTicker = new Map(); // code → racines
  for (const l of lines) {
    const root = uf.find(l.nameKey);
    if (!groups.has(root)) groups.set(root, new Set());
    groups.get(root).add(l.position);
    const t = bridgeTicker(reference, l);
    if (!t) continue;
    if (!byTicker.has(t)) byTicker.set(t, new Set());
    byTicker.get(t).add(root);
  }
  for (const roots of byTicker.values()) {
    if (roots.size < 2) continue;
    for (const root of roots) {
      const a = uf.find([...roots][0]);
      const b = uf.find(root);
      if (a === b) continue;
      const pa = groups.get(a);
      const pb = groups.get(b);
      if ([...pb].some((p) => pa.has(p))) continue;
      uf.union(a, b);
      const merged = uf.find(a);
      groups.set(merged, new Set([...pa, ...pb]));
    }
  }
}

/** Correspondance sans ambiguïté : ISIN, nom normalisé identique ou alias connu (jamais un rapprochement souple). */
function lookupReferenceStrict(reference, members) {
  for (const m of members) {
    if (validIsin(m.isin)) {
      const hit = reference.byIsin.get(m.isin.trim().toUpperCase());
      if (hit) return hit;
    }
  }
  for (const m of members) {
    const key = companyKey(m.name);
    const hit = reference.byKey.get(key) || (ALIAS_KEYS.get(key) && reference.byKey.get(ALIAS_KEYS.get(key)));
    if (hit) return hit;
  }
  return null;
}

function lookupReference(reference, members) {
  for (const m of members) {
    if (validIsin(m.isin)) {
      const hit = reference.byIsin.get(m.isin.trim().toUpperCase());
      if (hit) return hit;
    }
  }
  for (const m of members) {
    const hit = reference.byKey.get(companyKey(m.name));
    if (hit) return hit;
  }
  for (const m of members) {
    const hit = m.ticker && reference.byTicker.get(m.ticker.trim().toUpperCase());
    if (hit) return hit;
  }
  for (const m of members) {
    const alias = ALIAS_KEYS.get(companyKey(m.name));
    const hit = alias && reference.byKey.get(alias);
    if (hit) return hit;
  }
  // Rapprochement souple (noms abrégés différemment), seulement s'il est sans ambiguïté :
  // plusieurs lignes candidates doivent au moins s'accorder sur le pays.
  for (const m of members) {
    const ids = reference.fuzzy?.find(m.name) || [];
    if (!ids.length) continue;
    const found = ids.map((i) => reference.infos[i]);
    if (new Set(found.map((f) => f.country)).size === 1) return found[0];
  }
  // Rapprochement lâche (looseTokensMatch), même exigence d'accord sur le pays.
  for (const m of members) {
    const ids = reference.fuzzy?.findLoose(m.name) || [];
    if (!ids.length) continue;
    const found = ids.map((i) => reference.infos[i]);
    if (new Set(found.map((f) => f.country)).size === 1) return found[0];
  }
  return null;
}

/** Sociétés sans pays ou sans secteur (déclenche la récupération de la référence). */
export function needsEnrichment(holdingsList) {
  return holdingsList.some((rows) => rows.some((r) => !r.country || !r.sector));
}

/** Exposition par pays, secteur ou devise : toutes les valeurs, sans regroupement « Autres ». */
export function groupBy(breakdown, field) {
  const map = new Map();
  for (const r of breakdown.rows) {
    const k = r[field] || 'Non renseigné';
    const g = map.get(k) || { label: k, amount: 0, companies: 0 };
    g.amount += r.amount;
    g.companies += 1;
    map.set(k, g);
  }
  return [...map.values()]
    .map((g) => ({ ...g, weightPct: (g.amount / breakdown.total) * 100 }))
    .sort((a, b) => b.amount - a.amount);
}

/**
 * Portefeuille comparé à l'indice de référence, par pays, secteur ou devise.
 * Écart en points de pourcentage (positif = surpondéré).
 */
export function compareBy(comparison, field) {
  const map = new Map();
  for (const r of comparison.companies) {
    const k = r[field] || 'Non renseigné';
    const g = map.get(k) || { label: k, portfolioPct: 0, benchmarkPct: 0 };
    g.portfolioPct += r.weightPct;
    g.benchmarkPct += r.benchmarkPct;
    map.set(k, g);
  }
  return [...map.values()]
    .map((g) => ({ ...g, diffPct: g.portfolioPct - g.benchmarkPct }))
    .sort((a, b) => b.diffPct - a.diffPct);
}

/**
 * Part active : moitié de la somme des écarts absolus par société. 0 % = copie
 * conforme de l'indice, 100 % = aucune société en commun.
 */
export function activeShare(comparison) {
  return comparison.companies.reduce((s, r) => s + Math.abs(r.diffPct), 0) / 2;
}

/**
 * Chevauchement entre ETF, calculé sur les sociétés regroupées.
 * - overlapPct : Σ min(poids A, poids B), symétrique (100 % = mêmes sociétés, mêmes poids) ;
 * - aInB : part de A investie dans des sociétés également détenues par B (et bInA).
 */
export function overlap(breakdown) {
  const positions = breakdown.positions.filter((p) => p.amount > 0);
  const weights = positions.map((p) => breakdown.rows.map((r) => r.byPosition[p.label] / p.amount));
  const pairs = [];
  for (let a = 0; a < positions.length; a++) {
    for (let b = a + 1; b < positions.length; b++) {
      let overlapPct = 0;
      let aInB = 0;
      let bInA = 0;
      let common = 0;
      breakdown.rows.forEach((_, i) => {
        const wa = weights[a][i];
        const wb = weights[b][i];
        if (wa > 0 && wb > 0) {
          overlapPct += Math.min(wa, wb);
          aInB += wa;
          bInA += wb;
          common += 1;
        }
      });
      pairs.push({
        a: positions[a].label,
        b: positions[b].label,
        overlapPct: overlapPct * 100,
        aInB: aInB * 100,
        bInA: bInA * 100,
        common,
      });
    }
  }
  const counts = Object.fromEntries(positions.map((p, i) => [p.label, weights[i].filter((w) => w > 0).length]));
  return { labels: positions.map((p) => p.label), counts, pairs: pairs.sort((x, y) => y.overlapPct - x.overlapPct) };
}
