// Séries quotidiennes du backtest : niveaux de clôture en euros depuis 1999,
// importés automatiquement au premier démarrage dans WEALTH_LENS_DATA_DIR/backtest/
// et mis à jour chaque semaine par le scheduler Node (ou `node src/cli.js backtest-data`).
//
// Sources :
// - indices MSCI : niveaux « net » (dividendes nets réinvestis) en euros, outil public MSCI
//   (app2.msci.com getLevelDataForGraph, fréquence quotidienne) ;
// - Nasdaq-100 et S&P 500 (indices hors MSCI) : Yahoo Finance en dollars (rendement global
//   quand Yahoo l'a, sinon cours seul), convertis en euros au cours de référence BCE ;
// - taux au jour le jour en euros (coût de financement du levier, taux sans risque du ratio de
//   Sharpe) : EONIA jusqu'au 30/09/2019 puis €STR, BCE.
//
// Format d'un fichier : { id, label, kind, currency, variant, source, updated, dates: [...], levels: [...] }
// (taux : levels = taux annuel en %).

import fs from 'node:fs';
import path from 'node:path';

import { defaultBacktestDir, PROJECT_ROOT } from './data-dir.js';

export const BACKTEST_DIR = defaultBacktestDir();
export const FIRST_DATE = '1998-12-31';

const MSCI_URL = 'https://app2.msci.com/products/service/index/indexmaster/getLevelDataForGraph';
const YAHOO = 'https://query2.finance.yahoo.com';
const ECB = 'https://data-api.ecb.europa.eu/service/data';
const UA = { 'User-Agent': 'Mozilla/5.0 (WealthLens)', Accept: 'application/json, text/csv;q=0.9, */*;q=0.8' };

