// Live and historical price feeds for Wealth Lens positions.
//
// - ETFs, stocks, funds: Yahoo Finance (resolved from ISIN, converted to EUR via XXXEUR=X).
// - ETFs missing on Yahoo: justETF (EUR quote by ISIN).
// - Employee-savings funds (AMF codes "QS…"): Amundi and Yahoo, the most recent net asset value wins.
// - Indépendance AM funds: the manager's website and Yahoo, the most recent net asset value wins.
// - Crypto: CoinGecko live prices (auto-matched by name); daily history via Yahoo (BTC/ETH),
//   Hyperliquid API (HYPE full history), or CoinGecko (up to 364 days).
// Optional manual quote symbol override: "PUST.PA", "0P0000XXXX.F", "justetf:IE00B4L5Y983", "amundi:QS0009080175", "coingecko:bitcoin".

import * as cheerio from 'cheerio';

const UA = { 'User-Agent': 'Mozilla/5.0 (WealthLens)', Accept: 'application/json' };
const YAHOO = 'https://query2.finance.yahoo.com';
const COINGECKO = 'https://api.coingecko.com/api/v3';
const JUSTETF = 'https://www.justetf.com/api/etfs';
// Tableau de performances (valeur liquidative et date) des pages de fonds d'Indépendance AM : une
// demande par fonds, avec toutes ses parts et l'indice que le site leur compare.
const INDEPENDANCE = 'https://www.independance-am.com/wp-admin/admin-ajax.php';
const INDEPENDANCE_FUNDS = [
  { funds: 'ie-europe-i,ie-europe-x,ie-europe-a', compare: 'stoxx-europe', isins: ['LU1832175001', 'LU1832174889', 'LU1832174962'] },
  { funds: 'ie-europe-mid-a,ie-europe-mid-i,ie-europe-mid-b', compare: 'stoxx-europe-mid', isins: ['LU2798962978', 'LU2798962895', 'LU2798963190'] },
  { funds: 'ie-x,ie-a,ie-i', compare: 'cac-midsmall-nr', isins: ['LU0104337620', 'LU0131510165', 'LU1964632324'] },
];
const HYPERLIQUID = 'https://api.hyperliquid.xyz/info';
// Service (non documenté, sans clé) qui alimente les fiches de fonds publiques d'Amundi Épargne salariale.
const AMUNDI = 'https://www.amundi-ee.com/product-services/fdr/share/v3/isin';
// ISIN (les codes AMF « QS… » des fonds d'épargne salariale n'en sont pas).
const ISIN_RE = /^(?!QS)[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
const FCPE_RE = /^QS[A-Z0-9]{10}$/;
const AMUNDI_RE = /^amundi:/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Clé gratuite CoinGecko « Demo » facultative (10 000 appels/mois, 100/min) ; sans clé : API publique,
// environ 5 appels/minute par IP.
const coingeckoHeaders = () => {
  const key = String(process.env.WEALTH_LENS_COINGECKO_API_KEY || '').trim();
  return key ? { 'x-cg-demo-api-key': key } : {};
};

async function getJson(url) {
  const headers = url.startsWith(COINGECKO) ? { ...UA, ...coingeckoHeaders() } : UA;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} sur ${new URL(url).host}`);
  return res.json();
}

/** Cotation Yahoo d'un ISIN (préférence : euro, place de Paris, puis la première réponse) : { symbol, name } ou null. */
export async function yahooSearchIsin(isin) {
  const data = await getJson(`${YAHOO}/v1/finance/search?q=${encodeURIComponent(isin)}&quotesCount=10&newsCount=0`);
  const quotes = (data.quotes || []).filter((q) => q.symbol && q.isYahooFinance !== false);
  if (!quotes.length) return null;
  const rank = (q) => (q.symbol.endsWith('.PA') ? 0 : /\.(AS|DE|MI|F|BR)$/.test(q.symbol) ? 1 : 2);
  const best = quotes.sort((a, b) => rank(a) - rank(b))[0];
  return { symbol: best.symbol, name: best.longname || best.shortname || null };
}

/** Symbole Yahoo d'un ISIN (préférence : euro, place de Paris, puis la première réponse). */
export async function yahooSymbolForIsin(isin) {
  return (await yahooSearchIsin(isin))?.symbol ?? null;
}

const fxCache = new Map();
async function yahooQuote(symbol) {
  const data = await getJson(`${YAHOO}/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=1d`);
  const meta = data.chart?.result?.[0]?.meta;
  if (!meta || !(meta.regularMarketPrice > 0)) throw new Error(`Pas de cours pour ${symbol}`);
  let price = meta.regularMarketPrice;
  let time = meta.regularMarketTime || 0;
  // Fonds : la dernière valeur liquidative de la série peut être plus récente que regularMarketPrice.
  const result = data.chart.result[0];
  const closes = result.indicators?.quote?.[0]?.close || [];
  for (let i = closes.length - 1; i >= 0; i--) {
    if (closes[i] > 0) {
      if ((result.timestamp?.[i] || 0) > time) {
        price = closes[i];
        time = result.timestamp[i];
      }
      break;
    }
  }
  const date = time ? new Date(time * 1000).toISOString().slice(0, 10) : null;
  // Clôture de la veille (variation du jour) : celle de la place, déduite de la variation
  // donnée par Yahoo (regularMarketChangePercent, comme chez le courtier). La série quotidienne
  // n'est qu'un secours : pour un ETF peu échangé, Yahoo y répète un vieux cours les jours
  // sans transaction (volume 0), d'où un écart de plusieurs points (World x2, nov. 2026).
  let prev = null;
  const change = Number(meta.fulldayChangePercent ?? meta.regularMarketChangePercent);
  if (price === meta.regularMarketPrice && Number.isFinite(change) && change > -100) prev = price / (1 + change / 100);
  else if (date) {
    const volumes = result.indicators?.quote?.[0]?.volume || [];
    for (let i = closes.length - 1; i >= 0; i--) {
      const t = result.timestamp?.[i];
      if (closes[i] > 0 && volumes[i] !== 0 && t && new Date(t * 1000).toISOString().slice(0, 10) < date) {
        prev = closes[i];
        break;
      }
    }
  }
  let currency = meta.currency || 'EUR';
  let factor = 1;
  let fx = { price: 1 };
  if (currency === 'GBp' || currency === 'GBX') {
    factor = 0.01;
    currency = 'GBP';
  }
  if (currency !== 'EUR') {
    if (!fxCache.has(currency)) fxCache.set(currency, await yahooQuote(`${currency}EUR=X`));
    fx = fxCache.get(currency);
  }
  // Clôture de la veille au taux de change de la veille : la variation du jour en euros compte
  // aussi celle de la devise (à taux constant, elle ne dirait que la variation en dollars).
  return { price: price * factor * fx.price, date, ...(prev > 0 && { prev: prev * factor * (fx.prev || fx.price) }) };
}

/** Lit la réponse de justETF (JSON ou XML selon les en-têtes). Renvoie { price, date } ou null. */
export function parseJustEtf(text) {
  let price = null;
  let date = null;
  try {
    const j = JSON.parse(text);
    price = Number(j.latestQuote?.raw ?? j.latestQuote);
    const d = j.latestQuoteDate;
    if (Array.isArray(d) && d.length === 3) date = d.map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-');
    else if (typeof d === 'string') date = d.slice(0, 10);
  } catch {
    price = Number(/<latestQuote>\s*<raw>([\d.]+)<\/raw>/.exec(text)?.[1]);
    const parts = [...text.matchAll(/<latestQuoteDate>(\d+)<\/latestQuoteDate>/g)].map((m) => m[1]);
    if (parts.length === 3) date = parts.map((n, i) => n.padStart(i ? 2 : 4, '0')).join('-');
  }
  if (!(price > 0)) return null;
  // Cours de la veille (JSON seulement) : variation du jour.
  let prev = null;
  try {
    const j = JSON.parse(text);
    prev = Number(j.previousQuote?.raw ?? j.previousQuote);
  } catch {
    prev = null;
  }
  return { price, date, ...(prev > 0 && { prev }) };
}

/**
 * Historique justETF (courbe de cours de l'ETF en euros, dividendes non réinvestis : le
 * cours de la part, comme le reste de la courbe). Réponse { series: [{ date, value: { raw } }] }.
 * Renvoie [{ date, price }].
 */
export function parseJustEtfChart(json) {
  const out = [];
  for (const x of json?.series || []) {
    const date = typeof x.date === 'string' ? x.date.slice(0, 10) : null;
    const price = Number(x.value?.raw ?? x.value);
    if (date && price > 0) out.push({ date, price });
  }
  return out;
}

/**
 * Historique justETF en euros ; dividends : distributions réinvesties (rendement total). Attention :
 * justETF ajoute alors les dividendes en avant (le dernier point n'est plus le cours coté) ; à
 * réserver aux calculs de rendement (écart de suivi), jamais à la valorisation d'une ligne.
 */
async function justEtfHistory(isin, from, { dividends = false } = {}) {
  const to = new Date().toISOString().slice(0, 10);
  const url = `${JUSTETF}/${isin}/performance-chart?locale=fr&currency=EUR&valuesType=MARKET_VALUE&reduceData=false&includeDividends=${dividends}&dateFrom=${from}&dateTo=${to}`;
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`HTTP ${res.status} sur www.justetf.com (historique)`);
  return parseJustEtfChart(await res.json());
}

/** Rendement total d'un ETF selon justETF (distributions réinvesties) : [{ date, price }] en euros. */
export function justEtfTotalReturn(isin, from) {
  return justEtfHistory(String(isin).trim().toUpperCase(), from, { dividends: true });
}

/**
 * Symbole pour l'historique d'une ligne vendue (plus de position) : Yahoo par l'ISIN, sinon
 * justETF pour un ISIN valide, Amundi pour un code de fonds d'épargne salariale. Renvoie le symbole ou null.
 */
export async function historySymbolForIsin(isin) {
  const s = String(isin || '').trim().toUpperCase();
  if (!s) return null;
  try {
    const y = await yahooSymbolForIsin(s);
    if (y) return y;
  } catch {
    // Recherche Yahoo indisponible : justETF.
  }
  if (FCPE_RE.test(s)) return `amundi:${s}`;
  return ISIN_RE.test(s) ? `justetf:${s}` : null;
}

/** Cours en euros d'un ETF chez justETF, ou null s'il n'y est pas. */
async function justEtfQuote(isin) {
  const res = await fetch(`${JUSTETF}/${isin}/quote?locale=fr&currency=EUR&isin=${isin}`, { headers: UA, signal: AbortSignal.timeout(15000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status} sur www.justetf.com`);
  return parseJustEtf(await res.text());
}

