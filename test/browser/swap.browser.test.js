// Vente crypto marquée « échange » (ordinateur et mobile) : case dans le journal, formulaire, Fiscalité.
// Données inventées. SHOTS=dossier : captures d'écran.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { chromium } from 'playwright';

import { createAppServer } from '../../src/server.js';

const SHOTS = process.env.SHOTS || '';
let server;
let browser;
let base;
let dir;

const post = async (url, body) => {
  const r = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await r.text();
  assert.equal(r.status, 200, `${url} : ${text}`);
};
const movements = async () => (await (await fetch(`${base}/api/patrimoine/alice`)).json()).movements;
const until = async (check) => {
  for (let i = 0; i < 50; i++) {
    if (check(await movements())) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail('enregistrement non vu');
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swap-browser-'));
  server = createAppServer({ patrimoineDb: path.join(dir, 'p.db'), dataDir: dir, computeLens: async () => ({}), fetchQuotes: async () => [], fetchHistory: async () => [], pushSend: async () => {}, mailSend: async () => {}, access: null, updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
});

beforeEach(async () => {
  const day = new Date().toISOString().slice(0, 10);
  const pos = (envelope, label, assetClass, quantity, price) => ({ envelope, label, assetClass, scope: 'invest', pocket: '', quantity, price, priceDate: day, quoteSymbol: 'manuel' });
  const mv = (date, type, envelope, label, quantity, amount, note = null) => ({ date, type, envelope, label, quantity, amount, note });
  await post('/api/patrimoine-import', { version: 1, people: { alice: {
    positions: [pos('Portefeuille', 'Bitcoin', 'Crypto', 0.05, 60000), pos('Portefeuille', 'Ethereum', 'Crypto', 1, 2500), pos('Titres', 'ETF Monde', 'Actions', 8, 110)],
    movements: [
      mv('2025-01-10', 'achat', 'Portefeuille', 'Bitcoin', 0.1, 4000),
      mv('2025-06-10', 'vente', 'Portefeuille', 'Bitcoin', 0.05, 3000, 'Passage en USDC'),
      mv('2025-06-10', 'achat', 'Portefeuille', 'Ethereum', 1, 3000),
      mv('2025-02-10', 'achat', 'Titres', 'ETF Monde', 10, 1000),
      mv('2025-07-10', 'vente', 'Titres', 'ETF Monde', 2, 220),
    ],
    prices: [], staking: [], history: [], points: [], targets: [], todos: [], notes: [], goals: [], accounts: [],
  } } });
  await post('/api/patrimoine/preferences', { lang: 'fr' });
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

async function open(url, options) {
  const context = await browser.newContext({ colorScheme: 'dark', locale: 'fr-FR', timezoneId: 'Europe/Paris', deviceScaleFactor: SHOTS ? 2 : 1, ...options });
  await context.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + url);
  const shot = async (name) => {
    if (!SHOTS) return;
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  };
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  return { page, errors, shot, overflow, close: () => context.close() };
}

test('ordinateur : cocher « échange » dans le journal, à la saisie, et effet en Fiscalité', async () => {
  const { page, errors, shot, overflow, close } = await open('/?onglet=mouvements', { viewport: { width: 1440, height: 900 } });
  try {
    const boxes = page.locator('[data-mv-swap]');
    await boxes.first().waitFor();
    assert.equal(await boxes.count(), 1, 'case proposée pour la vente crypto, pas pour celle de l’ETF');
    await boxes.first().check();
    await until((ms) => ms.some((m) => m.swap && m.label === 'Bitcoin'));
    assert.match(await page.locator('#mv-table').innerText(), /Échange crypto/);
    // Vendu et acheté se lisent sur les deux lignes de l'échange.
    const swapRows = page.locator('#mv-table tbody tr', { hasText: 'Bitcoin → Ethereum' });
    assert.equal(await swapRows.count(), 2);
    assert.match(await swapRows.nth(0).innerText(), /Échange crypto · reçu/);
    assert.match(await swapRows.nth(1).innerText(), /Échange crypto · vendu/);
    await swapRows.last().scrollIntoViewIfNeeded();
    await shot('ordinateur-journal');

    await page.selectOption('#mv-type', 'vente');
    await page.selectOption('#mv-line', '2');
    assert.equal(await page.locator('#mv-swap-wrap').isVisible(), false);
    await page.selectOption('#mv-line', '1');
    await page.locator('#mv-swap').check();
    await page.fill('#mv-quantity', '0.5');
    await page.fill('#mv-price', '3200');
    await shot('ordinateur-saisie');
    await page.click('#mv-form button[type="submit"]');
    await until((ms) => ms.filter((m) => m.swap).length === 2);
    assert.equal(await page.locator('#mv-swap').isChecked(), false);

    // Décocher : redevient une vente en euros.
    await boxes.first().uncheck();
    await until((ms) => ms.filter((m) => m.swap).length === 1);
    assert.equal(await overflow(), 0);

    await page.goto(`${base}/?onglet=fiscalite`);
    await page.locator('#sale-tax-table').getByText('PRU, échanges reportés').waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

test('mobile : marquer une vente comme échange depuis sa fiche, base imposable corrigée', async () => {
  const { page, errors, shot, overflow, close } = await open('/app#portefeuille', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.locator('[data-pf-sub="mouvements"]').click();
    await page.locator('.mrow.mv', { hasText: 'Vente · Portefeuille' }).click();
    await page.locator('[data-pf-swap="1"]').click();
    await until((ms) => ms.some((m) => m.swap));
    await page.locator('.sheet h3', { hasText: 'Échange crypto' }).waitFor();
    const text = async (l) => (await l.innerText()).replace(/\s+/g, ' ');
    assert.match(await text(page.locator('.sheet')), /Bitcoin → Ethereum · Portefeuille.*Vendu 0,05 Bitcoin 3 000,00 €.*Reçu 1 Ethereum 3 000,00 €/);
    await shot('telephone-fiche');
    await page.goBack();
    const rows = page.locator('.mrow.mv', { hasText: 'Bitcoin → Ethereum' });
    await rows.first().waitFor();
    assert.deepEqual([await text(rows.nth(0)), await text(rows.nth(1))], ['10 Bitcoin → Ethereum Reçu 1 · Portefeuille 3 000 €', '10 Bitcoin → Ethereum Vendu 0,05 · Portefeuille 3 000 €']);
    await shot('telephone-liste');
    assert.equal(await overflow(), 0);
    await page.locator('[data-pf-sub="tax"]').click();
    const card = page.locator('.card.tax', { hasText: 'Portefeuille' });
    await card.waitFor();
    // Coût dépensé 4 000 €, valeur 5 500 € : plus-value 1 500 €, et non 500 € sur les coûts ligne par ligne.
    assert.match((await card.innerText()).replace(/\s/g, ' '), /PRU, échanges reportés\) 4 000 €.*\+1 500 €/);
    await shot('telephone-fiscalite');
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});
