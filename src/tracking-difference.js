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
//   comparés entre eux, au premier de la liste.
//
// Écart annuel = rendement annualisé de l'ETF − rendement annualisé de l'indice (négatif :
// l'ETF fait moins bien). Écart de suivi du backtest (coût, positif, retiré chaque jour) :
// `drag` = −ln(écart cumulé)/années.

import { readSeries, RATE, SERIES } from './backtest-data.js';
import { fetchHistory as defaultFetchHistory, yahooSearchIsin } from './quotes.js';

export const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
const DAY = 86400000;
const tOf = (iso) => Date.parse(`${iso}T00:00:00Z`);
const round = (v, d = 4) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
const parisDay = (now = new Date()) => new Date(now.toLocaleString('en-US', { timeZone: 'Europe/Paris' })).toISOString().slice(0, 10);

/** Séries d'indices disponibles pour la comparaison (identifiant = clé de l'indice). */
export const BENCHMARK_IDS = SERIES.map((s) => s.id);
// Indices dont la série n'est pas un vrai rendement global : écart seulement indicatif.
const APPROX = { nasdaq100: 'Nasdaq-100 : cours de l’indice + dividende net estimé (pas d’indice rendement global sur Yahoo)' };
const APPROX_EN = { nasdaq100: 'Nasdaq-100: index price + estimated net dividend (no total-return index on Yahoo)' };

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

/** Écart d'une série sur une période : rendement annualisé, écart annualisé, par année, tracking error, courbe. */
function compare(a, b, start, end) {
  const years = (tOf(end) - tOf(start)) / (365.25 * DAY);
  const at = (s, d) => valueAt(s.dates, s.levels, d);
  const a0 = at(a, start);
  const b0 = at(b, start);
  const a1 = at(a, end);
  const b1 = at(b, end);
  if (!(a0 > 0 && b0 > 0 && a1 > 0 && b1 > 0)) return null;
  const grid = monthGrid(start, end);
  const gap = grid.map((d) => {
    const va = at(a, d);
    const vb = at(b, d);
    return va > 0 && vb > 0 ? round(((va / a0) / (vb / b0) - 1) * 100, 3) : null;
  });
  const diffs = [];
  for (let i = 1; i < grid.length; i++) {
    const ra = at(a, grid[i]) / at(a, grid[i - 1]) - 1;
    const rb = at(b, grid[i]) / at(b, grid[i - 1]) - 1;
    if (Number.isFinite(ra) && Number.isFinite(rb)) diffs.push(ra - rb);
  }
  const sd = diffs.length >= 6 ? stdev(diffs) : null;
  const yearly = [];
  for (let y = Number(start.slice(0, 4)); y <= Number(end.slice(0, 4)); y++) {
    const from = [start, `${y - 1}-12-31`].sort().at(-1);
    const to = [end, `${y}-12-31`].sort()[0];
    if (from >= to) continue;
    const ra = (at(a, to) / at(a, from) - 1) * 100;
    const rb = (at(b, to) / at(b, from) - 1) * 100;
    yearly.push({ year: y, from, to, partial: from !== `${y - 1}-12-31` || to !== `${y}-12-31`, etf: round(ra, 3), index: round(rb, 3), diff: round(ra - rb, 3) });
  }
  const annualA = annualize(a1 / a0, years);
  const annualB = annualize(b1 / b0, years);
  return {
    start,
    end,
    years: round(years, 2),
    annual: round(annualA, 3),
    indexAnnual: round(annualB, 3),
    total: round((a1 / a0 - 1) * 100, 3),
    indexTotal: round((b1 / b0 - 1) * 100, 3),
    diff: annualA !== null && annualB !== null ? round(annualA - annualB, 3) : null,
    // Retard continu (%/an) : −ln(écart cumulé)/années, la forme du champ « écart de suivi » du backtest
    // (frais retirés jour après jour) ; ≈ écart annuel ÷ (1 + rendement de l'indice).
    drag: round((-Math.log((a1 / a0) / (b1 / b0)) / years) * 100, 3),
    trackingError: sd === null ? null : round(sd * Math.sqrt(12) * 100, 3),
    yearly,
    grid,
    gap,
  };
}

/**
 * etfs : [{ id, label, isin, leverage, rows: [{ date, price }], error? }] ; benchmark : { id, label, dates, levels } ou null ;
 * rate : { dates, levels } (€STR, %/an) pour les ETF à levier. Renvoie le tableau de comparaison.
 */