// Codes absents de chez Amundi (fonds d'un autre gérant) : pas redemandés avant le lendemain.
const notAtAmundi = new Map();

/** Part d'un fonds chez Amundi (champs demandés), ou null si le code y est inconnu ou n'est pas en euros (sauf anyCurrency). */
async function amundiShare(code, fields, timeout, { anyCurrency = false } = {}) {
  const today = new Date().toISOString().slice(0, 10);
  if (!/^[A-Z0-9]{12}$/.test(code) || notAtAmundi.get(code) === today) return null;
  const res = await fetch(`${AMUNDI}/${code}`, {
    method: 'POST',
    headers: { ...UA, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: ['isin', 'currency.iso3Code', ...fields] }),
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} sur www.amundi-ee.com`);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error('Format non reconnu (www.amundi-ee.com)');
  if (!data.length) notAtAmundi.set(code, today);
  const share = data.find((x) => x?.isin === code);
  return share && (anyCurrency || share.currency?.iso3Code === 'EUR') ? share : null;
}

/** Dernière valeur liquidative chez Amundi : { price, date, prev? } ou null. */
async function amundiQuote(code) {
  const nav = (await amundiShare(code, ['lastNav.value', 'lastNav.date', 'lastNav.variationPercent'], 10000))?.lastNav;
  const price = Number(nav?.value);
  if (!(price > 0) || !DATE_RE.test(nav.date || '')) return null;
  const change = Number(nav.variationPercent ?? NaN);
  return { price, date: nav.date, ...(change > -100 && { prev: price / (1 + change / 100) }) };
}

/** Valeurs liquidatives quotidiennes chez Amundi depuis une date (10 ans au plus) : [{ date, price }]. */
async function amundiHistory(code, from) {
  const share = await amundiShare(code, ['navHistory.date', 'navHistory.value'], 20000);
  return (share?.navHistory || [])
    .filter((x) => DATE_RE.test(x?.date || '') && x.date >= from && Number(x.value) > 0)
    .map((x) => ({ date: x.date, price: Number(x.value) }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

/**
 * Valeurs liquidatives officielles d'un ETF Amundi (ou ex-Lyxor), 10 ans au plus, chacune dans sa devise
 * d'origine (une part peut en changer) : { accumulating, rows: [{ date, price, currency }] }, ou null si
 * Amundi ne connaît pas l'ISIN. accumulating : true (part capitalisante), false (distribuante), null (les
 * deux sont permis). Le service laisse parfois une demande sans réponse : un second essai.
 */
export async function amundiEtfNav(isin) {
  const fields = ['shareType.key', 'navHistory.date', 'navHistory.value', 'navHistory.currency.iso3Code'];
  const read = () => amundiShare(isin, fields, 12000, { anyCurrency: true });
  const share = await read().catch(read);
  if (!share) return null;
  const type = String(share.shareType?.key || '');
  return {
    accumulating: /\.c$/.test(type) ? true : /part\.d$/.test(type) ? false : null,
    rows: (share.navHistory || [])
      .filter((x) => DATE_RE.test(x?.date || '') && Number(x.value) > 0)
      .map((x) => ({ date: x.date, price: Number(x.value), currency: x.currency?.iso3Code || share.currency?.iso3Code || 'EUR' }))
      .sort((a, b) => (a.date < b.date ? -1 : 1)),
  };
}

/**
 * Valeur liquidative d'une part dans le tableau de performances d'Indépendance AM : { price, date }, ou
 * null si la part, la colonne ou la date n'y sont pas (page modifiée : mieux vaut rien qu'un faux cours).
 */
export function parseIndependance(html, isin) {
  const $ = cheerio.load(html);
  const id = $('option').filter((_, o) => $(o).text().includes(isin)).first().attr('value');
  const table = $('.performance-table-container').filter((_, d) => $(d).attr('id') === id).first();
  const column = table.find('th').toArray().findIndex((th) => /^(NAV|VL|Valeur liquidative)$/i.test($(th).text().trim()));
  if (!id || column < 0) return null;
  const cell = table.find('tbody tr').first().find('td').eq(column).text().replace(/\s/g, '');
  const day = /(\d{2})\/(\d{2})\/(\d{4})/.exec(table.find('.label').text());
  if (!/^\d+,\d+$/.test(cell) || !day) return null;
  const price = Number(cell.replace(',', '.'));
  return price > 0 ? { price, date: `${day[3]}-${day[2]}-${day[1]}` } : null;
}

// Le site publie une valeur par jour : sa réponse est gardée une heure.
const INDEPENDANCE_CACHE_MS = 3_600_000;
const independanceTables = new Map();

/** Dernière valeur liquidative d'une part chez Indépendance AM : { price, date } ou null. */
async function independanceQuote(isin) {
  const fund = INDEPENDANCE_FUNDS.find((f) => f.isins.includes(isin));
  const cached = independanceTables.get(fund.funds);
  if (cached && Date.now() - cached.at < INDEPENDANCE_CACHE_MS) return parseIndependance(cached.html, isin);
  const res = await fetch(INDEPENDANCE, {
    method: 'POST',
    headers: UA,
    body: new URLSearchParams({ action: 'get_contents_performance_table', funds: fund.funds, fund_compare: fund.compare }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} sur www.independance-am.com`);
  // Réponse WordPress : { success, data }, où data est le HTML encodé une seconde fois en JSON.
  const html = JSON.parse((await res.json()).data);
  const quote = parseIndependance(html, isin);
  if (quote) independanceTables.set(fund.funds, { at: Date.now(), html });
  return quote;
}

