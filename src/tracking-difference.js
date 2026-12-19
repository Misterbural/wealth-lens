// Écart de suivi réel (tracking difference) de plusieurs ETF répliquant le même indice,
// mesuré sur leur période commune, frais compris.
//
// - ETF : cours ajustés des distributions (Yahoo Finance, ou justETF), en euros, donc nets
//   de tous les frais du fonds (frais courants, coûts de swap ou de prêt de titres, fiscalité
//   des dividendes...).
// - Indice : la série quotidienne du backtest (niveaux « net » en euros, dividendes nets
//   réinvestis), mise à jour chaque semaine. Pour un ETF à levier journalier, l'indice de
//   référence est reconstitué jour par jour comme dans le backtest : L × rendement de l'indice
//   − (L − 1) × taux au jour le jour en euros (€STR), base 360. L'écart mesuré se reporte donc
//   tel quel dans le champ « écart de suivi » du backtest.
// - Indice sans série (EURO STOXX 50, STOXX Europe 600, fonds actifs...) : les ETF sont
//   comparés à celui qui a l'historique le plus long.
// - ETF comparés : mes lignes reliées à l'indice, la liste par défaut de l'indice (catalog.yaml
//   `tracking_etfs`, ou l'ETF source d'un indice ajouté), puis les ISIN ajoutés à la main.
//   Un ETF de la liste par défaut peut être masqué.
// - Périodes : 1, 3, 5 et 10 ans et depuis le lancement, propres à chaque ETF.
//
// Écart annuel = rendement annualisé de l'ETF − rendement annualisé de l'indice (négatif :
// l'ETF fait moins bien). Écart de suivi du backtest (coût, positif, retiré chaque jour) :
// `drag` = −ln(écart cumulé)/années.

import { readSeries, RATE, SERIES } from './backtest-data.js';
import { fetchHistory as defaultFetchHistory, justEtfTotalReturn, yahooRawHistory, yahooSearchIsin } from './quotes.js';

export const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;

// Pour l'instant l'app ne propose que des ETF UCITS : un fonds UCITS est domicilié dans
// l'Espace économique européen, ce que dit le pays de son ISIN (IE, LU, FR, DE…).
const EEA = new Set('AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK'.split(' '));
export const isUcitsIsin = (isin) => ISIN_RE.test(String(isin || '')) && EEA.has(String(isin).slice(0, 2));

/** Clé de contrôle d'un ISIN (Luhn sur les chiffres, lettres A=10…Z=35). */
export function isinChecksumOk(isin) {
  const s = String(isin || '');
  if (!ISIN_RE.test(s)) return false;
  const digits = s.slice(0, 11).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let sum = 0;
  let dbl = true;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (dbl) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    dbl = !dbl;
  }
  return (10 - (sum % 10)) % 10 === Number(s[11]);
}
const DAY = 86400000;
const tOf = (iso) => Date.parse(`${iso}T00:00:00Z`);
const round = (v, d = 4) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
const parisDay = (now = new Date()) => new Date(now.toLocaleString('en-US', { timeZone: 'Europe/Paris' })).toISOString().slice(0, 10);

/** Séries d'indices disponibles pour la comparaison (identifiant = clé de l'indice). */
export const BENCHMARK_IDS = SERIES.map((s) => s.id);
// Indices dont la série n'est pas un vrai rendement global : écart seulement indicatif.
const APPROX = {
  nasdaq100: 'Nasdaq-100 : cours de l’indice + dividende net estimé (pas d’indice rendement global sur Yahoo).',
  sp500: 'S&P 500 : indice rendement global brut (dividendes sans retenue à la source), alors que les ETF européens suivent la version nette. L’écart affiché est donc plus défavorable d’environ 0,2 à 0,3 %/an que celui publié par l’émetteur. Pour le backtest, qui utilise ce même indice brut, il est juste tel quel.',
};
const APPROX_EN = {
  nasdaq100: 'Nasdaq-100: index price + estimated net dividend (no total-return index on Yahoo).',
  sp500: 'S&P 500: gross total-return index (dividends without withholding tax), while European ETFs track the net version. The gap shown is therefore about 0.2 to 0.3 %/yr worse than the one the issuer publishes. For the backtest, which uses the same gross index, it is right as it is.',
};

/** Dernière valeur connue au plus tard à la date d (dates triées), ou null. */
export function valueAt(dates, values, d) {
  let lo = 0;
  let hi = dates.length - 1;
  if (hi < 0 || dates[0] > d) return null;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (dates[mid] <= d) lo = mid;
    else hi = mid - 1;
  }
  return values[lo];
}

/**
 * Indice à levier journalier reconstitué (comme le backtest) : chaque jour L × r − (L − 1) × €STR
 * × jours/360. rate : { dates, levels } en %/an (absent : financement nul). Renvoie { dates, levels }.
 */
export function leveragedSeries(series, leverage, rate = null) {
  const L = Number(leverage) || 1;
  if (L === 1) return series;
  const { dates, levels } = series;
  const out = new Array(dates.length);
  out[0] = 100;
  let j = 0;
  let rf = rate?.levels?.[0] ?? 0;
  for (let i = 1; i < dates.length; i++) {
    if (rate?.dates?.length) {
      while (j < rate.dates.length && rate.dates[j] <= dates[i - 1]) rf = rate.levels[j++];
    }
    const days = (tOf(dates[i]) - tOf(dates[i - 1])) / DAY;
    const r = levels[i] / levels[i - 1] - 1;
    let rl = L * r - (L - 1) * (rf / 100) * (days / 360);
    if (rl < -0.95) rl = -0.95;
    out[i] = out[i - 1] * (1 + rl);
  }
  return { dates, levels: out };
}

