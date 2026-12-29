// Séries quotidiennes du backtest : niveaux de clôture en euros depuis 1999,
// importés automatiquement au premier démarrage dans WEALTH_LENS_DATA_DIR/backtest/
// et mis à jour chaque semaine par le scheduler Node (ou `node src/cli.js backtest-data`).
//
// Sources :
// - indices MSCI : niveaux « net » (dividendes nets réinvestis) en euros, outil public MSCI
//   (app2.msci.com getLevelDataForGraph, fréquence quotidienne). MSCI peut refuser un serveur (HTTP 403) :
//   la série se prolonge alors avec les niveaux officiels en dollars de la fiche de l'ETF Xtrackers qui suit
//   le même indice (même base, une semaine de retard environ), convertis au change du fixing de MSCI ;
// - Nasdaq-100 et S&P 500 (indices hors MSCI) : Yahoo Finance en dollars, dividendes nets (S&P 500 :
//   cours + 70 % du dividende du rendement global ; Nasdaq-100 : cours + dividende net estimé par
//   année), convertis en euros au change implicite de MSCI (fixing de 16 h à Londres, celui des
//   valeurs liquidatives des ETF ; à défaut, cours de référence BCE de 14 h 15) ;
// - taux au jour le jour en euros (coût de financement du levier, taux sans risque du ratio de
//   Sharpe) : EONIA jusqu'au 30/09/2019 puis €STR, BCE ;
// - taux au jour le jour en dollars (indices à levier en dollars) : Fed funds effectif puis SOFR depuis
//   le 02/04/2018, Fed de New York ; à défaut, bons du Trésor à 13 semaines (^IRX, Yahoo).
//
// Format d'un fichier : { id, label, kind, currency, variant, source, updated, dates: [...], levels: [...],
// usd: [...] } (levels en euros ; usd = le même indice en dollars, aux mêmes dates ; leur rapport donne le
// change du fixing de l'indice. Taux : levels = taux annuel en %).

import fs from 'node:fs';
import path from 'node:path';

import { defaultBacktestDir, PROJECT_ROOT } from './data-dir.js';
import { xtrackersIndex } from './xtrackers.js';

export const BACKTEST_DIR = defaultBacktestDir();
export const FIRST_DATE = '1998-12-31';

const MSCI_URL = 'https://app2.msci.com/products/service/index/indexmaster/getLevelDataForGraph';
const YAHOO = 'https://query2.finance.yahoo.com';
const ECB = 'https://data-api.ecb.europa.eu/service/data';
const NY_FED = 'https://markets.newyorkfed.org/api/rates';
const SOFR_START = '2018-04-02';
const UA = { 'User-Agent': 'Mozilla/5.0 (WealthLens)', Accept: 'application/json, text/csv;q=0.9, */*;q=0.8' };

