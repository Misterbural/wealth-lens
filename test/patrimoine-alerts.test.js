import './people.js';
import assert from 'node:assert/strict';
import test from 'node:test';

import { evaluateAlerts, marketMove, openAlerts, ruleAlertEmail } from '../src/patrimoine-alerts.js';
import { openStore } from '../src/patrimoine-store.js';
import { runSchedule } from '../src/patrimoine-sync.js';

const pos = (label, quantity, price, extra = {}) => ({ label, isin: label, assetClass: 'Actions', pocket: 'World', quantity, price, priceDate: '2026-11-04', ...extra });

test('variation de séance : cours seulement, apports exclus', () => {
  const positions = [pos('A', 10, 90), pos('B', 20, 100), { label: 'Livret', assetClass: 'Liquidités', scope: 'epargne', value: 5000 }];
  const m = marketMove(positions, { A: 100, B: 100 });
  assert.equal(m.change, -100);
  assert.ok(Math.abs(m.pct - (-100 / 3000) * 100) < 1e-9);
  assert.deepEqual(m.lines.map((l) => [l.label, Math.round(l.pct)]), [['A', -10], ['B', 0]]);
});

test('évaluation : règles, écart, séance, ligne, plus haut, cours périmés', () => {
  const positions = [pos('A', 10, 90), pos('B', 20, 100, { pocket: 'Nasdaq', priceDate: '2026-10-20' })];
  const targets = [
    { kind: 'pocket', name: 'World', pct: 50, min: 40, max: 45 },
    { kind: 'pocket', name: 'Nasdaq', pct: 50 },
  ];
  const settings = { alerts: { dayDrop: 3, lineDrop: 8, drawdown: 10, drift: 5, staleDays: 5 } };
  const move = marketMove(positions, { A: 100, B: 100 });
  const marks = [{ date: '2026-10-20', idx: 120 }, { date: '2026-11-03', idx: 105 }];
  const out = evaluateAlerts({ positions, targets, settings, today: '2026-11-04', marks, move, idx: 105 * (1 + move.pct / 100) });
  const keys = out.map((a) => a.key);
  assert.ok(keys.includes('rule:pocket:World')); // 31 % < 40 %
  assert.ok(keys.includes('drift:pocket:Nasdaq')); // 69 % contre 50 %
  assert.ok(keys.includes('day:2026-11-04')); // −3,2 %
  assert.ok(keys.includes('line:A:2026-11-04'));
  assert.ok(keys.includes('drawdown')); // 101,6 / 120
  assert.ok(keys.includes('stale'));
  assert.deepEqual(evaluateAlerts({ positions, targets, settings: { alerts: { enabled: false } }, today: '2026-11-04' }), []);
  const quiet = evaluateAlerts({ positions, targets, settings: { alerts: { rules: false, drift: null, dayDrop: null, lineDrop: null, drawdown: null, staleDays: null } }, today: '2026-11-04', move, idx: 1 });
  assert.deepEqual(quiet, []);
});

test('cours périmés : jours de bourse, week-ends et jours fériés non comptés', () => {
  const settings = { alerts: { rules: false, drift: null, staleDays: 5 } };
  const stale = (priceDate, today, lang = 'fr') => evaluateAlerts({ positions: [pos('Fonds', 1, 100, { priceDate })], targets: [], settings, today, lang }).find((a) => a.key === 'stale');
  // Noël 2026 (vendredi) : du 23 au 29 décembre, trois séances seulement (24, 28 et 29).
  assert.equal(stale('2026-12-23', '2026-12-29'), undefined);
  // 31 décembre : cinquième séance ; 1er janvier et week-end fermés ; 4 janvier : la sixième.
  assert.equal(stale('2026-12-23', '2026-12-31'), undefined);
  assert.equal(stale('2026-12-23', '2027-01-03'), undefined);
  const late = stale('2026-12-23', '2027-01-04');
  assert.match(late.text, /plus de 5 jours de bourse : Fonds \(23\/12\/2026\)/);
  assert.match(stale('2026-12-23', '2027-01-04', 'en').text, /more than 5 trading days: Fonds/);
  // Pâques 2026 (Vendredi saint 3 avril, lundi 6 avril) et une semaine ordinaire.
  assert.equal(stale('2026-04-01', '2026-04-10'), undefined);
  assert.ok(stale('2026-04-01', '2026-04-13'));
  assert.equal(stale('2026-11-02', '2026-11-09'), undefined);
  assert.ok(stale('2026-11-02', '2026-11-10'));
});