/**
 * Indice à levier calculé en dollars puis converti en euros (ETF dont l'indice à levier est en
 * dollars, comme l'Amundi MSCI World 2x) : chaque jour L × rendement en dollars − (L − 1) × taux
 * en dollars (bons du Trésor à 13 semaines), base 360, puis conversion au cours EUR/USD.
 * fx : dollars pour un euro.
 */
export function usdLeveragedSeries(series, leverage, usdRate, fx) {
  const fxAt = (d) => valueAt(fx.dates, fx.levels, d);
  const keep = series.dates.map((d, i) => (fxAt(d) > 0 ? i : -1)).filter((i) => i >= 0);
  if (keep.length < 2) return null;
  const dates = keep.map((i) => series.dates[i]);
  const usd = { dates, levels: keep.map((i) => series.levels[i] * fxAt(series.dates[i])) };
  const lev = leveragedSeries(usd, leverage, usdRate);
  return { dates, levels: lev.levels.map((v, i) => v / fxAt(dates[i])), base: 'USD' };
}

/** Bruit quotidien (écart-type des variations du log du rapport ETF / référence) : sert à choisir la bonne référence. */
function dailyNoise(s, ref) {
  const xs = [];
  let prev = null;
  for (let i = 0; i < s.dates.length; i++) {
    const v = valueAt(ref.dates, ref.levels, s.dates[i]);
    if (!(v > 0) || !(s.levels[i] > 0)) continue;
    const x = Math.log(s.levels[i] / v);
    if (prev !== null) xs.push(x - prev);
    prev = x;
  }
  if (xs.length < 20) return null;
  // Médiane des écarts absolus : insensible aux quelques sauts de cours aberrants.
  const abs = xs.map(Math.abs).sort((x, y) => x - y);
  return abs[abs.length >> 1];
}

/**
 * Début des cotations : les premières semaines d'une cotation ont souvent peu d'échanges et des cours
 * aberrants. On commence 20 séances après le premier jour à partir duquel 15 séances tiennent en
 * 30 jours au plus (sauf pour un ETF de moins de 60 séances).
 */
export function denseStart(s) {
  if (s.dates.length < 60) return s;
  for (let i = 0; i + 14 < s.dates.length; i++) {
    if ((tOf(s.dates[i + 14]) - tOf(s.dates[i])) / DAY <= 30) {
      const k = Math.min(i + 20, s.dates.length - 2);
      return { ...s, dates: s.dates.slice(k), levels: s.levels.slice(k) };
    }
  }
  return s;
}

/**
 * Cours figés : une suite d'au moins 5 séances au même cours (cotation suspendue, source qui ne se
 * met plus à jour, comme LWLD.PA sur Yahoo fin 2026) ne garde que son premier jour.
 */
export function dropStale(s, run = 5) {
  const keep = new Array(s.dates.length).fill(true);
  let i = 0;
  while (i < s.dates.length) {
    let j = i;
    while (j + 1 < s.dates.length && s.levels[j + 1] === s.levels[i]) j++;
    if (j - i + 1 >= run) for (let k = i + 1; k <= j; k++) keep[k] = false;
    i = j + 1;
  }
  const dates = s.dates.filter((_, k) => keep[k]);
  return { dates, levels: s.levels.filter((_, k) => keep[k]), stale: s.dates.length - dates.length };
}

/** Fins de mois entre start et end (exclues), encadrées par start et end. */
function monthGrid(start, end) {
  const grid = [start];
  let y = Number(start.slice(0, 4));
  let m = Number(start.slice(5, 7));
  for (;;) {
    const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    if (last >= end) break;
    if (last > start) grid.push(last);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  grid.push(end);
  return grid;
}

const annualize = (ratio, years) => (ratio > 0 && years > 0 ? (ratio ** (1 / years) - 1) * 100 : null);

function stdev(xs) {
  if (xs.length < 2) return null;
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (xs.length - 1));
}

/**
 * Cours aberrants, sans toucher aux vrais décalages d'horaire (l'ETF coté à Paris à 17 h 30 rattrape
 * le lendemain un indice clos à New York à 22 h : le 9 avril 2025, plus de 10 % d'écart d'un jour) :
 * - un écart d'une séance (plus de 8 % avec sa référence, 15 % à levier) qui se résorbe aux trois quarts
 *   en 3 séances au plus est retiré (cours isolé aberrant, ou décalage d'horaire : sans effet sur
 *   l'écart, seul compte le rapport ETF / indice des jours voisins) ;
 * - un saut d'un facteur 2,5 au moins qui ne se résorbe pas (unité qui change sur Yahoo, regroupement
 *   de parts mal ajusté), ou égal au cours EUR/USD du jour (cotation passée du dollar à l'euro sans
 *   conversion, comme plusieurs ETF iShares de Xetra le 1er novembre 2010) est corrigé pour la suite,
 *   d'après le rapport ETF / indice médian des 5 séances avant et après (un premier cours faux dans
 *   la nouvelle unité ne fausse pas tout le reste). Rien d'autre n'est corrigé : un écart
 *   plus modéré peut être un vrai décalage d'horaire qui met plusieurs jours à se résorber.
 * Renvoie { dates, levels, repaired }.
 */