// Séries proposées dans la page, dans l'ordre d'affichage.
export const SERIES = [
  { id: 'msci_world', label: 'MSCI World', kind: 'msci', code: '990100', yield: 1.1, xtrackers: { isin: 'LU0274208692', index: /^MSCI Total Return Net World Index \(USD\)/ } },
  { id: 'msci_acwi', label: 'MSCI ACWI', kind: 'msci', code: '892400', yield: 1.2, xtrackers: { isin: 'LU2903252349', index: /^MSCI ACWI Index \(USD\)/ } },
  { id: 'msci_usa', label: 'MSCI USA', kind: 'msci', code: '984000', yield: 0.9, xtrackers: { isin: 'LU0274210672', index: /^MSCI Total Return Net USA Index \(USD\)/ } },
  { id: 'msci_europe', label: 'MSCI Europe', kind: 'msci', code: '990500', yield: 2.0 },
  { id: 'msci_em', label: 'MSCI Emerging Markets', kind: 'msci', code: '891800', yield: 1.4, xtrackers: { isin: 'LU0292107645', index: /^MSCI Total Return Net Emerging Markets Index \(USD\)/ } },
  { id: 'msci_world_momentum', label: 'MSCI World Momentum', kind: 'msci', code: '703755', xtrackers: { isin: 'IE00BL25JP72', index: /^MSCI World Momentum Index \(USD\)/ } },
  { id: 'msci_world_quality', label: 'MSCI World Quality', kind: 'msci', code: '702787' },
  // Yahoo n'a pas l'historique du Nasdaq-100 rendement global (^XNDX) : cours + dividende net estimé, par
  // année (écart arrondi entre l'indice net de référence publié par iShares pour son ETF et le cours).
  {
    id: 'nasdaq100', label: 'Nasdaq-100', kind: 'yahoo', price: '^NDX', yield: 0.6,
    yields: { 2012: 0.9, 2013: 1, 2014: 0.9, 2015: 0.85, 2016: 0.9, 2017: 0.75, 2018: 0.75, 2019: 0.75, 2020: 0.6, 2021: 0.5, 2022: 0.6, 2023: 0.6, 2024: 0.55, 2025: 0.5, 2026: 0.45 },
  },
  // Dividende net = 70 % du dividende (retenue de 30 % de l'indice S&P 500 Net TR, que suivent les ETF).
  { id: 'sp500', label: 'S&P 500', kind: 'yahoo', total: '^SP500TR', price: '^GSPC', keep: 0.7 },
];
// ETF Xtrackers sur le MSCI ACWI ×2 « Select » en euros : son indice donne le change du fixing (xtrackersFixing).
const ACWI_X2 = { isin: 'LU3386643970', index: /^MSCI ACWI Leveraged 2x Select Index Daily \(EUR\)/ };
export const RATE = { id: 'eur_rate', label: 'Taux au jour le jour en euros (EONIA puis €STR)', kind: 'rate' };
export const USD_RATE = { id: 'usd_rate', label: 'Taux au jour le jour en dollars (Fed funds puis SOFR)', kind: 'rate' };

