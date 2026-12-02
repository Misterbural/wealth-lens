import './people.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { mailConfigFromEnv, monthlyReport, openReports, reportEmail } from '../src/patrimoine-report.js';
import { openStore } from '../src/patrimoine-store.js';

const near = (a, b, tol = 1) => assert.ok(Math.abs(a - b) <= tol, `${a} ≠ ${b} (±${tol})`);

// Un PEA avec deux ETF et un livret : départ fin août, achat en octobre.
const positions = [
  { envelope: 'PEA', label: 'ACWI', isin: 'FR1', pocket: 'ACWI', assetClass: 'Actions', quantity: 110, price: 11, priceDate: '2026-10-31' },
  { envelope: 'PEA', label: 'World x2', isin: 'FR2', pocket: 'World x2', assetClass: 'Actions', quantity: 5, price: 20, priceDate: '2026-10-31' },
  { envelope: 'Livret A', label: 'Livret A', assetClass: 'Liquidités', scope: 'epargne', value: 5000 },
];
const targets = [
  { kind: 'class', name: 'Actions', pct: 100 },
  { kind: 'pocket', name: 'ACWI', pct: 85 },
  { kind: 'pocket', name: 'World x2', pct: 15, min: 8, max: 21 },
];
const movements = [
  { id: 1, date: '2026-08-31', type: 'reprise', envelope: 'PEA', label: 'ACWI', isin: 'FR1', quantity: 100, price: 10, amount: 1000 },
  { id: 2, date: '2026-08-31', type: 'reprise', envelope: 'PEA', label: 'World x2', isin: 'FR2', quantity: 5, price: 20, amount: 100 },
  { id: 3, date: '2026-10-15', type: 'versement', envelope: 'PEA', amount: 100 },
  { id: 4, date: '2026-10-15', type: 'achat', envelope: 'PEA', label: 'ACWI', isin: 'FR1', quantity: 10, price: 10, amount: 100 },
];
const history = [
  { month: '2025-12', total: 5500 },
  { month: '2026-09', total: 6100 },
  { month: '2026-10', total: 6310 },
];
const settings = {
  projection: { startMonth: '2026-09', startCapital: 6100, contributions: [{ until: null, monthly: 1500 }], extraYearly: 0, returns: { Actions: 7 }, goalMonth: '2040-06', goalLabel: '50 ans' },
  contribution: { envelope: 'PEA', mode: 'single' },
};
const prices = [
  { key: 'pea|fr1', date: '2026-09-30', price: 10 },
  { key: 'indice|msci-world', date: '2026-08-31', price: 100 },
  { key: 'indice|msci-world', date: '2026-10-31', price: 105 },
];
const data = {
  person: { id: 'alice', name: 'Alice' }, positions, targets, movements, history, settings, prices,
  goals: [{ key: 'g', name: 'Voyage', target: 2000, due: '2030-01' }], todos: [
    { text: 'Vérifier la fourchette', done: false }, { text: 'Fait', done: true },
    { text: 'Arbitrer le PEE', done: false, due: '2026-11-20' }, { text: 'Ouvrir un PER', done: false, due: '2026-12-15' },
    { text: 'Relancer la banque', done: false, due: '2026-10-10' },
  ],
};