export function repairJumps(s, ref, leverage = 1, fx = null) {
  const lev = Number(leverage) > 1;
  const spike = lev ? 0.15 : 0.08; // écart d'un jour à examiner
  const hard = Math.log(2.5); // saut de facteur 2,5 : unité qui change, jamais un vrai mouvement
  const n = s.dates.length;
  const lq = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const v0 = valueAt(ref.dates, ref.levels, s.dates[i - 1]);
    const v1 = valueAt(ref.dates, ref.levels, s.dates[i]);
    lq[i] = Math.log((s.levels[i] / s.levels[i - 1]) / (v0 > 0 && v1 > 0 ? v1 / v0 : 1));
  }
  // Taille d'un changement d'unité : écart entre le rapport ETF / indice médian des 5 séances avant
  // et celui des 5 séances suivantes (Yahoo montre parfois un premier cours faux dans la nouvelle
  // unité : CL2 le 2 janvier 2012, qui faussait 2012 de 5 points). Repli : le saut du jour.
  const logRel = (j) => {
    const v = valueAt(ref.dates, ref.levels, s.dates[j]);
    return v > 0 ? Math.log(s.levels[j] / v) : null;
  };
  const median = (xs) => {
    const a = xs.filter((x) => x !== null).sort((x, y) => x - y);
    return a.length >= 3 ? (a.length % 2 ? a[a.length >> 1] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : null;
  };
  const jumpSize = (i) => {
    const before = median(Array.from({ length: Math.min(5, i) }, (_, k) => logRel(i - 1 - k)));
    const after = median(Array.from({ length: Math.min(5, n - i) }, (_, k) => logRel(i + k)));
    const robust = before !== null && after !== null ? after - before : null;
    // Garde-fou : l'estimation robuste doit rester proche du saut du jour (même changement d'unité).
    return robust !== null && Math.abs(robust - lq[i]) < 0.15 ? robust : lq[i];
  };
  const dates = [];
  const levels = [];
  let factor = 1;
  let repaired = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0 && Math.abs(lq[i]) > spike) {
      // Aller-retour en 3 séances au plus : les cours intermédiaires sont écartés.
      let cum = lq[i];
      let k = 0;
      for (let j = 1; j <= 3 && i + j < n; j++) {
        cum += lq[i + j];
        if (Math.abs(cum) < 0.25 * Math.abs(lq[i])) {
          k = j;
          break;
        }
      }
      if (k) {
        repaired += 1;
        lq[i + k] = cum;
        i += k - 1;
        continue;
      }
      // Changement de devise de cotation non converti (dollars → euros : saut égal au cours EUR/USD).
      const rate = fx ? valueAt(fx.dates, fx.levels, s.dates[i]) : null;
      const currencySwitch = !lev && rate > 0 && Math.abs(lq[i]) > 0.18 && Math.min(Math.abs(lq[i] - Math.log(rate)), Math.abs(lq[i] + Math.log(rate))) < 0.03;
      if (Math.abs(lq[i]) > hard || currencySwitch) {
        factor /= Math.exp(jumpSize(i));
        repaired += 1;
      }
    }
    dates.push(s.dates[i]);
    levels.push(s.levels[i] * factor);
  }
  return { dates, levels, repaired };
}

// Lissage des extrémités : rapport ETF / indice en moyenne (géométrique) sur les 5 dernières séances.
// Les cours de clôture de Paris (17 h 30) et l'indice (clôture de chaque marché, New York compris)
// ne sont pas pris au même moment : un seul jour peut décaler l'écart de plusieurs dixièmes.
const SMOOTH = 5;
const logRatios = new WeakMap();
function smoothedRatio(a, b, d) {
  let byRef = logRatios.get(a);
  if (!byRef) logRatios.set(a, (byRef = new WeakMap()));
  let lr = byRef.get(b);
  if (!lr) {
    lr = a.dates.map((date, i) => {
      const vb = valueAt(b.dates, b.levels, date);
      return vb > 0 && a.levels[i] > 0 ? Math.log(a.levels[i] / vb) : null;
    });
    byRef.set(b, lr);
  }
  let lo = 0;
  let hi = a.dates.length - 1;
  if (hi < 0 || a.dates[0] > d) return null;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (a.dates[mid] <= d) lo = mid;
    else hi = mid - 1;
  }
  const xs = [];
  const n = a.smooth || SMOOTH;
  for (let k = lo; k >= 0 && xs.length < n; k--) if (lr[k] !== null) xs.push(lr[k]);
  return xs.length ? Math.exp(xs.reduce((x, y) => x + y, 0) / xs.length) : null;
}

/**
 * Courbe affichée : moyenne glissante centrée de l'écart mensuel (7 mois sur 4 ans et plus, 5 mois
 * dès 18 mois, 3 sinon). La fenêtre se resserre aux bords : le premier point reste 0 et le dernier
 * l'écart réel, seules les vaguelettes (décalage d'horaire, dividendes, fin d'année à levier) partent.
 */
export function smoothCurve(values) {
  const n = values.length;
  const h = n >= 48 ? 3 : n >= 18 ? 2 : 1;
  return values.map((v, i) => {
    if (v == null) return null;
    const k = Math.min(h, i, n - 1 - i);
    const xs = values.slice(i - k, i + k + 1).filter((x) => x != null);
    return round(xs.reduce((x, y) => x + y, 0) / xs.length, 3);
  });
}