export function trackingReport({ etfs, benchmark = null, rate = null, lang = 'fr' }) {
  const en = lang === 'en';
  const warnings = [];
  const series = etfs.map((e) => {
    const rows = (e.rows || []).filter((r) => r && r.price > 0 && /^\d{4}-\d{2}-\d{2}$/.test(r.date)).sort((x, y) => (x.date < y.date ? -1 : 1));
    const dedup = [];
    for (const r of rows) if (dedup.at(-1)?.date === r.date) dedup[dedup.length - 1] = r; else dedup.push(r);
    return { ...e, s: { dates: dedup.map((r) => r.date), levels: dedup.map((r) => r.price) } };
  });
  const ok = series.filter((e) => e.s.dates.length >= 2);
  const bench = benchmark?.dates?.length >= 2 ? benchmark : null;
  // Référence de chaque ETF : l'indice (à levier si besoin), sinon le premier ETF qui a un historique.
  const reference = bench ? null : ok[0] || null;
  const refFor = (e) => (bench ? leveragedSeries(bench, e.leverage, rate) : reference.s);
  const firsts = ok.map((e) => e.s.dates[0]).concat(bench ? [bench.dates[0]] : []);
  const lasts = ok.map((e) => e.s.dates.at(-1)).concat(bench ? [bench.dates.at(-1)] : []);
  const start = ok.length ? firsts.sort().at(-1) : null;
  const end = ok.length ? lasts.sort()[0] : null;
  const common = ok.length >= (bench ? 1 : 2) && start && end && start < end;
  if (bench && ok.some((e) => (Number(e.leverage) || 1) !== 1) && !rate?.dates?.length) {
    warnings.push(en ? 'No €STR series: the leveraged index is rebuilt without financing cost.' : 'Pas de série €STR : l’indice à levier est reconstitué sans coût de financement.');
  }
  if (bench && APPROX[bench.id]) warnings.push(en ? APPROX_EN[bench.id] : APPROX[bench.id]);
  if (common && (tOf(end) - tOf(start)) / (365.25 * DAY) < 1) {
    warnings.push(en ? 'Common period under one year: the annualised gap is not reliable yet.' : 'Période commune de moins d’un an : l’écart annualisé n’est pas encore fiable.');
  }
  if (!bench && ok.length >= 2) {
    warnings.push(en ? `No series for this index: the ETFs are compared with ${reference.label}.` : `Pas de série pour cet indice : les ETF sont comparés à ${reference.label}.`);
  }
  const rows = series.map((e) => {
    const base = { id: e.id, label: e.label, isin: e.isin || null, symbol: e.symbol || null, leverage: Number(e.leverage) || 1, mine: !!e.mine, extra: !!e.extra, envelopes: e.envelopes || [] };
    if (e.error && e.s.dates.length < 2) return { ...base, error: e.error };
    if (e.s.dates.length < 2) return { ...base, error: en ? 'No price history.' : 'Pas d’historique de cours.' };
    const first = e.s.dates[0];
    const last = e.s.dates.at(-1);
    const out = { ...base, first, last };
    if (!bench && e === reference) return { ...out, reference: true, common: common ? compare(e.s, e.s, start, end) : null };
    const ref = refFor(e);
    out.common = common ? compare(e.s, ref, start, end) : null;
    // Période propre (depuis le lancement de l'ETF), quand elle est plus longue que la commune.
    const ownStart = [first, ref.dates[0]].sort().at(-1);
    const ownEnd = [last, ref.dates.at(-1)].sort()[0];
    if (ownStart < ownEnd && (!common || ownStart < start)) {
      const own = compare(e.s, ref, ownStart, ownEnd);
      if (own) out.own = { start: own.start, end: own.end, years: own.years, diff: own.diff, drag: own.drag, trackingError: own.trackingError };
    }
    return out;
  });
  return {
    benchmark: bench ? { id: bench.id, label: bench.label, first: bench.dates[0], last: bench.dates.at(-1), approximate: !!APPROX[bench.id] } : null,
    relative: !bench,
    start: common ? start : null,
    end: common ? end : null,
    years: common ? round((tOf(end) - tOf(start)) / (365.25 * DAY), 2) : null,
    etfs: rows,
    warnings,
  };
}

/**
 * Service : historique des cours (mis en cache pour la journée), séries d'indices du backtest,
 * liste des ETF à comparer (lignes du profil reliées à l'indice + ISIN ajoutés à la main).
 */
