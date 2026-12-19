import './people.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { evaluateAlerts, openAlerts } from '../src/patrimoine-alerts.js';
import {
  applyTargetChanges, birthDateOf, buildCurve, monteCarlo, nextTargetChange, pendingPlan, planEntryDate, targetTimeline, targetsAt, weightedReturn,
} from '../src/patrimoine-model.js';
import { openStore } from '../src/patrimoine-store.js';
import { runSchedule } from '../src/patrimoine-sync.js';
import { createAppServer } from '../src/server.js';

// Cible d'Eliott, simplifiée : poches actions, avec World x2 qui baisse à 40 puis 43 ans.
const targets = [
  { kind: 'class', name: 'Actions', pct: 80, min: null, max: null },
  { kind: 'class', name: 'Fonds euros', pct: 20, min: null, max: null },
  { kind: 'pocket', name: 'Monde', pct: 50, min: 45, max: 55 },
  { kind: 'pocket', name: 'USA x2', pct: 20, min: 16, max: 24 },
  { kind: 'pocket', name: 'Momentum', pct: 30, min: null, max: null },
];
const settings = { profile: { birthDate: '1994-09-01' }, projection: { returns: { Actions: 7, 'Fonds euros': 2 }, contributions: [{ monthly: 1000 }] } };
const plan = [
  { date: null, age: 43, note: null, changes: [{ kind: 'pocket', name: 'USA x2', pct: 0, min: null, max: null }, { kind: 'pocket', name: 'Monde', pct: 70, min: 65, max: 75 }] },
  { date: null, age: 40, note: 'les 10 points vont sur Monde', changes: [{ kind: 'pocket', name: 'USA x2', pct: 10, min: 7, max: 13 }, { kind: 'pocket', name: 'Monde', pct: 60, min: 55, max: 65 }] },
];

test('cible dans le temps : date d’un changement à un âge, ordre, cible à une date', () => {
  assert.equal(birthDateOf(settings), '1994-09-01');
  assert.equal(birthDateOf({ rente: { birthMonth: '1990-03' } }), '1990-03-01');
  assert.equal(birthDateOf({}), null);
  assert.equal(planEntryDate(plan[1], settings), '2034-09-01');
  assert.equal(planEntryDate({ date: '2030-01-15', age: 40 }, settings), '2030-01-15');
  assert.equal(planEntryDate({ age: 40 }, {}), null);
  // Né un 29 février : le 1er mars les années non bissextiles.
  assert.equal(planEntryDate({ age: 31 }, { profile: { birthDate: '1996-02-29' } }), '2027-03-01');
  assert.equal(planEntryDate({ age: 32 }, { profile: { birthDate: '1996-02-29' } }), '2028-02-29');

  const pending = pendingPlan(plan, settings);
  assert.deepEqual(pending.map((e) => [e.index, e.when]), [[1, '2034-09-01'], [0, '2037-09-01']]);
  assert.equal(pendingPlan([{ ...plan[0], appliedAt: '2037-09-01' }], settings).length, 0);

  const pocket = (tg) => Object.fromEntries(tg.filter((t) => t.kind === 'pocket').map((t) => [t.name, [t.pct, t.min, t.max]]));
  assert.deepEqual(pocket(targetsAt(targets, plan, settings, '2034-08-31')), pocket(targets));
  assert.deepEqual(pocket(targetsAt(targets, plan, settings, '2034-09-01')), { Monde: [60, 55, 65], 'USA x2': [10, 7, 13], Momentum: [30, null, null] });
  // Une part à 0 reste dans la cible (tout est à vendre).
  assert.deepEqual(pocket(targetsAt(targets, plan, settings, '2040-01')), { Monde: [70, 65, 75], 'USA x2': [0, null, null], Momentum: [30, null, null] });
  // Ligne absente : ajoutée.
  const added = applyTargetChanges(targets, [{ kind: 'pocket', name: 'Europe', pct: 5 }]);
  assert.equal(added.length, targets.length + 1);
  assert.deepEqual(added.at(-1), { kind: 'pocket', name: 'Europe', comment: null, indexKey: null, leverage: null, pct: 5, min: null, max: null });
  // La cible d'origine n'est jamais modifiée.
  assert.equal(targets[3].pct, 20);

  assert.deepEqual(nextTargetChange(plan, settings, 'pocket', 'USA x2'), { when: '2034-09-01', age: 40, pct: 10, min: 7, max: 13 });
  assert.equal(nextTargetChange(plan, settings, 'pocket', 'Momentum'), null);

  const tl = targetTimeline(targets, plan, settings, 'pocket', { from: '2026-12-19', years: 15 });
  assert.deepEqual(tl.names, ['Monde', 'USA x2', 'Momentum']);
  assert.deepEqual(tl.points.map((p) => [p.date, p.values['USA x2']]), [['2026-12-19', 20], ['2034-09-01', 10], ['2037-09-01', 0], ['2041-12-19', 0]]);
});

