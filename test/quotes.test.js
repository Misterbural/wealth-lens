import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fetchQuotes, parseJustEtf } from '../src/quotes.js';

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