/**
 * Valeur liquidative d'un fonds aussi publiée par son gérant : gérant (manager : promesse) et Yahoo sont
 * lus ensemble, la plus récente l'emporte (Yahoo peut rester plusieurs jours sans publier). Une source en
 * panne n'empêche pas l'autre de servir. Le symbole de la ligne ne change pas. null : introuvable.
 */
async function managedFundQuote(code, symbol, manager, fallbackSymbol = null) {
  const fromYahoo = async () => {
    const s = AMUNDI_RE.test(symbol) || !symbol ? await yahooSymbolForIsin(code) : symbol;
    return s ? { symbol: s, ...(await yahooQuote(s)) } : null;
  };
  const [direct, yahoo] = await Promise.allSettled([manager, fromYahoo()]);
  const m = direct.value;
  const y = yahoo.value;
  if (!m && !y) {
    if (yahoo.status === 'rejected') throw yahoo.reason;
    return null;
  }
  const best = m && (!y || m.date >= (y.date || '')) ? m : y;
  return { ...best, symbol: symbol || y?.symbol || fallbackSymbol };
}

/** Fonds sans autre symbole choisi à la main : vide, ou identifiant de fonds Yahoo (« 0P… »). */
const fundSymbol = (symbol) => !symbol || /^0P/i.test(symbol);

