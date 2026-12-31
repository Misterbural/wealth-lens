// Récompenses de staking (ordinateur et mobile) : adresse refusée, aperçu, activation, lecture et arrêt
// depuis la fiche de la ligne. Données et adresse inventées. SHOTS=dossier : captures d'écran.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { chromium } from 'playwright';

import { createAppServer } from '../../src/server.js';

const SHOTS = process.env.SHOTS || '';
const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const TODAY = Date.parse(iso(Date.now()));
const ADDRESS = `0x${'ab'.repeat(20)}`;

let server;
let browser;
let base;
let dir;
let rewards;

const post = async (url, body) => {
  const r = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await r.text();
  assert.equal(r.status, 200, `${url} : ${text}`);
  return JSON.parse(text);
};
const read = async () => (await fetch(`${base}/api/patrimoine/alice`)).json();

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'staking-browser-'));
  const daily = Array.from({ length: 200 }, (_, i) => ({ date: iso(TODAY - (199 - i) * DAY), price: 20 + i / 10 }));
  server = createAppServer({ patrimoineDb: path.join(dir, 'p.db'), dataDir: dir, computeLens: async () => ({}), fetchQuotes: async () => [], fetchHistory: async () => daily, fetchRewards: async () => rewards, pushSend: async () => {}, mailSend: async () => {}, access: null, updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
});

// Récompenses calées sur des mois entiers, pour un résultat identique quel que soit le jour du test :
// 0,1 HYPE le 10 et le 20 des quatre mois terminés, puis 0,03 aujourd'hui.
const month = (n) => {
  const d = new Date(TODAY);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
};
const inMonth = (n, day) => month(n).getTime() + (day - 1) * DAY;

beforeEach(async () => {
  rewards = [-4, -3, -2, -1].flatMap((n) => [10, 20].map((d) => ({ time: inMonth(n, d) + 73, amount: 0.1 })));
  rewards.push({ time: TODAY + 73, amount: 0.03 });
  const line = { envelope: 'Portefeuille', label: 'Hyperliquid' };
  const movements = [
    { ...line, date: iso(TODAY - 150 * DAY), type: 'achat', quantity: 80, price: 24 },
    { ...line, date: iso(inMonth(-3, 25)), type: 'reinvesti', quantity: 0.38, price: 33, note: 'Saisi à la main' },
  ];
  const positions = [{ ...line, assetClass: 'Crypto', scope: 'invest', pocket: 'Crypto', quantity: 80.38, price: 40, priceDate: iso(TODAY), quoteSymbol: 'coingecko:hyperliquid' }];
  await post('/api/patrimoine-import', { version: 1, people: { alice: { positions, movements, prices: [], staking: [], history: [], points: [], targets: [], todos: [], notes: [], goals: [], accounts: [] } } });
  await post('/api/patrimoine/preferences', { lang: 'fr' });
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

async function scenario(name, options, openLine) {
  const context = await browser.newContext({ colorScheme: 'dark', locale: 'fr-FR', timezoneId: 'Europe/Paris', deviceScaleFactor: SHOTS ? 2 : 1, ...options });
  await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const sent = [];
  page.on('request', (r) => { if (r.url().endsWith('/staking')) sent.push(r.postDataJSON()); });
  const shot = async (step) => {
    if (!SHOTS) return;
    await page.locator('.stk').scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${step}.png`) });
  };
  try {
    await openLine(page);
    const box = page.locator('.stk');
    await box.locator('[data-stk-address]').fill('mot un deux trois quatre');
    await box.locator('[data-stk="preview"]').click();
    await box.getByText('Ce n’est pas une adresse publique').waitFor();
    assert.equal(sent.length, 0, 'une saisie invalide ne quitte pas la page');
    await shot('1-adresse');

    await box.locator('[data-stk-address]').fill(ADDRESS);
    await box.locator('[data-stk="preview"]').click();
    await box.getByText('Déjà au journal').waitFor();
    assert.match(await box.innerText(), /2 mouvements \(un par mois\), 0,4 HYPE/);
    assert.match(await box.innerText(), /4 mouvements \(un par mois\), 0,8 HYPE/);
    await box.getByText('Remplacer les miennes').click();
    await shot('2-choix');
    await box.locator('[data-stk="activate"]').click();
    await box.getByText('Import activé.').waitFor();
    await shot('3-actif');
    let data = await read();
    assert.equal(data.positions[0].quantity, 80.8);
    assert.deepEqual(data.movements.slice(1).map((m) => [m.date, m.quantity]), [-3, -2, -1, 0].map((n) => [iso(month(n)), 0.2]));
    assert.ok(!data.movements.some((m) => m.note === 'Saisi à la main'));

    rewards.push({ time: TODAY + 74, amount: 0.5 });
    await box.locator('[data-stk="sync"]').click();
    await box.getByText('À jour.').waitFor();
    assert.match(await box.innerText(), /Ce mois-ci\s+0,53 HYPE/);
    data = await read();
    assert.equal(data.positions[0].quantity, 80.8);

    await box.locator('[data-stk="stop"]').click();
    await box.getByText('Confirmer').click();
    await box.locator('[data-stk-address]').waitFor();
    data = await read();
    assert.equal(data.positions[0].staking, null);
    assert.equal(data.positions[0].quantity, 80.8);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

test('mobile : importer les récompenses depuis la fiche de la ligne', () => scenario('telephone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, async (page) => {
  await page.goto(`${base}/app#portefeuille`);
  await page.locator('[data-pf-sub="positions"]').click();
  await page.locator('[data-pf-pos="0"]').click();
}));

test('ordinateur : importer les récompenses depuis la fiche de la ligne', () => scenario('ordinateur', { viewport: { width: 1440, height: 900 } }, async (page) => {
  await page.goto(`${base}/?onglet=positions`);
  await page.locator('tr[data-pos-open="0"]').click();
}));