test('historique : ouverture notifiée une fois, fermeture, évènements, patrimoines séparés', async () => {
  const store = await openStore(':memory:');
  const alerts = openAlerts(store);
  store.write('alice', 'positions', [pos('A', 10, 100), pos('B', 10, 100, { pocket: 'Nasdaq' })]);
  store.write('alice', 'targets', [{ kind: 'pocket', name: 'World', pct: 50, min: 45, max: 55 }, { kind: 'pocket', name: 'Nasdaq', pct: 50 }]);
  const sent = [];
  const notify = async (id, list) => sent.push([id, list.map((a) => a.key)]);
  assert.deepEqual(await alerts.check('alice', { today: '2026-11-03', withMark: true, notify }), []);
  // Séance du 4 (cours écrits comme par la synchro) : A −20 % → baisse de séance, ligne et règle World sous 45 %.
  store.write('alice', 'positions', [pos('A', 10, 80), pos('B', 10, 100, { pocket: 'Nasdaq' })], null, { quotes: true });
  const opened = await alerts.check('alice', { today: '2026-11-04', withMark: true, notify });
  assert.deepEqual(opened.map((a) => a.key).sort(), ['day:2026-11-04', 'drift:pocket:Nasdaq', 'line:A:2026-11-04', 'rule:pocket:World']);
  assert.equal(sent.length, 1);
  // Nouveau passage le même jour : rien de nouveau.
  assert.deepEqual(await alerts.check('alice', { today: '2026-11-04', withMark: true, notify }), []);
  assert.equal(sent.length, 1);
  // Retour dans les seuils : la règle se ferme.
  store.write('alice', 'positions', [pos('A', 12, 80), pos('B', 10, 100, { pocket: 'Nasdaq' })], null, { quotes: true });
  await alerts.check('alice', { today: '2026-11-05' });
  const list = alerts.list('alice', { now: new Date('2026-11-05T20:00:00Z') });
  assert.ok(list.find((a) => a.key === 'rule:pocket:World').closedAt);
  assert.ok(list.every((a) => a.notifiedAt));
  alerts.markSeen('alice');
  assert.ok(alerts.list('alice').every((a) => a.seenAt));
  assert.deepEqual(alerts.list('bob'), []);
  store.close();
});

test('planificateur : alertes une fois par séance après la clôture', async () => {
  const store = await openStore(':memory:');
  const alerts = openAlerts(store);
  store.write('alice', 'positions', [pos('A', 10, 100)]);
  let price = 100;
  const fetchQuotes = async (list) => list.map((_, index) => ({ index, price, date: '2026-11-04' }));
  const notified = [];
  const notify = async (id, list) => notified.push(...list.map((a) => a.key));
  await runSchedule(store, { now: new Date('2026-11-03T17:00:00Z'), fetchQuotes, alerts, notify });
  assert.equal(alerts.hasMark('alice', '2026-11-03'), true);
  price = 90;
  const done = await runSchedule(store, { now: new Date('2026-11-04T17:00:00Z'), fetchQuotes, alerts, notify });
  assert.ok(done.includes('alice: 2 alertes'), done.join(' ; '));
  assert.deepEqual(notified.sort(), ['day:2026-11-04', 'line:A:2026-11-04']);
  assert.deepEqual(await runSchedule(store, { now: new Date('2026-11-04T17:30:00Z'), fetchQuotes, alerts, notify }), []);
  store.close();
});