/** Cours chez le gérant et Yahoo, pour les fonds dont on connaît le site ; undefined pour les autres lignes. */
function managerQuote(symbol, isin) {
  const amundi = fcpeCode(symbol, isin);
  if (amundi) return managedFundQuote(amundi, symbol, amundiQuote(amundi), `amundi:${amundi}`);
  const code = String(isin || '').trim().toUpperCase();
  if (fundSymbol(symbol) && INDEPENDANCE_FUNDS.some((f) => f.isins.includes(code))) return managedFundQuote(code, symbol, independanceQuote(code));
  return undefined;
}

/** Code du fonds à lire aussi chez Amundi, ou null (ligne avec un autre symbole choisi à la main). */
function fcpeCode(symbol, isin) {
  if (AMUNDI_RE.test(symbol)) return symbol.slice(7).trim().toUpperCase();
  const code = String(isin || '').trim().toUpperCase();
  return FCPE_RE.test(code) && fundSymbol(symbol) ? code : null;
}

/**
 * Historique quotidien d'une crypto en euros. Bitcoin et Ethereum : Yahoo (BTC-EUR, ETH-EUR,
 * historique complet). Hyperliquid : bougies quotidiennes de l'API Hyperliquid (HYPE/USDC,
 * historique complet depuis le lancement), converties en euros au cours EUR/USD du jour (Yahoo).
 * Les autres : CoinGecko, limité aux 365 derniers jours sans clé d'API (avant, la courbe
 * s'appuie sur les cours des mouvements). Renvoie [{ date, price }].
 */
