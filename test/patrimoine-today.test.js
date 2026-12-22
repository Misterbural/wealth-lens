import './people.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { dropImpact, equityExposure } from '../src/patrimoine-model.js';
import { openStore } from '../src/patrimoine-store.js';
import { runSchedule } from '../src/patrimoine-sync.js';
import { closePayload, dayMoves, openToday } from '../src/patrimoine-today.js';

const pos = (label, extra = {}) => ({ label, isin: `FR${label}`, assetClass: 'Actions', pocket: label, envelope: 'PEA', quantity: 10, price: 100, priceDate: '2026-11-06', ...extra });
const key = (p) => `${(p.envelope || '').toLowerCase()}|${(p.isin || p.label).toLowerCase()}`;

test('exposition effective : levier compté, lignes regroupées, scénarios de baisse', () => {
  const positions = [
    pos('World x2', { leverage: 2, quantity: 300 }), // 30 000 €, exposé 60 000 €
    pos('Nasdaq', { quantity: 500 }), // 50 000 €
    pos('Nasdaq', { envelope: 'AV', quantity: 200 }), // même support, autre enveloppe
    { label: 'Bitcoin', assetClass: 'Crypto', quantity: 1, price: 10_000 },
    { label: 'Livret A', assetClass: 'Liquidités', scope: 'epargne', value: 20_000 },
  ];
  const exp = equityExposure(positions);
  assert.equal(exp.capital, 100_000);
  assert.equal(exp.exposure, 130_000);
  assert.equal(exp.leverageExtra, 30_000);
  assert.equal(exp.crypto, 10_000);
  assert.equal(exp.other, 20_000);
  assert.equal(exp.total, 130_000);
  assert.deepEqual(exp.lines.map((l) => [l.label, l.exposure, l.envelopes.join('+')]), [['Nasdaq', 70_000, 'PEA+AV'], ['World x2', 60_000, 'PEA']]);
  const i = dropImpact(exp, 20, 1500);
  assert.equal(i.loss, 26_000);
  assert.equal(i.withoutLeverage, 20_000);
  assert.equal(i.fromLeverage, 6000);
  assert.ok(Math.abs(i.share - 20) < 1e-9);
  assert.equal(i.months, 17);
});

