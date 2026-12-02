import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { openStore } from '../src/patrimoine-store.js';
import { equityPocketCapital } from '../src/patrimoine-model.js';
import { parseHistoryCurveText } from '../src/history-import.js';
import { openCustomLogos } from '../src/custom-logos.js';
import { openRebalances } from '../src/rebalances.js';
import { envelopeLogo, lineLogo, logoHtml } from '../src/brand-logos.js';
import { createAppServer } from '../src/server.js';

test('0 profiles by default on fresh SQLite store + full profile CRUD lifecycle', async () => {
  const store = await openStore(':memory:', { people: [] });
  try {
    assert.deepEqual(store.people(), []);
    assert.equal(store.defaultPerson(), null);

    const p1 = store.createPerson({ name: 'Alex Morgan' });
    assert.equal(p1.id, 'alex-morgan');
    assert.equal(p1.name, 'Alex Morgan');
    assert.equal(store.defaultPerson(), 'alex-morgan');

    const p2 = store.createPerson({ name: 'Household' });
    assert.equal(p2.id, 'household');
    assert.equal(store.people().length, 2);

    store.write(p1.id, 'positions', [{ envelope: 'Broker', label: 'MSCI World', assetClass: 'Actions', quantity: 10, price: 100 }]);
    store.write(p1.id, 'history', [{ month: '2026-01', total: 1000 }]);

    store.renamePerson(p1.id, 'Alex');
    assert.equal(store.people().find((p) => p.id === p1.id).name, 'Alex');
    store.setDefaultPerson(p2.id);
    assert.equal(store.defaultPerson(), p2.id);

    store.deletePerson(p1.id);
    assert.deepEqual(store.people().map((p) => p.id), [p2.id]);
    assert.throws(() => store.read(p1.id), /unknown/i);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM positions WHERE person = ?').get(p1.id).n, 0);

    store.deletePerson(p2.id);
    assert.deepEqual(store.people(), []);
    assert.equal(store.defaultPerson(), null);
  } finally {
    store.close();
  }
});

test('importAll auto-creates profiles present in JSON backup even on 0-profile DB', async () => {
  const src = await openStore(':memory:', { people: [] });
  const dst = await openStore(':memory:', { people: [] });
  try {
    src.createPerson({ id: 'alex', name: 'Alex' });
    src.write('alex', 'positions', [{ envelope: 'ISA', label: 'World ETF', assetClass: 'Equities', quantity: 5, price: 120 }]);
    src.write('alex', 'history', [{ month: '2026-05', total: 600 }]);

    const dump = src.exportAll();
    dst.importAll(dump);
    assert.deepEqual(dst.people().map((p) => p.id), ['alex']);
    assert.equal(dst.read('alex').positions[0].assetClass, 'Actions');
    assert.equal(dst.read('alex').positions[0].quantity, 5);
  } finally {
    src.close();
    dst.close();
  }
});

test('equityPocketCapital computes long-term equity sleeve capital with fallback', () => {
  const positions = [
    { envelope: 'Broker', label: 'MSCI World', assetClass: 'Actions', scope: 'invest', quantity: 100, price: 250 },
    { envelope: 'Broker', label: 'Cash to invest', assetClass: 'Liquidités', scope: 'invest', value: 2500 },
    { envelope: 'Bank', label: 'Emergency fund', assetClass: 'Liquidités', scope: 'securite', value: 15000 },
    { envelope: 'Bond', label: 'Gov Bonds', assetClass: 'Obligations', scope: 'invest', value: 10000 },
  ];
  const targets = [
    { kind: 'class', name: 'Actions', pct: 80 },
    { kind: 'class', name: 'Obligations', pct: 20 },
  ];
  // 25,000 invested equities + 2,500 long-term uninvested equity-side cash = 27,500.
  assert.equal(equityPocketCapital(positions, targets, 10000), 27500);
  assert.equal(equityPocketCapital([{ label: 'Checking', assetClass: 'Liquidités', scope: 'securite', value: 5000 }], [], 10000), 10000);
});

test('parseHistoryCurveText + mergeHistoryCurve parses CSV, European decimals, Finary JSON, and merges cleanly', async () => {
  const csv = 'Date;Total;Invested\n01/01/2025;10 500,50;8 000,00\n2025-02-28;11200.25;8500\n2025-03;12000;9000\n';
  const parsed = parseHistoryCurveText(csv);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].date, '2025-01-01');
  assert.equal(parsed[0].total, 10500.5);
  assert.equal(parsed[2].date, '2025-03-31');

  const finaryJson = JSON.stringify({
    result: { timeseries: [['2025-04-01', 12500], ['2025-04-30', 13100]] },
  });
  const parsedJson = parseHistoryCurveText(finaryJson);
  assert.equal(parsedJson.length, 2);
  assert.equal(parsedJson[1].total, 13100);

  const store = await openStore(':memory:', { people: [{ id: 'alex', name: 'Alex' }] });
  try {
    const res = store.mergeHistoryCurve('alex', { points: parsed, mode: 'merge', deriveMonthly: true });
    assert.equal(res.pointsImported, 3);
    assert.equal(res.monthsImported, 3);
    assert.equal(store.read('alex').points.length, 3);
    assert.equal(store.read('alex').history.length, 3);
  } finally {
    store.close();
  }
});