const YAHOO_CRYPTO = { bitcoin: 'BTC-EUR', ethereum: 'ETH-EUR' };
// Identifiant CoinGecko → paires Hyperliquid (spot HYPE/USDC « @107 », puis le perpétuel).
const HYPERLIQUID_COINS = { hyperliquid: ['@107', 'HYPE'] };
async function coingeckoHistory(id, from) {
  if (!id || id === 'null') return [];
  if (YAHOO_CRYPTO[id]) return fetchHistory(YAHOO_CRYPTO[id], from, '1d');
  if (HYPERLIQUID_COINS[id]) {
    try {
      const rows = await hyperliquidHistory(HYPERLIQUID_COINS[id], from);
      if (rows.length) return rows;
    } catch {
      // API Hyperliquid indisponible : CoinGecko (365 derniers jours).
    }
  }
  // 364 jours : la limite de l'API publique (365) est refusée pile au bord.
  const days = Math.min(364, Math.max(1, Math.ceil((Date.now() - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 7));
  const data = await getJson(`${COINGECKO}/coins/${encodeURIComponent(id)}/market_chart?vs_currency=eur&days=${days}&interval=daily`);
  return parseCoingeckoChart(data);
}

/** Bougies quotidiennes en dollars d'une paire Hyperliquid (première paire qui répond), en euros. */
async function hyperliquidHistory(coins, from) {
  const startTime = Date.parse(`${from}T00:00:00Z`) - 7 * 86400000;
  for (const coin of coins) {
    const res = await fetch(HYPERLIQUID, {
      method: 'POST',
      headers: { ...UA, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'candleSnapshot', req: { coin, interval: '1d', startTime, endTime: Date.now() } }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} sur api.hyperliquid.xyz`);
    const usd = parseHyperliquidCandles(await res.json());
    if (usd.length) return toEur(usd, await yahooRawHistory('EURUSD=X', from));
  }
  return [];
}

/** Réponse delegatorRewards d'Hyperliquid → [{ time (ms), amount }] (récompenses de délégation et commissions de validateur). */
export function parseHyperliquidRewards(rows) {
  if (!Array.isArray(rows)) throw new Error('Réponse inattendue de api.hyperliquid.xyz');
  return rows.map((r) => ({ time: Number(r?.time), amount: Number(r?.totalAmount) })).filter((r) => Number.isFinite(r.time) && r.amount > 0).sort((a, b) => a.time - b.time);
}

/** Récompenses de staking versées à une adresse publique Hyperliquid (API publique, sans clé). */
export async function fetchHyperliquidRewards(address) {
  const res = await fetch(HYPERLIQUID, {
    method: 'POST',
    headers: { ...UA, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'delegatorRewards', user: address }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} sur api.hyperliquid.xyz`);
  return parseHyperliquidRewards(await res.json());
}

/** Bougies candleSnapshot d'Hyperliquid → [{ date, price }] (clôture du jour, en dollars). */
export function parseHyperliquidCandles(candles) {
  const byDay = new Map();
  for (const c of Array.isArray(candles) ? candles : []) {
    const price = Number(c?.c);
    if (price > 0 && Number.isFinite(c?.t)) byDay.set(new Date(c.t).toISOString().slice(0, 10), price);
  }
  return [...byDay].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, price]) => ({ date, price }));
}