test('push : abonnement par appareil, envoi aux seuls abonnés du patrimoine, abonnement expiré oublié', async () => {
  const { openPush, pushPayload } = await import('../src/patrimoine-push.js');
  const store = await openStore(':memory:');
  const calls = [];
  let fail = null;
  const push = openPush(store, {
    send: async (sub, body) => {
      if (fail) throw Object.assign(new Error('gone'), { statusCode: fail });
      calls.push([sub.endpoint, JSON.parse(body)]);
    },
  });
  assert.match(push.publicKey, /^[A-Za-z0-9_-]{80,}$/);
  assert.equal(openPush(store).publicKey, push.publicKey); // clés gardées en base
  const sub = (n) => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: 'p', auth: 'a' } });
  assert.throws(() => push.subscribe(sub(1), []), /au moins un patrimoine/);
  assert.throws(() => push.subscribe({ endpoint: 'http://x', keys: {} }, ['alice']), /invalide/);
  push.subscribe(sub(1), ['alice', 'inconnu']);
  push.subscribe(sub(2), ['bob']);
  assert.deepEqual(push.status(sub(1).endpoint).people, ['alice']);
  assert.deepEqual(push.devices(), { alice: 1, bob: 1 });
  const alerts = [{ title: 'Séance du 04/11/2026 : −3,2 %', text: 'Le portefeuille a perdu 100 €.' }];
  assert.equal(await push.notify('alice', alerts, { person: { name: 'Alice' } }), true);
  assert.deepEqual(calls.map((c) => c[0]), ['https://push.example/1']);
  assert.equal(calls[0][1].title, 'Alice · Séance du 04/11/2026 : −3,2 %');
  assert.equal(calls[0][1].url, '/patrimoine?p=alice#alertes');
  assert.equal(pushPayload('Bob', 'bob', [...alerts, ...alerts]).title, 'Bob · 2 nouvelles alertes');
  // Toucher l'alerte ouvre l'appli sur le bon patrimoine (Alice par défaut).
  assert.equal(pushPayload('Bob', 'bob', alerts).appUrl, '/app?p=bob#conseils');
  assert.equal(pushPayload('Alice', 'alice', alerts, true).appUrl, '/app#conseils');
  fail = 410;
  assert.equal(await push.notify('bob', alerts), false);
  assert.equal(push.status(sub(2).endpoint).subscribed, false);
  store.close();
});

test('push : fermer une session coupe les notifications de son appareil, pas des autres', async () => {
  const { openPush } = await import('../src/patrimoine-push.js');
  const store = await openStore(':memory:');
  // Base d'avant la mise à jour : pas encore de colonne session_id, l'abonnement est gardé.
  store.db.exec(`CREATE TABLE push_subscriptions (endpoint TEXT PRIMARY KEY, keys TEXT NOT NULL, people TEXT NOT NULL, label TEXT, created_at TEXT NOT NULL, last_ok_at TEXT, last_error TEXT);
    INSERT INTO push_subscriptions (endpoint, keys, people, created_at) VALUES ('https://push.example/ancien', '{}', '["alice"]', '2026-12-01')`);
  const push = openPush(store, { send: async () => {} });
  const url = (n) => `https://push.example/${n}`;
  const add = (n, session) => push.subscribe({ endpoint: url(n), keys: { p256dh: 'p', auth: 'a' } }, ['alice'], null, session);
  const on = () => ['ancien', 'a', 'b', 'c'].filter((n) => push.status(url(n)).subscribed);
  add('a', 's1');
  add('b', 's2');
  add('c', 's3');
  assert.deepEqual(on(), ['ancien', 'a', 'b', 'c']);
  push.closeSession('s3');
  assert.deepEqual(on(), ['ancien', 'a', 'b']);
  // L'appareil s'est reconnecté : son abonnement suit la nouvelle session.
  push.status(url('b'), 's4');
  push.closeSession('s2');
  assert.deepEqual(on(), ['ancien', 'a', 'b']);
  // Mot de passe changé depuis l'appareil a : sa session s1 devient s5, le reste est coupé.
  push.closeSessions({ keep: 's1', as: 's5' });
  assert.deepEqual(on(), ['a']);
  push.closeSessions({ keep: 's5' });
  assert.deepEqual(on(), ['a']);
  push.closeSessions();
  assert.deepEqual(on(), []);
  store.close();
});