test('openCustomLogos uploads PNG, sanitizes SVG scripts, and integrates with account broker/logo lookup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-logos-'));
  try {
    const logos = openCustomLogos(dir);
    const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const saved = logos.save({ name: 'My Broker', dataUrl: png1x1 });
    assert.match(saved.id, /^custom:/);
    assert.equal(logos.list().length, 1);

    const accs = [{ name: 'Brokerage', broker: 'My Broker', logo: saved.id }];
    assert.equal(envelopeLogo('Brokerage', accs), saved.id);
    assert.equal(lineLogo({ envelope: 'Brokerage', label: 'Cash', assetClass: 'Liquidités' }, accs), saved.id);
    assert.match(logoHtml(saved.id, 'Brokerage'), new RegExp(`/logos/custom/${saved.file}`));

    const dirtySvg = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><circle cx="5" cy="5" r="4"/></svg>').toString('base64');
    const savedSvg = logos.save({ name: 'Safe SVG', dataUrl: dirtySvg });
    const rawSvg = logos.read(savedSvg.file).body.toString('utf8');
    assert.ok(!rawSvg.includes('<script'));
    assert.ok(!rawSvg.includes('onload'));

    assert.throws(() => logos.save({ name: 'Bad', dataUrl: 'data:text/html;base64,PGgxPmg8L2gxPg==' }));

    assert.equal(logos.remove(saved.file), true);
    assert.equal(logos.list().length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('openRebalances seeds MSCI World by default and allows adding/removing custom MSCI indices', async () => {
  const store = await openStore(':memory:', { people: [] });
  try {
    const reb = openRebalances(store);
    assert.deepEqual(reb.listWatches().indices.map((w) => w.key), ['msci_world']);

    const afterAdd = reb.addWatch({ code: '984000', label: 'MSCI USA' });
    const added = afterAdd.indices.find((w) => w.indexCode === '984000');
    assert.ok(added);
    assert.equal(reb.listWatches().indices.length, 2);

    reb.removeWatch(added.key);
    assert.deepEqual(reb.listWatches().indices.map((w) => w.key), ['msci_world']);
  } finally {
    store.close();
  }
});

test('HTTP API: /api/patrimoine/people CRUD & /import-history on 0-profile server', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-srv-'));
  const prevPeople = process.env.PATRIMOINE_PEOPLE;
  const prevWlPeople = process.env.WEALTH_LENS_PEOPLE;
  delete process.env.PATRIMOINE_PEOPLE;
  delete process.env.WEALTH_LENS_PEOPLE;
  const server = createAppServer({ patrimoineDb: path.join(dir, 'wealth-lens.db') });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const init = await (await fetch(`${base}/api/patrimoine`)).json();
    assert.deepEqual(init.people, []);
    assert.equal(init.defaultPerson, null);

    const created = await (await fetch(`${base}/api/patrimoine/people`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'create', name: 'Alex' }),
    })).json();
    assert.equal(created.person.id, 'alex');
    assert.equal(created.defaultPerson, 'alex');

    const imp = await (await fetch(`${base}/api/patrimoine/alex/import-history`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'date,total\n2025-01-31,10000\n2025-02-28,11000', mode: 'merge', deriveMonthly: true }),
    })).json();
    assert.equal(imp.pointsImported, 2);
    assert.equal(imp.monthsImported, 2);

    // Custom broker logos HTTP API: upload PNG, sanitize SVG, serve static, reject traversal & bad MIME, delete.
    const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const upPng = await (await fetch(`${base}/api/logos/custom`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Broker One', dataUrl: png1x1 }),
    })).json();
    assert.match(upPng.logo.id, /^custom:/);
    const pngRes = await fetch(`${base}/logos/custom/${upPng.logo.file}`);
    assert.equal(pngRes.status, 200);
    assert.match(pngRes.headers.get('content-type') || '', /image\/png/);

    const dirtySvg = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="evil()"><script>alert(1)</script><rect width="10" height="10"/></svg>').toString('base64');
    const upSvg = await (await fetch(`${base}/api/logos/custom`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Safe SVG', dataUrl: dirtySvg }),
    })).json();
    const svgText = await (await fetch(`${base}/logos/custom/${upSvg.logo.file}`)).text();
    assert.ok(!svgText.includes('<script'));
    assert.ok(!svgText.includes('onload'));

    assert.equal((await fetch(`${base}/logos/custom/..%2Fpackage.json`)).status, 404);
    const badMime = await fetch(`${base}/api/logos/custom`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Bad', dataUrl: 'data:text/html;base64,PGgxPmg8L2gxPg==' }),
    });
    assert.equal(badMime.status, 400);

    const afterDel = await (await fetch(`${base}/api/logos/custom`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'delete', file: upPng.logo.file }),
    })).json();
    assert.equal(afterDel.logos.length, 1);

    // Universal mobile app contract: /healthz probe, native server switcher on /login & /mobile-reglages.js, &s= origin sync.
    const health = await fetch(`${base}/healthz`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
    const loginHtml = await (await fetch(`${base}/login`)).text();
    assert.match(loginHtml, /WealthLensApp\\\//);
    assert.match(loginHtml, /wealth-lens:\/\/server/);
    const regJs = await (await fetch(`${base}/mobile-reglages.js`)).text();
    assert.match(regJs, /WealthLensApp\\\//);
    assert.match(regJs, /wealth-lens:\/\/server/);
    assert.match(regJs, /&s=\$\{encodeURIComponent\(location\.origin\)\}/);
  } finally {
    if (prevPeople !== undefined) process.env.PATRIMOINE_PEOPLE = prevPeople;
    if (prevWlPeople !== undefined) process.env.WEALTH_LENS_PEOPLE = prevWlPeople;
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
