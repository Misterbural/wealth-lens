// Écart de suivi réel (tracking difference) de plusieurs ETF répliquant le même indice,
// mesuré sur leur période commune, frais compris.
//
// - ETF : valeurs liquidatives officielles d'Amundi pour ses ETF capitalisants (10 ans, puis cours de
//   bourse avant) ; sinon cours de clôture ajustés des distributions (Yahoo Finance, ou justETF), en euros.
//   Dans les deux cas, nets de tous les frais du fonds (frais courants, coûts de swap ou de prêt de titres,
//   fiscalité des dividendes...).
// - Indice : la série quotidienne du backtest (niveaux « net » en euros et en dollars, dividendes nets
//   réinvestis), mise à jour chaque semaine. Pour un ETF à levier journalier, l'indice de
//   référence est reconstitué jour par jour comme dans le backtest : L × rendement de l'indice
//   − (L − 1) × taux au jour le jour, base 360, en euros (€STR) ou en dollars (Fed funds puis SOFR)
//   selon la devise de l'indice à levier. L'écart mesuré se reporte donc tel quel dans le champ
//   « écart de suivi » du backtest.
// - Change : jamais un cours de marché de plus. Un indice a ses deux niveaux officiels, en euros et en
//   dollars ; leur rapport est le change du fixing de l'indice (16 h à Londres), celui des ETF.
// - Indice sans série (EURO STOXX 50, STOXX Europe 600, fonds actifs...) : les ETF sont comparés à l'un
//   d'eux (capitalisant, sans levier, le plus gros avec au moins 3 ans d'historique).
// - ETF comparés : mes lignes reliées à l'indice, la liste par défaut de l'indice (catalog.yaml
//   `tracking_etfs`, ou l'ETF source d'un indice ajouté), puis les ISIN ajoutés à la main.
//   Un ETF de la liste par défaut peut être masqué.
// - Périodes : 1, 3, 5 et 10 ans et depuis le lancement, propres à chaque ETF.
//
// Tout part du rapport ETF / indice : écart total = rapport de fin ÷ rapport de début − 1 ; écart par an =
// (1 + écart total)^(1/années) − 1, donc (1 + écart par an)^années redonne l'écart total (négatif : l'ETF
// fait moins bien). Écart de suivi du backtest (coût, positif, retiré chaque jour) :
// `drag` = −ln(écart cumulé)/années.