test('variation du jour : par poche, rapportée à la veille, fonds non cotés et cours périmés exclus, sans montant', () => {
  const positions = [
    pos('Nasdaq', { price: 101 }),
    pos('Nasdaq', { envelope: 'AV', isin: 'LU1', price: 103, quantity: 10 }),
    pos('World x2', { price: 98 }),
    pos('PEE', { isin: 'QS0000000001', quoteSymbol: '0P0000TEST.F', price: 120 }), // fonds : valeur liquidative quotidienne
    pos('Vieux', { priceDate: '2026-10-01' }),
    pos('SCPI', { quoteSymbol: 'manuel' }),
    { label: 'Hyperliquid', assetClass: 'Crypto', pocket: 'Crypto', envelope: 'Ledger', quantity: 5, price: 33, priceDate: '2026-11-06' },
    pos('PEE Amundi', { isin: 'QS0000000002', quoteSymbol: 'amundi:QS0000000002', price: 120 }),
  ];
  // Cours de référence donnés par la source (clôture de la veille ; crypto : il y a 24 h).
  const quotes = [
    { key: key(positions[0]), date: '2026-11-06', price: 101, prev: 100 },
    { key: key(positions[1]), date: '2026-11-06', price: 103, prev: 100 },
    { key: key(positions[2]), date: '2026-11-06', price: 98, prev: 100 },
    { key: key(positions[3]), date: '2026-11-06', price: 120, prev: 100 },
    { key: key(positions[4]), date: '2026-10-01', price: 100, prev: 90 },
    { key: 'ledger|hyperliquid', date: '2026-11-06', price: 33, prev: 30 },
    { key: key(positions[7]), date: '2026-11-06', price: 120, prev: 100 },
  ];
  const m = dayMoves(positions, quotes, '2026-11-06');
  assert.deepEqual(dayMoves(positions, [], '2026-11-06').lines, []); // sans référence : rien
  assert.deepEqual(m.lines.map((l) => [l.name, l.change, l.crypto]), [
    ['Nasdaq', 2, false], // gain (10 + 30) / valeur de la veille (1000 + 1000)
    ['World x2', -2, false],
    ['Hyperliquid', 10, true],
  ]);
  assert.equal(m.date, '2026-11-06');
  // Gain du jour / valeur de la veille (audit A5 : pas pondéré par la valeur d'aujourd'hui).
  assert.equal(m.total, Math.round(((10 + 30 - 20 + 15) / (1000 + 1000 + 1000 + 150)) * 10000) / 100);
  assert.ok(!JSON.stringify(m).match(/1010|1030|980/));
  // Appli (derrière Access) : gain du jour en euros en plus.
  const withAmounts = dayMoves(positions, quotes, '2026-11-06', { amounts: true });
  assert.deepEqual(withAmounts.lines.map((l) => [l.name, l.gain, l.value]), [['Nasdaq', 40, 2040], ['World x2', -20, 980], ['Hyperliquid', 15, 165]]);
  // Cours actuel : seulement pour une poche d'un seul support (Nasdaq en regroupe deux).
  assert.deepEqual(withAmounts.lines.map((l) => [l.name, l.price]), [['Nasdaq', null], ['World x2', 98], ['Hyperliquid', 33]]);
  assert.ok(m.lines.every((l) => !('price' in l))); // widget : pas de cours
  assert.equal(withAmounts.gain, 35);
  // En-tête : sans heure enregistrée, seulement la date de séance.
  assert.deepEqual(withAmounts.market, { date: '2026-11-06', at: null });
  assert.deepEqual(withAmounts.crypto, { at: null });
  assert.ok(!('market' in m) && !('crypto' in m)); // widget : pas d'horodatage
  assert.equal(withAmounts.value, 3185);
  const p = closePayload(m, '2026-11-06');
  assert.match(p.title, /^Séance du 6 nov\. : \+1,11 %$/);
  assert.match(p.body, /Nasdaq \+2,00 % · World x2 −2,00 % · Hyperliquid \+10,00 %/);
  assert.equal(p.appUrl, '/app#performance');
  const sv = closePayload(m, '2026-11-06', { id: 'bob', name: 'Bob' });
  assert.match(sv.title, /^Bob · Séance du 6 nov\. : \+1,11 %$/);
  assert.equal(sv.appUrl, '/app?p=bob#performance');
});

test('récapitulatif de séance : une notification par jour, seulement si l’option est cochée', async () => {
  const store = await openStore(':memory:');
  const sent = [];
  const today = openToday(store, { push: { send: async (id, payload) => sent.push([id, payload]) || true } });
  const positions = [pos('Nasdaq', { price: 101 })];
  for (const id of ['alice', 'bob']) {
    store.write(id, 'positions', positions);
    // Historique enregistré trompeur (prix d'achat) : ignoré, seule la clôture de la source compte.
    store.addPrices(id, [{ key: key(positions[0]), date: '2026-11-05', price: 90 }]);
  }
  // Désactivé par défaut ; coché pour Alice, pas pour Bob.
  assert.equal(store.read('bob').settings.alerts.closeSummary, false);
  store.write('alice', 'settings-patch', { alerts: { closeSummary: true } });
  assert.equal(store.read('alice').settings.alerts.closeSummary, true);
  const at = new Date('2026-11-06T16:56:00Z'); // vendredi 17 h 56 à Paris
  const fetchQuotes = async (list) => list.map((p, index) => ({ index, symbol: 'X', price: 101, date: '2026-11-06', prev: 100 }));
  await runSchedule(store, { now: at, fetchQuotes, today, days: [] });
  await runSchedule(store, { now: new Date('2026-11-06T17:01:00Z'), fetchQuotes, today, days: [] });
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 'alice');
  assert.match(sent[0][1].title, /\+1,00 %/);
  store.write('alice', 'settings', { ...store.read('alice').settings, alerts: { ...store.read('alice').settings.alerts, closeSummary: false } });
  assert.equal(await today.closeSummary('alice', '2026-11-09'), false);
  store.close();
});