export function openTracking({ store, backtestDirs = [], fetchHistory = defaultFetchHistory, searchIsin = yahooSearchIsin, now = () => new Date() } = {}) {
  const histCache = new Map(); // symbol → { day, rows } ou { day, error }
  const searchCache = new Map(); // isin → { symbol, name }
  const metaKey = (indexKey) => `tracking:${indexKey}`;

  const readBench = (id) => {
    for (const dir of backtestDirs.filter(Boolean)) {
      const s = readSeries(id, dir);
      if (s?.dates?.length) return s;
    }
    return null;
  };

  const extras = (indexKey) => {
    try {
      const raw = store.db.prepare('SELECT value FROM meta WHERE key = ?').get(metaKey(indexKey))?.value;
      const list = JSON.parse(raw || '[]');
      return Array.isArray(list) ? list.filter((x) => ISIN_RE.test(x?.isin)) : [];
    } catch {
      return [];
    }
  };
  const saveExtras = (indexKey, list) => {
    store.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(metaKey(indexKey), JSON.stringify(list));
  };

  async function lookup(isin) {
    if (!searchCache.has(isin)) {
      let hit = null;
      try {
        hit = await searchIsin(isin);
      } catch {
        hit = null;
      }
      searchCache.set(isin, hit || { symbol: `justetf:${isin}`, name: null });
    }
    return searchCache.get(isin);
  }

  async function history(symbol) {
    const day = parisDay(now());
    const hit = histCache.get(symbol);
    if (hit && hit.day === day) {
      if (hit.error) throw new Error(hit.error);
      return hit.rows;
    }
    try {
      const rows = await fetchHistory(symbol, '1999-01-01', '1d', { adjusted: true });
      histCache.set(symbol, { day, rows });
      return rows;
    } catch (e) {
      histCache.set(symbol, { day, error: e.message });
      throw e;
    }
  }

  /** Lignes du profil reliées à l'indice (une par ISIN), puis les ISIN ajoutés. */
  function candidates(indexKey, person) {
    const out = [];
    const seen = new Set();
    let positions = [];
    try {
      positions = person ? store.read(person).positions || [] : [];
    } catch {
      positions = [];
    }
    for (const p of positions) {
      if (p.indexKey !== indexKey) continue;
      const isin = String(p.isin || '').trim().toUpperCase();
      const key = isin || `sym:${p.quoteSymbol || p.label}`;
      if (!isin && !p.quoteSymbol) continue;
      if (seen.has(key)) {
        const row = out.find((x) => x.id === key);
        if (p.envelope && !row.envelopes.includes(p.envelope)) row.envelopes.push(p.envelope);
        continue;
      }
      seen.add(key);
      out.push({ id: key, isin: isin || null, label: p.label || isin, symbol: p.quoteSymbol || null, leverage: Number(p.leverage) || 1, mine: true, envelopes: p.envelope ? [p.envelope] : [] });
    }
    for (const x of extras(indexKey)) {
      if (seen.has(x.isin)) continue;
      seen.add(x.isin);
      out.push({ id: x.isin, isin: x.isin, label: x.label || x.isin, symbol: null, leverage: Number(x.leverage) || 1, extra: true, envelopes: [] });
    }
    return out;
  }

  return {
    async report(indexKey, { person = null, lang = 'fr' } = {}) {
      const list = candidates(indexKey, person);
      const etfs = await Promise.all(list.map(async (e) => {
        let symbol = e.symbol;
        let label = e.label;
        try {
          if (!symbol && e.isin) {
            const hit = await lookup(e.isin);
            symbol = hit.symbol;
            if (e.extra && hit.name && label === e.isin) label = hit.name;
          }
          if (!symbol || /^(manuel|coingecko:)/i.test(symbol)) return { ...e, label, symbol, rows: [], error: lang === 'en' ? 'No quote symbol for this line.' : 'Pas de code de cotation pour cette ligne.' };
          return { ...e, label, symbol, rows: await history(symbol) };
        } catch (err) {
          return { ...e, label, symbol, rows: [], error: err.message };
        }
      }));
      const meta = SERIES.find((s) => s.id === indexKey);
      const raw = meta ? readBench(indexKey) : null;
      const benchmark = raw ? { id: indexKey, label: meta.label, dates: raw.dates, levels: raw.levels } : null;
      const rate = readBench(RATE.id);
      return { indexKey, hasSeries: !!meta, ...trackingReport({ etfs, benchmark, rate, lang }) };
    },
    async addEtf(indexKey, { isin, leverage = 1 } = {}) {
      const id = String(isin || '').trim().toUpperCase();
      if (!ISIN_RE.test(id)) throw new Error('ISIN invalide.');
      const L = [1, 2, 3].includes(Number(leverage)) ? Number(leverage) : 1;
      const list = extras(indexKey).filter((x) => x.isin !== id);
      const hit = await lookup(id);
      list.push({ isin: id, leverage: L, ...(hit?.name && { label: hit.name }) });
      saveExtras(indexKey, list);
      return { etfs: list };
    },
    removeEtf(indexKey, isin) {
      const id = String(isin || '').trim().toUpperCase();
      const list = extras(indexKey).filter((x) => x.isin !== id);
      saveExtras(indexKey, list);
      return { etfs: list };
    },
    extras,
  };
}