import { selectFactor } from './backtest-engine.js';
import { readSeries, RATE, SERIES, USD_RATE } from './backtest-data.js';
import { amundiEtfNav, fetchHistory as defaultFetchHistory, justEtfTotalReturn, yahooRawHistory, yahooSearchIsin } from './quotes.js';
import { xtrackersEtfNav } from './xtrackers.js';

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
// Indice dont la série n'est pas un vrai rendement global : écart à quelques centièmes près.
const APPROX = {
  nasdaq100: 'Nasdaq-100 : cours de l’indice + dividende net estimé année par année (pas d’indice rendement global gratuit). L’écart annuel est juste à environ 0,05 point près.',
};
const APPROX_EN = {
  nasdaq100: 'Nasdaq-100: index price + net dividend estimated year by year (no free total-return index). The yearly gap is right to about 0.05 points.',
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
export function leveragedSeries(series, leverage, rate = null, rule = null) {
  const L = Number(leverage) || 1;
  if (L === 1) return series;
  const { dates, levels } = series;
  const out = new Array(dates.length);
  out[0] = 100;
  let j = 0;
  let rf = rate?.levels?.[0] ?? 0;
  const select = rule === 'select';
  for (let i = 1; i < dates.length; i++) {
    if (rate?.dates?.length) {
      // Indice « Select » : le taux de la veille, connu au moment du calcul.
      while (j < rate.dates.length && (select ? rate.dates[j] < dates[i - 1] : rate.dates[j] <= dates[i - 1])) rf = rate.levels[j++];
    }
    const g = select && i >= 2 ? L * selectFactor(levels[i - 1] / levels[i - 2], out[i - 1] / out[i - 2]) : L;
    const days = (tOf(dates[i]) - tOf(dates[i - 1])) / DAY;
    const r = levels[i] / levels[i - 1] - 1;
    let rl = g * r - (g - 1) * (rf / 100) * (days / 360);
    if (rl < -0.95) rl = -0.95;
    out[i] = out[i - 1] * (1 + rl);
  }
  return { dates, levels: out };
}

/**
 * Dollars pour un euro au fixing de l'indice, d'après ses niveaux officiels en euros et en dollars
 * (à une constante près : les deux bases MSCI diffèrent). null sans niveaux en dollars.
 */
export function fixingFx(series) {
  if (!series?.usd?.length) return null;
  const keep = series.dates.map((_, i) => i).filter((i) => series.usd[i] > 0 && series.levels[i] > 0);
  return keep.length >= 2 ? { dates: keep.map((i) => series.dates[i]), levels: keep.map((i) => series.usd[i] / series.levels[i]) } : null;
}

/** Série de change `fx` (quotidienne, à une constante près) remise à l'échelle de `scale` (rapport médian). */
export function rescaleFx(fx, scale) {
  if (!fx?.dates?.length || !scale?.dates?.length) return null;
  const ratios = fx.dates.map((d, i) => valueAt(scale.dates, scale.levels, d) / fx.levels[i]).filter((x) => x > 0).sort((x, y) => x - y);
  if (!ratios.length) return null;
  const k = ratios[ratios.length >> 1];
  return { dates: fx.dates, levels: fx.levels.map((v) => v * k) };
}

/**
 * Indice à levier calculé en dollars puis converti en euros (ETF dont l'indice à levier est en
 * dollars, comme l'Amundi MSCI World 2x) : chaque jour L × rendement en dollars − (L − 1) × taux au jour le
 * jour en dollars, base 360. Le rendement en dollars et la conversion viennent des niveaux officiels de
 * l'indice dans les deux devises (`series.usd`) ; `fx` (dollars pour un euro) ne sert que sans eux.
 */
export function usdLeveragedSeries(series, leverage, usdRate, fx = null, rule = null) {
  const change = fixingFx(series) || fx;
  if (!change?.dates?.length) return null;
  const fxAt = (d) => valueAt(change.dates, change.levels, d);
  const keep = series.dates.map((d, i) => (fxAt(d) > 0 ? i : -1)).filter((i) => i >= 0);
  if (keep.length < 2) return null;
  const dates = keep.map((i) => series.dates[i]);
  const usd = { dates, levels: keep.map((i) => series.levels[i] * fxAt(series.dates[i])) };
  const lev = leveragedSeries(usd, leverage, usdRate, rule);
  // Jour sans niveau officiel en dollars (férié du Luxembourg chez Xtrackers) : pas de change exact, donc pas de point.
  const known = series.usd?.length ? new Set(change.dates) : null;
  const points = dates.map((d, i) => [d, lev.levels[i] / fxAt(d)]).filter(([d]) => !known || known.has(d));
  return { dates: points.map((p) => p[0]), levels: points.map((p) => p[1]), base: 'USD' };
}

/** Émetteur dont les valeurs liquidatives sont publiques, d'après le nom de l'ETF. */
const navIssuer = (names) => (/xtrackers/i.test(names) ? 'Xtrackers' : /amundi|lyxor/i.test(names) ? 'Amundi' : null);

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

// Regroupements et divisions de parts : des rapports ronds.
const SPLITS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25, 30, 40, 50, 60, 75, 80, 100, 120, 125, 150, 200, 250, 300, 400, 500, 1000];
/** Log d'un saut ramené au rapport de parts rond le plus proche s'il en est à moins de 1 % (298,7 → 300), sinon tel quel. */
export function snapSplit(log) {
  const ratio = Math.exp(Math.abs(log));
  const n = SPLITS.find((x) => Math.abs(ratio / x - 1) < 0.01);
  return n ? Math.sign(log) * Math.log(n) : log;
}

/**
 * Cours aberrants, sans toucher aux vrais décalages d'horaire (l'ETF coté à Paris à 17 h 30 rattrape
 * le lendemain un indice clos à New York à 22 h : le 9 avril 2025, plus de 10 % d'écart d'un jour) :
 * - un écart d'une séance (plus de 8 % avec sa référence, 15 % à levier) qui se résorbe aux trois quarts
 *   en 3 séances au plus est retiré (cours isolé aberrant, ou décalage d'horaire : sans effet sur
 *   l'écart, seul compte le rapport ETF / indice des jours voisins) ;
 * - un saut d'un facteur 2,5 au moins qui ne se résorbe pas (unité qui change sur Yahoo, regroupement
 *   de parts mal ajusté) est corrigé pour la suite, d'après le rapport ETF / indice médian des 5 séances
 *   avant et après (un premier cours faux dans la nouvelle unité ne fausse pas tout le reste), ramené au
 *   rapport de parts rond le plus proche (300 pour 1) ;
 * - un saut égal au cours EUR/USD du jour (cotation passée du dollar à l'euro sans conversion, comme
 *   plusieurs ETF iShares et Invesco de Xetra, qui alternent même entre les deux de 2008 à début 2011) :
 *   tout ce qui précède est abandonné, on ne sait pas dans quelle devise était chaque cours.
 * Rien d'autre n'est corrigé : un écart plus modéré peut être un vrai décalage d'horaire qui met
 * plusieurs jours à se résorber.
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
    return snapSplit(robust !== null && Math.abs(robust - lq[i]) < 0.15 ? robust : lq[i]);
  };
  let dates = [];
  let levels = [];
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
      if (!lev && rate > 0 && Math.abs(lq[i]) > 0.18 && Math.abs(Math.abs(lq[i]) - Math.abs(Math.log(rate))) < 0.07) {
        dates = [];
        levels = [];
        factor = 1;
        repaired += 1;
      } else if (Math.abs(lq[i]) > hard) {
        factor /= Math.exp(jumpSize(i));
        repaired += 1;
      }
    }
    dates.push(s.dates[i]);
    levels.push(s.levels[i] * factor);
  }
  return { dates, levels, repaired };
}

/**
 * Valeurs liquidatives officielles d'un ETF → série en euros. Une valeur en dollars est convertie au change
 * du fixing de l'indice ; une division ou un regroupement de parts (saut de plus de 35 % face à l'indice)
 * est corrigé au rapport rond. rows : [{ date, price, currency }]. null si une valeur n'est pas convertible.
 */
