import './people.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../src/patrimoine-store.js';
import { cryptoPricesAt, cryptoRefreshMinutes, marketRefreshMinutes, refreshCryptoPrices, refreshMarketPrices, refreshPrices } from '../src/patrimoine-sync.js';

const btc = { label: 'Bitcoin', envelope: 'Ledger', assetClass: 'Crypto', quantity: 0.1, price: 40000, priceDate: '2026-12-04', quoteSymbol: 'coingecko:bitcoin' };
const etf = { label: 'ETF', envelope: 'PEA', assetClass: 'Actions', isin: 'FR0000000001', quantity: 10, price: 100, priceDate: '2026-12-04', quoteSymbol: 'ETF.PA' };

test('cryptoRefreshMinutes : 10 par défaut, 0 désactive, au moins 2', () => {
  assert.equal(cryptoRefreshMinutes({}), 10);
  assert.equal(cryptoRefreshMinutes({ WEALTH_LENS_CRYPTO_REFRESH_MINUTES: '15' }), 15);
  assert.equal(cryptoRefreshMinutes({ WEALTH_LENS_CRYPTO_REFRESH_MINUTES: '0' }), 0);
  assert.equal(cryptoRefreshMinutes({ WEALTH_LENS_CRYPTO_REFRESH_MINUTES: '1' }), 2);
  assert.equal(cryptoRefreshMinutes({ WEALTH_LENS_CRYPTO_REFRESH_MINUTES: 'abc' }), 10);
});

test('refreshCryptoPrices : cryptos seules, pricesAt inchangé, au plus une fois par intervalle', async (t) => {
  const store = await openStore(':memory:');
  t.after(() => store.close());
  store.write('alice', 'positions', [btc, etf]);
  store.setPricesAt('alice', '2026-12-05T08:00:00.000Z');
  const asked = [];
  const fetchQuotes = async (ps) => {
    asked.push(ps.map((p) => p.label));
    return ps.map((p, index) => ({ index, symbol: p.quoteSymbol, price: 42000, date: '2026-12-05', prev: 41000 }));
  };
  const now = new Date('2026-12-05T09:00:00Z');
  assert.deepEqual(await refreshCryptoPrices(store, { now, fetchQuotes }), ['alice: crypto (1)']);
  assert.deepEqual(asked, [['Bitcoin']]);
  const data = store.read('alice');
  assert.equal(data.positions.find((p) => p.label === 'Bitcoin').price, 42000);
  assert.equal(data.positions.find((p) => p.label === 'ETF').price, 100);
  assert.equal(data.pricesAt, '2026-12-05T08:00:00.000Z');
  assert.equal(cryptoPricesAt(store, 'alice'), now.toISOString());
  // 5 minutes plus tard : rien. 10 minutes plus tard : de nouveau.
  assert.deepEqual(await refreshCryptoPrices(store, { now: new Date('2026-12-05T09:05:00Z'), fetchQuotes }), []);
  await refreshCryptoPrices(store, { now: new Date('2026-12-05T09:10:00Z'), fetchQuotes });
  assert.equal(asked.length, 2);
  // Désactivé.
  assert.deepEqual(await refreshCryptoPrices(store, { minutes: 0, now: new Date('2026-12-05T10:00:00Z'), fetchQuotes }), []);
  assert.equal(asked.length, 2);
});

test('refreshCryptoPrices : une mise à jour complète récente compte pour les cryptos', async (t) => {
  const store = await openStore(':memory:');
  t.after(() => store.close());
  store.write('alice', 'positions', [btc, etf]);
  let calls = 0;
  const fetchQuotes = async (ps) => {
    calls++;
    return ps.map((p, index) => ({ index, symbol: p.quoteSymbol, price: 50, date: '2026-12-05' }));
  };
  await refreshPrices(store, 'alice', { now: new Date('2026-12-05T09:00:00Z'), fetchQuotes });
  assert.deepEqual(await refreshCryptoPrices(store, { now: new Date('2026-12-05T09:04:00Z'), fetchQuotes }), []);
  assert.equal(calls, 1);
});

test('une mise à jour complète plus lente, partie avant celle des cryptos, reste appliquée', async (t) => {
  const store = await openStore(':memory:');
  t.after(() => store.close());
  store.write('alice', 'positions', [btc, etf]);
  let release;
  const delay = new Promise((resolve) => { release = resolve; });
  const full = refreshPrices(store, 'alice', {
    now: new Date('2026-12-05T09:00:00Z'),
    fetchQuotes: async (ps) => { await delay; return ps.map((p, index) => ({ index, symbol: p.quoteSymbol, price: p.label === 'ETF' ? 111 : 42000, date: '2026-12-05' })); },
  });
  await refreshPrices(store, 'alice', { now: new Date('2026-12-05T09:00:05Z'), only: 'crypto', fetchQuotes: async () => [{ index: 0, symbol: 'coingecko:bitcoin', price: 42100, date: '2026-12-05' }] });
  release();
  assert.equal((await full).skipped, false);
  assert.equal(store.read('alice').positions.find((p) => p.label === 'ETF').price, 111);
});

test('marketRefreshMinutes : 10 par défaut, 0 désactive, au moins 2', () => {
  assert.equal(marketRefreshMinutes({}), 10);
  assert.equal(marketRefreshMinutes({ WEALTH_LENS_MARKET_REFRESH_MINUTES: '5' }), 5);
  assert.equal(marketRefreshMinutes({ WEALTH_LENS_MARKET_REFRESH_MINUTES: '0' }), 0);
  assert.equal(marketRefreshMinutes({ WEALTH_LENS_MARKET_REFRESH_MINUTES: '1' }), 2);
});

test('refreshMarketPrices : bourse seule, pendant la séance, au plus une fois par intervalle', async (t) => {
  const store = await openStore(':memory:');
  t.after(() => store.close());
  store.write('alice', 'positions', [btc, etf]);
  const asked = [];
  const fetchQuotes = async (ps) => {
    asked.push(ps.map((p) => p.label));
    return ps.map((p, index) => ({ index, symbol: p.quoteSymbol, price: 105, date: '2026-12-07' }));
  };
  // Samedi : bourse fermée.
  assert.deepEqual(await refreshMarketPrices(store, { now: new Date('2026-12-05T10:00:00Z'), fetchQuotes }), []);
  // Lundi 11 h (Paris) : ETF seul, pricesAt avancé, heure crypto inchangée.
  const now = new Date('2026-12-07T10:00:00Z');
  assert.deepEqual(await refreshMarketPrices(store, { now, fetchQuotes }), ['alice: bourse (1)']);
  assert.deepEqual(asked, [['ETF']]);
  assert.equal(store.read('alice').positions.find((p) => p.label === 'ETF').price, 105);
  assert.equal(store.read('alice').positions.find((p) => p.label === 'Bitcoin').price, 40000);
  assert.equal(store.read('alice').pricesAt, now.toISOString());
  assert.equal(cryptoPricesAt(store, 'alice'), null);
  assert.deepEqual(await refreshMarketPrices(store, { now: new Date('2026-12-07T10:05:00Z'), fetchQuotes }), []);
  await refreshMarketPrices(store, { now: new Date('2026-12-07T10:10:00Z'), fetchQuotes });
  assert.equal(asked.length, 2);
  // Après la clôture (17 h 55 Paris, différé compris) : rien.
  assert.deepEqual(await refreshMarketPrices(store, { now: new Date('2026-12-07T16:56:00Z'), fetchQuotes }), []);
});
