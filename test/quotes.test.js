import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fetchHistory, fetchQuotes, historySymbolForIsin, parseIndependance, parseJustEtf } from '../src/quotes.js';

const XML = `<ETFQuoteResponse><latestQuote><raw>63.57</raw><localized>63,57</localized></latestQuote>
<latestQuoteDate>2026</latestQuoteDate><latestQuoteDate>11</latestQuoteDate><latestQuoteDate>3</latestQuoteDate></ETFQuoteResponse>`;

test('parseJustEtf lit le JSON et le XML', () => {
  assert.deepEqual(parseJustEtf(XML), { price: 63.57, date: '2026-11-03' });
  assert.deepEqual(parseJustEtf(JSON.stringify({ latestQuote: { raw: 63.57 }, latestQuoteDate: [2026, 11, 3] })), { price: 63.57, date: '2026-11-03' });
  assert.equal(parseJustEtf('{}'), null);
});

function mockFetch(routes) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const hit = routes.find(([re]) => re.test(String(url)));
    if (!hit) return new Response('Not Found', { status: 404 });
    const body = typeof hit[1] === 'string' ? hit[1] : JSON.stringify(hit[1]);
    return new Response(body, { status: 200 });
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
}

test('fetchQuotes : ETF absent de Yahoo trouvé sur justETF', async () => {
  const m = mockFetch([[/finance\/search/, { quotes: [] }], [/justetf\.com\/api\/etfs\/IE00B4L5Y983/, XML]]);
  try {
    const [q] = await fetchQuotes([{ label: 'iShares Core MSCI World', isin: 'IE00B4L5Y983', assetClass: 'Actions' }]);
    assert.deepEqual(q, { index: 0, symbol: 'justetf:IE00B4L5Y983', price: 63.57, date: '2026-11-03' });
  } finally {
    m.restore();
  }
});

test('fetchQuotes : code AMF inconnu reste introuvable, sans appel à justETF', async () => {
  const m = mockFetch([[/finance\/search/, { quotes: [] }]]);
  try {
    const [q] = await fetchQuotes([{ label: 'FCPE', isin: 'QS0000000001', assetClass: 'Actions' }]);
    assert.equal(q.error, 'Introuvable sur Yahoo Finance');
    assert.ok(!m.calls.some((u) => u.includes('justetf')));
  } finally {
    m.restore();
  }
});

test('fetchQuotes : fonds, la dernière valeur liquidative de la série l’emporte', async () => {
  const chart = { chart: { result: [{
    meta: { currency: 'EUR', regularMarketPrice: 40.45, regularMarketTime: 1793394000 },
    timestamp: [1793343600, 1793602800, 1793689200],
    indicators: { quote: [{ close: [40.45, 40.21, null] }] },
  }] } };
  const m = mockFetch([[/chart\/0P0000TEST\.F/, chart]]);
  try {
    const [q] = await fetchQuotes([{ label: 'PEE', isin: 'QS0000000001', assetClass: 'Actions', quoteSymbol: '0P0000TEST.F' }]);
    assert.equal(q.price, 40.21);
    assert.equal(q.date, new Date(1793602800 * 1000).toISOString().slice(0, 10));
  } finally {
    m.restore();
  }
});

test('fetchQuotes : ETF peu échangé, clôture de la veille tirée de la variation de la place', async () => {
  const day = (d) => Date.parse(`${d}T08:00:00Z`) / 1000;
  // Cas type (LQQ.PA) : la série répète 5,526 sans volume, la place donne +2,699 %.
  const chart = { chart: { result: [{
    meta: { currency: 'EUR', regularMarketPrice: 5.48, regularMarketTime: day('2026-11-11') + 3600, regularMarketChangePercent: 2.699, chartPreviousClose: 5.526 },
    timestamp: [day('2026-11-09'), day('2026-11-10'), day('2026-11-11')],
    indicators: { quote: [{ close: [5.526, 5.526, 5.48], volume: [0, 0, 29878] }] },
  }] } };
  const m = mockFetch([[/chart\/LQQ\.PA/, chart]]);
  try {
    const [q] = await fetchQuotes([{ label: 'World x2', isin: 'FR0010342592', assetClass: 'Actions', quoteSymbol: 'LQQ.PA' }]);
    assert.ok(Math.abs((q.price / q.prev - 1) * 100 - 2.699) < 1e-9);
  } finally {
    m.restore();
  }
});