test('bilan du mois : variation, performance, cible, alertes', () => {
  const alerts = [
    { title: 'Ancienne', level: 'warn', kind: 'state', openedAt: '2026-08-01T10:00:00Z', closedAt: '2026-08-10T10:00:00Z' },
    { title: 'Séance du 20/10', level: 'alert', kind: 'event', openedAt: '2026-10-20T16:00:00Z', closedAt: '2026-10-20T16:00:00Z' },
    { title: 'World x2 sous 8 %', level: 'alert', kind: 'state', openedAt: '2026-09-02T16:00:00Z', closedAt: null },
  ];
  const r = monthlyReport({ data, month: '2026-10', prices, alerts, today: '2026-11-01' });
  assert.equal(r.from, '2026-09-30');
  assert.equal(r.end, '2026-10-31');
  assert.equal(r.total, 6310);
  near(r.change, 210, 1e-9);
  near(r.ytd, 810, 1e-9);
  // Fonds actions du mois : ACWI 1 000 € fin septembre + 100 € achetés → 1 210 € (+110 €, +10 %) ; World x2 stable.
  assert.deepEqual(r.funds.best.map((f) => f.name), ['ACWI']);
  near(r.funds.best[0].gain, 110, 0.01);
  near(r.funds.best[0].pct, 10, 0.01);
  assert.deepEqual(r.funds.worst.map((f) => [f.name, Math.round(f.pct)]), [['World x2', 0]]);
  // « % argent » des fonds actions : 110 € / (1 100 € fin septembre + 100 € achetés).
  near(r.bench.month.gain, 110, 0.01);
  near(r.bench.month.moneyPct, (110 / 1200) * 100, 0.01);
  near(r.bench.all.moneyPct, (110 / 1200) * 100, 0.01); // depuis l'origine : 1 100 € repris + 100 € achetés
  assert.ok(r.bench.all.bench, 'comparaison à l’indice');
  // Même argent dans l'indice : 1 100 € à 100 puis 100 € au cours interpolé du 15/10 → valeur à 105.
  const mid = 100 * 1.05 ** (45 / 61);
  near(r.bench.all.bench.endValue, 1155 + (100 * 105) / mid, 0.01);
  const x2 = r.allocation.pockets.find((p) => p.name === 'World x2');
  near(x2.pct, (100 / 1310) * 100, 1e-6);
  assert.equal(x2.out, 'min');
  assert.equal(r.contribution.month, '2026-11');
  assert.equal(r.contribution.amount, 1500);
  assert.deepEqual(r.contribution.plan.map((x) => [x.name, x.amount]), [['ACWI', 1500]]); // la plus en retard en euros
  assert.ok(r.trajectory && r.trajectory.goalMonth === '2040-06');
  assert.deepEqual(r.alerts.map((a) => a.title), ['Séance du 20/10', 'World x2 sous 8 %']);
  // À faire : sans échéance, échéance en novembre (mois de lecture) ou en retard ; pas décembre.
  assert.deepEqual(r.todos.map((t) => [t.text, t.late]), [['Vérifier la fourchette', false], ['Arbitrer le PEE', false], ['Relancer la banque', true]]);
  assert.equal(r.goals[0].name, 'Voyage');
});

test('email du bilan : sujet, HTML échappé, texte', () => {
  const r = monthlyReport({ data: { ...data, todos: [{ text: '<script>x</script>', done: false }] }, month: '2026-10', prices, today: '2026-11-01' });
  const mail = reportEmail(r, { siteUrl: 'https://invest.example.fr' });
  assert.equal(mail.subject.replace(/\u00a0/g, ' '), 'Bilan patrimoine octobre 2026 · Alice : 6 310 € (+3,4 %)');
  assert.match(mail.html, /Bilan d’octobre 2026/);
  assert.match(mail.html, /sous la fourchette/);
  assert.match(mail.html, /https:\/\/invest\.example\.fr\/app\?depuis=bilan&amp;p=alice/);
  assert.match(mail.html, /Les plus performants|Le plus performant/);
  assert.match(mail.html, /Fonds actions face au MSCI World/);
  assert.ok(!/Mouvements du mois|TWR|TRI annualisé/.test(mail.html), 'plus de mouvements ni de TWR/TRI');
  assert.ok(!mail.html.includes('<script>x'));
  assert.match(mail.text.replace(/\u00a0/g, ' '), /World x2 : 7,6 % \(cible 15,0 %\) — HORS FOURCHETTE/);
  assert.match(mail.text, /Aucune alerte ce mois-ci/);
});

test('mois clos sans relevé ni journal : valorisation indisponible', () => {
  const r = monthlyReport({ data: { positions, targets, settings: {} }, month: '2026-10', today: '2026-11-01' });
  assert.equal(r.fromHistory, false);
  assert.equal(r.total, null);
  assert.equal(r.savings, null);
  assert.equal(r.change, null);
  assert.equal(r.bench.all, null);
  assert.equal(r.funds.count, 0);
  assert.ok(reportEmail(r).html.includes('Valorisation indisponible pour cette clôture'));
  assert.throws(() => monthlyReport({ data: {}, month: '2026-13' }), /Mois invalide/);
});

