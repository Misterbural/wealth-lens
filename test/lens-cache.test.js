import './people.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { dueLensSlot, lensKeys, lensSignature, openLens } from '../src/lens-cache.js';
import { createAppServer } from '../src/server.js';
import { buildModel, exposure } from '../src/target.js';

const line = (indexKey, value, extra = {}) => ({ label: indexKey, assetClass: 'Actions', indexKey, value, ...extra });

function fakeStore(data) {
  return {
    people: () => Object.keys(data).map((id) => ({ id })),
    read: (id) => data[id],
  };
}
const fakeCompute = (calls) => async (body) => {
  calls.push(body);
  return { positions: body.positions.map((p) => ({ key: p.key, label: p.key, amount: p.value })), candidates: [], rows: [{ company: 'A', byPosition: {} }], candidateRows: [], total: 1, compositions: ['lourd'] };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

test('composition : indices détenus et de la cible, sans les montants', () => {
  const positions = [line('msci_world', 1000), line('msci_world', 500, { label: 'autre' }), line('nasdaq100', 300, { pocket: 'Nasdaq' }), { assetClass: 'SCPI', value: 10 }];
  const targets = [{ kind: 'pocket', name: 'Nasdaq', pct: 50 }];
  const k = lensKeys(positions, targets);
  assert.deepEqual(k.held, ['msci_world', 'nasdaq100']);
  assert.deepEqual(k.candidates, []);
  // Montants changés : même signature (l'appli applique les montants du jour).
  const k2 = lensKeys([line('msci_world', 9), line('nasdaq100', 1, { pocket: 'Nasdaq' })], targets);
  assert.equal(lensSignature(k), lensSignature(k2));
  assert.notEqual(lensSignature(k), lensSignature(lensKeys([line('msci_world', 9)], targets)));
  // Indice cible non détenu sur une poche : ajouté aux candidats, change la signature.
  const k3 = lensKeys(positions, [...targets, { kind: 'pocket', name: 'Monde', pct: 50, indexKey: 'msci_acwi' }]);
  assert.deepEqual(k3.candidates, ['msci_acwi']);
  assert.notEqual(lensSignature(k), lensSignature(k3));
});

test('composition : créneaux de recalcul à 7 h et 19 h (heure de Paris)', () => {
  assert.equal(dueLensSlot({ date: '2026-11-12', time: '06:59' }, null), null);
  assert.equal(dueLensSlot({ date: '2026-11-12', time: '07:05' }, null), '2026-11-12 07');
  assert.equal(dueLensSlot({ date: '2026-11-12', time: '12:00' }, '2026-11-12 07'), null);
  assert.equal(dueLensSlot({ date: '2026-11-12', time: '19:00' }, '2026-11-12 07'), '2026-11-12 19');
  assert.equal(dueLensSlot({ date: '2026-11-13', time: '08:00' }, '2026-11-12 19'), '2026-11-13 07');
});

test('composition : calculée une fois, gardée sur disque, recalculée seulement si les indices changent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lens-'));
  const file = path.join(dir, 'composition-cache.json');
  const data = { alice: { positions: [line('msci_world', 1000)], targets: [] } };
  const calls = [];
  try {
    const lens = openLens(fakeStore(data), { compute: fakeCompute(calls), file, delay: 0, log: () => {} });
    const first = lens.get('alice');
    assert.equal(first.result, null);
    assert.equal(first.pending, true);
    await new Promise((r) => setTimeout(r, 10));
    const ready = lens.get('alice');
    assert.equal(ready.fresh, true);
    assert.equal(ready.pending, false);
    assert.equal(ready.result.rows.length, 1);
    assert.equal(ready.result.compositions, undefined, 'détail des compositions non gardé');
    assert.equal(calls.length, 1);
    // Mouvement sur une ligne existante : pas de recalcul.
    data.alice.positions = [line('msci_world', 2000)];
    lens.invalidate('alice');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls.length, 1);
    // Nouvelle ligne : recalcul en arrière-plan, l'ancien résultat servi entre-temps.
    data.alice.positions.push(line('nasdaq100', 100));
    lens.invalidate('alice');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].positions.map((p) => p.key), ['msci_world', 'nasdaq100']);
    // Redémarrage : résultat relu sur disque, servi sans calcul.
    const again = openLens(fakeStore(data), { compute: fakeCompute(calls), file, log: () => {} });
    const r = again.get('alice');
    assert.equal(r.fresh, true);
    assert.equal(r.result.positions.length, 2);
    assert.equal(calls.length, 2);
    assert.equal((fs.statSync(file).mode & 0o777).toString(8), '600');
    lens.close();
    again.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('composition : échec du calcul, l’ancien résultat reste servi', async () => {
  const data = { bob: { positions: [line('msci_world', 1000)], targets: [] } };
  let fail = false;
  const lens = openLens(fakeStore(data), { compute: async (b) => { if (fail) throw new Error('MSCI injoignable'); return fakeCompute([])(b); }, log: () => {} });
  await lens.refresh('bob');
  fail = true;
  await lens.refreshAll();
  const r = lens.get('bob');
  assert.equal(r.error, 'MSCI injoignable');
  assert.equal(r.result.rows.length, 1);
  lens.close();
});