export function navSeries(rows, ref, fx = null) {
  const s = { dates: [], levels: [] };
  for (const r of rows || []) {
    const rate = r.currency === 'EUR' ? 1 : r.currency === 'USD' && fx ? valueAt(fx.dates, fx.levels, r.date) : null;
    if (!(rate > 0)) return null;
    s.dates.push(r.date);
    s.levels.push(r.price / rate);
  }
  if (s.dates.length < 2) return null;
  const rel = s.dates.map((d, i) => {
    const v = valueAt(ref.dates, ref.levels, d);
    return v > 0 ? s.levels[i] / v : null;
  });
  const levels = [];
  let factor = 1;
  for (let i = 0; i < s.dates.length; i++) {
    if (i && rel[i] > 0 && rel[i - 1] > 0) {
      const jump = Math.log(rel[i] / rel[i - 1]);
      if (Math.abs(jump) > 0.3) factor /= Math.exp(snapSplit(jump));
    }
    levels.push(s.levels[i] * factor);
  }
  return { dates: s.dates, levels };
}

/** Moyenne tronquée : sans le cinquième le plus haut ni le cinquième le plus bas (cours isolés aberrants). */
function trimmedMean(values) {
  const xs = [...values].sort((x, y) => x - y);
  const cut = Math.floor(xs.length / 5);
  const kept = xs.slice(cut, xs.length - cut);
  return kept.reduce((x, y) => x + y, 0) / kept.length;
}

/**
 * Cours de bourse avant la première valeur liquidative, valeurs liquidatives ensuite. Le raccord se fait sur
 * le rapport moyen des deux séries sur 40 séances communes. `navFrom` : première valeur liquidative.
 */
export function spliceNav(market, nav) {
  const navFrom = nav.dates[0];
  const k = market?.dates?.findIndex((d) => d >= navFrom) ?? -1;
  const own = { ...nav, navFrom };
  if (k < 1) return own;
  const common = [];
  for (let i = k; i < market.dates.length && common.length < 40; i++) common.push(Math.log(market.levels[i] / valueAt(nav.dates, nav.levels, market.dates[i])));
  if (common.length < 20) return own;
  const scale = Math.exp(trimmedMean(common));
  return { dates: [...market.dates.slice(0, k), ...nav.dates], levels: [...market.levels.slice(0, k).map((v) => v / scale), ...nav.levels], navFrom, ...(market.repaired && { repaired: market.repaired }) };
}