test('API : fichiers de la page, push et alertes', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const http = await import('node:http');
  const { createAppServer } = await import('../src/server.js');
  const request = (port, method, p, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: `localhost:${port}`, ...(body ? { 'Content-Type': 'application/json' } : {}) } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data, type: res.headers['content-type'] }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alertes-'));
  const sent = [];
  const server = createAppServer({ patrimoineDb: path.join(dir, 'p.db'), pushSend: async (sub, body) => sent.push(JSON.parse(body)) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    for (const f of ['/sw.js', '/manifest.webmanifest', '/patrimoine-alerts-ui.js', '/icon-192.png', '/apple-touch-icon.png']) assert.equal((await request(port, 'GET', f)).status, 200, f);
    const key = JSON.parse((await request(port, 'GET', '/api/push')).body);
    assert.ok(key.publicKey);
    const subscription = { endpoint: 'https://push.example/a', keys: { p256dh: 'p', auth: 'a' } };
    const st = JSON.parse((await request(port, 'POST', '/api/push/subscribe', { subscription, people: ['bob'] })).body);
    assert.deepEqual(st.people, ['bob']);
    assert.equal((await request(port, 'POST', '/api/push/test', { endpoint: subscription.endpoint })).status, 200);
    assert.equal(sent.length, 1);
    await request(port, 'POST', '/api/patrimoine/bob/positions', { value: [pos('A', 10, 100)] });
    await request(port, 'POST', '/api/patrimoine/bob/targets', { value: [{ kind: 'pocket', name: 'World', pct: 50, max: 60 }, { kind: 'pocket', name: 'Nasdaq', pct: 50 }] });
    const r = JSON.parse((await request(port, 'POST', '/api/patrimoine/bob/alerts', { check: true })).body);
    assert.ok(r.alerts.some((a) => a.key === 'rule:pocket:World' && !a.closedAt && !a.notifiedAt)); // page ouverte : pas de push
    assert.equal(sent.length, 1);
    const seen = JSON.parse((await request(port, 'POST', '/api/patrimoine/bob/alerts', { seen: true })).body);
    assert.ok(seen.alerts.every((a) => a.seenAt));
    assert.deepEqual(JSON.parse((await request(port, 'GET', '/api/patrimoine/alice/alerts')).body).alerts, []);
    assert.equal(JSON.parse((await request(port, 'POST', '/api/push/unsubscribe', { endpoint: subscription.endpoint })).body).subscribed, false);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('email des alertes de fourchette : seulement les règles, lien vers le patrimoine', () => {
  const alerts = [
    { key: 'rule:pocket:World x2', title: 'World x2 au-dessus de 13 %', text: '14 % de la partie actions pour une cible de 10 %.' },
    { key: 'day:2026-11-06', title: 'Séance −3,2 %', text: 'Baisse du jour.' },
  ];
  const mail = ruleAlertEmail('Bob', alerts, { siteUrl: 'https://invest.example.fr/', personId: 'bob' });
  assert.match(mail.subject, /^Bob : rééquilibrage à faire \(World x2 au-dessus de 13 %\)$/);
  assert.match(mail.text, /World x2 au-dessus de 13 %/);
  assert.doesNotMatch(mail.text, /Séance/);
  assert.match(mail.text, /https:\/\/invest\.example\.fr\/patrimoine\?p=bob/);
  assert.match(mail.html, /<a href="https:\/\/invest\.example\.fr\/patrimoine\?p=bob">/);
  assert.equal(ruleAlertEmail('Bob', [alerts[1]]), null);
});

test('langue : alertes et email dans la langue enregistrée pour l’instance', async () => {
  const positions = [pos('A', 10, 90), pos('B', 20, 100, { pocket: 'Nasdaq' })];
  const targets = [{ kind: 'pocket', name: 'World', pct: 50, min: 40, max: 45 }, { kind: 'pocket', name: 'Nasdaq', pct: 50 }];
  const en = evaluateAlerts({ positions, targets, settings: {}, today: '2026-11-04' });
  const fr = evaluateAlerts({ positions, targets, settings: {}, today: '2026-11-04', lang: 'fr' });
  assert.match(en.find((a) => a.key === 'rule:pocket:World').title, /^World below 40%$/);
  assert.match(fr.find((a) => a.key === 'rule:pocket:World').title, /^World sous 40\s%$/);
  assert.match(fr.find((a) => a.key === 'rule:pocket:World').text, /Revenir à la cible maintenant : acheter pour environ/);
  assert.match(fr.find((a) => a.key === 'drift:pocket:Nasdaq').title, /au-dessus de la cible/);
  assert.match(ruleAlertEmail('Bob', en, { lang: 'en' }).subject, /^Bob: rebalancing needed/);
  assert.match(ruleAlertEmail('Bob', fr).subject, /^Bob : rééquilibrage à faire/);

  const store = await openStore(':memory:');
  assert.equal(store.language(), null);
  assert.throws(() => store.setLanguage('de'));
  store.setLanguage('fr');
  assert.equal(store.language(), 'fr');
  const alerts = openAlerts(store, { extra: (id, today, lang) => [{ key: 'x', kind: 'state', level: 'warn', title: lang, text: '' }] });
  store.write('alice', 'positions', positions);
  store.write('alice', 'targets', targets);
  const opened = await alerts.check('alice', { today: '2026-11-04' });
  assert.equal(opened.find((a) => a.key === 'x').title, 'fr');
  assert.match(opened.find((a) => a.key === 'rule:pocket:World').title, /sous/);
  store.close();
});
