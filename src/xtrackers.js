// Fiches des ETF Xtrackers (DWS) : le graphique de performance public donne, jour par jour depuis le
// lancement, la valeur liquidative officielle et le niveau officiel de l'indice suivi.
//
// Format : { seriesConfiguration: [{ chartType: 'Nav' | 'Index', identifier: 'NAV (EUR)' }, …],
//            values: [[jour en ms UTC, [[vl, …], [indice, …], …]], …] } ; un ETF qui a changé d'indice en a plusieurs.

const URL_BASE = 'https://etf.deutsche-am.com/api/pdp/en-gb/etf';
const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}\d$/;

export async function xtrackersChart(isin, { timeout = 20000 } = {}) {
  if (!ISIN_RE.test(isin || '')) return null;
  const res = await fetch(`${URL_BASE}/${isin}/performancechart`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (WealthLens)', Accept: 'application/json' },
    signal: AbortSignal.timeout(timeout),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status} sur etf.deutsche-am.com`);
  return res.json();
}

/** Points { date, level } de la première série du graphique qui convient à `test`. */
export function chartSeries(data, test) {
  const k = (data?.seriesConfiguration || []).findIndex((s) => test(s || {}));
  if (k < 0) return [];
  return (data.values || [])
    .map(([t, row]) => ({ date: Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : '', level: Number(row?.[k]?.[0]) }))
    .filter((p) => p.date && p.level > 0);
}

/** Niveaux officiels de l'indice dont le nom convient à `name`. */
export async function xtrackersIndex(isin, name) {
  return chartSeries(await xtrackersChart(isin), (s) => s.chartType === 'Index' && name.test(s.identifier || ''));
}

/**
 * Valeurs liquidatives officielles, sous la même forme que celles d'Amundi : { accumulating: null (la fiche ne le
 * dit pas), rows: [{ date, price, currency }] }, ou null si l'ISIN est inconnu.
 */
export function parseXtrackersNav(data) {
  const nav = (data?.seriesConfiguration || []).find((s) => s?.chartType === 'Nav');
  const currency = /\(([A-Z]{3})\)/.exec(nav?.identifier || '')?.[1];
  if (!currency) return null;
  return { accumulating: null, rows: chartSeries(data, (s) => s === nav).map((p) => ({ date: p.date, price: p.level, currency })) };
}
export const xtrackersEtfNav = async (isin) => parseXtrackersNav(await xtrackersChart(isin));