test('configuration de l’envoi depuis l’environnement', () => {
  assert.equal(mailConfigFromEnv({}).configured, false);
  const c = mailConfigFromEnv({ REPORT_EMAIL_TO: 'moi@example.fr', SMTP_USER: 'moi@example.com', SMTP_PASS: 'abcd efgh ijkl mnop', PUBLIC_HOSTS: 'invest.example.fr' });
  assert.equal(c.configured, true);
  assert.deepEqual(c.people, []); // vide : patrimoine par défaut
  assert.equal(c.smtp.host, 'smtp.gmail.com');
  assert.equal(c.smtp.secure, true);
  assert.equal(c.smtp.auth.pass, 'abcdefghijklmnop');
  assert.equal(c.siteUrl, 'https://invest.example.fr');
  assert.equal(mailConfigFromEnv({ REPORT_EMAIL_TO: 'a@b.c', SMTP_USER: 'u', SMTP_PASS: 'p', SMTP_PORT: '587' }).smtp.secure, false);
});

test('planificateur : un envoi par mois, le 1er à partir de 8 h, rattrapage limité', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bilan-'));
  const store = await openStore(path.join(dir, 'p.db'));
  try {
    for (const c of ['positions', 'targets', 'movements', 'history', 'settings']) store.write('alice', c, data[c]);
    const sent = [];
    const config = { configured: true, to: 'moi@example.fr', from: 'Suivi <moi@example.fr>', people: ['alice'], siteUrl: '' };
    const reports = openReports(store, { config, send: async (m) => sent.push(m), log: () => {} });
    // 1er novembre, 7 h 30 à Paris (6 h 30 UTC) : trop tôt.
    assert.deepEqual(await reports.tick(new Date('2026-11-01T06:30:00Z')), []);
    assert.deepEqual(await reports.tick(new Date('2026-11-01T07:05:00Z')), ['alice: bilan 2026-10 envoyé']);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'moi@example.fr');
    assert.match(sent[0].subject, /octobre 2026/);
    assert.deepEqual(await reports.tick(new Date('2026-11-02T09:00:00Z')), []);
    assert.equal(reports.status('alice').sends[0].month, '2026-10');
    // Rattrapage les 7 premiers jours seulement.
    assert.deepEqual(await reports.tick(new Date('2026-12-08T09:00:00Z')), []);
    // Envoi à la demande : n'empêche pas l'envoi automatique.
    await reports.send('alice', '2026-11', { record: false, now: new Date('2026-12-05T09:00:00Z') });
    assert.equal(reports.sentFor('alice', '2026-11'), false);
    // Échec : nouvel essai une heure plus tard, pas à chaque passage.
    let fail = true;
    const flaky = openReports(store, { config, send: async () => { if (fail) throw new Error('SMTP en panne'); }, log: () => {} });
    assert.deepEqual(await flaky.tick(new Date('2026-12-01T08:00:00Z')), []);
    fail = false;
    assert.deepEqual(await flaky.tick(new Date('2026-12-01T08:30:00Z')), []);
    assert.deepEqual(await flaky.tick(new Date('2026-12-01T09:05:00Z')), ['alice: bilan 2026-11 envoyé']);
    // Bob n'est pas dans la liste : aucun bilan.
    assert.equal(openReports(store, { config }).status('bob').enabled, false);
  } finally {
    store.close();
  }
});

