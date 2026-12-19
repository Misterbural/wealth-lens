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
import { fetchHistory as defaultFetchHistory, yahooSearchIsin } from './quotes.js';

export const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;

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
  const reference = bench ? null : [...ok].sort((x, y) => (x.s.dates[0] < y.s.dates[0] ? -1 : x.s.dates[0] > y.s.dates[0] ? 1 : 0))[0] || null;
  const levCache = new Map();
  const refFor = (e) => {
    if (!bench) return reference.s;
    const L = Number(e.leverage) || 1;
    if (!levCache.has(L)) levCache.set(L, leveragedSeries(bench, L, rate));
    return levCache.get(L);
  };
  if (bench && ok.some((e) => (Number(e.leverage) || 1) !== 1) && !rate?.dates?.length) {
    warnings.push(en ? 'No €STR series: the leveraged index is rebuilt without financing cost.' : 'Pas de série €STR : l’indice à levier est reconstitué sans coût de financement.');
  }
  if (bench && APPROX[bench.id]) warnings.push(en ? APPROX_EN[bench.id] : APPROX[bench.id]);
  if (!bench && ok.length >= 2) {
    warnings.push(en ? `No series for this index: the ETFs are compared with ${reference.label}, the one with the longest history.` : `Pas de série pour cet indice : les ETF sont comparés à ${reference.label}, celui qui a l’historique le plus long.`);
  }
  const rows = series.map((e) => {
    const base = { id: e.id, label: e.label, isin: e.isin || null, symbol: e.symbol || null, leverage: Number(e.leverage) || 1, mine: !!e.mine, listed: !!e.listed, extra: !!e.extra, envelopes: e.envelopes || [] };
    if (e.error && e.s.dates.length < 2) return { ...base, error: e.error };
    if (e.s.dates.length < 2) return { ...base, error: en ? 'No price history.' : 'Pas d’historique de cours.' };
    const first = e.s.dates[0];
    const last = e.s.dates.at(-1);
    const out = { ...base, first, last, periods: {} };
    if (!bench && e === reference) return { ...out, reference: true };
    const ref = refFor(e);
    const start = [first, ref.dates[0]].sort().at(-1);
    const end = [last, ref.dates.at(-1)].sort()[0];
    if (!(start < end)) return { ...out, error: en ? 'No period in common with the index.' : 'Aucune période commune avec l’indice.' };
    const own = compare(e.s, ref, start, end);
    if (own) out.own = own;
    for (const n of PERIODS) {
      const from = minusYears(end, n);
      if (covers(start, from)) out.periods[n] = pickOf(compare(e.s, ref, from, end));
    }
    return out;
  });
  // Ordre : mes lignes, puis du meilleur au moins bon sur la plus longue période qu'ils ont en commun.
  const score = (r) => {
    for (const n of [...PERIODS].reverse()) if (Number.isFinite(r.periods?.[n]?.diff)) return [n, r.periods[n].diff];
    return [0, Number.isFinite(r.own?.diff) ? r.own.diff : -Infinity];
  };
  const order = (x, y) => {
    if (x.reference !== y.reference) return x.reference ? -1 : 1;
    if (!!x.error !== !!y.error) return x.error ? 1 : -1;
    const [nx, dx] = score(x);
    const [ny, dy] = score(y);
    const n = Math.min(nx, ny);
    const vx = n ? x.periods[n]?.diff : dx;
    const vy = n ? y.periods[n]?.diff : dy;
    return (Number.isFinite(vy) ? vy : -Infinity) - (Number.isFinite(vx) ? vx : -Infinity);
  };
  const mine = rows.filter((r) => r.mine).sort(order);
  const others = rows.filter((r) => !r.mine).sort(order);
  const ends = rows.map((r) => r.own?.end).filter(Boolean).sort();
  return {
    benchmark: bench ? { id: bench.id, label: bench.label, first: bench.dates[0], last: bench.dates.at(-1), approximate: !!APPROX[bench.id] } : null,
    relative: !bench,
    end: ends.at(-1) || null,
    periods: PERIODS,
    etfs: [...mine, ...others],
    warnings,
  };
}

