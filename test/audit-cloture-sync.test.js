import './people.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../src/patrimoine-store.js';
import { performance, managementFees, mergeRefreshedPrices, positionKey } from '../src/patrimoine-ledger.js';
import { backfillPrices, refreshPrices } from '../src/patrimoine-sync.js';
import { convertDated } from '../src/quotes.js';

const pos = { label: 'Fonds', envelope: 'AV', assetClass: 'Actions', quantity: 10, price: 100, priceDate: '2026-10-01', quoteSymbol: 'TEST' };
const key = positionKey(pos);

test('deux réponses de cours en ordre inverse conservent le dernier cours et sa référence', async (t) => {
  const store = await openStore(':memory:');
  t.after(() => store.close());
  store.write('alice', 'positions', [pos]);
  let release;
  const delay = new Promise((resolve) => { release = resolve; });
  const quote = (price) => [{ index: 0, date: '2026-11-18', price, prev: 99 }];
  const old = refreshPrices(store, 'alice', { now: new Date('2026-11-18T09:00Z'), fetchQuotes: async () => { await delay; return quote(100); } });
  const fresh = await refreshPrices(store, 'alice', { now: new Date('2026-11-18T10:00Z'), fetchQuotes: async () => quote(120) });
  release();
  assert.equal((await old).skipped, true);
  assert.equal(store.read('alice').positions[0].price, 120);
  assert.equal(store.read('alice').pricesAt, '2026-11-18T10:00:00.000Z');
  assert.equal(store.dayQuotes('alice')[0].price, 120);
  mergeRefreshedPrices(fresh.data, { pricesAt: '2026-11-18T09:00:00.000Z', positions: [pos] });
  assert.equal(fresh.data.positions[0].price, 120);
});

test('clôture en montant et frais sans cours daté', () => {
  const opening = { ...pos, type: 'reprise', date: '2026-10-01', price: null, quantity: null, amount: 1000 };
  const args = { movements: [opening], positions: [{ ...pos, quantity: null, price: null, value: 1300 }], keys: [key], end: '2026-10-31', asOf: '2026-11-18' };
  assert.equal(performance(args), null);
  assert.equal(performance({ ...args, movements: [{ ...opening, date: args.end }] }).endValue, 1000);
  assert.equal(performance({ ...args, end: args.asOf }).endValue, 1300);
  const feeArgs = { month: '2026-10', accounts: [{ name: 'AV', kind: 'AV', fee: 1.2 }], movements: [opening], positions: [{ ...pos, price: 130, priceDate: '2026-11-18' }] };
  assert.deepEqual(managementFees(feeArgs), []);
  assert.equal(managementFees({ ...feeArgs, prices: [{ key, date: args.end, price: 110 }] })[0].movement.amount, 1.1);
});

test('un historique de change partiel retire uniquement les dates importées non couvertes', async (t) => {
  const store = await openStore(':memory:');
  t.after(() => store.close());
  store.write('alice', 'positions', [pos]);
  store.write('alice', 'movements', [{ ...pos, date: '2026-10-01', type: 'achat' }]);
  const dates = ['2026-10-01', '2026-10-02', '2026-10-03'];
  store.addPrices('alice', dates.map((date, i) => ({ key, date, price: 75, source: i === 1 ? 'saisi' : 'historique' })));
  const result = await backfillPrices(store, 'alice', { force: true, fetchHistory: async (symbol) => symbol === 'TEST'
    ? convertDated(dates.map((date) => ({ date, price: 100 })), [{ date: dates[2], price: 0.9 }]) : [] });
  assert.deepEqual(result.failed[0].dates, dates.slice(0, 2));
  assert.deepEqual(store.prices('alice').map(({ date, price }) => [date, price]), [[dates[1], 75], [dates[2], 90]]);
});