test('fetchQuotes : clôture de la veille (ETF) et cours d’il y a 24 h (crypto) pour la variation du jour', async () => {
  const day = (d) => Date.parse(`${d}T08:00:00Z`) / 1000;
  const chart = { chart: { result: [{
    meta: { currency: 'EUR', regularMarketPrice: 9.7, regularMarketTime: day('2026-11-06') + 3600 },
    timestamp: [day('2026-11-04'), day('2026-11-05'), day('2026-11-06')],
    indicators: { quote: [{ close: [10.4, 10, 9.7] }] },
  }] } };
  const m = mockFetch([[/chart\/LQQ\.PA/, chart], [/simple\/price.*include_24hr_change=true/, { bitcoin: { eur: 95, eur_24h_change: -5 } }]]);
  try {
    const [etf, btc] = await fetchQuotes([
      { label: 'World x2', isin: 'FR0010342592', assetClass: 'Actions', quoteSymbol: 'LQQ.PA' },
      { label: 'Bitcoin', assetClass: 'Crypto', quoteSymbol: 'coingecko:bitcoin' },
    ]);
    assert.equal(etf.price, 9.7);
    assert.equal(etf.prev, 10); // clôture du 5, pas celle du 4
    assert.equal(btc.price, 95);
    assert.equal(btc.prev, 100);
  } finally {
    m.restore();
  }
});

test('fetchQuotes : clôture de la veille convertie au taux de change de la veille', async () => {
  const day = (d) => Date.parse(`${d}T08:00:00Z`) / 1000;
  const chart = (currency, prev, last) => ({ chart: { result: [{
    meta: { currency, regularMarketPrice: last, regularMarketTime: day('2026-11-06') + 3600 },
    timestamp: [day('2026-11-05'), day('2026-11-06')],
    indicators: { quote: [{ close: [prev, last] }] },
  }] } });
  const m = mockFetch([[/chart\/USD\.L/, chart('USD', 100, 101)], [/chart\/PENCE\.L/, chart('GBp', 1000, 1000)], [/chart\/USDEUR/, chart('EUR', 0.9, 0.88)], [/chart\/GBPEUR/, chart('EUR', 1.1, 1.21)]]);
  try {
    const [usd, gbp] = await fetchQuotes([
      { label: 'ETF en dollars', isin: 'IE0000000001', assetClass: 'Actions', quoteSymbol: 'USD.L' },
      { label: 'ETF en pence', isin: 'IE0000000002', assetClass: 'Actions', quoteSymbol: 'PENCE.L' },
    ]);
    assert.ok(Math.abs(usd.price - 88.88) < 1e-9);
    assert.ok(Math.abs(usd.prev - 90) < 1e-9); // +1 % en dollars, mais −1,24 % en euros
    assert.ok(Math.abs(gbp.price - 12.1) < 1e-9);
    assert.ok(Math.abs(gbp.prev - 11) < 1e-9); // cours stable : seule la livre a bougé
  } finally {
    m.restore();
  }
});

// Fonds d'épargne salariale : valeurs liquidatives Yahoo (navs : { date: valeur }) et Amundi.
const yahooFund = (navs) => ({ chart: { result: [{
  meta: { currency: 'EUR', regularMarketPrice: Object.values(navs).at(-1), regularMarketTime: Date.parse(`${Object.keys(navs).at(-1)}T21:00:00Z`) / 1000 },
  timestamp: Object.keys(navs).map((d) => Date.parse(`${d}T07:00:00Z`) / 1000),
  indicators: { quote: [{ close: Object.values(navs) }] },
}] } });
const amundiFund = (isin, navs, currency = 'EUR') => [{
  isin,
  currency: { iso3Code: currency },
  lastNav: { date: Object.keys(navs).at(-1), value: Object.values(navs).at(-1), variationPercent: 0.5 },
  navHistory: Object.entries(navs).map(([date, value]) => ({ date, value })).reverse(),
}];
const fund = (isin, quoteSymbol = '0P0000TEST.F') => ({ label: 'PEE', isin, assetClass: 'Actions', quoteSymbol });