// Séries proposées dans la page, dans l'ordre d'affichage.
export const SERIES = [
  { id: 'msci_world', label: 'MSCI World', kind: 'msci', code: '990100', yield: 1.1 },
  { id: 'msci_acwi', label: 'MSCI ACWI', kind: 'msci', code: '892400', yield: 1.2 },
  { id: 'msci_usa', label: 'MSCI USA', kind: 'msci', code: '984000', yield: 0.9 },
  { id: 'msci_europe', label: 'MSCI Europe', kind: 'msci', code: '990500', yield: 2.0 },
  { id: 'msci_em', label: 'MSCI Emerging Markets', kind: 'msci', code: '891800', yield: 1.4 },
  { id: 'msci_world_momentum', label: 'MSCI World Momentum', kind: 'msci', code: '703755' },
  { id: 'msci_world_quality', label: 'MSCI World Quality', kind: 'msci', code: '702787' },
  // Yahoo n'a pas l'historique du Nasdaq-100 rendement global (^XNDX) : cours + dividende net estimé.
  { id: 'nasdaq100', label: 'Nasdaq-100', kind: 'yahoo', price: '^NDX', yield: 0.6 },
  { id: 'sp500', label: 'S&P 500', kind: 'yahoo', total: '^SP500TR', price: '^GSPC' },
];
export const RATE = { id: 'eur_rate', label: 'Taux au jour le jour en euros (EONIA puis €STR)', kind: 'rate' };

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
      if (!res.ok) throw new Error(`HTTP ${res.status} pour ${url}`);
      return json ? await res.json() : await res.text();
    } catch (e) {
      last = e;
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
  (r.timestamp || []).forEach((t, i) => {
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

/** Ajoute à une série de cours un dividende net réinvesti au fil des jours (taux annuel en %). */
export function withYield(points, yieldPct) {
  if (!points.length) return points;
  const t0 = Date.parse(`${points[0].date}T00:00:00Z`);
  return points.map((p) => ({ date: p.date, level: p.level * (1 + yieldPct / 100) ** ((Date.parse(`${p.date}T00:00:00Z`) - t0) / (365.25 * 86400000)) }));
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

async function usdSeriesInEur(spec, from) {
  const total = spec.total ? await yahooDaily(spec.total, from).catch(() => []) : [];
  const price = await yahooDaily(spec.price, from);
  const usd = splice(total, spec.yield ? withYield(price, spec.yield) : price);
  const fx = await ecb('EXR/D.USD.EUR.SP00.A', addDays(from, -10)); // dollars pour un euro
  const rates = asOf(fx, usd.map((p) => p.date));
  const variant = total.length
    ? `rendement global (dividendes réinvestis)${total[0].date > usd[0]?.date ? `, cours seul avant le ${total[0].date}` : ''}`
    : spec.yield ? `cours + dividende net estimé à ${String(spec.yield).replace('.', ',')} %/an` : 'cours seul (hors dividendes)';
  return {
    variant,
    source: `Yahoo Finance (${[total.length && spec.total, spec.price].filter(Boolean).join(', ')}) en dollars, converti au cours de référence BCE`,
    points: usd.map((p, i) => (rates[i] ? { date: p.date, level: p.level / rates[i] } : null)).filter(Boolean),
  };
}

async function eurRate(from) {
  const eonia = await ecb('EON/D.EONIA_TO.RATE', from);
  const estr = await ecb('EST/B.EU000A2X2A25.WT', '2019-10-01');
  const switchDate = estr[0]?.date || '9999';
  return [...eonia.filter((r) => r.date < switchDate), ...estr].map((r) => ({ date: r.date, level: r.value }));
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

function toFile(spec, extra, points) {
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
  };
}

/**
 * Met à jour chaque série (complète la fin, ou télécharge tout la première fois).
 * Renvoie un résumé par série. `only` limite à certaines séries ; `full` retélécharge tout.
 */
export async function updateBacktestData({ dir = defaultBacktestDir(), only = null, full = false, dryRun = false, log = console.error } = {}) {
  if (!dryRun) fs.mkdirSync(dir, { recursive: true });
  const results = [];
  for (const spec of [...SERIES, RATE]) {
    if (only && !only.includes(spec.id)) continue;
    const old = full ? null : readSeries(spec.id, dir);
    const oldPoints = old ? old.dates.map((date, i) => ({ date, level: old.levels[i] })) : [];
    const prevCount = oldPoints.length;
    // MSCI et Yahoo révisent parfois les derniers jours : on reprend deux semaines.
    const from = oldPoints.length ? addDays(oldPoints[oldPoints.length - 1].date, -14) : FIRST_DATE;
    try {
      let extra;
      let fresh;
      if (spec.kind === 'msci') {
        fresh = await msciDaily(spec.code, from, today());
        extra = { variant: 'net (dividendes nets réinvestis)', source: `MSCI, niveaux de clôture quotidiens en euros (code ${spec.code})` };
        // L'outil MSCI ne donne les niveaux quotidiens « net » qu'à partir du 29/12/2000 pour les grands
        // indices : avant, on reprend l'indice de cours quotidien (disponible depuis 1998) en ajoutant un
        // dividende net estimé, réinvesti au fil des jours.
        const firstNet = fresh[0]?.date;
        if (!oldPoints.length && firstNet && firstNet > addDays(FIRST_DATE, 10)) {
          const price = await msciDaily(spec.code, FIRST_DATE, addDays(firstNet, 10), 'EUR', 'STRD');
          fresh = splice(fresh, withYield(price, spec.yield || 1));
          if (fresh[0].date < firstNet) extra.variant += `, avant le ${firstNet} : indice de cours + dividende net estimé à ${String(spec.yield || 1).replace('.', ',')} %/an`;
        }
      } else if (spec.kind === 'yahoo') {
        // Une requête suffit pour tout l'historique : on retélécharge tout (raccord refait à l'identique).
        const r = await usdSeriesInEur(spec, FIRST_DATE);
        fresh = r.points;
        extra = { variant: r.variant, source: r.source };
        oldPoints.length = 0;
      } else {
        fresh = await eurRate(from);
        extra = { variant: 'taux annuel en %, base exact/360', source: 'BCE : EONIA (EON/D.EONIA_TO.RATE) jusqu\'au 30/09/2019, puis €STR (EST/B.EU000A2X2A25.WT)' };
      }
      if (!fresh.length) throw new Error('aucun point reçu');
      const points = mergePoints(oldPoints, fresh);
      if (!dryRun) fs.writeFileSync(filePath(spec.id, dir), `${JSON.stringify(toFile(spec, extra, points))}\n`);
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
  for (const spec of [...SERIES, RATE]) {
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