/** Écart d'une série sur une période : rendement annualisé, écart total et annualisé, par année, tracking error, courbe. */
function compare(a, b, start, end) {
  const years = (tOf(end) - tOf(start)) / (365.25 * DAY);
  const at = (s, d) => valueAt(s.dates, s.levels, d);
  const b0 = at(b, start);
  const b1 = at(b, end);
  const r0 = smoothedRatio(a, b, start);
  const r1 = smoothedRatio(a, b, end);
  if (!(b0 > 0 && b1 > 0 && r0 > 0 && r1 > 0) || !(years > 0)) return null;
  const ratio = r1 / r0; // écart cumulé (1 = aucun écart)
  const grid = monthGrid(start, end);
  const gap = grid.map((d) => {
    const r = smoothedRatio(a, b, d);
    return r > 0 ? round((r / r0 - 1) * 100, 3) : null;
  });
  // Écart mensuel ETF − indice, sur les rapports lissés : le décalage d'horaire des clôtures (Paris
  // contre New York) ne gonfle pas la tracking error.
  const diffs = [];
  for (let i = 1; i < grid.length; i++) {
    const q = smoothedRatio(a, b, grid[i]) / smoothedRatio(a, b, grid[i - 1]);
    const rb = at(b, grid[i]) / at(b, grid[i - 1]);
    if (Number.isFinite(q) && Number.isFinite(rb)) diffs.push(rb * (q - 1));
  }
  const sd = diffs.length >= 6 ? stdev(diffs) : null;
  const yearly = [];
  for (let y = Number(start.slice(0, 4)); y <= Number(end.slice(0, 4)); y++) {
    const from = [start, `${y - 1}-12-31`].sort().at(-1);
    const to = [end, `${y}-12-31`].sort()[0];
    if (from >= to) continue;
    const rb = (at(b, to) / at(b, from) - 1) * 100;
    const g = smoothedRatio(a, b, to) / smoothedRatio(a, b, from);
    const ra = ((at(b, to) / at(b, from)) * g - 1) * 100;
    yearly.push({ year: y, from, to, partial: from !== `${y - 1}-12-31` || to !== `${y}-12-31`, etf: round(ra, 3), index: round(rb, 3), diff: round(ra - rb, 3) });
  }
  const indexRatio = b1 / b0;
  const annualA = annualize(indexRatio * ratio, years);
  const annualB = annualize(indexRatio, years);
  return {
    start,
    end,
    years: round(years, 2),
    annual: round(annualA, 3),
    indexAnnual: round(annualB, 3),
    total: round((indexRatio * ratio - 1) * 100, 3),
    indexTotal: round((indexRatio - 1) * 100, 3),
    // Écart cumulé sur la période (%), rapport ETF / indice : −1 = 1 % de moins que l'indice.
    gapTotal: round((ratio - 1) * 100, 3),
    // Moins de 6 mois : pas d'écart annualisé (quelques jours d'écart, annualisés, ne veulent rien dire).
    diff: years >= 0.5 && annualA !== null && annualB !== null ? round(annualA - annualB, 3) : null,
    // Retard continu (%/an) : −ln(écart cumulé)/années, la forme du champ « écart de suivi » du backtest
    // (frais retirés jour après jour) ; ≈ écart annuel ÷ (1 + rendement de l'indice).
    drag: years >= 0.5 ? round((-Math.log(ratio) / years) * 100, 3) : null,
    trackingError: sd === null ? null : round(sd * Math.sqrt(12) * 100, 3),
    yearly,
    grid,
    gap,
    trend: smoothCurve(gap),
  };
}

/**
 * ISIN des ETF sources d'un indice (adresse du fichier de composition, libellé, `productIds`
 * d'une API) : la liste par défaut d'un indice ajouté par l'utilisateur.
 */
export function sourceEtfIsins(sources = []) {
  const out = [];
  for (const src of sources || []) {
    const text = [src?.url, src?.label, ...(src?.body?.productIds || [])].filter(Boolean).join(' ').toUpperCase();
    for (const m of text.matchAll(/(?<![A-Z0-9])([A-Z]{2}[A-Z0-9]{9}\d)(?![A-Z0-9])/g)) {
      if (isinChecksumOk(m[1]) && !out.includes(m[1])) out.push(m[1]);
    }
  }
  return out;
}

/** Périodes standard (années pleines jusqu'à la dernière date commune à l'ETF et à sa référence). */
export const PERIODS = [1, 3, 5, 10];
const minusYears = (iso, n) => `${Number(iso.slice(0, 4)) - n}${iso.slice(4)}`;
// Tolérance au début d'une période : premier cours au plus 7 jours après la date de départ.
const covers = (first, start) => (tOf(first) - tOf(start)) / DAY <= 7;
const pickOf = (c) => (c ? { start: c.start, end: c.end, years: c.years, annual: c.annual, indexAnnual: c.indexAnnual, diff: c.diff, drag: c.drag, trackingError: c.trackingError } : null);

/**
 * etfs : [{ id, label, isin, leverage, rows: [{ date, price }], error? }] ; benchmark : { id, label, dates, levels } ou null ;
 * rate : { dates, levels } (€STR, %/an) pour les ETF à levier. Renvoie le tableau de comparaison.
 *
 * Chaque ETF est mesuré sur ses propres périodes, face à l'indice (à levier si besoin) :
 * 1, 3, 5 et 10 ans jusqu'à sa dernière date, et depuis son lancement. Les ETF d'une même période
 * se comparent donc entre eux, sans qu'un ETF récent raccourcisse la période des autres.
 * Sans série pour l'indice, la référence est l'ETF qui a l'historique le plus long.
 */
