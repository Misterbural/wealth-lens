// Onglet Performance (ordinateur et mobile) : période non investie retirée de la courbe, fonds suivi
// d'une enveloppe à l'autre, % du même signe que la plus-value. Données inventées.
// SHOTS=dossier : captures d'écran.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';

import { createAppServer } from '../../src/server.js';

const SHOTS = process.env.SHOTS || '';
const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const TODAY = Date.parse(iso(Date.now()));
const ago = (n) => {
  let t = TODAY - n * DAY;
  while ([0, 6].includes(new Date(t).getUTCDay())) t -= DAY;
  return iso(t);
};

let server;
let browser;
let base;
let dir;

/** Marche reproductible, un cours par jour ouvré. */
function series(seed, start, drift) {
  let s = seed;
  let p = start;
  const out = [];
  for (let t = TODAY - 700 * DAY; t <= TODAY; t += DAY) {
    s = (s * 1664525 + 1013904223) % 4294967296;
    if ([0, 6].includes(new Date(t).getUTCDay())) continue;
    p *= 1 + drift + (s / 4294967296 - 0.5) * 0.018;
    out.push({ date: iso(t), price: Math.round(p * 1e4) / 1e4 });
  }
  return out;
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-browser-'));
  const world = series(3, 100, 0.0004);
  const index = world;
  const momentum = series(8, 60, 0.0005);
  const at = (list, date) => list.filter((p) => p.date <= date).at(-1).price;
  const movements = [];
  const mv = (n, type, envelope, label, isin, quantity, list, k = 1) => movements.push({ date: ago(n), type, envelope, label, isin, quantity, price: Math.round(at(list, ago(n)) * k * 1e4) / 1e4, fees: 0 });
  mv(600, 'achat', 'CTO', 'Momentum Démo', 'IE0000000001', 100, momentum);
  mv(300, 'achat', 'CTO', 'Momentum Démo', 'IE0000000001', 50, momentum);
  mv(80, 'achat', 'Assurance-vie', 'Momentum Démo', 'IE0000000001', 5, momentum, 1.2);
  mv(60, 'vente', 'CTO', 'Momentum Démo', 'IE0000000001', 150, momentum);
  mv(60, 'achat', 'Assurance-vie', 'Momentum Démo', 'IE0000000001', 145, momentum);
  mv(400, 'achat', 'Assurance-vie', 'World Démo', 'IE0000000002', 30, world);
  mv(290, 'vente', 'Assurance-vie', 'World Démo', 'IE0000000002', 30, world);
  mv(70, 'achat', 'Assurance-vie', 'World Démo', 'IE0000000002', 25, world);
  mv(500, 'achat', 'PEA', 'Europe Démo', 'IE0000000003', 40, world);
  mv(350, 'vente', 'PEA', 'Europe Démo', 'IE0000000003', 40, world);
  const last = momentum.at(-1);
  // Momentum : dernier cours sous le premier achat dans l'assurance-vie, au-dessus du second.
  const lastPrice = Math.round(at(momentum, ago(60)) * 1.06 * 1e4) / 1e4;
  const prices = [
    ...['cto|ie0000000001', 'assurance-vie|ie0000000001'].flatMap((key) => momentum.filter((p) => p.date < last.date).map((p) => ({ key, ...p, source: 'demo' }))),
    ...['assurance-vie|ie0000000002', 'pea|ie0000000003'].flatMap((key) => world.map((p) => ({ key, ...p, source: 'demo' }))),
    ...index.map((p) => ({ key: 'indice|msci-world', ...p, source: 'indice' })),
  ];
  const position = (envelope, label, isin, quantity, price) => ({ envelope, label, isin, assetClass: 'Actions', scope: 'invest', pocket: 'Monde', quantity, price, priceDate: last.date, quoteSymbol: 'manuel' });
  const positions = [position('Assurance-vie', 'Momentum Démo', 'IE0000000001', 150, lastPrice), position('Assurance-vie', 'World Démo', 'IE0000000002', 25, world.at(-1).price)];
  server = createAppServer({ patrimoineDb: path.join(dir, 'p.db'), dataDir: dir, computeLens: async () => ({}), fetchQuotes: async () => [], fetchHistory: async () => [], pushSend: async () => {}, mailSend: async () => {}, access: null, updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const post = async (url, body) => {
    const r = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(r.status, 200, `${url} : ${await r.text()}`);
  };
  await post('/api/patrimoine-import', { version: 1, people: { alice: { positions, movements, prices, history: [], points: [], targets: [], todos: [], notes: [], goals: [], accounts: [{ name: 'Assurance-vie', kind: 'AV' }, { name: 'CTO', kind: 'CTO' }, { name: 'PEA', kind: 'PEA' }] } } });
  await post('/api/patrimoine/preferences', { lang: 'fr' });
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

async function open(options) {
  const context = await browser.newContext({ colorScheme: 'dark', locale: 'fr-FR', timezoneId: 'Europe/Paris', deviceScaleFactor: SHOTS ? 2 : 1, ...options });
  await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { context, page, errors };
}
const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 150))));
const shot = async (page, name, locator = null) => {
  if (SHOTS) await (locator || page).screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
const sign = (text) => (/^[^\d]*[−-]/.test(text.trim()) ? -1 : 1);

test('mobile : période vide retirée, fonds suivi d’une enveloppe à l’autre, % cohérent', async () => {
  const { context, page, errors } = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.goto(`${base}/app#portefeuille`);
    await page.locator('[data-pf-sub="perf"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.perf').length >= 5 && /vs indice/.test(document.querySelector('#main').innerText));
    const rows = await page.$$eval('.perf', (els) => els.map((e) => ({ name: e.querySelector('.pn').firstChild.textContent, sub: e.classList.contains('sub'), small: e.querySelector('.pn small').textContent, gain: e.querySelector('.pv').firstChild.textContent, pct: e.querySelector('.pv small span').textContent })));
    const names = rows.map((r) => r.name);
    assert.deepEqual(names.slice(0, 4), ['Momentum Démo', 'dont Assurance-vie', 'dont CTO', 'World Démo · Assurance-vie']);
    assert.match(rows[2].small, /^Vendu le/);
    for (const r of rows) assert.equal(sign(r.pct), sign(r.gain), `${r.name} : ${r.gain} et ${r.pct}`);
    assert.match(await page.locator('.perf-cls').first().innerText(), /2$/); // deux fonds, pas quatre lignes

    const chartOf = async (name, i = 0) => {
      await page.locator('.perf', { hasText: name }).nth(i).click();
      await page.locator('[data-pe-chart]').click();
      await page.waitForSelector('.sheet', { state: 'detached' });
      await settle(page);
    };
    for (const unit of ['pct', 'money', 'eur']) {
      await chartOf('World Démo');
      await page.locator(`[data-pe-unit="${unit}"]`).click();
      await settle(page);
      const c = await page.evaluate(() => {
        const chart = window.Chart.getChart('chart-perf');
        return { ds: chart.data.datasets.map((d) => d.data), max: chart.scales.x.max, min: chart.scales.x.min };
      });
      assert.ok((c.max - c.min) / DAY < 200, 'la période vide ne prend presque pas de place');
      // Fonds et indice identiques (données de test) : les deux courbes se superposent, bande comprise.
      c.ds[0].forEach((p, i) => assert.ok(p.y === c.ds[1][i].y || Math.abs(p.y - c.ds[1][i].y) < 0.01, `${unit} : ${p.y} ≠ ${c.ds[1][i].y}`));
      assert.match(await page.locator('#pe-notes').innerText(), /Rien d’investi du .* \(7 mois\) : cette période est retirée de la courbe et l’indice y est arrêté/);
      await page.waitForTimeout(400);
      await shot(page, `mobile-periode-vide-${unit}`);
    }
    // Doigt sur la bande : période nommée, aucun montant.
    const box = await page.locator('#chart-perf').boundingBox();
    const x = await page.evaluate(() => {
      const chart = window.Chart.getChart('chart-perf');
      const b = chart.options.plugins.perfBreaks.breaks[0];
      return chart.scales.x.getPixelForValue((b.x0 + b.x1) / 2);
    });
    await page.mouse.move(box.x + x, box.y + box.height / 2);
    assert.match(await page.locator('#pe-readout').innerText(), /→.*rien d’investi/);
    await page.mouse.move(5, 5);

    await page.locator('[data-pe-unit="pct"]').click();
    await chartOf('Momentum Démo');
    assert.doesNotMatch(await page.locator('#pe-notes').innerText(), /Rien d’investi/);
    await shot(page, 'mobile-toutes-enveloppes');
    await chartOf('dont Assurance-vie');
    assert.match(await page.locator('#pe-notes').innerText(), /Le support fait −.* mais vous gagnez/);
    await shot(page, 'mobile-signes-contraires');
    await page.locator('#main h2').first().scrollIntoViewIfNeeded();
    await shot(page, 'mobile-liste');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 1));
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('ordinateur : mêmes règles, ligne vendue arrêtée à la vente', async () => {
  const { context, page, errors } = await open({ viewport: { width: 1440, height: 1000 } });
  try {
    await page.goto(`${base}/?onglet=performance`);
    await page.waitForFunction(() => document.querySelectorAll('#perf-table tr[data-chart]').length >= 4 && !document.querySelector('#perf-table td[title*="pas encore"]'));
    const first = await page.$$eval('#perf-table tbody tr[data-chart]', (trs) => trs.map((t) => t.querySelector('td').textContent.trim()));
    assert.deepEqual(first, ['Momentum Démo', 'dont Assurance-vie', 'dont CTO', 'World Démo · Assurance-vie']);
    await page.locator('#perf-table tr', { hasText: 'World Démo' }).click();
    await page.locator('label:has(input[name="perf-unit"][value="pct"])').click();
    await settle(page);
    assert.match(await page.locator('#perf-chart-notes').innerText(), /Rien d’investi du/);
    assert.match(await page.locator('#perf-readout').innerText(), /écart 0 pt/);
    await shot(page, 'ordi-periode-vide', page.locator('#tab-performance'));
    await page.locator('[data-perf-sold]').click();
    await page.locator('#perf-sold tr', { hasText: 'Europe Démo' }).click();
    await page.locator('label:has(input[name="perf-unit"][value="eur"])').click();
    await settle(page);
    assert.match(await page.locator('#perf-chart-notes').innerText(), /Tout est vendu depuis le .* la comparaison s’arrête ce jour-là/);
    await shot(page, 'ordi-vendu', page.locator('#tab-performance'));
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
