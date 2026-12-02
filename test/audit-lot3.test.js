// Non-régression de l'audit de novembre 2026, lot 3 (A4, A6, A7) : change historique, comptes
// bancaires hors euro, dividendes. Données fictives, réponses Yahoo simulées, aucune vraie banque.
import './people.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { openBank } from '../src/patrimoine-bank.js';
import { performance, positionKey } from '../src/patrimoine-ledger.js';
import { openStore } from '../src/patrimoine-store.js';
import { backfillPrices } from '../src/patrimoine-sync.js';
import { convertDated, fetchHistory } from '../src/quotes.js';

const pos = { envelope: 'CTO', label: 'ETF test', isin: 'IE00TEST00001', assetClass: 'Actions', quantity: 10, price: 100, priceDate: '2026-10-01', quoteSymbol: 'TEST' };
const key = positionKey(pos);
const mv = { date: '2026-10-01', type: 'achat', envelope: pos.envelope, label: pos.label, isin: pos.isin, quantity: 10, price: 100, fees: 0 };
const ts = (d) => Date.parse(d) / 1000;

/** Remplace fetch le temps d'un appel ; handler(url) renvoie le résultat Yahoo (chart.result[0]). */
async function withYahoo(handler, fn) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return Response.json({ chart: { result: [handler(String(url))] } });
  };
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = original;
  }
}

// ------------------------------------------------------------------ A4

test('A4 : historique en dollars converti au taux de chaque date', () =>
  withYahoo(
    (url) => (url.includes('USDEUR')
      ? { meta: { currency: 'EUR', regularMarketPrice: 0.8 }, timestamp: [ts('2025-01-02'), ts('2025-06-02'), ts('2026-01-02')], indicators: { quote: [{ close: [1, 0.9, 0.8] }] } }
      : { meta: { currency: 'USD' }, timestamp: [ts('2025-01-02'), ts('2025-03-03'), ts('2026-01-02')], indicators: { quote: [{ close: [100, 100, 100] }] } }),
    async (calls) => {
      const r = await fetchHistory('USDTEST', '2025-01-01');
      // 3 mars : dernier taux connu au plus tard ce jour-là (2 janvier), pas un taux postérieur.
      assert.deepEqual(r.map((p) => [p.date, Math.round(p.price * 100) / 100]), [['2025-01-02', 100], ['2025-03-03', 100], ['2026-01-02', 80]]);
      assert.ok(calls.some((u) => u.includes('USDEUR') && u.includes('period1=')), 'série historique du taux demandée');
    },
  ));

test('A4 : pence convertis, aucun taux futur sur une date passée', () => {
  const fx = [{ date: '2025-01-10', price: 1.2 }, { date: '2025-02-01', price: 1.1 }];
  const r = convertDated([{ date: '2025-01-15', price: 500 }, { date: '2025-02-03', price: 500 }], fx, 0.01);
  assert.deepEqual(r.map((p) => Math.round(p.price * 100) / 100), [6, 5.5]);
});

// ------------------------------------------------------------------ A6

test('A6 : un compte bancaire en dollars n’alimente pas une ligne en euros', async () => {
  const s = await openStore(':memory:');
  try {
    const bank = openBank(s, { config: { appId: null, key: null, syncTimes: ['08:00'], country: 'FR' } });
    s.db.prepare('INSERT INTO bank_links (id, person, aspsp, country, session_id, valid_until, created_at) VALUES (1, ?, ?, ?, ?, ?, ?)').run('alice', 'Banque test', 'FR', 'fictif', '2030-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    const ins = s.db.prepare('INSERT INTO bank_accounts (id, link_id, person, uid, name, product, currency, balance) VALUES (?, 1, ?, ?, ?, ?, ?, ?)');
    ins.run(1, 'alice', 'usd', 'Compte dollars', 'Compte dollars', 'USD', 1000);
    ins.run(2, 'alice', 'eur', 'Compte euros', 'Compte euros', 'EUR', 500);
    assert.throws(() => bank.link('alice', 1, 'new'), /USD/);
    assert.deepEqual(s.read('alice').positions, []);
    bank.link('alice', 2, 'new');
    const line = s.read('alice').positions[0];
    assert.equal(line.value, 500);
    // Compte en dollars rattaché par le passé à la même ligne : son solde n'y est pas ajouté.
    s.db.prepare('UPDATE bank_accounts SET position_key = ? WHERE id = 1').run(positionKey(line));
    bank.link('alice', 2, positionKey(line));
    assert.equal(s.read('alice').positions[0].value, 500);
    // Détacher reste possible quelle que soit la devise.
    bank.link('alice', 1, null);
  } finally {
    s.close();
  }
});

// ------------------------------------------------------------------ A7

const dividendChart = () => ({
  meta: { currency: 'EUR' },
  timestamp: ['2026-01-31', '2026-02-15', '2026-02-28'].map(ts),
  indicators: { quote: [{ close: [100, 90, 90] }], adjclose: [{ adjclose: [90, 90, 90] }] },
});

test('A7 : dividende saisi au journal et cours cotés → pas de double comptage', () =>
  withYahoo(dividendChart, async () => {
    const p = { ...pos, quantity: 1, price: 90, priceDate: '2026-02-28' };
    const ms = [{ ...mv, date: '2025-01-01', quantity: 1, price: 100 }, { ...mv, type: 'dividende', date: '2026-02-15', quantity: null, price: null, amount: 10 }];
    const prices = (await fetchHistory('DIVIDENDTEST', '2026-01-31', '1d', { adjusted: false })).map((x) => ({ key, ...x }));
    const r = performance({ keys: [key], positions: [p], movements: ms, prices, from: '2026-01-31', end: '2026-02-28' });
    assert.equal(r.gain, 0);
    assert.equal(Math.round(r.twr * 100) / 100, 0);
    // La courbe finit au même rendement que le TWR.
    const c = performance({ keys: [key], positions: [p], movements: ms, prices, from: '2026-01-31', end: '2026-02-28', withCurve: true });
    assert.equal(Math.round(c.curve.at(-1).pct * 100) / 100, 0);
    // Les indices gardent les cours ajustés (rendement total).
    assert.deepEqual((await fetchHistory('DIVIDENDTEST', '2026-01-31')).map((x) => x.price), [90, 90, 90]);
  }));

test('A7 : la synchro demande les cours cotés pour les lignes avec dividendes au journal', async () => {
  const s = await openStore(':memory:');
  try {
    const dist = { ...pos, label: 'Distribuant', isin: 'IE00TEST00002', quoteSymbol: 'DIST' };
    s.write('alice', 'positions', [pos, dist]);
    s.write('alice', 'movements', [mv, { ...mv, label: dist.label, isin: dist.isin }, { ...mv, type: 'dividende', label: dist.label, isin: dist.isin, date: '2026-10-20', quantity: null, price: null, amount: 5 }]);
    const asked = {};
    await backfillPrices(s, 'alice', { force: true, fetchHistory: async (symbol, from, interval, opts = {}) => ((asked[symbol] = opts.adjusted !== false), []) });
    assert.equal(asked.TEST, true);
    assert.equal(asked.DIST, false);
  } finally {
    s.close();
  }
});