test('API du widget : clé obligatoire, créée et révoquée depuis l’appli, pourcentages seulement', async () => {
  const { createAppServer } = await import('../src/server.js');
  const request = (port, method, p, body, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: `localhost:${port}`, ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'widget-'));
  const fetchQuotes = async (list) => list.map((p, index) => ({ index, symbol: 'X', price: 101, date: new Date().toISOString().slice(0, 10), prev: 100 }));
  const server = createAppServer({ patrimoineDb: path.join(dir, 'p.db'), fetchQuotes, pushSend: async () => {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const store = await server.patrimoineStore();
    const p = pos('Nasdaq', { quantity: 12 });
    store.write('alice', 'positions', [p]);
    // Cache de cours encore valable mais aucun cours de référence (juste après la mise à jour).
    store.setPricesAt('alice', new Date().toISOString());

    assert.equal((await request(port, 'GET', '/api/widget')).status, 401);
    assert.equal((await request(port, 'GET', '/api/widget', null, { 'X-Widget-Key': 'nimporte' })).status, 401);
    assert.deepEqual((await request(port, 'GET', '/api/patrimoine/alice/widget')).body, { linked: false });
    const created = (await request(port, 'POST', '/api/patrimoine/alice/widget', { op: 'create' })).body;
    assert.ok(created.key.length >= 30 && created.linked);
    const r = await request(port, 'GET', '/api/widget', null, { 'X-Widget-Key': created.key });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.lines.map((l) => [l.name, l.change]), [['Nasdaq', 1]]);
    assert.equal(r.body.total, 1);
    // Le widget ne reçoit jamais de montant ; l'appli en demande avec ?amounts=1.
    assert.ok(!('gain' in r.body) && !('gain' in r.body.lines[0]));
    const app = (await request(port, 'GET', '/api/patrimoine/alice/today?amounts=1')).body;
    assert.equal(app.lines[0].gain, 12);
    assert.equal(app.gain, 12);
    assert.ok(!JSON.stringify(r.body).includes('1212')); // 12 × 101 : aucun montant
    const st = (await request(port, 'GET', '/api/patrimoine/alice/widget')).body;
    assert.ok(st.linked && st.lastUsedAt && !st.key);
    assert.equal((await request(port, 'GET', '/api/patrimoine/alice/today')).body.total, 1);
    const detail = (await request(port, 'GET', '/api/patrimoine/alice/today?detail=1')).body.detail;
    assert.deepEqual(detail.map((l) => [l.label, l.symbol, l.price, l.prev, l.change]), [['Nasdaq', 'X', 101, 100, 1]]);
    assert.ok(!JSON.stringify(detail).includes('1212') && !('detail' in r.body));
    await request(port, 'POST', '/api/patrimoine/alice/widget', { op: 'revoke' });
    assert.equal((await request(port, 'GET', '/api/widget', null, { 'X-Widget-Key': created.key })).status, 401);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('variation du jour : horodatages distincts pour la bourse (séance) et les cryptos (continu)', () => {
  const positions = [
    pos('Monde', { price: 100, priceDate: '2026-12-04' }),
    pos('USA x2', { isin: 'FR2', price: 32, priceDate: '2026-12-04' }),
    { label: 'Bitcoin', assetClass: 'Crypto', pocket: 'Crypto', envelope: 'Ledger', quantity: 1, price: 40000, priceDate: '2026-12-05' },
  ];
  const quotes = [
    { key: key(positions[0]), date: '2026-12-04', price: 100, prev: 101, at: '2026-12-04T16:35:00.000Z' },
    { key: key(positions[1]), date: '2026-12-04', price: 32, prev: 33, at: '2026-12-05T10:00:00.000Z' }, // relu le samedi
    { key: 'ledger|bitcoin', date: '2026-12-05', price: 40000, prev: 44000, at: '2026-12-05T15:37:00.000Z' },
  ];
  const m = dayMoves(positions, quotes, '2026-12-05', { amounts: true });
  assert.deepEqual(m.market, { date: '2026-12-04', at: '2026-12-05T10:00:00.000Z' });
  assert.deepEqual(m.crypto, { at: '2026-12-05T15:37:00.000Z' });
  assert.equal(dayMoves(positions.slice(2), quotes, '2026-12-05', { amounts: true }).market, null);
  assert.equal(dayMoves(positions.slice(0, 2), quotes, '2026-12-05', { amounts: true }).crypto, null);
});