test('cible dans le temps : la projection et le Monte Carlo suivent les classes programmées', () => {
  const classPlan = [{ date: '2030-01-01', age: null, changes: [{ kind: 'class', name: 'Actions', pct: 40 }, { kind: 'class', name: 'Fonds euros', pct: 60 }] }];
  const s = { ...settings, projection: { ...settings.projection, startMonth: '2026-12', startCapital: 100000 } };
  const flat = buildCurve(s, targets, [], '2040-12');
  const glide = buildCurve(s, targets, [], '2040-12', classPlan);
  const at = (c, m) => c.rows.find((r) => r.month === m).theoretical;
  // Avant 2030 : identique ; après, la courbe programmée croît moins vite (moins d'actions).
  assert.equal(at(glide, '2029-12'), at(flat, '2029-12'));
  assert.ok(at(glide, '2040-12') < at(flat, '2040-12'));
  assert.equal(glide.annualReturn, flat.annualReturn);
  assert.ok(weightedReturn(s, targetsAt(targets, classPlan, s, '2030-01-01')) < weightedReturn(s, targets));
  // Changement de poches seulement : la projection ne bouge pas (rendements par classe).
  assert.deepEqual(buildCurve(s, targets, [], '2040-12', plan).rows, flat.rows);

  const base = { settings: s, targets, startMonth: '2026-12', startCapital: 100000, endMonth: '2040-12', paths: 300 };
  const a = monteCarlo(base);
  // Sans plan (ou plan sans classes) : mêmes tirages qu'avant.
  assert.deepEqual(monteCarlo({ ...base, plan: [] }).final, a.final);
  assert.deepEqual(monteCarlo({ ...base, plan }).final, a.final);
  const b = monteCarlo({ ...base, plan: classPlan });
  assert.ok(b.final.p50 < a.final.p50);
  assert.deepEqual(monteCarlo({ ...base, plan: classPlan }).final, b.final);
});

test('cible dans le temps : le store applique le jour venu, une fois, avec une alerte', async () => {
  const store = await openStore(':memory:');
  store.write('alice', 'settings', settings);
  store.write('alice', 'targets', targets);
  store.write('alice', 'positions', [
    { label: 'ACWI', isin: 'A', assetClass: 'Actions', pocket: 'Monde', quantity: 100, price: 100 },
    { label: 'CL2', isin: 'B', assetClass: 'Actions', pocket: 'USA x2', quantity: 50, price: 100 },
    { label: 'MOM', isin: 'C', assetClass: 'Actions', pocket: 'Momentum', quantity: 50, price: 100 },
  ]);
  const rev = store.read('alice').revisions?.targetPlan;
  store.write('alice', 'targetPlan', plan, rev);
  // Révision périmée : refusée.
  assert.throws(() => store.write('alice', 'targetPlan', [], rev));
  const saved = store.read('alice').targetPlan;
  assert.equal(saved.length, 2);
  assert.equal(saved[1].note, 'les 10 points vont sur Monde');
  assert.equal(saved[0].appliedAt, null);
  // Entrée invalide : ni date ni âge.
  assert.throws(() => store.write('alice', 'targetPlan', [{ changes: [{ kind: 'pocket', name: 'Monde', pct: 50 }] }]));

  assert.deepEqual(store.applyTargetPlan('alice', '2034-08-31'), []);
  const applied = store.applyTargetPlan('alice', '2034-09-01');
  assert.deepEqual(applied.map((e) => [e.when, e.age]), [['2034-09-01', 40]]);
  const after = store.read('alice');
  assert.deepEqual(after.targets.filter((t) => t.kind === 'pocket').map((t) => [t.name, t.pct, t.min, t.max]), [['Monde', 60, 55, 65], ['USA x2', 10, 7, 13], ['Momentum', 30, null, null]]);
  assert.equal(after.targetPlan[1].appliedAt, '2034-09-01');
  assert.equal(after.targetPlan[0].appliedAt, null);
  assert.deepEqual(store.applyTargetPlan('alice', '2034-09-02'), []);

  // L'alerte dit quoi acheter ou vendre (USA x2 : 25 % → 10 %).
  const out = evaluateAlerts({ ...after, today: '2034-09-03', lang: 'fr' });
  const ev = out.find((a) => a.key.startsWith('plan:'));
  assert.equal(ev.kind, 'event');
  assert.match(ev.title, /Changement de cible en vigueur \(40 ans\)/);
  assert.match(ev.text, /USA x2 10\s?%\s?\(7–13 %\) — actuellement 25\s?%, vendre environ/);
  assert.match(ev.text, /Monde 60\s?%.*acheter environ/);
  assert.match(ev.text, /les 10 points vont sur Monde/);
  // Plus de 7 jours après : plus d'alerte.
  assert.ok(!evaluateAlerts({ ...after, today: '2034-09-20' }).some((a) => a.key.startsWith('plan:')));
});