test('composition : un seul calcul à la fois, un second sur les données à jour', async () => {
  const data = { alice: { positions: [line('msci_world', 1000)], targets: [] } };
  const calls = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const lens = openLens(fakeStore(data), { compute: async (b) => { calls.push(b); await gate; return fakeCompute([])(b); }, log: () => {} });
  const a = lens.refresh('alice');
  data.alice.positions.push(line('nasdaq100', 5));
  lens.refresh('alice');
  lens.refresh('alice');
  release();
  await a;
  await tick();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(calls.length, 2);
  assert.equal(calls[1].positions.length, 2);
  lens.close();
});

function request(port, method, url, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { 'Content-Type': 'application/json' } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

test('API : composition des fonds Indépendance AM calculée d’avance (rapport mensuel le plus récent)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lens-api-'));
  const server = createAppServer({ patrimoineDb: path.join(dir, 'p.db') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await request(port, 'POST', '/api/patrimoine/alice/positions', { value: [
      { label: 'Indépendance Europe Small', assetClass: 'Actions', indexKey: 'independance_europe_small', value: 6000 },
      { label: 'Indépendance Europe Mid', assetClass: 'Actions', indexKey: 'independance_europe_mid', value: 4000 },
    ] });
    await (await server.patrimoineLens()).refresh('alice');
    const r = JSON.parse((await request(port, 'GET', '/api/patrimoine/alice/lens')).body);
    assert.equal(r.fresh, true);
    assert.deepEqual(r.result.positions.map((p) => p.key).sort(), ['independance_europe_mid', 'independance_europe_small']);
    assert.ok(r.result.rows.length > 50);
    const latest = (fund) => fs.readdirSync(path.join('data/active-funds', fund)).filter((f) => f.endsWith('.yaml')).sort().at(-1).slice(0, 10).split('-').reverse().join('/');
    for (const s of r.result.sources) assert.match(s.sourceLabel, new RegExp(latest(s.label.endsWith('Small') ? 'independance-europe-small' : 'independance-europe-mid')));
    assert.ok(fs.existsSync(path.join(dir, 'composition-cache.json')));
    // Même exposition que le calcul complet de /api/compute, pour d'autres montants.
    const full = JSON.parse((await request(port, 'POST', '/api/compute', { mode: 'amount', positions: [
      { kind: 'catalog', key: 'independance_europe_small', value: 6000 }, { kind: 'catalog', key: 'independance_europe_mid', value: 4000 },
    ] })).body);
    const amounts = { 'Indépendance AM Europe Small': 1000, 'Indépendance AM Europe Mid': 9000 };
    const a = exposure(buildModel(r.result), amounts);
    const b = exposure(buildModel(full), amounts);
    assert.equal(a.companies.length, b.companies.length);
    for (const dim of ['country', 'sector']) {
      assert.deepEqual(a.by[dim].map((g) => g.label), b.by[dim].map((g) => g.label));
      a.by[dim].forEach((g, i) => assert.ok(Math.abs(g.pct - b.by[dim][i].pct) < 1e-6));
    }
    assert.ok(JSON.stringify(r.result).length < JSON.stringify(full).length / 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