export function trackingReport({ etfs, benchmark = null, rate = null, usd = null, selected = null, lang = 'fr' }) {
  const en = lang === 'en';
  const warnings = [];
  const series = etfs.map((e) => {
    const rows = (e.rows || []).filter((r) => r && r.price > 0 && /^\d{4}-\d{2}-\d{2}$/.test(r.date)).sort((x, y) => (x.date < y.date ? -1 : 1));
    const dedup = [];
    for (const r of rows) if (dedup.at(-1)?.date === r.date) dedup[dedup.length - 1] = r; else dedup.push(r);
    const fresh = dropStale({ dates: dedup.map((r) => r.date), levels: dedup.map((r) => r.price) });
    return { ...e, s: fresh, stale: fresh.stale };
  });
  const ok = series.filter((e) => e.s.dates.length >= 2);
  const bench = benchmark?.dates?.length >= 2 ? benchmark : null;
  // Sans série d'indice : la référence est un ETF capitalisant (les cours ajustés de Yahoo oublient
  // souvent les dividendes d'un ETF européen distribuant), sans levier, d'au moins 3 ans d'historique,
  // le plus gros possible ; à défaut, celui qui a l'historique le plus long.
  const yearsOf = (e) => (tOf(e.s.dates.at(-1)) - tOf(e.s.dates[0])) / (365.25 * DAY);
  const refScore = (e) => [/^Capitalisation$/i.test(e.distribution || '') ? 0 : 1, (Number(e.leverage) || 1) === 1 ? 0 : 1, yearsOf(e) >= 3 ? 0 : 1, -(e.aum ?? 0), e.s.dates[0]];
  const cmp = (x, y) => {
    const a = refScore(x);
    const b = refScore(y);
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    return 0;
  };
  const reference = bench ? null : [...ok].sort(cmp)[0] || null;
  const levCache = new Map();
  const leveraged = (L, base) => {
    const key = `${L}|${base}`;
    if (!levCache.has(key)) levCache.set(key, base === 'USD' ? usdLeveragedSeries(bench, L, usd.rate, usd.fx) : leveragedSeries(bench, L, rate));
    return levCache.get(key);
  };
  const canUsd = !!(usd?.rate?.dates?.length && usd?.fx?.dates?.length);
  /** Référence d'un ETF : l'indice, à levier si besoin (en euros ou en dollars : celui qui colle le mieux, sauf base imposée). */
  const refFor = (e) => {
    if (!bench) return { ref: reference.s, base: null };
    const L = Number(e.leverage) || 1;
    if (L === 1) return { ref: bench, base: null };
    const forced = e.leverageBase === 'USD' || e.leverageBase === 'EUR' ? e.leverageBase : null;
    if (forced === 'USD' && canUsd) return { ref: leveraged(L, 'USD'), base: 'USD' };
    if (forced === 'EUR' || !canUsd) return { ref: leveraged(L, 'EUR'), base: 'EUR' };
    const eur = leveraged(L, 'EUR');
    const usdRef = leveraged(L, 'USD');
    const ne = dailyNoise(e.s, eur);
    const nu = usdRef ? dailyNoise(e.s, usdRef) : null;
    return nu !== null && ne !== null && nu < ne * 0.9 ? { ref: usdRef, base: 'USD' } : { ref: eur, base: 'EUR' };
  };
  if (bench && ok.some((e) => (Number(e.leverage) || 1) !== 1) && !rate?.dates?.length) {
    warnings.push(en ? 'No €STR series: the leveraged index is rebuilt without financing cost.' : 'Pas de série €STR : l’indice à levier est reconstitué sans coût de financement.');
  }
  if (bench && APPROX[bench.id]) warnings.push(en ? APPROX_EN[bench.id] : APPROX[bench.id]);
  if (!bench && ok.length >= 2) {
    warnings.push(en ? `No series for this index: the ETFs are compared with ${reference.label}.` : `Pas de série pour cet indice : les ETF sont comparés à ${reference.label}.`);
  }
  const rows = series.map((e) => {
    const base = {
      id: e.id, label: e.label, isin: e.isin || null, symbol: e.symbol || null, source: e.source || null, leverage: Number(e.leverage) || 1,
      mine: !!e.mine, sold: !!e.sold, listed: !!e.listed, extra: !!e.extra, envelopes: e.envelopes || [],
      ticker: e.ticker || null, currency: e.currency || null, pea: typeof e.pea === 'boolean' ? e.pea : null, ter: Number.isFinite(e.ter) ? e.ter : null,
      aum: Number.isFinite(e.aum) ? e.aum : null, launch: e.launch || null, replication: e.replication || null, distribution: e.distribution || null,
      ...(e.stale ? { staleDays: e.stale } : {}),
    };
    if (e.s.dates.length >= 2) base.price = round(e.s.levels.at(-1), 4);
    if (e.error && e.s.dates.length < 2) return { ...base, error: e.error };
    if (e.s.dates.length < 2) return { ...base, error: en ? 'No price history.' : 'Pas d’historique de cours.' };
    const first = e.s.dates[0];
    const last = e.s.dates.at(-1);
    const out = { ...base, first, last, periods: {} };
    if (!bench && e === reference) {
      const r = { ...out, reference: true };
      Object.defineProperty(r, '_s', { value: e.s, enumerable: false });
      Object.defineProperty(r, '_ref', { value: e.s, enumerable: false });
      return r;
    }
    const { ref, base: levBase } = refFor(e);
    if (levBase) out.leverageBase = levBase;
    const fixed = repairJumps(denseStart(e.s), ref, e.leverage, usd?.fx || null);
    e.s = fixed;
    // Premier cours retenu pour l'analyse (première cotation connue, après nettoyage).
    out.first = fixed.dates[0] || null;
    if (fixed.repaired) out.repaired = fixed.repaired;
    // Lissage plus long à levier : le décalage d'horaire est multiplié par le levier.
    fixed.smooth = e.leverage > 1 ? 10 : SMOOTH;
    Object.defineProperty(out, '_s', { value: fixed, enumerable: false });
    Object.defineProperty(out, '_ref', { value: ref, enumerable: false });
    const start = [fixed.dates[0], ref.dates[0]].sort().at(-1);
    const end = [fixed.dates.at(-1), ref.dates.at(-1)].sort()[0];
    if (!(start < end)) return { ...out, error: en ? 'No period in common with the index.' : 'Aucune période commune avec l’indice.' };
    const own = compare(e.s, ref, start, end);
    if (own) out.own = own;
    for (const n of PERIODS) {
      const from = minusYears(end, n);
      if (covers(start, from)) out.periods[n] = pickOf(compare(e.s, ref, from, end));
    }
    return out;
  });
  // Ordre : mes lignes, la référence, puis par encours décroissant (les plus suivis d'abord), les erreurs à la fin.
  const order = (x, y) => {
    if (x.mine !== y.mine) return x.mine ? -1 : 1;
    if (!!x.error !== !!y.error) return x.error ? 1 : -1;
    if (!!x.reference !== !!y.reference) return x.reference ? -1 : 1;
    return (y.aum ?? -1) - (x.aum ?? -1);
  };
  rows.sort(order);
  // Mis en avant : les 3 plus gros éligibles au PEA et les 3 plus gros autres (hors levier), les ETF à
  // levier de la liste, mes lignes et mes ajouts. Les autres ETF de la liste restent proposés à l'ajout.
  const plain = rows.filter((r) => r.listed && !r.mine && !r.sold && !r.extra && r.leverage === 1);
  const top = new Set([...plain.filter((r) => r.pea === true).slice(0, 3), ...plain.filter((r) => r.pea !== true).slice(0, 3)].map((r) => r.id));
  for (const r of rows) r.featured = r.mine || r.sold || r.extra || !r.listed || r.leverage !== 1 || top.has(r.id);
  // Sélection : mes lignes, sinon le plus gros ETF mis en avant.
  const valid = rows.filter((r) => !r.error && r._s);
  let ids = Array.isArray(selected) ? selected.filter((id) => valid.some((r) => r.id === id)) : null;
  if (!ids?.length) {
    const mineIds = valid.filter((r) => r.mine).map((r) => r.id);
    const first = valid.find((r) => r.featured && r.leverage === 1 && !r.reference) || valid.find((r) => !r.reference) || valid[0];
    ids = mineIds.length ? mineIds : first ? [first.id] : [];
  }
  const sel = valid.filter((r) => ids.includes(r.id));
  let selection = { ids, start: null, end: null, years: null, rows: [] };
  if (sel.length) {
    const start = sel.map((r) => [r._s.dates[0], r._ref.dates[0]].sort().at(-1)).sort().at(-1);
    const end = sel.map((r) => [r._s.dates.at(-1), r._ref.dates.at(-1)].sort()[0]).sort()[0];
    if (start < end) {
      selection = {
        ids,
        start,
        end,
        years: round((tOf(end) - tOf(start)) / (365.25 * DAY), 2),
        rows: sel.map((r) => {
          const c = r.reference ? null : compare(r._s, r._ref, start, end);
          return c ? { id: r.id, ...c } : { id: r.id, reference: !!r.reference };
        }),
      };
    } else {
      selection.error = en ? 'These ETFs have no period in common.' : 'Ces ETF n’ont pas de période commune.';
    }
  }
  const ends = rows.map((r) => r.own?.end).filter(Boolean).sort();
  return {
    benchmark: bench ? { id: bench.id, label: bench.label, first: bench.dates[0], last: bench.dates.at(-1), approximate: !!APPROX[bench.id] } : null,
    relative: !bench,
    end: ends.at(-1) || null,
    periods: PERIODS,
    etfs: rows,
    selection,
    warnings,
  };
}