// Lissage : le cours de clôture (17 h 30 à Paris) et l'indice (clôture de chaque marché, New York compris, au
// change de 16 h à Londres) ne sont pas pris au même moment. D'un jour à l'autre, leur rapport varie de
// 0,3 à 0,5 % sans que l'ETF y soit pour rien. On prend donc la moyenne tronquée du rapport sur 20 séances,
// la même fenêtre au début et à la fin : l'erreur sur un an passe de 0,3 à 0,1 point environ (mesurée face
// aux valeurs liquidatives officielles). Une valeur liquidative est, elle, calculée sur les mêmes cours et
// le même change que l'indice : aucun lissage.
const SMOOTH = 20;
/** Sans valeurs liquidatives : deux fenêtres de lissage entières, une au départ et une à l'arrivée. */
const MIN_SESSIONS = 2 * SMOOTH;
/** Fenêtre de lissage d'une série de cours : 20 séances, un tiers de l'historique au plus pour un ETF récent. */
const smoothWindow = (s) => Math.max(1, Math.min(SMOOTH, Math.floor(s.dates.length / 3)));
/** Position de la dernière séance au plus tard à la date d, ou −1. */
function indexAt(dates, d) {
  let lo = 0;
  let hi = dates.length - 1;
  if (hi < 0 || dates[0] > d) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (dates[mid] <= d) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
/** Une date où les deux séries sont prises aux mêmes cours : valeur liquidative face à l'indice, ou face à une autre. */
const isExact = (a, b, d) => a.navFrom <= d && (b.official || b.navFrom <= d);

const logRatios = new WeakMap();
/**
 * log(ETF / référence) à chaque séance de l'ETF (gardé en mémoire). Valeur liquidative publiée un jour où la
 * référence n'a pas de niveau (férié américain) : ignorée, le change du jour manquerait d'un seul côté.
 */
function ratiosOf(a, b) {
  let byRef = logRatios.get(a);
  if (!byRef) logRatios.set(a, (byRef = new WeakMap()));
  let lr = byRef.get(b);
  if (!lr) {
    lr = a.dates.map((date, i) => {
      const j = indexAt(b.dates, date);
      if (j < 0 || (b.dates[j] !== date && isExact(a, b, date))) return null;
      const vb = b.levels[j];
      return vb > 0 && a.levels[i] > 0 ? Math.log(a.levels[i] / vb) : null;
    });
    byRef.set(b, lr);
  }
  return lr;
}
function smoothedRatio(a, b, d) {
  const lr = ratiosOf(a, b);
  const last = indexAt(a.dates, d);
  if (last < 0) return null;
  const n = isExact(a, b, a.dates[last]) ? 1 : smoothWindow(a);
  const xs = [];
  for (let k = last; k >= 0 && xs.length < n; k--) if (lr[k] !== null) xs.push(lr[k]);
  return xs.length ? Math.exp(trimmedMean(xs)) : null;
}

/**
 * Première date mesurable d'un ETF face à sa référence : toute la fenêtre de lissage derrière elle, pour que
 * le rapport de départ soit aussi sûr que celui d'arrivée.
 */
function firstMeasurable(a, b) {
  const first = Math.max(0, a.dates.findIndex((d) => d >= b.dates[0]));
  if (isExact(a, b, a.dates[first])) return a.dates[first];
  const market = a.dates[Math.min(first + smoothWindow(a) - 1, a.dates.length - 1)];
  // Série de cours très courte avant les valeurs liquidatives : partir de la première d'entre elles.
  return a.navFrom && a.navFrom < market && isExact(a, b, a.navFrom) ? a.navFrom : market;
}

/** Dernière séance où chaque ETF est réellement coté, au plus tard à la dernière date de sa référence. */
function lastCommon(pairs) {
  const max = pairs.map(([a, b]) => [a.dates.at(-1), b.dates.at(-1)].sort()[0]).sort()[0];
  const sets = pairs.map(([a]) => new Set(a.dates.slice(-400)));
  const dates = pairs[0][0].dates;
  for (let i = indexAt(dates, max); i >= 0; i--) if (sets.every((x) => x.has(dates[i]))) return dates[i];
  return max;
}

const STEP_MIN = 0.0025;
/**
 * Sauts d'une séance de la valeur liquidative face à l'indice (XDEM, +0,34 % le 03/04/2018) : [{ date, size }], en %.
 * Seulement là où les deux sont pris aux mêmes cours, pour un saut d'au moins 0,25 % qui reste (médianes des
 * 20 séances d'avant et d'après) et qui dépasse de loin les écarts quotidiens du moment : une panne de cours
 * corrigée ensuite, ou un fonds qui suit un autre indice, n'en est pas un.
 */
export function navSteps(a, b, start, end) {
  if (!a.navFrom) return [];
  const lr = ratiosOf(a, b);
  const median = (xs) => [...xs].sort((x, y) => x - y)[xs.length >> 1];
  const pts = a.dates.map((date, i) => ({ date, v: lr[i] })).filter((p) => p.v !== null && p.date >= start && p.date <= end && isExact(a, b, p.date));
  if (pts.length < 2 * SMOOTH) return [];
  const jumps = pts.map((p, i) => (i ? p.v - pts[i - 1].v : 0));
  const steps = [];
  for (let i = SMOOTH; i <= pts.length - SMOOTH; i++) {
    const j = jumps[i];
    if (Math.abs(j) < STEP_MIN || Math.abs(j) < 10 * median(jumps.slice(Math.max(1, i - 60), i + 60).map(Math.abs))) continue;
    const kept = median(pts.slice(i, i + SMOOTH).map((p) => p.v)) - median(pts.slice(i - SMOOTH, i).map((p) => p.v));
    if (kept / j > 0.7 && kept / j < 1.3) steps.push({ date: pts[i].date, size: round((Math.exp(j) - 1) * 100, 2) });
  }
  return steps;
}

/**
 * Courbe affichée : moyenne glissante centrée de l'écart mensuel (7 mois sur 4 ans et plus, 5 mois
 * dès 18 mois, 3 sinon). La fenêtre se resserre aux bords : le premier point reste 0 et le dernier
 * l'écart réel, seules les vaguelettes (décalage d'horaire, dividendes, fin d'année à levier) partent.
 * `jumps` (cumul des sauts d'une séance à chaque point) : retiré avant le lissage et remis après, pour
 * qu'un saut d'un jour reste une marche au lieu de s'étaler sur sept mois.
 */
export function smoothCurve(raw, jumps = null) {
  const values = jumps ? raw.map((v, i) => (v == null ? null : v - jumps[i])) : raw;
  const n = values.length;
  const h = n >= 48 ? 3 : n >= 18 ? 2 : 1;
  return values.map((v, i) => {
    if (v == null) return null;
    const k = Math.min(h, i, n - 1 - i);
    const xs = values.slice(i - k, i + k + 1).filter((x) => x != null);
    return round(xs.reduce((x, y) => x + y, 0) / xs.length + (jumps ? jumps[i] : 0), 3);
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
  const ratio = r1 / r0; // écart cumulé (1 = aucun écart), mêmes fenêtres au départ et à l'arrivée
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
    yearly.push({ year: y, from, to, partial: from !== `${y - 1}-12-31` || to !== `${y}-12-31`, etf: round(ra, 3), index: round(rb, 3), diff: round((g - 1) * 100, 3) });
  }
  const steps = navSteps(a, b, start, end);
  const jumps = steps.length ? grid.map((d) => steps.reduce((x, s) => (s.date <= d ? x + s.size : x), 0)) : null;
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
    // Écart par an, composé : (1 + diff)^années = écart cumulé. La différence des deux rendements
    // annualisés dépendrait du niveau de l'indice (presque double à +20 %/an) et ne redonnerait pas l'écart total.
    // Moins de 6 mois : pas d'écart annualisé (quelques jours d'écart, annualisés, ne veulent rien dire).
    diff: years >= 0.5 ? round(annualize(ratio, years), 3) : null,
    // Retard continu (%/an) : −ln(écart cumulé)/années, la forme du champ « écart de suivi » du backtest
    // (frais retirés jour après jour) ; à peine différent de l'écart par an.
    drag: years >= 0.5 ? round((-Math.log(ratio) / years) * 100, 3) : null,
    trackingError: sd === null ? null : round(sd * Math.sqrt(12) * 100, 3),
    yearly,
    grid,
    gap,
    trend: smoothCurve(gap, jumps),
    ...(steps.length && { steps }),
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

/** Lignes { date, price } propres à la mesure : triées, sans doublon, sans la séance du jour ni ce qui précède `since`. */
function cleanRows(rows, { since = null, today = null, weekdays = false } = {}) {
  const out = [];
  const sorted = (rows || []).filter((r) => r && r.price > 0 && /^\d{4}-\d{2}-\d{2}$/.test(r.date)).sort((x, y) => (x.date < y.date ? -1 : 1));
  for (const r of sorted) {
    if ((since && r.date < since) || (today && r.date >= today)) continue;
    // justETF répète le dernier cours le week-end.
    if (weekdays && [0, 6].includes(new Date(tOf(r.date)).getUTCDay())) continue;
    if (out.at(-1)?.date === r.date) out[out.length - 1] = r;
    else out.push(r);
  }
  return out;
}

/**
 * etfs : [{ id, label, isin, leverage, rows: [{ date, price }], nav?: [{ date, price, currency }], since?, note?, error? }]
 * (rows : cours de bourse en euros ; nav : valeurs liquidatives officielles, préférées aux cours ; since : date
 * avant laquelle les données ne valent rien) ; benchmark : { id, label, dates, levels, usd? } ou null ;
 * rate : { dates, levels } (€STR, %/an) et usd : { rate, fx } (taux en dollars, dollars pour un euro) pour les ETF à
 * levier et les cotations en dollars ; today : jour en cours, dont la séance n'est pas finie.
 * Renvoie le tableau de comparaison.
 *
 * Chaque ETF est mesuré sur ses propres périodes, face à l'indice (à levier si besoin) :
 * 1, 3, 5 et 10 ans jusqu'à sa dernière date, et depuis son lancement. Les ETF d'une même période
 * se comparent donc entre eux, sans qu'un ETF récent raccourcisse la période des autres.
 * Sans série pour l'indice, la référence est l'ETF qui a l'historique le plus long.
 */
export function trackingReport({ etfs, benchmark = null, rate = null, usd = null, selected = null, lang = 'fr', today = null }) {
  const en = lang === 'en';
  const warnings = [];
  const fx = usd?.fx?.dates?.length ? usd.fx : null;
  const series = etfs.map((e) => {
    const justetf = e.source === 'justetf';
    const all = cleanRows(e.rows);
    const rows = cleanRows(e.rows, { since: e.since, today, weekdays: justetf });
    // justETF complète les jours sans cotation par le cours de la veille : deux cours égaux suffisent.
    const s = dropStale({ dates: rows.map((r) => r.date), levels: rows.map((r) => r.price) }, justetf ? 2 : 5);
    return { ...e, s, price: all.at(-1)?.price ?? null, stale: justetf ? 0 : s.stale, nav: cleanRows(e.nav, { since: e.since, today }) };
  });
  const ok = series.filter((e) => e.s.dates.length >= 2);
  const bench = benchmark?.dates?.length >= 2 ? { ...benchmark, official: true } : null;
  // Sans série d'indice : la référence est un ETF capitalisant (les cours ajustés de Yahoo oublient
  // souvent les dividendes d'un ETF européen distribuant), sans levier, d'au moins 3 ans d'historique,
  // dont les valeurs liquidatives sont connues si possible, puis l'historique le plus long (10 ans suffisent) et le plus gros ; à défaut, celui qui a l'historique le plus long.
  const yearsOf = (e) => (tOf(e.s.dates.at(-1)) - tOf([e.s.dates[0], e.nav[0]?.date || e.s.dates[0]].sort()[0])) / (365.25 * DAY);
  const refScore = (e) => [/^Capitalisation$/i.test(e.distribution || '') ? 0 : 1, (Number(e.leverage) || 1) === 1 ? 0 : 1, yearsOf(e) >= 3 ? 0 : 1, e.nav.length ? 0 : 1, -Math.min(10, Math.floor(yearsOf(e))), -(e.aum ?? 0), e.s.dates[0]];
  const cmp = (x, y) => {
    const a = refScore(x);
    const b = refScore(y);
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    return 0;
  };
  const reference = bench ? null : [...ok].sort(cmp)[0] || null;
  /** Valeurs liquidatives d'un ETF (si connues), précédées de ses cours de bourse. */
  const withNav = (e, market, ref) => {
    const nav = e.nav.length ? navSeries(e.nav, ref, fx) : null;
    return nav ? spliceNav(market, nav) : market;
  };
  if (reference) reference.s = withNav(reference, denseStart(reference.s), reference.s);
  const levCache = new Map();
  const leveraged = (L, base, rule = null) => {
    const key = `${L}|${base}|${rule || ''}`;
    if (!levCache.has(key)) levCache.set(key, { ...(base === 'USD' ? usdLeveragedSeries(bench, L, usd.rate, fx, rule) : leveragedSeries(bench, L, rate, rule)), official: true });
    return levCache.get(key);
  };
  const canUsd = !!(usd?.rate?.dates?.length && (fx || bench?.usd?.length));
  /** Référence d'un ETF : l'indice, à levier si besoin (en euros ou en dollars : celui qui colle le mieux, sauf base imposée). */
  const refFor = (e) => {
    if (!bench) return { ref: reference.s, base: null };
    const L = Number(e.leverage) || 1;
    if (L === 1) return { ref: bench, base: null };
    const forced = e.leverageBase === 'USD' || e.leverageBase === 'EUR' ? e.leverageBase : null;
    if (forced === 'USD' && canUsd) return { ref: leveraged(L, 'USD', e.leverageRule), base: 'USD' };
    if (forced === 'EUR' || !canUsd) return { ref: leveraged(L, 'EUR', e.leverageRule), base: 'EUR' };
    const eur = leveraged(L, 'EUR', e.leverageRule);
    const usdRef = leveraged(L, 'USD', e.leverageRule);
    const ne = dailyNoise(e.s, eur);
    const nu = usdRef ? dailyNoise(e.s, usdRef) : null;
    return nu !== null && ne !== null && nu < ne * 0.9 ? { ref: usdRef, base: 'USD' } : { ref: eur, base: 'EUR' };
  };
  if (bench && ok.some((e) => (Number(e.leverage) || 1) !== 1) && !rate?.dates?.length) {
    warnings.push(en ? 'No €STR series: the leveraged index is rebuilt without financing cost.' : 'Pas de série €STR : l’indice à levier est reconstitué sans coût de financement.');
  }
  // Source en panne : les écarts s'arrêtent avec la série, autant le dire (jusqu'à trois semaines : le rythme
  // normal, mise à jour chaque samedi et une dizaine de jours de retard chez Xtrackers).
  if (bench && today && (tOf(today) - tOf(bench.dates.at(-1))) / DAY > 21) {
    const end = bench.dates.at(-1).split('-').reverse().join('/');
    warnings.push(en ? `The ${bench.label} series stops on ${bench.dates.at(-1)} (its source has no newer levels): gaps are measured up to that date.` : `La série ${bench.label} s’arrête au ${end} (sa source n’a rien de plus récent) : les écarts sont mesurés jusqu’à cette date.`);
  }
  if (bench && !bench.usd?.length && ok.some((e) => (Number(e.leverage) || 1) !== 1 && e.leverageBase === 'USD')) {
    warnings.push(en ? 'No official dollar levels for this index: the gap of the ETFs leveraged in dollars can be off by a point a year.' : 'Pas de niveaux officiels en dollars pour cet indice : l’écart des ETF à levier en dollars peut être faux d’un point par an.');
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
    if (e.price > 0) base.price = round(e.price, 4);
    if (e.error && e.s.dates.length < 2) return { ...base, error: e.error };
    if (e.s.dates.length < 2) return { ...base, error: en ? 'No price history.' : 'Pas d’historique de cours.' };
    const out = { ...base, first: e.s.dates[0], last: e.s.dates.at(-1), basis: 'market', periods: {} };
    if (!bench && e === reference) {
      const r = { ...out, ...(e.s.navFrom && { basis: 'nav', navFrom: e.s.navFrom, navIssuer: e.navIssuer || null }), reference: true };
      Object.defineProperty(r, '_s', { value: e.s, enumerable: false });
      Object.defineProperty(r, '_ref', { value: e.s, enumerable: false });
      return r;
    }
    const { ref, base: levBase } = refFor(e);
    if (levBase) out.leverageBase = levBase;
    const fixed = withNav(e, repairJumps(denseStart(e.s), ref, e.leverage, fx), ref);
    e.s = fixed;
    // Cours de bourse seuls et cotation trop récente : le bruit d'un jour dépasse de loin l'écart à mesurer.
    if (fixed.dates.length < (fixed.navFrom ? 2 : MIN_SESSIONS)) return { ...out, error: en ? `Fewer than ${MIN_SESSIONS} trading days of prices: too early to measure.` : `Moins de ${MIN_SESSIONS} séances de cours : trop tôt pour mesurer.` };
    // Premier cours retenu pour l'analyse (première cotation connue, après nettoyage).
    out.first = fixed.dates[0];
    out.last = fixed.dates.at(-1);
    if (fixed.navFrom) Object.assign(out, { basis: 'nav', navFrom: fixed.navFrom, navIssuer: e.navIssuer || null });
    if (fixed.repaired) out.repaired = fixed.repaired;
    Object.defineProperty(out, '_s', { value: fixed, enumerable: false });
    Object.defineProperty(out, '_ref', { value: ref, enumerable: false });
    if (!(fixed.dates.at(-1) > ref.dates[0] && ref.dates.at(-1) > fixed.dates[0])) return { ...out, error: en ? 'No period in common with the index.' : 'Aucune période commune avec l’indice.' };
    const start = firstMeasurable(fixed, ref);
    const end = lastCommon([[fixed, ref]]);
    if (!(start < end)) return { ...out, error: en ? 'No period in common with the index.' : 'Aucune période commune avec l’indice.' };
    const own = compare(e.s, ref, start, end);
    if (own) out.own = own;
    for (const n of PERIODS) {
      const from = minusYears(end, n);
      if (covers(start, from)) out.periods[n] = pickOf(compare(e.s, ref, [from, start].sort().at(-1), end));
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
    // Seule, la référence n'a rien à mesurer ; avec d'autres, elle ne limite pas leur départ plus que ses cours.
    const start = sel.map((r) => (r.reference ? r._s.dates[0] : firstMeasurable(r._s, r._ref))).sort().at(-1);
    const end = lastCommon(sel.map((r) => [r._s, r._ref]));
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
  // Particularité d'un ETF (indice suivi qui a changé...) : dite quand il est sélectionné.
  for (const r of sel) {
    const note = etfs.find((e) => e.id === r.id)?.note;
    if (note) warnings.push(en ? note.en : note.fr);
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
  fetchNav = (isin, issuer) => (issuer === 'Xtrackers' ? xtrackersEtfNav(isin) : amundiEtfNav(isin)),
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

  /**
   * Valeurs liquidatives officielles d'un ETF Amundi ou Xtrackers capitalisant (une part distribuante perd ses dividendes),
   * ou null. Le service muet : celles de la veille si on les a, et nouvel essai après une demi-heure.
   */
  const navCache = new Map(); // isin → { day, retryAt, rows }
  async function officialNav(isin, names, distribution) {
    const issuer = navIssuer(names);
    if (!isin || !issuer) return null;
    const day = parisDay(now());
    const hit = navCache.get(isin);
    if (hit && (hit.day === day || now().getTime() < hit.retryAt)) return hit.rows;
    try {
      const nav = await fetchNav(isin, issuer);
      const ok = nav?.rows?.length >= 2 && (nav.accumulating ?? /^Capitalisation$/i.test(distribution || ''));
      const rows = ok ? nav.rows : null;
      navCache.set(isin, { day, retryAt: 0, rows });
      return rows;
    } catch {
      navCache.set(isin, { day: hit?.day ?? null, retryAt: now().getTime() + 30 * 60000, rows: hit?.rows ?? null });
      return hit?.rows ?? null;
    }
  }

  const yahooSeries = async (symbol) => {
    const rows = await daily(`raw:${symbol}`, () => fetchRaw(symbol, '1999-01-01')).catch(() => null);
    return rows?.length ? { dates: rows.map((r) => r.date), levels: rows.map((r) => r.price) } : null;
  };
  /**
   * Taux au jour le jour en dollars et EUR/USD : ceux des séries du backtest (change du fixing MSCI, au
   * niveau que donne le S&P 500, dont les deux séries sont à la même base) ; Yahoo sans elles.
   */
  async function usdData() {
    const own = rescaleFx(fixingFx(readBench('msci_usa')), fixingFx(readBench('sp500')));
    const [fx, rate] = await Promise.all([own || yahooSeries('EURUSD=X'), readBench(USD_RATE.id) || yahooSeries('^IRX')]);
    return fx || rate ? { fx, rate } : null;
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
      out.push({ id: key, isin: isin || null, label: p.label || isin, symbol: p.quoteSymbol || null, leverage: lev ? lev.leverage : Number(p.leverage) || 1, ...(lev?.leverageBase && { leverageBase: lev.leverageBase }), ...(lev?.leverageRule && { leverageRule: lev.leverageRule }), mine: held, sold: !held, envelopes: held && p.envelope ? [p.envelope] : [] });
    }
    for (const x of await defaults(indexKey)) {
      const row = out.find((r) => r.id === x.isin);
      if (row) {
        Object.assign(row, { listed: true, yahoo: x.yahoo || null, pea: x.pea ?? null, ter: x.ter ?? null, leverageBase: x.leverageBase || null, leverageRule: x.leverageRule || null, since: x.since || null, note: x.note || null });
        continue;
      }
      seen.add(x.isin);
      out.push({ id: x.isin, isin: x.isin, label: x.name || x.isin, symbol: null, yahoo: x.yahoo || null, pea: x.pea ?? null, ter: x.ter ?? null, leverage: Number(x.leverage) || 1, leverageBase: x.leverageBase || null, leverageRule: x.leverageRule || null, since: x.since || null, note: x.note || null, listed: true, envelopes: [] });
    }
    for (const x of extras(indexKey)) {
      // Un ETF de la liste ajouté par l'utilisateur : épinglé (toujours affiché).
      if (seen.has(x.isin)) {
        const row = out.find((r) => r.id === x.isin);
        if (row && !row.mine) row.extra = true;
        continue;
      }
      seen.add(x.isin);
      out.push({ id: x.isin, isin: x.isin, label: x.label || x.isin, symbol: null, leverage: lev ? lev.leverage : Number(x.leverage) || 1, ...(lev?.leverageBase && { leverageBase: lev.leverageBase }), ...(lev?.leverageRule && { leverageRule: lev.leverageRule }), extra: true, envelopes: [] });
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
        // Base du levier : celle du catalogue, sinon celle qui colle le mieux au jour le jour. Pas la devise
        // du fonds : la part LQQ est en euros, son indice à levier en dollars.
        const leverageBase = e.leverageBase || null;
        const label = e.extra && info?.name && e.label === e.isin ? info.name : e.label;
        try {
          const [got, nav] = await Promise.all([prices(e, info), officialNav(e.isin, `${e.label} ${info?.name || ''}`, info?.distribution)]);
          if (!got.rows.length) return { ...e, ...card, label, leverage, leverageBase, symbol: got.symbol, rows: [], error: lang === 'en' ? 'No price history.' : 'Pas d’historique de cours.' };
          const currency = info?.listings?.find((l) => l.yahoo === got.symbol)?.currency || (got.source === 'justetf' ? 'EUR' : quoteCurrency(got.symbol));
          return { ...e, ...card, label, leverage, leverageBase, symbol: got.symbol, source: got.source, currency, rows: got.rows, nav, navIssuer: navIssuer(`${e.label} ${info?.name || ''}`) };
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
      const benchmark = raw ? { id: benchKey, label: meta.label, dates: raw.dates, levels: raw.levels, usd: raw.usd || null } : null;
      const rate = readBench(RATE.id);
      // EUR/USD et taux en dollars : indices à levier en dollars, cotations et valeurs liquidatives en dollars.
      const usd = await usdData();
      return { indexKey, benchmarkKey: benchKey, ...(lev && { leveraged: { base: lev.base, leverage: lev.leverage } }), hasSeries: !!meta, ...trackingReport({ etfs, benchmark, rate, usd, selected, lang, today: parisDay(now()) }) };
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