/** Promise.all limité à n appels à la fois (historiques Yahoo). */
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
 * liste des ETF à comparer (lignes du profil reliées à l'indice + ISIN ajoutés à la main).
 */
export function openTracking({ store, backtestDirs = [], fetchHistory = defaultFetchHistory, searchIsin = yahooSearchIsin, listed = async () => [], now = () => new Date() } = {}) {
  const histCache = new Map(); // symbol → { day, rows } ou { day, error }
  const searchCache = new Map(); // isin → { symbol, name }
  const metaKey = (indexKey) => `tracking:${indexKey}`;
  const hiddenKey = (indexKey) => `tracking-hidden:${indexKey}`;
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
  const hidden = (indexKey) => readMeta(hiddenKey(indexKey)).filter((x) => ISIN_RE.test(x));
  const defaults = async (indexKey) => {
    try {
      const list = await listed(indexKey);
      return (Array.isArray(list) ? list : []).filter((x) => ISIN_RE.test(String(x?.isin || '')));
    } catch {
      return [];
    }
  };

  const readBench = (id) => {
    for (const dir of backtestDirs.filter(Boolean)) {
      const s = readSeries(id, dir);
      if (s?.dates?.length) return s;
    }
    return null;
  };

  const extras = (indexKey) => readMeta(metaKey(indexKey)).filter((x) => ISIN_RE.test(x?.isin));
  const saveExtras = (indexKey, list) => writeMeta(metaKey(indexKey), list);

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

  /** Lignes du profil reliées à l'indice (une par ISIN), la liste par défaut (hors masqués), puis les ISIN ajoutés. */
  async function candidates(indexKey, person) {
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
    const masked = new Set(hidden(indexKey));
    const hiddenRows = [];
    for (const x of await defaults(indexKey)) {
      if (seen.has(x.isin)) {
        const row = out.find((r) => r.id === x.isin);
        if (row) row.listed = true;
        continue;
      }
      seen.add(x.isin);
      if (masked.has(x.isin)) {
        hiddenRows.push({ isin: x.isin, label: x.name || x.isin });
        continue;
      }
      out.push({ id: x.isin, isin: x.isin, label: x.name || x.isin, symbol: null, leverage: Number(x.leverage) || 1, listed: true, envelopes: [] });
    }
    for (const x of extras(indexKey)) {
      if (seen.has(x.isin)) continue;
      seen.add(x.isin);
      out.push({ id: x.isin, isin: x.isin, label: x.label || x.isin, symbol: null, leverage: Number(x.leverage) || 1, extra: true, envelopes: [] });
    }
    return { list: out, hiddenRows };
  }

  return {
    async report(indexKey, { person = null, lang = 'fr' } = {}) {
      const { list, hiddenRows } = await candidates(indexKey, person);
      const etfs = await mapLimit(list, 4, async (e) => {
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
      });
      const meta = SERIES.find((s) => s.id === indexKey);
      const raw = meta ? readBench(indexKey) : null;
      const benchmark = raw ? { id: indexKey, label: meta.label, dates: raw.dates, levels: raw.levels } : null;
      const rate = readBench(RATE.id);
      return { indexKey, hasSeries: !!meta, ...trackingReport({ etfs, benchmark, rate, lang }), hidden: hiddenRows };
    },
    async addEtf(indexKey, { isin, leverage = 1 } = {}) {
      const id = String(isin || '').trim().toUpperCase();
      if (!ISIN_RE.test(id)) throw new Error('ISIN invalide.');
      if (!isinChecksumOk(id)) throw new Error('ISIN invalide : la clé de contrôle ne correspond pas (faute de frappe ?).');
      const L = [1, 2, 3].includes(Number(leverage)) ? Number(leverage) : 1;
      if ((await defaults(indexKey)).some((x) => x.isin === id)) {
        writeMeta(hiddenKey(indexKey), hidden(indexKey).filter((x) => x !== id));
        return { etfs: extras(indexKey), hidden: hidden(indexKey) };
      }
      const list = extras(indexKey).filter((x) => x.isin !== id);
      const hit = await lookup(id);
      list.push({ isin: id, leverage: L, ...(hit?.name && { label: hit.name }) });
      saveExtras(indexKey, list);
      return { etfs: list };
    },
    /** Retire un ISIN ajouté, ou masque un ETF de la liste par défaut. */
    async removeEtf(indexKey, isin) {
      const id = String(isin || '').trim().toUpperCase();
      const list = extras(indexKey).filter((x) => x.isin !== id);
      saveExtras(indexKey, list);
      if ((await defaults(indexKey)).some((x) => x.isin === id)) {
        writeMeta(hiddenKey(indexKey), [...new Set([...hidden(indexKey), id])]);
      }
      return { etfs: list, hidden: hidden(indexKey) };
    },
    /** Réaffiche un ETF masqué de la liste par défaut. */
    showEtf(indexKey, isin) {
      const id = String(isin || '').trim().toUpperCase();
      writeMeta(hiddenKey(indexKey), hidden(indexKey).filter((x) => x !== id));
      return { hidden: hidden(indexKey) };
    },
    extras,
  };
}