/** Promise.all limité à n appels à la fois (historiques Yahoo). */
/** Devise d'une cotation Yahoo d'après son suffixe de place (null si inconnue). */
function quoteCurrency(symbol) {
  const sfx = /\.([A-Z]{1,3})$/.exec(String(symbol || ''))?.[1];
  if (!sfx) return /^[A-Z]{1,5}$/.test(String(symbol || '')) ? 'USD' : null;
  return ['PA', 'DE', 'F', 'AS', 'MI', 'BR', 'MC', 'VI', 'LS', 'IR', 'HE'].includes(sfx) ? 'EUR' : null;
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k], k);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

/**
 * Service : historique des cours (mis en cache pour la journée), séries d'indices du backtest,
 * fiches ETF (justETF, une semaine), liste des ETF à comparer : mes lignes reliées à l'indice, la liste
 * de l'indice (catalog.yaml, ou l'ETF source d'un indice ajouté), puis les ISIN ajoutés à la main.
 *
 * Cours : la cotation Yahoo choisie dans le catalogue, sinon celles de la fiche justETF (euros, Paris
 * d'abord), sinon la recherche Yahoo par ISIN ; une cotation figée ou en retard de plus de 10 jours
 * passe à la suivante, et en dernier recours au rendement total publié par justETF.
 */