async function withRoutes(routes, fn) {
  const m = mockFetch(routes);
  try {
    return await fn(m.calls);
  } finally {
    m.restore();
  }
}

test('fonds d’épargne salariale : Yahoo en retard, valeur Amundi, symbole de la ligne gardé', () => withRoutes([
  [/chart\/0P0000TEST\.F/, yahooFund({ '2026-12-15': 38.4, '2026-12-16': 38.88 })],
  [/amundi-ee\.com.*QS0000000011/, amundiFund('QS0000000011', { '2026-12-18': 40.53, '2026-12-21': 40.67 })],
], async () => {
  const [q] = await fetchQuotes([fund('QS0000000011')]);
  assert.equal(q.price, 40.67);
  assert.equal(q.date, '2026-12-21');
  assert.equal(q.symbol, '0P0000TEST.F');
  assert.ok(Math.abs(q.prev - 40.67 / 1.005) < 1e-9);
}));

test('fonds d’épargne salariale : Yahoo plus récent qu’Amundi, ou Amundi en panne : Yahoo', async () => {
  const yahoo = [/chart\/0P0000TEST\.F/, yahooFund({ '2026-12-21': 41, '2026-12-22': 42 })];
  await withRoutes([yahoo, [/amundi-ee\.com/, amundiFund('QS0000000012', { '2026-12-21': 41 })]], async () => {
    assert.equal((await fetchQuotes([fund('QS0000000012')]))[0].price, 42);
  });
  for (const amundi of [[], [[/amundi-ee\.com/, '<html>maintenance</html>']], [[/amundi-ee\.com/, amundiFund('QS0000000012', { '2026-12-23': 50 }, 'USD')]]]) {
    await withRoutes([yahoo, ...amundi], async () => {
      const [q] = await fetchQuotes([fund('QS0000000012')]);
      assert.equal(q.error, undefined);
      assert.equal(q.price, 42);
    });
  }
});

test('fonds d’épargne salariale : inconnu de Yahoo (ou Yahoo en panne), Amundi suffit', () => withRoutes([
  [/finance\/search/, { quotes: [] }],
  [/amundi-ee\.com/, amundiFund('QS0000000013', { '2026-12-21': 40.67 })],
], async () => {
  const [auto, set] = await fetchQuotes([fund('QS0000000013', null), fund('QS0000000013')]);
  assert.equal(auto.symbol, 'amundi:QS0000000013');
  assert.equal(auto.price, 40.67);
  assert.equal(set.symbol, '0P0000TEST.F');
  assert.equal(set.price, 40.67);
  assert.equal(await historySymbolForIsin('QS0000000013'), 'amundi:QS0000000013');
}));