const isoOfYmd = (n) => {
  const s = String(n);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
};
const ymdOfIso = (d) => d.replaceAll('-', '');
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, { json = true, tries = 3 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} pour ${url}`), { status: res.status });
      return json ? await res.json() : await res.text();
    } catch (e) {
      last = e;
      // Refus du serveur : insister n'y change rien.
      if ([401, 403, 404, 410].includes(e.status)) break;
      await sleep(1500 * (i + 1));
    }
  }
  throw last;
}

/** Points { date, level } de la réponse MSCI (cherche le tableau de niveaux où qu'il soit). */
export function parseMsciLevels(data) {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) {
      for (const x of v) {
        if (x && typeof x === 'object' && 'calc_date' in x && 'level_eod' in x) {
          const level = Number(x.level_eod);
          if (Number.isFinite(level) && level > 0) out.push({ date: isoOfYmd(x.calc_date), level });
        } else walk(x);
      }
    } else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x);
  };
  walk(data);
  return out;
}

async function msciDaily(code, from, to, currency = 'EUR', variant = 'NETR') {
  // Par tranches de 5 ans : l'outil MSCI limite la taille des réponses quotidiennes.
  const points = [];
  for (let start = from; start <= to; ) {
    const end = [addDays(start, 5 * 365), to].sort()[0];
    const url = `${MSCI_URL}?currency_symbol=${currency}&index_variant=${variant}&start_date=${ymdOfIso(start)}&end_date=${ymdOfIso(end)}&data_frequency=DAILY&index_codes=${code}`;
    points.push(...parseMsciLevels(await get(url)));
    start = addDays(end, 1);
    await sleep(400);
  }
  return points;
}

async function yahooDaily(symbol, from) {
  const p1 = Math.floor(Date.parse(`${from}T00:00:00Z`) / 1000);
  const data = await get(`${YAHOO}/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${p1}&period2=${Math.floor(Date.now() / 1000)}&interval=1d`);
  const r = data.chart?.result?.[0];
  if (!r) return [];
  const closes = r.indicators?.adjclose?.[0]?.adjclose || r.indicators?.quote?.[0]?.close || [];
  const out = [];
  const now = today();
  (r.timestamp || []).forEach((t, i) => {
    // Séance du jour : New York n'a peut-être pas clôturé, elle sera prise à la mise à jour suivante.
    if (new Date(t * 1000).toISOString().slice(0, 10) >= now) return;
    // Clôture américaine : le jour de bourse est celui de New York (horodatage ~14 h 30 UTC).
    if (closes[i] > 0) out.push({ date: new Date(t * 1000).toISOString().slice(0, 10), level: closes[i] });
  });
  return out;
}

/** Lignes { date, value } d'une réponse CSV de l'API de la BCE (format csvdata). */
export function parseEcbCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const head = lines.shift().split(',');
  const iDate = head.indexOf('TIME_PERIOD');
  const iVal = head.indexOf('OBS_VALUE');
  const out = [];
  for (const l of lines) {
    const c = l.split(',');
    const v = Number(c[iVal]);
    if (c[iDate] && c[iVal] !== '' && Number.isFinite(v)) out.push({ date: c[iDate], value: v });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

const ecb = async (key, from) => parseEcbCsv(await get(`${ECB}/${key}?format=csvdata&startPeriod=${from}`, { json: false }));

/** Valeur connue à chaque date (dernière valeur publiée à cette date ou avant). */
export function asOf(rows, dates, field = 'value') {
  const out = [];
  let j = 0;
  let last = null;
  for (const d of dates) {
    while (j < rows.length && rows[j].date <= d) last = rows[j++][field];
    out.push(last);
  }
  return out;
}

/**
 * Ajoute à une série de cours un dividende net réinvesti au fil des jours (taux annuel en %).
 * byYear : { année: taux } pour les années connues, yieldPct sinon.
 */
export function withYield(points, yieldPct, byYear = null) {
  let growth = 1;
  return points.map((p, i) => {
    if (i) {
      const days = (Date.parse(`${p.date}T00:00:00Z`) - Date.parse(`${points[i - 1].date}T00:00:00Z`)) / 86400000;
      growth *= (1 + (byYear?.[p.date.slice(0, 4)] ?? yieldPct) / 100) ** (days / 365.25);
    }
    return { date: p.date, level: p.level * growth };
  });
}

/**
 * Rendement global net : chaque jour, le cours plus la part `keep` du dividende (écart entre le rendement
 * global brut et le cours). Dates communes aux deux séries.
 */
export function netOfTax(total, price, keep) {
  const px = new Map(price.map((p) => [p.date, p.level]));
  const out = [];
  let prev = null;
  let level = 0;
  for (const t of total) {
    const p = px.get(t.date);
    if (!(p > 0)) continue;
    const pr = prev ? p / prev.price - 1 : 0;
    level = prev ? level * (1 + pr + keep * (t.level / prev.total - 1 - pr)) : t.level;
    out.push({ date: t.date, level });
    prev = { price: p, total: t.level };
  }
  return out;
}

/**
 * Raccorde une série de rendement global (total) à une série de cours plus ancienne (price) :
 * avant le premier point de total, on reprend les variations de price.
 */
export function splice(total, price) {
  if (!total.length) return price;
  if (!price.length || price[0].date >= total[0].date) return total;
  const first = total[0];
  const anchor = price.find((p) => p.date >= first.date);
  if (!anchor) return total;
  const k = first.level / anchor.level;
  return [...price.filter((p) => p.date < first.date).map((p) => ({ date: p.date, level: p.level * k })), ...total];
}

/**
 * Euros pour un dollar au fixing des indices MSCI (WM/Refinitiv, 16 h à Londres) : rapport des niveaux en
 * euros et en dollars d'une même série, remis à l'échelle du cours BCE (les deux bases MSCI diffèrent).
 * null sans série en dollars.
 */
export function impliedFx(series, ecbRows) {
  if (!series?.usd?.length || !ecbRows?.length) return null;
  const rows = series.dates.map((date, i) => ({ date, value: series.usd[i] > 0 ? series.levels[i] / series.usd[i] : null })).filter((r) => r.value > 0);
  const ref = asOf(ecbRows, rows.map((r) => r.date));
  const ratios = rows.map((r, i) => (ref[i] > 0 ? 1 / ref[i] / r.value : null)).filter(Boolean).sort((a, b) => a - b);
  if (!ratios.length) return null;
  const k = ratios[ratios.length >> 1];
  return rows.map((r) => ({ date: r.date, value: r.value * k }));
}

async function usdSeriesInEur(spec, from, dir, msciRefused = false) {
  const total = spec.total ? await yahooDaily(spec.total, from).catch(() => []) : [];
  const price = await yahooDaily(spec.price, from);
  const usd = total.length ? splice(spec.keep ? netOfTax(total, price, spec.keep) : total, price) : spec.yield ? withYield(price, spec.yield, spec.yields) : price;
  const ecbRows = await ecb('EXR/D.USD.EUR.SP00.A', addDays(from, -10)); // dollars pour un euro
  const fixing = impliedFx(readSeries('msci_usa', dir), ecbRows);
  const dates = usd.map((p) => p.date);
  const wm = new Map((fixing || []).map((r) => [r.date, r.value]));
  const bce = asOf(ecbRows, dates).map((v) => (v > 0 ? 1 / v : null));
  // Séances que le fixing MSCI ne couvre pas encore : laissées pour la mise à jour suivante, sauf si la
  // série MSCI a plus de 10 jours de retard ou que MSCI refuse ce serveur (cours BCE). Séance sans fixing au
  // milieu (Xtrackers ne publie rien les jours fériés du Luxembourg) : omise, le change de la veille la
  // fausserait de 0,5 % ou plus. Avant le premier fixing : cours BCE.
  const lastFixing = fixing?.at(-1)?.date;
  const late = fixing && dates.length && (msciRefused || dates.at(-1) > addDays(lastFixing, 10));
  const rate = (i) => (!fixing || (late && dates[i] > lastFixing) ? bce[i] : dates[i] > lastFixing ? null : wm.get(dates[i]) ?? (dates[i] < fixing[0].date ? bce[i] : null));
  const variant = total.length
    ? `rendement global ${spec.keep ? `net (${Math.round(spec.keep * 100)} % des dividendes réinvestis)` : '(dividendes réinvestis)'}${total[0].date > usd[0]?.date ? `, cours seul avant le ${total[0].date}` : ''}`
    : spec.yield ? `cours + dividende net estimé (${spec.yields ? 'taux de chaque année' : `${String(spec.yield).replace('.', ',')} %/an`})` : 'cours seul (hors dividendes)';
  return {
    variant,
    source: `Yahoo Finance (${[total.length && spec.total, spec.price].filter(Boolean).join(', ')}) en dollars, converti au ${fixing ? 'change implicite de MSCI (fixing de 16 h à Londres)' : 'cours de référence BCE'}`,
    points: usd.map((p, i) => (rate(i) ? { date: p.date, level: p.level * rate(i) } : null)).filter(Boolean),
    usd: usd.filter((_, i) => rate(i)),
  };
}

async function eurRate(from) {
  const eonia = await ecb('EON/D.EONIA_TO.RATE', from);
  const estr = await ecb('EST/B.EU000A2X2A25.WT', '2019-10-01');
  const switchDate = estr[0]?.date || '9999';
  return [...eonia.filter((r) => r.date < switchDate), ...estr].map((r) => ({ date: r.date, level: r.value }));
}

/** Lignes { date, level } d'une réponse de la Fed de New York ({ refRates: [{ effectiveDate, percentRate }] }). */
export function parseNyFed(data) {
  return (data?.refRates || [])
    .map((r) => ({ date: r?.effectiveDate, level: Number(r?.percentRate) }))
    .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date || '') && Number.isFinite(r.level))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** Taux au jour le jour en dollars : { points, official } (official : false si la Fed n'a pas répondu, repli sur ^IRX). */
async function usdRate(from) {
  const nyFed = async (path, start) => parseNyFed(await get(`${NY_FED}/${path}/search.json?startDate=${start}&endDate=${today()}&type=rate`));
  const tbill = await yahooDaily('^IRX', from).catch(() => []);
  let fed = [];
  try {
    const sofr = await nyFed('secured/sofr', from > SOFR_START ? from : SOFR_START);
    const effr = from < SOFR_START ? await nyFed('unsecured/effr', from) : [];
    if (sofr.length) fed = [...effr.filter((r) => r.date < sofr[0].date), ...sofr];
  } catch {
    fed = [];
  }
  return { points: [...tbill.filter((r) => !fed.length || r.date < fed[0].date), ...fed], official: fed.length > 0 };
}

export const filePath = (id, dir = defaultBacktestDir()) => path.join(dir, `${id}.json`);

export function readSeries(id, dir = defaultBacktestDir()) {
  try {
    return JSON.parse(fs.readFileSync(filePath(id, dir), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Derive monthly end-of-month MSCI World net levels (from `startMonth` onward)
 * directly from the locally downloaded daily `msci_world` series so no MSCI
 * dataset ever needs to be bundled inside the Git repository.
 */
export function deriveMsciMonthly(series, { startMonth = '2000-12' } = {}) {
  const dates = series?.dates;
  const levels = series?.levels;
  if (!Array.isArray(dates) || !Array.isArray(levels) || !dates.length) return null;
  const byMonth = new Map();
  for (let i = 0; i < dates.length; i++) {
    const d = String(dates[i] || '');
    const v = Number(levels[i]);
    if (d.length < 7 || !Number.isFinite(v) || v <= 0) continue;
    const ym = d.slice(0, 7);
    if (ym < startMonth) continue;
    byMonth.set(ym, round(v, 2));
  }
  const months = [...byMonth.keys()].sort();
  if (!months.length) return null;
  return {
    index: 'MSCI World',
    variant: 'net (dividendes réinvestis)',
    currency: 'EUR',
    source: 'MSCI, niveaux de fin de mois dérivés de la série quotidienne locale (code 990100)',
    start: months[0],
    end: months[months.length - 1],
    levels: months.map((m) => byMonth.get(m)),
  };
}

/** Read locally derived monthly MSCI World levels (falls back to on-the-fly derivation or manual data/ override). */
export function readMsciMonthly(dir = defaultBacktestDir()) {
  if (dir) {
    try {
      const f = path.join(dir, 'msci-world-eur-net-monthly.json');
      if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch { /* fall through */ }
    const daily = readSeries('msci_world', dir);
    if (daily) {
      const derived = deriveMsciMonthly(daily);
      if (derived) return derived;
    }
  }
  try {
    const legacy = path.join(PROJECT_ROOT, 'data', 'msci-world-eur-net-monthly.json');
    if (fs.existsSync(legacy)) return JSON.parse(fs.readFileSync(legacy, 'utf8'));
  } catch { /* absent */ }
  return null;
}

/** Returns true when the backtest directory contains a valid manifest, EUR rate, and at least one index series. */
export function isBacktestHydrated(dir = defaultBacktestDir()) {
  if (!dir) return false;
  try {
    const manifestPath = path.join(dir, 'index.json');
    if (!fs.existsSync(manifestPath)) return false;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const series = Array.isArray(manifest?.series) ? manifest.series : [];
    const hasRate = series.some((s) => s.id === RATE.id) && fs.existsSync(filePath(RATE.id, dir));
    const hasIndex = series.some((s) => s.kind !== 'rate' && fs.existsSync(filePath(s.id, dir)));
    return hasRate && hasIndex;
  } catch {
    return false;
  }
}

/** Fusionne d'anciens points et de nouveaux (les nouveaux l'emportent à date égale). */
export function mergePoints(old, fresh) {
  const map = new Map();
  for (const p of old) map.set(p.date, p.level);
  for (const p of fresh) map.set(p.date, p.level);
  return [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, level]) => ({ date, level }));
}

const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

/** Série à compléter après une mise à jour de l'app : niveaux en dollars absents, ou taux en dollars absent. */
export function backtestNeedsUpgrade(dir = defaultBacktestDir()) {
  if (!isBacktestHydrated(dir)) return false;
  if (!fs.existsSync(filePath(USD_RATE.id, dir))) return true;
  return SERIES.some((spec) => {
    const s = readSeries(spec.id, dir);
    return s && !s.usd?.length;
  });
}

function toFile(spec, extra, points, usdPoints = null) {
  const usd = usdPoints?.length ? new Map(usdPoints.map((p) => [p.date, p.level])) : null;
  return {
    id: spec.id,
    label: spec.label,
    kind: spec.kind,
    currency: 'EUR',
    variant: extra.variant,
    source: extra.source,
    updated: today(),
    dates: points.map((p) => p.date),
    levels: points.map((p) => round(p.level, spec.kind === 'rate' ? 4 : 6)),
    ...(usd && { usd: points.map((p) => (usd.has(p.date) ? round(usd.get(p.date), 6) : null)) }),
  };
}

/** Niveaux nets d'un indice MSCI dans une devise ; premier téléchargement : complété avant fin 2000. */
async function msciNet(spec, from, currency, first) {
  let points = await msciDaily(spec.code, from, today(), currency);
  let estimatedBefore = null;
  // L'outil MSCI ne donne les niveaux quotidiens « net » qu'à partir du 29/12/2000 pour les grands
  // indices : avant, on reprend l'indice de cours quotidien (disponible depuis 1998) en ajoutant un
  // dividende net estimé, réinvesti au fil des jours.
  const firstNet = points[0]?.date;
  if (first && firstNet && firstNet > addDays(FIRST_DATE, 10)) {
    const price = await msciDaily(spec.code, FIRST_DATE, addDays(firstNet, 10), currency, 'STRD');
    points = splice(points, withYield(price, spec.yield || 1));
    if (points[0].date < firstNet) estimatedBefore = firstNet;
  }
  return { points, estimatedBefore };
}

/**
 * Niveaux en euros d'un indice d'après ceux de sa version ×2 « Select » de MSCI (règle : leveragedSeries dans
 * tracking-difference.js), résolue jour par jour. known : Map des niveaux en euros déjà connus, deux séances au
 * moins au début de `x2` ; rate : €STR [{ date, level }]. Renvoie une Map, dates de x2.
 */
export function unlever(x2, known, rate, leverage = 2) {
  const out = new Map();
  let rf = rate[0]?.level ?? 0;
  let j = 0;
  for (let i = 0; i < x2.length; i++) {
    const { date, level } = x2[i];
    const [p, q] = [x2[i - 1], x2[i - 2]];
    if (p) while (j < rate.length && rate[j].date < p.date) rf = rate[j++].level;
    if (known.get(date) > 0) {
      out.set(date, known.get(date));
      continue;
    }
    if (!(out.get(p?.date) > 0 && out.get(q?.date) > 0)) continue;
    const g = (leverage * out.get(p.date)) / out.get(q.date) / (p.level / q.level);
    const cost = ((1 - g) * (rf / 100) * (Date.parse(date) - Date.parse(p.date))) / 86400000 / 360;
    out.set(date, out.get(p.date) * (1 + (level / p.level - 1 - cost) / g));
  }
  return out;
}

/**
 * Euros pour un dollar au fixing de MSCI (à une constante près), jour par jour : MSCI ACWI en euros, tiré de sa
 * version ×2 en euros, sur MSCI ACWI en dollars. Les deux sont publiés par Xtrackers.
 */
async function xtrackersFixing(dir, charts) {
  const acwi = SERIES.find((s) => s.id === 'msci_acwi');
  const old = readSeries(acwi.id, dir);
  if (!old) return new Map();
  const [x2, usd, rate] = await Promise.all([charts(ACWI_X2), charts(acwi.xtrackers), eurRate(addDays(old.dates.at(-1), -60))]);
  const eur = unlever(x2, new Map(old.dates.map((d, i) => [d, old.levels[i]])), rate);
  return new Map(usd.filter((p) => eur.has(p.date)).map((p) => [p.date, eur.get(p.date) / p.level]));
}

/**
 * MSCI refuse ce serveur : série MSCI déjà enregistrée, complétée avec les niveaux officiels en dollars que publie
 * Xtrackers. Aux dates connues, ils remplissent `usd` (avant le premier, `usdEstimatedBefore` : niveaux en euros au
 * cours BCE, remis à la même échelle) ; aux dates suivantes, ils prolongent la série (`extendedFrom`), convertis au
 * change du fixing. Renvoie la série, ou null s'il n'y a rien de nouveau.
 */
async function xtrackersUpdate(spec, old, dir, charts, fixing) {
  const points = await charts(spec.xtrackers);
  if (!points.length) throw new Error(`indice absent de la fiche Xtrackers ${spec.xtrackers.isin}`);
  const official = new Map(points.map((p) => [p.date, p.level]));
  const usd = old.dates.map((d, i) => (old.usd?.[i] > 0 ? old.usd[i] : official.has(d) ? round(official.get(d), 6) : null));
  const out = { ...old, dates: [...old.dates], levels: [...old.levels], usd };
  const median = (xs) => xs.filter((x) => x > 0).sort((x, y) => x - y)[xs.filter((x) => x > 0).length >> 1];
  const first = usd.findIndex((v) => v > 0);
  if (first > 0) {
    const ecbRates = asOf(await ecb('EXR/D.USD.EUR.SP00.A', addDays(old.dates[0], -10)), old.dates);
    const k = median(usd.map((v, i) => (v > 0 && ecbRates[i] > 0 ? v / (old.levels[i] * ecbRates[i]) : 0)));
    if (k) {
      out.usdEstimatedBefore = old.dates[first];
      for (let i = 0; i < first; i++) if (ecbRates[i] > 0) usd[i] = round(old.levels[i] * ecbRates[i] * k, 6);
    }
  }
  const last = old.dates.at(-1);
  const news = points.filter((p) => p.date > last);
  if (news.length) {
    const fx = await fixing();
    const k = median(old.dates.map((d, i) => (usd[i] > 0 && fx.has(d) ? old.levels[i] / usd[i] / fx.get(d) : 0)));
    for (const p of k ? news : []) {
      if (!fx.has(p.date)) break; // pas de trou : la suite à la prochaine mise à jour
      out.dates.push(p.date);
      out.levels.push(round(p.level * fx.get(p.date) * k, 6));
      usd.push(round(p.level, 6));
    }
  }
  const added = out.dates.length - old.dates.length;
  if (added) {
    out.updated = today();
    if (!old.extendedFrom) Object.assign(out, { extendedFrom: out.dates[old.dates.length], source: `${old.source || 'MSCI'} ; depuis le ${out.dates[old.dates.length]}, niveaux officiels publiés par Xtrackers` });
  }
  return added || usd.some((v, i) => v > 0 && !(old.usd?.[i] > 0)) ? out : null;
}

/**
 * Met à jour chaque série (complète la fin, ou télécharge tout la première fois).
 * Renvoie un résumé par série. `only` limite à certaines séries ; `full` retélécharge tout.
 */
export async function updateBacktestData({ dir = defaultBacktestDir(), only = null, full = false, dryRun = false, log = console.error } = {}) {
  if (!dryRun) fs.mkdirSync(dir, { recursive: true });
  const results = [];
  let msciRefused = null; // MSCI refuse ce serveur : une seule demande, pas une par série
  const memo = new Map(); // fiches Xtrackers et change du fixing : une fois par mise à jour
  const once = (key, fn) => memo.get(key) || memo.set(key, fn()).get(key);
  const charts = (x) => once(x.isin, () => xtrackersIndex(x.isin, x.index));
  const fixing = () => once('fixing', () => xtrackersFixing(dir, charts));
  for (const spec of [...SERIES, RATE, USD_RATE]) {
    if (only && !only.includes(spec.id)) continue;
    const old = full ? null : readSeries(spec.id, dir);
    const oldPoints = old ? old.dates.map((date, i) => ({ date, level: old.levels[i] })) : [];
    // Niveaux en dollars estimés faute de MSCI : tout reprendre dès qu'il répond.
    const oldUsd = old?.usd && !old.usdEstimatedBefore ? old.dates.map((date, i) => ({ date, level: old.usd[i] })).filter((p) => p.level > 0) : [];
    const prevCount = oldPoints.length;
    // MSCI et Yahoo révisent parfois les derniers jours : on reprend deux semaines.
    const resume = (points) => (points.length ? addDays(points[points.length - 1].date, -14) : FIRST_DATE);
    const from = old?.extendedFrom ? addDays(old.extendedFrom, -14) : resume(oldPoints);
    try {
      let extra;
      let fresh;
      let usd = null;
      if (spec.kind === 'msci') {
        try {
          if (msciRefused) throw msciRefused;
          const eur = await msciNet(spec, from, 'EUR', !oldPoints.length);
          fresh = eur.points;
          extra = { variant: old?.variant || 'net (dividendes nets réinvestis)', source: `MSCI, niveaux de clôture quotidiens en euros et en dollars (code ${spec.code})` };
          if (!old && eur.estimatedBefore) extra.variant += `, avant le ${eur.estimatedBefore} : indice de cours + dividende net estimé à ${String(spec.yield || 1).replace('.', ',')} %/an`;
        } catch (e) {
          if (e.status === 403) msciRefused = e;
          if (!old || !spec.xtrackers || full) throw e;
          const next = await xtrackersUpdate(spec, old, dir, charts, fixing).catch((x) => {
            throw Object.assign(new Error(`${e.message} ; Xtrackers : ${x.message}`), { status: e.status });
          });
          if (next && !dryRun) fs.writeFileSync(filePath(spec.id, dir), `${JSON.stringify(next)}\n`);
          const now = next || old;
          results.push({ id: spec.id, label: spec.label, status: 'ok', via: 'xtrackers', first: now.dates[0], last: now.dates.at(-1), count: now.dates.length, added: now.dates.length - prevCount });
          log(`${spec.label} : MSCI refuse (${e.message}), série suivie chez Xtrackers jusqu'au ${now.dates.at(-1)} (+${now.dates.length - prevCount})`);
          continue;
        }
        // Niveaux en dollars : indices à levier en dollars, et change du fixing. Un échec ne perd pas la série en euros.
        try {
          usd = mergePoints(oldUsd, (await msciNet(spec, old?.extendedFrom && oldUsd.length ? from : resume(oldUsd), 'USD', !oldUsd.length)).points);
        } catch (e) {
          usd = oldUsd;
          log(`${spec.label} : niveaux en dollars indisponibles (${e.message})`);
          if (old?.usdEstimatedBefore) throw e; // ne pas perdre ceux d'Xtrackers
        }
      } else if (spec.kind === 'yahoo') {
        // Une requête suffit pour tout l'historique : on retélécharge tout (raccord refait à l'identique).
        const r = await usdSeriesInEur(spec, FIRST_DATE, dir, !!msciRefused);
        fresh = r.points;
        usd = r.usd;
        extra = { variant: r.variant, source: r.source };
        oldPoints.length = 0;
      } else if (spec.id === USD_RATE.id) {
        // Taux reconstitué sans la Fed la dernière fois : tout reprendre pour ne pas garder le repli.
        const partial = old && !/Fed de New York/.test(old.source || '');
        const r = await usdRate(partial ? FIRST_DATE : from);
        fresh = r.points;
        extra = {
          variant: 'taux annuel en %, base exact/360',
          source: r.official || (old && !partial) ? 'Fed de New York : Fed funds effectif jusqu\'au 01/04/2018, puis SOFR ; bons du Trésor à 13 semaines (Yahoo ^IRX) avant juillet 2000' : 'Yahoo Finance : bons du Trésor à 13 semaines (^IRX)',
        };
      } else {
        fresh = await eurRate(from);
        extra = { variant: 'taux annuel en %, base exact/360', source: 'BCE : EONIA (EON/D.EONIA_TO.RATE) jusqu\'au 30/09/2019, puis €STR (EST/B.EU000A2X2A25.WT)' };
      }
      if (!fresh.length) throw new Error('aucun point reçu');
      const points = mergePoints(oldPoints, fresh);
      if (!dryRun) fs.writeFileSync(filePath(spec.id, dir), `${JSON.stringify(toFile(spec, extra, points, usd))}\n`);
      const added = points.length - prevCount;
      results.push({ id: spec.id, label: spec.label, status: 'ok', first: points[0].date, last: points[points.length - 1].date, count: points.length, added });
      log(`${spec.label} : ${points.length} points, du ${points[0].date} au ${points[points.length - 1].date} (+${added})`);
    } catch (e) {
      results.push({ id: spec.id, label: spec.label, status: 'error', error: e.message });
      log(`${spec.label} : ERREUR ${e.message}`);
    }
  }
  if (!dryRun) writeManifest(dir);
  return results;
}

/** index.json : liste des séries disponibles (la page s'en sert pour ses menus) + msci-world-eur-net-monthly.json dérivé. */
export function writeManifest(dir = defaultBacktestDir()) {
  const series = [];
  for (const spec of [...SERIES, RATE, USD_RATE]) {
    const s = readSeries(spec.id, dir);
    if (!s?.dates?.length) continue;
    series.push({ id: s.id, label: s.label, kind: s.kind, variant: s.variant, source: s.source, first: s.dates[0], last: s.dates[s.dates.length - 1], updated: s.updated });
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.json'), `${JSON.stringify({ series }, null, 1)}\n`);
  const monthly = deriveMsciMonthly(readSeries('msci_world', dir));
  if (monthly) {
    fs.writeFileSync(path.join(dir, 'msci-world-eur-net-monthly.json'), `${JSON.stringify(monthly)}\n`);
  }
  return series;
}