export function openTracking({
  store,
  backtestDirs = [],
  fetchHistory = defaultFetchHistory,
  fetchRaw = yahooRawHistory,
  fetchTotalReturn = justEtfTotalReturn,
  searchIsin = yahooSearchIsin,
  etfInfo = null,
  justetfList = null,
  listed = async () => [],
  // Indices à levier du catalogue ([{ key, base, leverage, leverageBase }]) : un ETF ×2 du MSCI USA
  // est sur la fiche « MSCI USA ×2 », pas sur celle du MSCI USA.
  leveragedIndices = () => [],
  now = () => new Date(),
} = {}) {
  const histCache = new Map(); // symbol → { day, rows } ou { day, error }
  const searchCache = new Map(); // isin → { symbol, name }
  const metaKey = (indexKey) => `tracking:${indexKey}`;
  const readMeta = (key) => {
    try {
      const list = JSON.parse(store.db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value || '[]');
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  };
  const writeMeta = (key, list) => {
    store.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(list));
  };
  const defaults = async (indexKey) => {
    try {
      const list = await listed(indexKey);
      return (Array.isArray(list) ? list : []).filter((x) => isUcitsIsin(x?.isin));
    } catch {
      return [];
    }
  };
  const extras = (indexKey) => readMeta(metaKey(indexKey)).filter((x) => isUcitsIsin(x?.isin));
  const saveExtras = (indexKey, list) => writeMeta(metaKey(indexKey), list);

  const readBench = (id) => {
    for (const dir of backtestDirs.filter(Boolean)) {
      const s = readSeries(id, dir);
      if (s?.dates?.length) return s;
    }
    return null;
  };

  async function lookup(isin) {
    if (!searchCache.has(isin)) {
      let hit = null;
      try {
        hit = await searchIsin(isin);
      } catch {
        hit = null;
      }
      searchCache.set(isin, hit || null);
    }
    return searchCache.get(isin);
  }

  /** Cache du jour (Paris) : une même série n'est demandée qu'une fois par jour. */
  async function daily(key, fn) {
    const day = parisDay(now());
    const hit = histCache.get(key);
    if (hit && hit.day === day) {
      if (hit.error) throw new Error(hit.error);
      return hit.rows;
    }
    try {
      const rows = await fn();
      histCache.set(key, { day, rows });
      return rows;
    } catch (e) {
      histCache.set(key, { day, error: e.message });
      throw e;
    }
  }
  const history = (symbol) => daily(`y:${symbol}`, () => fetchHistory(symbol, '1999-01-01', '1d', { adjusted: true }));
  const totalReturn = (isin) => daily(`tr:${isin}`, () => fetchTotalReturn(isin, '1999-01-01'));

  /** Série à jour : dernier cours (non figé) à moins de 10 jours. */
  const isFresh = (rows) => {
    if (!rows?.length) return false;
    const s = dropStale({ dates: rows.map((r) => r.date), levels: rows.map((r) => r.price) });
    return s.dates.length >= 2 && (now().getTime() - tOf(s.dates.at(-1))) / DAY <= 10;
  };

  /** Cours d'un ETF : première cotation à jour parmi les candidates, sinon justETF. */
  async function prices(e, info) {
    const symbols = [];
    const push = (x) => x && !/^(manuel|coingecko:)/i.test(x) && !symbols.includes(x) && symbols.push(x);
    push(e.symbol);
    push(e.yahoo);
    for (const l of info?.listings || []) if (l.currency === 'EUR') push(l.yahoo);
    if (e.isin && symbols.length < 2) push((await lookup(e.isin))?.symbol);
    let best = null;
    let lastError = null;
    for (const sym of symbols.slice(0, 4)) {
      try {
        const rows = await history(sym);
        if (isFresh(rows)) return { symbol: sym, source: 'yahoo', rows };
        if (rows?.length && (!best || rows.at(-1).date > best.rows.at(-1).date)) best = { symbol: sym, source: 'yahoo', rows };
      } catch (err) {
        lastError = err;
      }
    }
    if (e.isin) {
      try {
        const rows = await totalReturn(e.isin);
        if (rows?.length && (!best || isFresh(rows))) return { symbol: `justetf:${e.isin}`, source: 'justetf', rows };
      } catch (err) {
        lastError = lastError || err;
      }
    }
    if (best) return best;
    if (lastError) throw lastError;
    return { symbol: symbols[0] || null, source: null, rows: [] };
  }

  async function usdData() {
    try {
      const [fx, rate] = await Promise.all([daily('raw:EURUSD=X', () => fetchRaw('EURUSD=X', '1999-01-01')), daily('raw:^IRX', () => fetchRaw('^IRX', '1999-01-01'))]);
      if (!fx?.length || !rate?.length) return null;
      return { fx: { dates: fx.map((r) => r.date), levels: fx.map((r) => r.price) }, rate: { dates: rate.map((r) => r.date), levels: rate.map((r) => r.price) } };
    } catch {
      return null;
    }
  }

  /** Mes lignes reliées à l'indice (une par ISIN), la liste de l'indice, puis les ISIN ajoutés. */
  const levDefs = () => {
    try {
      return leveragedIndices() || [];
    } catch {
      return [];
    }
  };
  const levOf = (indexKey) => levDefs().find((d) => d.key === indexKey) || null;
  /** Une ligne du profil va-t-elle sur cette fiche ? (indice de base et levier, ou indice à levier.) */
  const belongs = (p, indexKey) => {
    const L = Number(p.leverage) || 1;
    const lev = levOf(indexKey);
    if (lev) return p.indexKey === indexKey || (p.indexKey === lev.base && L === lev.leverage);
    if (p.indexKey !== indexKey) return false;
    return L === 1 || !levDefs().some((d) => d.base === indexKey && d.leverage === L);
  };

  async function candidates(indexKey, person) {
    const lev = levOf(indexKey);
    const out = [];
    const seen = new Set();
    let positions = [];
    try {
      positions = person ? store.read(person).positions || [] : [];
    } catch {
      positions = [];
    }
    for (const p of positions) {
      if (!belongs(p, indexKey)) continue;
      const isin = String(p.isin || '').trim().toUpperCase();
      const key = isin || `sym:${p.quoteSymbol || p.label}`;
      if (!isin && !p.quoteSymbol) continue;
      // Ligne vendue (0 part) : toujours affichée, mais pas présélectionnée.
      const held = Number(p.quantity) > 0 || (p.quantity == null && Number(p.value) > 0);
      if (seen.has(key)) {
        const row = out.find((x) => x.id === key);
        if (held && !row.mine) Object.assign(row, { mine: true, sold: false });
        if (held && p.envelope && !row.envelopes.includes(p.envelope)) row.envelopes.push(p.envelope);
        continue;
      }
      seen.add(key);
      out.push({ id: key, isin: isin || null, label: p.label || isin, symbol: p.quoteSymbol || null, leverage: lev ? lev.leverage : Number(p.leverage) || 1, ...(lev?.leverageBase && { leverageBase: lev.leverageBase }), mine: held, sold: !held, envelopes: held && p.envelope ? [p.envelope] : [] });
    }
    for (const x of await defaults(indexKey)) {
      const row = out.find((r) => r.id === x.isin);
      if (row) {
        Object.assign(row, { listed: true, yahoo: x.yahoo || null, pea: x.pea ?? null, ter: x.ter ?? null, leverageBase: x.leverageBase || null });
        continue;
      }
      seen.add(x.isin);
      out.push({ id: x.isin, isin: x.isin, label: x.name || x.isin, symbol: null, yahoo: x.yahoo || null, pea: x.pea ?? null, ter: x.ter ?? null, leverage: Number(x.leverage) || 1, leverageBase: x.leverageBase || null, listed: true, envelopes: [] });
    }
    for (const x of extras(indexKey)) {
      // Un ETF de la liste ajouté par l'utilisateur : épinglé (toujours affiché).
      if (seen.has(x.isin)) {
        const row = out.find((r) => r.id === x.isin);
        if (row && !row.mine) row.extra = true;
        continue;
      }
      seen.add(x.isin);
      out.push({ id: x.isin, isin: x.isin, label: x.label || x.isin, symbol: null, leverage: lev ? lev.leverage : Number(x.leverage) || 1, ...(lev?.leverageBase && { leverageBase: lev.leverageBase }), extra: true, envelopes: [] });
    }
    return out;
  }

  return {
    async report(indexKey, { person = null, lang = 'fr', selected = null } = {}) {
      const list = await candidates(indexKey, person);
      const all = await mapLimit(list, 4, async (e) => {
        // Une ligne du profil qui n'est pas un ETF (fonds actif, FCPE d'un PEE…) n'a rien à faire ici :
        // code de FCPE (« QS… »), ou ISIN sans fiche justETF (et absent de la liste de l'indice).
        if ((e.mine || e.sold) && !e.listed && !e.extra && /^QS/.test(e.isin || '')) return null;
        const found = etfInfo && e.isin ? await etfInfo.profile(e.isin).catch(() => null) : null;
        if ((e.mine || e.sold) && !e.listed && !e.extra && found?.notFound) return null;
        const info = found?.notFound ? null : found;
        const card = {
          ticker: info?.ticker || null,
          pea: e.pea ?? info?.pea ?? null,
          ter: info?.ter ?? e.ter ?? null,
          aum: info?.aum ?? null,
          launch: info?.launch || null,
          replication: info?.replication || null,
          distribution: info?.distribution || null,
        };
        // Levier : celui de la ligne ou du catalogue, sinon celui du nom de l'ETF.
        const leverage = e.leverage !== 1 ? e.leverage : info?.leverage || 1;
        // Base du levier : celle du catalogue, sinon la devise du fonds (indice à levier en dollars).
        const leverageBase = e.leverageBase || (leverage !== 1 && (info?.currency === 'USD' || info?.currency === 'EUR') ? info.currency : null);
        const label = e.extra && info?.name && e.label === e.isin ? info.name : e.label;
        try {
          const got = await prices(e, info);
          if (!got.rows.length) return { ...e, ...card, label, leverage, leverageBase, symbol: got.symbol, rows: [], error: lang === 'en' ? 'No price history.' : 'Pas d’historique de cours.' };
          const currency = info?.listings?.find((l) => l.yahoo === got.symbol)?.currency || (got.source === 'justetf' ? 'EUR' : quoteCurrency(got.symbol));
          return { ...e, ...card, label, leverage, leverageBase, symbol: got.symbol, source: got.source, currency, rows: got.rows };
        } catch (err) {
          return { ...e, ...card, label, leverage, leverageBase, rows: [], error: err.message };
        }
      });
      const etfs = all.filter(Boolean);
      // Indice à levier : la série de son indice de base, mise à levier jour par jour (MSCI ne publie pas
      // gratuitement les niveaux de ses indices à levier).
      const lev = levOf(indexKey);
      const benchKey = lev?.base || indexKey;
      const meta = SERIES.find((s) => s.id === benchKey);
      const raw = meta ? readBench(benchKey) : null;
      const benchmark = raw ? { id: benchKey, label: meta.label, dates: raw.dates, levels: raw.levels } : null;
      const rate = readBench(RATE.id);
      // EUR/USD (et taux US) : indices à levier en dollars, et cotations passées du dollar à l'euro.
      const usd = await usdData();
      return { indexKey, benchmarkKey: benchKey, ...(lev && { leveraged: { base: lev.base, leverage: lev.leverage } }), hasSeries: !!meta, ...trackingReport({ etfs, benchmark, rate, usd, selected, lang }) };
    },
    /** Liste complète des ETF de l'indice (justETF), pour en ajouter un. */
    async universe(indexKey) {
      const page = justetfList ? await justetfList(indexKey) : null;
      const list = page && etfInfo ? await etfInfo.indexList(page) : null;
      const known = new Set([...(await defaults(indexKey)).map((x) => x.isin), ...extras(indexKey).map((x) => x.isin)]);
      return {
        source: list?.url || null,
        fetchedAt: list?.fetchedAt || null,
        etfs: (list?.etfs || []).filter((x) => isUcitsIsin(x?.isin)).map((x) => ({ ...x, known: known.has(x.isin) })),
        listed: (await defaults(indexKey)).map((x) => ({ isin: x.isin, name: x.name, pea: x.pea, leverage: x.leverage })),
      };
    },
    async addEtf(indexKey, { isin, leverage = 1 } = {}) {
      const id = String(isin || '').trim().toUpperCase();
      if (!ISIN_RE.test(id)) throw new Error('ISIN invalide.');
      if (!isinChecksumOk(id)) throw new Error('ISIN invalide : la clé de contrôle ne correspond pas (faute de frappe ?).');
      if (!isUcitsIsin(id)) throw new Error('Seuls les ETF UCITS (domiciliés en Europe : IE, LU, FR, DE…) sont acceptés pour l’instant.');
      const lev = levOf(indexKey);
      const L = lev ? lev.leverage : [1, 2, 3].includes(Number(leverage)) ? Number(leverage) : 1;
      const list = extras(indexKey).filter((x) => x.isin !== id);
      const info = etfInfo ? await etfInfo.profile(id).catch(() => null) : null;
      const name = info?.name || (await lookup(id))?.name || null;
      list.push({ isin: id, leverage: L !== 1 ? L : info?.leverage || 1, ...(name && { label: name }) });
      saveExtras(indexKey, list);
      return { etfs: list };
    },
    /** Retire un ISIN ajouté (un ETF de la liste redevient simplement proposé). */
    removeEtf(indexKey, isin) {
      const id = String(isin || '').trim().toUpperCase();
      const list = extras(indexKey).filter((x) => x.isin !== id);
      saveExtras(indexKey, list);
      return { etfs: list };
    },
    extras,
  };
}