test('API : aperçu, statut et envoi d’essai du bilan', async () => {
  const { createAppServer } = await import('../src/server.js');
  const request = (port, method, p, body, extra = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: `localhost:${port}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...extra } }, (res) => {
      let out = '';
      res.on('data', (c) => (out += c));
      res.on('end', () => resolve({ status: res.statusCode, body: out, type: res.headers['content-type'], location: res.headers.location }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bilan-api-'));
  const sent = [];
  const server = createAppServer({
    patrimoineDb: path.join(dir, 'p.db'),
    fetchHistory: async () => [],
    mailSend: async (m) => sent.push(m),
    mailConfig: { configured: true, to: 'moi@example.fr', from: 'x', people: ['alice'], siteUrl: '' },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    await request(port, 'POST', '/api/patrimoine/alice/positions', { value: positions });
    await request(port, 'POST', '/api/patrimoine/alice/history', { value: history });
    const page = await request(port, 'GET', '/patrimoine/bilan?p=alice&month=2026-10');
    assert.equal(page.status, 200);
    assert.match(page.type, /text\/html/);
    assert.match(page.body, /Bilan d’octobre 2026/);
    assert.equal((await request(port, 'GET', '/patrimoine/bilan?p=personne')).status, 400);
    // « Ouvrir le suivi » : le site sur ordinateur, l'appli mobile sur téléphone.
    const desk = await request(port, 'GET', '/app?depuis=bilan&p=alice', null, { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130' });
    assert.equal(desk.status, 302);
    assert.equal(desk.location, '/?p=alice');
    const phone = await request(port, 'GET', '/app?depuis=bilan&p=alice', null, { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Mobile Chrome/130' });
    assert.equal(phone.status, 200);
    assert.equal((await request(port, 'GET', '/app', null, { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0)' })).status, 200);
    const st = JSON.parse((await request(port, 'GET', '/api/patrimoine/alice/report')).body);
    assert.equal(st.configured, true);
    assert.equal(st.enabled, true);
    const r = JSON.parse((await request(port, 'POST', '/api/patrimoine/alice/report', { month: '2026-10' })).body);
    assert.equal(r.to, 'moi@example.fr');
    assert.equal(sent.length, 1);
    assert.deepEqual(JSON.parse((await request(port, 'GET', '/api/patrimoine/alice/report')).body).sends, []);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('email d’alerte : envoyé pour tout patrimoine, même hors REPORT_PEOPLE', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alerte-mail-'));
  const store = await openStore(path.join(dir, 'p.db'));
  try {
    const sent = [];
    const config = { configured: true, to: 'moi@example.fr', from: 'Suivi <moi@example.fr>', people: ['alice'], siteUrl: '' };
    const reports = openReports(store, { config, send: async (m) => sent.push(m), log: () => {} });
    assert.equal(await reports.sendMessage('bob', { subject: 's', text: 't', html: 'h' }), false);
    assert.equal(await reports.sendAlertMessage('bob', { subject: 'Bob : rééquilibrage à faire', text: 't', html: 'h' }), true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'moi@example.fr');
    const off = openReports(store, { config: { ...config, configured: false }, log: () => {} });
    assert.equal(await off.sendAlertMessage('bob', { subject: 's', text: 't', html: 'h' }), false);
  } finally {
    store.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bilan mensuel : bloc Budget & Épargne inclus uniquement si des opérations existent sur le mois', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-budget-'));
  const store = await openStore(path.join(dir, 'p.db'), { people: [{ id: 'moi', name: 'Moi' }] });
  try {
    store.write('moi', 'history', [{ month: '2026-03', total: 50000, invested: 40000 }]);
    const config = { configured: true, to: 'moi@example.fr', from: 'Suivi <moi@example.fr>', people: ['moi'], siteUrl: '' };

    const withoutBudget = openReports(store, { config, budgetMonthSummary: () => null, log: () => {} });
    const m0 = await withoutBudget.build('moi', '2026-03');
    assert.ok(!m0.html.includes('Budget &amp; Épargne'));
    assert.ok(!m0.text.includes('Budget & Épargne'));

    const withBudget = openReports(store, {
      config,
      budgetMonthSummary: () => ({
        month: '2026-03',
        count: 14,
        income: 3500,
        expense: 2100,
        net: 1400,
        savingsRatePct: 40,
        topCategories: [{ name: 'Logement', total: 1100, pct: 52.4 }, { name: 'Alimentation', total: 500, pct: 23.8 }],
      }),
      log: () => {},
    });
    const m1 = await withBudget.build('moi', '2026-03');
    assert.match(m1.html, /Budget &amp; Épargne/);
    assert.match(m1.html, /Logement/);
    assert.match(m1.html, /40,0\u00a0%/);
    assert.match(m1.text, /Budget & Épargne/);
    assert.match(m1.text, /Logement/);
  } finally {
    store.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

