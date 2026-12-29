import './people.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { createAppServer } from '../src/server.js';
import { LEGACY_TOOL_NAMES } from '../src/mcp-tool-names.js';
import { writeToolDefinitions, WRITE_SCOPES } from '../src/patrimoine-mcp-write.js';
import { toolDefinitions } from '../src/patrimoine-mcp.js';

function rpc(port, body, method = 'POST') {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? '' : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: '/mcp', method, headers: { Host: `localhost:${port}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

const call = async (port, name, args = {}) => {
  const r = await rpc(port, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } });
  assert.equal(r.status, 200);
  return r.body.result;
};

async function withServer(fn) {
  const fetchQuotes = async (ps) => ps.map((p, index) => ({ index, symbol: 'X.PA', price: 50, date: '2026-11-10' }));
  const server = createAppServer({ patrimoineDb: ':memory:', fetchQuotes });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const store = await server.patrimoineStore();
  try {
    await fn(port, store);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('MCP : poignée de main, liste des outils, notifications', () => withServer(async (port) => {
  const init = await rpc(port, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
  assert.equal(init.status, 200);
  assert.equal(init.body.result.protocolVersion, '2025-06-18');
  assert.ok(init.body.result.capabilities.tools);
  assert.match(init.body.result.instructions, /read-only/i);
  // Version inconnue : la plus récente prise en charge.
  assert.equal((await rpc(port, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } })).body.result.protocolVersion, '2025-11-25');
  assert.equal((await rpc(port, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const list = (await rpc(port, { jsonrpc: '2.0', id: 3, method: 'tools/list' })).body.result.tools;
  assert.ok(list.length >= 8);
  for (const t of list) {
    assert.equal(t.annotations.readOnlyHint, true, t.name);
    assert.equal(t.inputSchema.type, 'object');
  }
  assert.deepEqual(list.find((t) => t.name === 'get_summary').inputSchema.properties.personne.enum, ['alice', 'bob']);
  assert.equal((await rpc(port, { jsonrpc: '2.0', id: 4, method: 'inconnue' })).body.error.code, -32601);
  assert.equal((await rpc(port, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'effacer_tout' } })).body.error.code, -32602);
  assert.equal((await rpc(port, undefined, 'GET')).status, 405);
}));

test('MCP : lecture d’un patrimoine, sans mélanger les personnes ni rien écrire', () => withServer(async (port, store) => {
  store.write('alice', 'positions', [
    { envelope: 'PEA', label: 'Amundi MSCI World', isin: 'FR0011869353', assetClass: 'Actions', pocket: 'Monde', quantity: 10, price: 40 },
    { envelope: 'PEA', label: 'World x2', isin: 'FR0010342592', assetClass: 'Actions', pocket: 'Levier', quantity: 2, price: 50, leverage: 2 },
    { envelope: 'Banque', label: 'Compte courant', assetClass: 'Liquidités', scope: 'securite', value: 300 },
  ]);
  store.write('alice', 'targets', [{ kind: 'class', name: 'Actions', pct: 100 }, { kind: 'pocket', name: 'Monde', pct: 80, min: 70, max: 90 }, { kind: 'pocket', name: 'Levier', pct: 20, min: 0, max: 15 }]);
  store.write('alice', 'movements', [
    { date: '2026-01-05', type: 'achat', envelope: 'PEA', label: 'Amundi MSCI World', isin: 'FR0011869353', quantity: 10, price: 30 },
    { date: '2026-02-05', type: 'versement', envelope: 'PEA', amount: 500 },
  ]);
  store.write('alice', 'history', [{ month: '2026-09', total: 900 }, { month: '2026-10', total: 1000 }]);
  store.write('bob', 'positions', [{ envelope: 'AV', label: 'Fonds euros', assetClass: 'Fonds euros', value: 5000 }]);
  const before = JSON.stringify(store.exportAll());

  const s = (await call(port, 'get_summary', { personne: 'alice' })).structuredContent;
  assert.equal(s.personne.id, 'alice');
  assert.equal(s.total, 10 * 50 + 2 * 50 + 300); // cours rafraîchis (50) avant la lecture
  assert.equal(s.portefeuilleLongTerme, 600);
  assert.equal(s.expositionActions.expositionEffective, 700);
  assert.ok(!JSON.stringify(s).includes('Fonds euros'));

  const p = (await call(port, 'get_positions', { personne: 'alice', enveloppe: 'pea' })).structuredContent;
  assert.equal(p.nombre, 2);
  const world = p.positions.find((x) => x.isin === 'FR0011869353');
  assert.equal(world.pru, 30);
  assert.equal(world.plusValueLatente, 200);

  const a = (await call(port, 'get_target_allocation', { personne: 'alice' })).structuredContent;
  assert.equal(a.reglesNonRespectees.length, 1);
  assert.equal(a.reglesNonRespectees[0].nom, 'Levier');
  // Écart = actuel − cible, comme sur les pages Répartition.
  for (const l of Object.values(a.niveaux).flatMap((n) => n.lignes).filter((x) => x.ciblePct !== null)) assert.ok(Math.abs(l.ecartPoints - (l.pct - l.ciblePct)) < 0.02, l.nom);

  const m = (await call(port, 'get_movements', { personne: 'alice', type: 'achat' })).structuredContent;
  assert.equal(m.nombre, 1);
  const e = (await call(port, 'get_history', { personne: 'alice', depuis: '2026-10' })).structuredContent;
  assert.equal(e.points[0].total, 1000);
  for (const name of ['get_goals', 'get_daily_change', 'get_alerts_and_tasks', 'list_profiles']) {
    const r = await call(port, name, { ...(name !== 'list_profiles' && { personne: 'bob' }) });
    assert.equal(r.isError, false, name);
  }
  const unknown = await call(port, 'get_summary', { personne: 'voisin' });
  assert.equal(unknown.isError, true);

  // Aucun outil n'a modifié les données (hors cours rafraîchis).
  const strip = (dump) => JSON.parse(dump, (k, v) => (['id', 'exportedAt', 'price', 'priceDate', 'quoteSymbol', 'pricesAt', 'prices', 'dayQuotes'].includes(k) ? undefined : v));
  assert.deepEqual(strip(JSON.stringify(store.exportAll())), strip(before));
}));

test('MCP : outils de calcul (performance, versement, projection, rente, fiscalité, look-through)', async () => {
  const { openStore } = await import('../src/patrimoine-store.js');
  const { createMcpHandler } = await import('../src/patrimoine-mcp.js');
  const store = await openStore(':memory:');
  store.write('alice', 'positions', [
    { envelope: 'PEA', label: 'World', isin: 'FR0011869353', assetClass: 'Actions', pocket: 'Monde', quantity: 100, price: 150, indexKey: 'msci-world' },
    { envelope: 'PEA', label: 'World x2', isin: 'FR0010342592', assetClass: 'Actions', pocket: 'Levier', quantity: 10, price: 100, leverage: 2, indexKey: 'msci-world' },
    { envelope: 'Ledger', label: 'Bitcoin', assetClass: 'Crypto', quantity: 0.1, price: 50000 },
    { envelope: 'Banque', label: 'Livret A', assetClass: 'Liquidités', scope: 'securite', value: 3000 },
  ]);
  store.write('alice', 'targets', [
    { kind: 'class', name: 'Actions', pct: 80 }, { kind: 'class', name: 'Crypto', pct: 20 },
    { kind: 'pocket', name: 'Monde', pct: 80 }, { kind: 'pocket', name: 'Levier', pct: 20 },
  ]);
  store.write('alice', 'movements', [
    { date: '2024-01-02', type: 'versement', envelope: 'PEA', amount: 11000 },
    { date: '2024-01-02', type: 'achat', envelope: 'PEA', label: 'World', isin: 'FR0011869353', quantity: 100, price: 100 },
    { date: '2025-01-02', type: 'achat', envelope: 'PEA', label: 'World x2', isin: 'FR0010342592', quantity: 10, price: 100 },
    { date: '2025-01-02', type: 'achat', envelope: 'Ledger', label: 'Bitcoin', quantity: 0.1, price: 40000 },
    { date: '2024-06-03', type: 'achat', envelope: 'PEA', label: 'Vendu', isin: 'FR0000000001', quantity: 5, price: 100 },
    { date: '2024-09-02', type: 'vente', envelope: 'PEA', label: 'Vendu', isin: 'FR0000000001', quantity: 5, price: 110 },
  ]);
  store.addPrices('alice', [
    { key: 'indice|msci-world', date: '2024-01-02', price: 80 },
    { key: 'indice|msci-world', date: '2026-11-10', price: 100 },
  ]);
  store.write('alice', 'history', [{ month: '2026-09', total: 22000 }, { month: '2026-10', total: 24000 }]);
  store.write('alice', 'settings', { projection: { startMonth: '2026-09', contributions: [{ until: null, monthly: 1000 }], goalMonth: '2046-12' }, rente: { birthMonth: '1990-06' } });
  const before = JSON.stringify(store.exportAll());
  let asked = null;
  const compute = async (body) => {
    asked = body;
    const total = body.positions.reduce((s, p) => s + p.value, 0);
    const group = (label) => [{ label, amount: total, companies: 2, weightPct: 100 }];
    return {
      total, positions: [{ label: 'MSCI World', amount: total }], sources: [{ label: 'MSCI World', sourceLabel: 'test', fetchedAt: '2026-11-10' }],
      rows: [{ company: 'Apple', country: 'États-Unis', sector: 'Technologie', weightPct: 60, amount: total * 0.6 }, { company: 'LVMH', country: 'France', sector: 'Luxe', weightPct: 40, amount: total * 0.4 }],
      byRegion: group('Amérique du Nord'), byCountry: group('États-Unis'), bySector: group('Technologie'), byCurrency: group('USD'), warning: null,
    };
  };
  const mcp = createMcpHandler({ getStore: async () => store, getToday: async () => ({ moves: () => ({}) }), getAlerts: async () => ({ list: () => [] }), compute });
  const call = async (name, args = {}) => {
    const r = (await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { personne: 'alice', ...args } } })).result;
    assert.equal(r.isError, false, `${name} : ${r.content[0].text}`);
    return r.structuredContent;
  };

  const perf = await call('get_performance');
  // Totaux comme dans l'application : la ligne vendue (500 € → 550 €) y compte, même si elle n'est pas listée.
  assert.equal(perf.fondsActions.investi, 11500);
  assert.equal(perf.fondsActions.valeur, 16000);
  assert.equal(perf.fondsActions.plusValue, 5050);
  assert.equal(perf.fondsActions.indiceCompare, 'MSCI World');
  assert.equal(typeof perf.fondsActions.indice.ecartEuros, 'number');
  assert.deepEqual(perf.lignes.map((l) => l.classe), ['Actions', 'Actions', 'Crypto']);
  assert.deepEqual(perf.lignesVenduesNonIncluses, ['Vendu · PEA']);
  assert.equal((await call('get_performance', { vendues: true, regrouper: 'envelope' })).lignes.find((l) => l.nom === 'PEA').recupere, 550);

  const plan = await call('plan_contribution');
  assert.equal(plan.montant, 1000);
  assert.equal(plan.repartition.reduce((s, x) => s + x.montant, 0), 1000);
  assert.deepEqual((await call('plan_contribution', { montant: 500, enveloppe: 'PEA', mode: 'single' })).repartition.map((x) => x.montant), [500]);

  const proj = await call('get_projection');
  assert.equal(proj.objectif.mois, '2046-12');
  assert.equal(proj.monteCarlo.tirages, 10000);
  assert.ok(proj.monteCarlo.aLObjectif.p10 < proj.monteCarlo.aLObjectif.mediane && proj.monteCarlo.aLObjectif.mediane < proj.monteCarlo.aLObjectif.p90);
  const more = await call('get_projection', { apportMensuel: 3000, euros: 'aujourdhui' });
  assert.ok(more.courbe.attenduALObjectif > proj.courbe.attenduALObjectif);

  const rente = await call('simulate_withdrawal');
  assert.ok(rente.capitalNecessaire > 0);
  assert.ok(['Échec', 'Capital entamé', 'Rente durable'].includes(rente.verdict.title));
  assert.ok((await call('simulate_withdrawal', { revenuNetMensuel: 4000 })).capitalNecessaire > rente.capitalNecessaire);

  const tax = await call('estimate_account_taxes');
  const pea = tax.enveloppes.find((e) => e.enveloppe === 'PEA');
  assert.equal(pea.baseFiscale, 11000);
  assert.equal(pea.plusValue, 5000);

  const expo = await call('get_effective_exposure', { societes: 1 });
  assert.deepEqual(asked.positions, [{ kind: 'catalog', key: 'msci-world', value: 17000 }]); // 15 000 + 1 000 × 2 (levier)
  assert.equal(expo.premieresSocietes.length, 1);
  assert.equal(expo.premieresSocietes[0].societe, 'Apple');
  assert.equal((await call('get_effective_exposure', { cible: true })).portefeuille.startsWith('à la cible'), true);

  // Les simulations « et si » n'enregistrent rien.
  assert.equal(JSON.stringify(store.exportAll()).replace(/"exportedAt":"[^"]+"/, ''), before.replace(/"exportedAt":"[^"]+"/, ''));
  store.close();
});

test('MCP : outils nommés en anglais, anciens noms français toujours acceptés', () => withServer(async (port) => {
  const people = [{ id: 'alice', name: 'Alice' }];
  const all = [...toolDefinitions(people), ...writeToolDefinitions(people, new Set(WRITE_SCOPES))].map((t) => t.name);
  // Chaque outil a un ancien nom français et inversement : aucun oubli dans la table d'alias.
  assert.deepEqual([...all].sort(), Object.values(LEGACY_TOOL_NAMES).sort());
  for (const name of all) assert.match(name, /^[a-z]+(_[a-z]+)*$/, name);
  const listed = (await rpc(port, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).body.result.tools.map((t) => t.name);
  for (const legacy of Object.keys(LEGACY_TOOL_NAMES)) assert.ok(!listed.includes(legacy), legacy);
  // Alias non listés : un ancien client qui appelle « synthese » obtient le même résultat que get_summary.
  const legacy = await call(port, 'synthese', { personne: 'alice' });
  const current = await call(port, 'get_summary', { personne: 'alice' });
  assert.equal(legacy.isError, false);
  assert.deepEqual(legacy.structuredContent, current.structuredContent);
  assert.equal((await call(port, 'lister_patrimoines')).isError, false);
}));