test('cible dans le temps : le planificateur applique les changements dus et prévient', async () => {
  const store = await openStore(':memory:');
  store.write('alice', 'settings', settings);
  store.write('alice', 'targets', targets);
  store.write('alice', 'targetPlan', [{ date: '2030-03-02', age: null, note: null, changes: [{ kind: 'pocket', name: 'USA x2', pct: 15, min: 12, max: 18 }] }]);
  const alerts = openAlerts(store);
  const logs = [];
  await runSchedule(store, { alerts, now: new Date('2030-03-02T08:00:00Z'), log: (m) => logs.push(m), fetchQuotes: async () => [], notify: async () => {} }).catch((e) => logs.push(e.message));
  const data = store.read('alice');
  assert.equal(data.targets.find((t) => t.name === 'USA x2').pct, 15);
  assert.equal(data.targetPlan[0].appliedAt, '2030-03-02');
  const list = alerts.list('alice', { now: new Date('2030-03-02T08:00:00Z') });
  assert.ok((list.items || list).some((a) => String(a.key).startsWith('plan:2030-03-02')), JSON.stringify(list).slice(0, 300));
});

function httpJson(port, p, { method = 'POST', body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? '' : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { Host: `localhost:${port}`, ...(body !== undefined && { 'Content-Type': 'application/json' }) } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(data);
  });
}
const callTool = async (port, name, args = {}) => (await httpJson(port, '/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).body?.result;

test('MCP : plan_target_change (aperçu, ajout, modification, refus) et get_target_allocation', async () => {
  const server = createAppServer({
    patrimoineDb: ':memory:',
    mcpWriteConfig: { enabled: true, rawEnabled: true, scopes: ['portefeuille:write'] },
    fetchQuotes: async () => [],
    access: null,
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    await httpJson(port, '/api/patrimoine/alice/mcp', { body: { op: 'scopes', writeScopes: { 'portefeuille:write': true } } });
    const cur = (await httpJson(port, '/api/patrimoine/alice', { method: 'GET' })).body;
    const w1 = await httpJson(port, '/api/patrimoine/alice/settings', { body: { value: { ...cur.settings, profile: { ...(cur.settings.profile || {}), birthDate: '1994-09-01' } } } });
    assert.equal(w1.status, 200);
    const w2 = await httpJson(port, '/api/patrimoine/alice/targets', { body: { value: targets, rev: cur.revisions?.targets } });
    assert.equal(w2.status, 200);

    const tools = (await httpJson(port, '/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).body.result.tools;
    assert.ok(tools.some((t) => t.name === 'plan_target_change'));

    const dry = await callTool(port, 'plan_target_change', {
      personne: 'alice', action: 'ajouter', age: 40, dry_run: true,
      changements: [{ niveau: 'pocket', nom: 'usa x2', cible: 10, min: 7, max: 13 }, { niveau: 'pocket', nom: 'Monde', cible: 60 }],
    });
    assert.equal(dry.isError, false, dry.content?.[0]?.text);
    assert.equal(dry.structuredContent.dryRun, true);
    assert.equal(dry.structuredContent.dateEffet, '2034-09-01');
    assert.equal(dry.structuredContent.sommeDesCibles.pocket, 100);
    assert.equal((await httpJson(port, '/api/patrimoine/alice', { method: 'GET' })).body.targetPlan.length, 0);

    const add = await callTool(port, 'programmer_changement_cible', {
      personne: 'alice', action: 'ajouter', age: 40,
      changements: [{ niveau: 'pocket', nom: 'USA x2', cible: 10, min: 7, max: 13 }, { niveau: 'pocket', nom: 'Monde', cible: 60 }],
    });
    assert.equal(add.isError, false, add.content?.[0]?.text);
    const mod = await callTool(port, 'plan_target_change', { personne: 'alice', action: 'modifier', index: 0, note: 'à 40 ans' });
    assert.equal(mod.isError, false, mod.content?.[0]?.text);
    const stored = (await httpJson(port, '/api/patrimoine/alice', { method: 'GET' })).body.targetPlan;
    assert.equal(stored.length, 1);
    assert.equal(stored[0].age, 40);
    assert.equal(stored[0].note, 'à 40 ans');
    assert.deepEqual(stored[0].changes.map((c) => [c.name, c.pct]), [['USA x2', 10], ['Monde', 60]]);

    const unknown = await callTool(port, 'plan_target_change', { personne: 'alice', action: 'ajouter', date: '2040-01-01', changements: [{ niveau: 'pocket', nom: 'Inconnue', cible: 5 }] });
    assert.equal(unknown.isError, true);
    assert.match(unknown.content[0].text, /introuvable/);
    const past = await callTool(port, 'plan_target_change', { personne: 'alice', action: 'ajouter', date: '2001-01-01', changements: [{ niveau: 'pocket', nom: 'Monde', cible: 5 }] });
    assert.equal(past.isError, true);
    assert.match(past.content[0].text, /passée/);

    const alloc = await callTool(port, 'get_target_allocation', { personne: 'alice' });
    const prog = alloc.structuredContent.changementsProgrammes;
    assert.equal(prog.length, 1);
    assert.equal(prog[0].dateEffet, '2034-09-01');
    assert.equal(prog[0].age, 40);
  } finally {
    server.close();
  }
});