/**
 * Cours en dollars → euros, au dernier cours EUR/USD (dollars pour un euro) connu ce jour-là
 * (week-ends : celui du vendredi). Jours avant le premier cours EUR/USD : premier cours connu.
 */
export function toEur(usdRows, eurUsd) {
  const fx = [...eurUsd].filter((r) => r.price > 0).sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!fx.length) throw new Error('Pas de cours EUR/USD');
  let i = 0;
  return usdRows.map((r) => {
    while (i + 1 < fx.length && fx[i + 1].date <= r.date) i++;
    return { date: r.date, price: r.price / fx[i].price };
  });
}

/** Réponse market_chart de CoinGecko → [{ date, price }] (un cours par jour, le dernier du jour). */
export function parseCoingeckoChart(data) {
  const byDay = new Map();
  for (const [t, price] of data?.prices || []) if (price > 0) byDay.set(new Date(t).toISOString().slice(0, 10), price);
  return [...byDay].map(([date, price]) => ({ date, price }));
}

async function coingeckoId(name) {
  const data = await getJson(`${COINGECKO}/search?query=${encodeURIComponent(name)}`);
  return data.coins?.[0]?.id || null;
}

/**
 * Cours en euros de chaque position cotable. positions : [{ label, isin, assetClass, quoteSymbol }]
 * Renvoie [{ index, symbol, price, date, prev? } | { index, error }] (« manuel » : ignorée).
 * prev : cours de référence de la variation du jour (clôture de la veille ; cryptos : il y a 24 h).
 */