test('Amundi : fonds d’un autre gérant demandé une fois par jour ; jamais appelé pour un ETF ou un symbole choisi', () => withRoutes([
  [/chart\//, yahooFund({ '2026-12-21': 41 })],
  [/amundi-ee\.com/, []],
], async (calls) => {
  await fetchQuotes([fund('QS0000000014')]);
  await fetchQuotes([fund('QS0000000014')]);
  await fetchQuotes([fund('FR0011871110', 'PUST.PA'), fund('QS0000000015', 'AUTRE.PA')]);
  assert.equal(calls.filter((u) => u.includes('amundi')).length, 1);
}));

test('fetchHistory : jours manquants chez Yahoo complétés par Amundi, sans toucher aux autres', () => withRoutes([
  [/chart\/0P0000TEST\.F/, yahooFund({ '2026-12-15': 38.4, '2026-12-16': 38.88 })],
  [/amundi-ee\.com/, amundiFund('QS0000000016', { '2026-12-01': 1, '2026-12-16': 99, '2026-12-17': 39.75, '2026-12-18': 40.53 })],
], async (calls) => {
  assert.deepEqual(await fetchHistory('0P0000TEST.F', '2026-12-10', '1d', { isin: 'QS0000000016' }), [
    { date: '2026-12-15', price: 38.4 }, { date: '2026-12-16', price: 38.88 }, { date: '2026-12-17', price: 39.75 }, { date: '2026-12-18', price: 40.53 },
  ]);
  assert.equal((await fetchHistory('amundi:QS0000000016', '2026-12-10')).length, 3);
  calls.length = 0;
  assert.equal((await fetchHistory('0P0000TEST.F', '2026-12-10')).length, 2);
  assert.ok(!calls.some((u) => u.includes('amundi')));
}));

// Tableau de performances d'Indépendance AM (extrait de la réponse du site).
const iamHtml = (shares, { head = 'NAV', day = '18/12/2026' } = {}) => `<div class="module-performance-table"><select>${shares.map(([id, isin]) => `<option value="${id}">I class – ${isin}</option>`).join('')}</select>
${shares.map(([id, , nav]) => `<div class="performance-table-container" id="${id}"><table><thead><tr><th>Performance</th><th>${head}</th><th>YTD</th></tr></thead>
<tbody><tr><td>Indépendance</td><td>
   ${nav}   </td><td>12,2&nbsp;%</td></tr><tr class="compare"><td>STOXX</td><td>—</td><td>12,5&nbsp;%</td></tr></tbody></table><p class="label">Data by ${day} - <strong>Past performance</strong></p></div>`).join('')}</div>`;
const iamReply = (html) => ({ success: true, data: JSON.stringify(html) });

test('parseIndependance : la part demandée, et rien si la page a changé', () => {
  const shares = [['ie-x', 'LU0104337620', '964,16'], ['ie-i', 'LU1964632324', '1&nbsp;087,66']];
  assert.deepEqual(parseIndependance(iamHtml(shares), 'LU1964632324'), { price: 1087.66, date: '2026-12-18' });
  assert.equal(parseIndependance(iamHtml(shares), 'LU1832175001'), null);
  assert.equal(parseIndependance(iamHtml(shares, { head: 'AUM' }), 'LU0104337620'), null);
  assert.equal(parseIndependance(iamHtml(shares, { day: '' }), 'LU0104337620'), null);
  assert.equal(parseIndependance(iamHtml([['ie-x', 'LU0104337620', '—']]), 'LU0104337620'), null);
});

test('Indépendance AM : la valeur la plus récente du gérant ou de Yahoo, réponse du site gardée une heure', () => withRoutes([
  [/chart\/0P0000TEST\.F/, yahooFund({ '2026-12-16': 253.62 })],
  [/chart\/0P0000RECENT\.F/, yahooFund({ '2026-12-21': 262 })],
  [/independance-am\.com/, iamReply(iamHtml([['ie-europe-i', 'LU1832175001', '260,77'], ['ie-europe-x', 'LU1832174889', '251,74']]))],
], async (calls) => {
  const [late, recent] = await fetchQuotes([fund('LU1832175001'), fund('LU1832174889', '0P0000RECENT.F')]);
  assert.deepEqual([late.price, late.date, late.symbol], [260.77, '2026-12-18', '0P0000TEST.F']);
  assert.deepEqual([recent.price, recent.date], [262, '2026-12-21']);
  assert.equal(calls.filter((u) => u.includes('independance')).length, 1);
}));

test('Indépendance AM en panne ou page changée : Yahoo ; ETF du même gérant jamais demandé au site', async () => {
  const yahoo = [/chart\//, yahooFund({ '2026-12-16': 253.62 })];
  for (const reply of [[], [[/independance-am\.com/, '<html>maintenance</html>']], [[/independance-am\.com/, iamReply('<div></div>')]]]) {
    await withRoutes([yahoo, ...reply], async () => {
      const [q] = await fetchQuotes([fund('LU2798962895')]);
      assert.equal(q.error, undefined);
      assert.equal(q.price, 253.62);
    });
  }
  await withRoutes([yahoo], async (calls) => {
    await fetchQuotes([fund('LU3195985372', 'IMID.PA'), fund('LU1832174962', 'AUTRE.PA')]);
    assert.ok(!calls.some((u) => u.includes('independance')));
  });
});