export async function fetchQuotes(positions) {
  fxCache.clear();
  const out = [];
  const crypto = [];
  for (const [index, p] of positions.entries()) {
    let symbol = (p.quoteSymbol || '').trim();
    try {
      if (symbol.toLowerCase() === 'manuel') continue;
      if (!symbol && p.assetClass === 'Crypto') symbol = `coingecko:${await coingeckoId(p.label)}`;
      const managed = p.assetClass === 'Crypto' ? undefined : managerQuote(symbol, p.isin);
      if (managed) {
        const q = await managed;
        out.push(q ? { index, ...q } : { index, symbol: null, error: 'Introuvable sur Yahoo Finance' });
        continue;
      }
      if (!symbol && p.isin) symbol = (await yahooSymbolForIsin(p.isin)) || '';
      const isin = String(p.isin || '').trim().toUpperCase();
      if (!symbol && ISIN_RE.test(isin) && p.assetClass !== 'Crypto') symbol = `justetf:${isin}`;
      if (!symbol || symbol === 'coingecko:null') {
        out.push({ index, symbol: null, error: p.assetClass === 'Crypto' ? 'Introuvable sur CoinGecko' : 'Introuvable sur Yahoo Finance' });
        continue;
      }
      if (symbol.toLowerCase().startsWith('justetf:')) {
        const q = await justEtfQuote(symbol.slice(8).trim().toUpperCase());
        out.push(q ? { index, symbol, ...q } : { index, symbol: null, error: 'Introuvable sur Yahoo Finance et justETF' });
        continue;
      }
      if (symbol.startsWith('coingecko:')) {
        crypto.push({ index, symbol, id: symbol.slice(10) });
        continue;
      }
      out.push({ index, symbol, ...(await yahooQuote(symbol)) });
    } catch (e) {
      out.push({ index, symbol: symbol || null, error: e.message });
    }
  }
  if (crypto.length) {
    try {
      const ids = [...new Set(crypto.map((c) => c.id))].join(',');
      const prices = await getJson(`${COINGECKO}/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=eur&include_24hr_change=true`);
      const today = new Date().toISOString().slice(0, 10);
      for (const c of crypto) {
        const price = prices[c.id]?.eur;
        // Cryptos (marché continu) : cours d'il y a 24 h, déduit de la variation sur 24 h.
        const change = Number(prices[c.id]?.eur_24h_change);
        const prev = Number.isFinite(change) && change > -100 ? price / (1 + change / 100) : null;
        out.push(price > 0 ? { index: c.index, symbol: c.symbol, price, date: today, ...(prev > 0 && { prev }) } : { index: c.index, symbol: c.symbol, error: `Pas de cours pour ${c.id}` });
      }
    } catch (e) {
      for (const c of crypto) out.push({ index: c.index, symbol: c.symbol, error: e.message });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

/**
 * Cours historiques quotidiens (ou hebdomadaires : interval '1wk') en euros depuis une date (Yahoo Finance,
 * ou justETF pour un symbole « justetf:ISIN » ; pas CoinGecko). Devise convertie date par date, au
 * dernier taux de change connu ce jour-là (jamais un taux plus récent sur une date passée).
 * adjusted (défaut) : cours ajustés des distributions (rendement total : indices, lignes sans
 * dividende au journal) ; false : cours cotés, cohérents avec les parts détenues quand les
 * dividendes sont saisis au journal (sinon ils compteraient deux fois).
 * isin : pour un fonds d'épargne salariale (« QS… »), les jours que Yahoo n'a pas encore publiés
 * sont complétés chez Amundi.
 * Renvoie [{ date, price }].
 */
export async function fetchHistory(symbol, from, interval = '1d', { adjusted = true, isin = null } = {}) {
  const s = String(symbol || '').trim();
  if (AMUNDI_RE.test(s)) return amundiHistory(fcpeCode(s), from);
  const code = s && interval === '1d' ? fcpeCode(s, isin) : null;
  if (code) {
    const [yahoo, amundi] = await Promise.allSettled([fetchHistory(s, from, interval, { adjusted }), amundiHistory(code, from)]);
    const recent = amundi.value || [];
    if (yahoo.status === 'rejected' && !recent.length) throw yahoo.reason;
    const rows = yahoo.value || [];
    const last = rows.at(-1)?.date || '';
    return [...rows, ...recent.filter((r) => r.date > last)];
  }
  if (/^justetf:/i.test(s)) return justEtfHistory(s.slice(8).trim().toUpperCase(), from);
  if (/^coingecko:/i.test(s)) return coingeckoHistory(s.slice(10).trim(), from);
  if (!s || /^manuel$/i.test(s)) return [];
  const { rows, currency } = await yahooChart(s, from, interval, adjusted);
  let factor = 1;
  let cur = currency;
  if (cur === 'GBp' || cur === 'GBX') {
    factor = 0.01;
    cur = 'GBP';
  }
  if (cur === 'EUR') return rows.map((r) => ({ date: r.date, price: r.price * factor }));
  if (!rows.length) return [];
  // Taux historiques (euros pour une unité de la devise). Jamais le taux du jour en secours :
  // sans série de change, l'historique est refusé plutôt que faux.
  const fx = (await yahooChart(`${cur}EUR=X`, from, '1d', false)).rows;
  if (!fx.length) {
    const error = new Error(`Pas d'historique de change ${cur}/EUR : cours historiques non convertis.`);
    error.missingDates = rows.map((r) => r.date);
    throw error;
  }
  return convertDated(rows, fx, factor);
}

/**
 * Cours dans une devise → euros, au dernier taux connu au plus tard ce jour-là (euros pour une unité).
 * Dates antérieures au premier taux connu : laissées de côté (historique incomplet, jamais converti
 * avec un taux postérieur) ; leur nombre est donné par la propriété « incomplete » du résultat.
 * factor : échelle (pence → livres).
 */
export function convertDated(rows, fxRows, factor = 1) {
  const fx = [...fxRows].filter((r) => r.price > 0).sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!fx.length) throw new Error('Pas de taux de change');
  let i = 0;
  const out = [];
  const missingDates = [];
  for (const r of [...rows].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    if (r.date < fx[0].date) {
      missingDates.push(r.date);
      continue;
    }
    while (i + 1 < fx.length && fx[i + 1].date <= r.date) i++;
    out.push({ date: r.date, price: r.price * factor * fx[i].price });
  }
  out.incomplete = missingDates.length;
  out.missingDates = missingDates;
  return out;
}

/** Série Yahoo brute (sans conversion de devise) : { rows: [{ date, price }], currency }. adjusted : cours ajustés des distributions. */
async function yahooChart(symbol, from, interval = '1d', adjusted = true) {
  const period1 = Math.floor(Date.parse(`${from}T00:00:00Z`) / 1000) - 7 * 86400;
  const data = await getJson(`${YAHOO}/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${period1}&period2=${Math.floor(Date.now() / 1000)}&interval=${interval}`);
  const result = data.chart?.result?.[0];
  if (!result) return { rows: [], currency: 'EUR' };
  const raw = result.indicators?.quote?.[0]?.close || [];
  const adj = result.indicators?.adjclose?.[0]?.adjclose;
  // Cours cotés demandés : jamais de repli sur les cours ajustés (le dividende compterait deux fois).
  const closes = adjusted ? (adj?.length ? adj : raw) : raw;
  const rows = [];
  (result.timestamp || []).forEach((t, i) => {
    if (closes[i] > 0) rows.push({ date: new Date(t * 1000).toISOString().slice(0, 10), price: closes[i] });
  });
  return { rows, currency: result.meta?.currency || 'EUR' };
}

/** Cours quotidiens Yahoo tels quels (taux de change : EURUSD=X = dollars pour un euro). */
export async function yahooRawHistory(symbol, from) {
  return (await yahooChart(symbol, from, '1d')).rows;
}
