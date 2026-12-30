// Test navigateur de l'appli mobile (/app) : ouvre chaque écran, chaque sous-onglet et chaque
// panneau du bas dans un vrai Chromium (taille téléphone, thème sombre), sur un patrimoine
// fictif (demo-data.js), sans réseau extérieur. Échoue à la moindre erreur JavaScript, requête
// en échec ou écran vide. Lancé par `npm run test:app` (pas par `npm test`, qui reste sans
// navigateur). Captures d'écran : SCREENSHOTS=dossier npm run test:app
//
// Chromium : celui de Playwright (`npx playwright install chromium`), ou CHROME_PATH.

import '../people.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';

import { nextBusinessDay } from '../../src/budget-model.js';
import { createAppServer } from '../../src/server.js';
import { totpCode } from '../../src/totp.js';
import { demoCompute, demoData, demoQuotes, seedDemoBudget } from './demo-data.js';
import { writeSyntheticBacktest } from '../helpers/synthetic-datasets.js';
import { waitUntil } from './wait.js';

const SHOTS = process.env.SCREENSHOTS || '';
const PHONE = { width: 412, height: 915 };

// Écrans : [route, attribut des sous-onglets, sous-onglets].
const SCREENS = [
  ['synthese'],
  ['allocation', 'data-kind', ['class', 'pocket', 'bond', 'lens']],
  ['portefeuille', 'data-pf-sub', ['positions', 'mouvements', 'perf', 'tax']],
  ['budget', 'data-bg-sub', ['synthese', 'ops', 'abos', 'envelopes']],
  ['avenir', 'data-av-sub', ['objectifs', 'projection', 'rente', 'backtest']],
  ['conseils'],
  ['reglages'],
];
// Boutons qui ouvrent un panneau du bas : un essai par attribut (et par valeur pour les menus).
const OPENERS = [
  'data-row', 'data-open', 'data-today', 'data-bg-tx', 'data-bg-newtx', 'data-bg-newenv', 'data-bg-newrec', 'data-bg-rec-open',
  'data-av-goal', 'data-av-newgoal', 'data-av-params', 'data-av-mcparams', 'data-todo-new', 'data-todo-edit',
  'data-note-new', 'data-note-edit', 'data-pe-row', 'data-pf-pos', 'data-pf-newmv', 'data-pf-cash', 'data-pf-mv', 'data-rg-open', 'data-rg-account',
  'data-bt-strat', 'data-bt-params', 'data-plan-open',
];
const BY_VALUE = new Set(['data-open', 'data-rg-open']);

let server;
let browser;
let base;
let dir;
let demo;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-browser-'));
  writeSyntheticBacktest(path.join(dir, 'backtest'));
  demo = demoData();
  // Aucune requête vers l'extérieur : cours du jour fictifs, pas d'historique à compléter.
  // Composition calculée d'avance par le serveur : même réponse fictive que /api/compute ci-dessous.
  server = createAppServer({ patrimoineDb: path.join(dir, 'p.db'), dataDir: dir, computeLens: async (body) => demoCompute(body), fetchQuotes: demoQuotes(demo.quotes), fetchHistory: async () => [], pushSend: async () => {}, mailSend: async () => {}, access: null, updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => {
    assert.equal(r.status, 200, `${url} : ${await r.clone().text()}`);
    return r.json();
  });
  await post('/api/patrimoine-import', demo.data);
  await post('/api/patrimoine/alice/refresh-prices', {});
  await seedDemoBudget(server);
  // Langue de l'instance fixée en anglais : un navigateur en fr-FR l'adopte comme sur un nouvel appareil.
  await post('/api/patrimoine/preferences', { lang: 'en' });
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Page de l'appli sur téléphone, thème sombre ; les erreurs s'accumulent dans errors. */
async function openApp({ offline = false } = {}) {
  const context = await browser.newContext({ viewport: PHONE, deviceScaleFactor: SHOTS ? 2 : 1, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'fr-FR', timezoneId: 'Europe/Paris' });
  // Polices Google et autres adresses extérieures : remplacées par du vide (test sans réseau).
  await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  // Composition des indices : réponse fictive (le vrai calcul télécharge les fichiers des fournisseurs).
  await context.route('**/api/compute', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(demoCompute(route.request().postDataJSON())) }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`Erreur JavaScript : ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !(offline && /ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(m.text())) && errors.push(`Console : ${m.text()}`));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  return { context, page, errors };
}

const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 120))));

async function shot(page, name) {
  if (!SHOTS) return;
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function goTo(page, route) {
  // Attend que l'appli ait affiché son premier écran : un changement de hash fait avant
  // l'initialisation du routeur peut être écrasé, et le test attend alors en vain.
  await page.waitForSelector('#main .screen');
  await page.evaluate((r) => {
    location.hash = r;
  }, route);
  await page.waitForFunction((r) => location.hash === `#${r}` && document.querySelector('#main .screen'), route);
  await settle(page);
}

/** Ouvre puis referme chaque panneau de l'écran affiché ; renvoie le nombre de panneaux ouverts. */
async function openSheets(page, errors, label) {
  let opened = 0;
  for (const attr of OPENERS) {
    const values = BY_VALUE.has(attr) ? await page.$$eval(`#main [${attr}]`, (els, a) => [...new Set(els.map((e) => e.getAttribute(a)))], attr) : [null];
    for (const value of values) {
      const target = page.locator(value === null ? `#main [${attr}]` : `#main [${attr}="${value}"]`).first();
      if (!(await target.count()) || !(await target.isVisible())) continue;
      await target.click();
      await page.waitForSelector('.sheet.open', { timeout: 3000 }).catch(() => {
        throw new Error(`${label} : aucun panneau après un appui sur [${attr}${value ? `="${value}"` : ''}]`);
      });
      await settle(page);
      const text = (await page.locator('.sheet').innerText()).trim();
      assert.ok(text.length > 10, `${label} : panneau vide pour [${attr}]`);
      assert.doesNotMatch(text, /undefined|NaN|\[object/, `${label} : panneau [${attr}${value ? `="${value}"` : ''}] avec une valeur cassée`);
      assert.deepEqual(errors, [], `${label} : panneau [${attr}]`);
      if (SHOTS) await shot(page, `${label}--${attr.replace('data-', '')}${value ? `-${value}` : ''}`);
      opened++;
      await page.goBack();
      await page.waitForSelector('.sheet', { state: 'detached' });
      await settle(page);
    }
  }
  return opened;
}

test('appli : chaque écran, sous-onglet et panneau s’affiche sans erreur', async () => {
  const { context, page, errors } = await openApp();
  try {
    await page.goto(`${base}/app`);
    await page.waitForSelector('#main .screen');
    let sheets = 0;
    for (const [route, attr, subs = [null]] of SCREENS) {
      await goTo(page, route);
      for (const sub of subs) {
        const label = sub ? `${route}-${sub}` : route;
        if (sub) {
          const tab = page.locator(`#main [${attr}="${sub}"]`).first();
          assert.ok(await tab.count(), `${label} : sous-onglet introuvable`);
          await tab.click();
          await settle(page);
        }
        // Courbes et calculs lancés après l'affichage (Monte-Carlo, performance).
        await page.waitForFunction(() => !document.querySelector('#main .loading, #main [aria-busy="true"]'), null, { timeout: 20000 }).catch(() => {});
        await settle(page);
        const text = (await page.locator('#main').innerText()).trim();
        assert.ok(text.length > 40, `${label} : écran vide`);
        assert.doesNotMatch(text, /undefined|NaN|\[object|Chargement impossible/, `${label} : valeur cassée à l’écran`);
        assert.deepEqual(errors, [], label);
        // Rien ne dépasse de l'écran en largeur.
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(overflow <= 1, `${label} : l’écran dépasse de ${overflow} px en largeur`);
        await shot(page, label);
        sheets += await openSheets(page, errors, label);
      }
    }
    assert.ok(sheets >= 15, `seulement ${sheets} panneaux ouverts`);
  } finally {
    await context.close();
  }
});

test('appli : montants masqués par l’œil sur tous les écrans', async () => {
  const { context, page, errors } = await openApp();
  try {
    await page.goto(`${base}/app`);
    await page.waitForSelector('#main .screen');
    await page.click('#eye');
    for (const route of ['synthese', 'allocation', 'budget', 'portefeuille', 'performance']) {
      await goTo(page, route);
      await settle(page);
      const text = await page.locator('#main').innerText();
      const seen = text.match(/[^\n]*\d[\d\s\u202f\u00a0]*\d\s?€[^\n]*/);
      assert.equal(seen, null, `${route} : un montant en euros reste visible (« ${seen?.[0]} »)`);
    }
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('appli : s’ouvre hors ligne sur la copie de l’appareil, en lecture seule, puis se remet à jour', async () => {
  const { context, page, errors } = await openApp({ offline: true });
  try {
    await page.goto(`${base}/app`);
    await page.waitForSelector('#main .screen');
    // Fichiers de l'appli gardés par le service worker, données gardées par la page.
    await waitUntil(page, async () => (await (await caches.open('wealth-lens-app-shell-v1')).keys()).length >= 15 && !!localStorage.getItem('patrimoine-app-data-alice'), null, { timeout: 15000 });
    await page.reload();
    await page.waitForSelector('#main .screen');
    assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'page servie par le service worker');
    // Écran vu en ligne : ses lectures (cours historiques) restent disponibles hors ligne.
    await goTo(page, 'performance');
    await page.waitForFunction(() => !document.querySelector('#main .loading'), null, { timeout: 20000 });
    assert.deepEqual(errors, []);

    await context.setOffline(true);
    await page.goto(`${base}/app`);
    await page.waitForSelector('#main .screen');
    await page.waitForSelector('#subtitle .off');
    assert.match(await page.locator('#subtitle').innerText(), /Offline · cached/);
    assert.match(await page.locator('#main').innerText(), /Total net worth/);
    await shot(page, 'hors-ligne');
    for (const route of ['allocation', 'portefeuille', 'performance', 'avenir', 'conseils', 'reglages']) {
      await goTo(page, route);
      await page.waitForTimeout(300);
      const text = await page.locator('#main').innerText();
      assert.ok(text.trim().length > 40, `${route} hors ligne : écran vide`);
      assert.doesNotMatch(text, /undefined|NaN|Chargement impossible|Failed to load/, `${route} hors ligne`);
    }
    // Lecture seule : une tâche cochée hors ligne est refusée et reste à faire.
    await goTo(page, 'synthese');
    const todos = await page.locator('#todos [data-todo]').count();
    assert.ok(todos > 0);
    await page.locator('#todos [data-todo]').first().click();
    await page.waitForFunction(() => /Offline/.test(document.querySelector('#toast').textContent));
    await settle(page);
    assert.equal(await page.locator('#todos [data-todo]').count(), todos);
    assert.deepEqual(errors, []);

    // Connexion revenue : données du serveur, mention retirée, modifications de nouveau possibles.
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForSelector('#subtitle .off', { state: 'detached' });
    await page.locator('#todos [data-todo]').first().click();
    await page.waitForFunction(() => /Task completed/.test(document.querySelector('#toast').textContent));
    assert.deepEqual(errors, []);

    // Nouvelle version déployée (fichier modifié) : l'ouverture suivante la télécharge en
    // arrière-plan, remplace les fichiers gardés et recharge l'appli.
    const css = path.join(import.meta.dirname, '../../public/mobile.css');
    const etag = () => page.evaluate(async () => (await (await caches.open('wealth-lens-app-shell-v1')).match('/mobile.css')).headers.get('ETag'));
    const before = await etag();
    // Un fichier gardé qui n'existe plus sur le serveur (logo renommé) ne bloque pas la mise à jour.
    await page.evaluate(async () => (await caches.open('wealth-lens-app-shell-v1')).put('/logos/ancien-nom.png', new Response('x', { headers: { ETag: '"ancien"' } })));
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(css, later, later);
    // Chargements comptés dans sessionStorage (le rechargement peut survenir avant toute
    // lecture de la page) : l'ouverture, puis le rechargement automatique.
    await page.addInitScript(() => sessionStorage.setItem('loads', String(Number(sessionStorage.getItem('loads') || 0) + 1)));
    await page.evaluate(() => sessionStorage.setItem('loads', '0'));
    await page.goto(`${base}/app`);
    const loads = () => page.evaluate(() => Number(sessionStorage.getItem('loads')) >= 2 && !!document.querySelector('#main .screen')).catch(() => false);
    for (const end = Date.now() + 15000; !(await loads()); ) {
      assert.ok(Date.now() < end, 'appli rechargée après la mise à jour');
      await page.waitForTimeout(200);
    }
    assert.notEqual(await etag(), before);
    assert.equal(await page.evaluate(async () => !!(await (await caches.open('wealth-lens-app-shell-v1')).match('/logos/ancien-nom.png'))), false, 'fichier disparu retiré du cache');

    // Appli reprise depuis l'arrière-plan (sans nouvelle ouverture) : les fichiers sont revérifiés
    // et la nouvelle version rechargée. Horloge avancée de 6 min (revérification au plus toutes les 5 min).
    const before2 = await etag();
    const later2 = new Date(Date.now() + 10000);
    fs.utimesSync(css, later2, later2);
    await page.evaluate(() => sessionStorage.setItem('loads', '0'));
    await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 6 * 60_000;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const reloaded = () => page.evaluate(() => Number(sessionStorage.getItem('loads')) >= 1 && !!document.querySelector('#main .screen')).catch(() => false);
    for (const end = Date.now() + 15000; !(await reloaded()); ) {
      assert.ok(Date.now() < end, 'appli rechargée au retour');
      await page.waitForTimeout(200);
    }
    assert.notEqual(await etag(), before2);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('site : onglet Analyse en donuts (survol, liste dépliable)', async () => {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1, colorScheme: 'dark', locale: 'en-US', timezoneId: 'Europe/Paris' });
  await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await context.route('**/api/compute', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(demoCompute(route.request().postDataJSON())) }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`Erreur JavaScript : ${e.message}`));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  try {
    await page.goto(`${base}/patrimoine`);
    // Attend le chargement des données : avant, showTab() ignore les clics.
    await page.waitForSelector('#hero-total', { state: 'visible' });
    // Allocation desktop : vue 2-en-1 (donut + lignes avec barres, cible et écart, sans switch).
    await page.click('#tabs [data-group="allocation"]');
    await page.waitForSelector('#site-alloc-class', { state: 'visible' });
    assert.equal(await page.locator('[data-alloc-view]').count(), 0, 'plus de switch Barres / Donut');
    assert.match(await page.textContent('#site-alloc-class-c'), /%/);
    assert.ok((await page.locator('#alloc-class .alloc-row .alloc-bar').count()) > 0, 'barres de cible présentes');
    await page.waitForSelector('#site-alloc-pocket', { state: 'visible' });
    assert.match(await page.textContent('#site-alloc-pocket-c'), /%/);
    assert.ok((await page.locator('#alloc-pocket .alloc-row .alloc-bar').count()) > 0, 'barres poches présentes');
    await shot(page, 'site-allocation-donut');

    await page.click('#subtabs [data-tab="analyse"]');
    // Analyse lancée d'office : trois donuts, première tranche sélectionnée par défaut.
    await page.waitForSelector('#lens-donuts canvas', { state: 'visible' });
    assert.equal(await page.locator('#lens-donuts .lens-donut').count(), 3, 'sociétés (avec filtres), pays, secteurs');
    assert.match(await page.textContent('#site-lens-company-c'), /NVIDIA/, 'première société présélectionnée');
    assert.ok(await page.isVisible('#lens-evolutions'), 'Principales évolutions affichées');
    // Secteurs : tous affichés par défaut, sans bouton « Tout voir » ni tranche « Autres ».
    assert.equal(await page.locator('[data-lens-more="sector"]').count(), 0, 'plus de « Tout voir » sur les secteurs');
    assert.equal(await page.locator('[data-dim="sector"] .lg.rest').count(), 0, 'tous les secteurs par défaut');
    // Bascule Countries / Economic zones sur la carte géographique.
    await page.click('[data-lens-geo="zone"]');
    await page.waitForFunction(() => document.querySelector('[data-dim="country"] h3')?.textContent === 'Economic zones');
    const siteZones = await page.textContent('[data-dim="country"] .lg-list');
    assert.match(siteZones, /North America/);
    assert.match(siteZones, /Europe/);
    assert.doesNotMatch(siteZones, /\(dév\.\)/, 'plus de mention (dév.)');
    assert.match(siteZones, /France, Germany.*…/, 'principaux pays affichés sous la zone Europe');
    await page.click('[data-lens-geo="country"]');
    await page.waitForFunction(() => document.querySelector('[data-dim="country"] h3')?.textContent === 'Countries');
    // Survol d'une ligne : la tranche s'affiche au centre.
    await page.hover('[data-slice="site-lens-company:0"]');
    assert.match(await page.textContent('#site-lens-company-c'), /%/);
    // Liste dépliable : 30 sociétés.
    const before = await page.locator('[data-dim="company"] .lg').count();
    await page.click('[data-lens-more="company"]');
    assert.ok((await page.locator('[data-dim="company"] .lg').count()) > before, 'liste des sociétés dépliée');
    // Recherche par début de mot (loupe dépliable en face de « Companies », donut toujours visible).
    assert.equal(await page.getAttribute('[data-lens-search-toggle]', 'aria-expanded'), 'false');
    await page.click('[data-lens-search-toggle]');
    assert.equal(await page.getAttribute('[data-lens-search-toggle]', 'aria-expanded'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'site-lens-filter-query', 'focus sur le champ de recherche');
    await page.type('#site-lens-filter-query', 'Micro');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'site-lens-filter-query', 'focus conservé pendant la frappe');
    assert.ok(await page.isVisible('#site-lens-company'), 'donut toujours visible pendant la recherche');
    const siteHits = await page.locator('[data-dim="company"] .lg:not(.rest) .n').allTextContents();
    assert.ok(siteHits.length > 0 && siteHits.some((n) => /MICROSOFT/i.test(n)), 'filtre par début de mot sur le site');
    assert.ok(siteHits.every((n) => /(?:^|[\s\-/'’.,(&])micro/i.test(n)), 'uniquement des débuts de mot');
    await page.click('[data-lens-search-toggle]');
    assert.equal(await page.getAttribute('[data-lens-search-toggle]', 'aria-expanded'), 'false');
    assert.equal(await page.inputValue('#site-lens-filter-query'), '', 'fermer la loupe efface la recherche');
    await page.hover('#site-lens-country');
    await shot(page, 'site-analyse');
    await page.screenshot({ path: SHOTS ? path.join(SHOTS, 'site-analyse-full.png') : path.join(dir, 'x.png'), fullPage: true });
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('appli : Allocation Classes & Actions en 2-en-1 (donut + barres) + Composition (Zones, tous secteurs)', async () => {
  const { context, page, errors } = await openApp();
  try {
    await page.goto(`${base}/app`);
    await goTo(page, 'allocation');
    // Vue 2-en-1 directe sur Actions puis Classes (donut + barre de cible + écart, sans switch).
    await page.click('[data-kind="pocket"]');
    await page.waitForSelector('#alloc-donut-pocket', { state: 'visible' });
    assert.equal(await page.locator('[data-alloc-view]').count(), 0, 'plus de switch Barres / Donut');
    assert.match(await page.textContent('#alloc-donut-pocket-c'), /%/);
    assert.ok((await page.locator('.alloc-donut .alloc-item .bar').count()) > 0, 'barres de cible présentes sous le donut');
    assert.ok((await page.locator('.alloc-donut .alloc-item .gap').count()) > 0, 'écarts à la cible présents');
    await shot(page, 'allocation-actions-donut');
    // Appui sur › ouvre bien le panneau de réglage de la cible.
    await page.click('.alloc-donut .donut-go >> nth=0');
    await page.waitForSelector('.sheet.open', { state: 'visible' });
    await page.goBack();
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.click('[data-kind="class"]');
    await page.waitForSelector('#alloc-donut-class', { state: 'visible' });
    assert.match(await page.textContent('#alloc-donut-class-c'), /Equities/);
    assert.ok((await page.locator('.alloc-donut .alloc-item .bar').count()) > 0, 'barres présentes sur Classes');
    await shot(page, 'allocation-classes-donut');

    await page.click('[data-kind="lens"]');
    await page.waitForSelector('#lens canvas', { state: 'visible' });
    assert.equal(await page.locator('#lens [data-lens-view]').count(), 0, 'plus de bascule Liste / Donut');
    assert.match(await page.textContent('#lens-company-c'), /NVIDIA/, 'première société présélectionnée');
    await page.click('[data-slice="lens-company:3"]');
    assert.match(await page.textContent('#lens-company-c'), /ALPHABET/);
    // Appui à côté : retour à la première société, jamais de centre vide.
    await page.click('[data-dim="company"] h3');
    assert.match(await page.textContent('#lens-company-c'), /NVIDIA/);
    // Secteurs : tous affichés par défaut, sans bouton « Tout voir » ni ligne « Autres ».
    assert.equal(await page.locator('[data-lens-more="sector"]').count(), 0, 'plus de bouton Tout voir sur les secteurs');
    assert.equal(await page.locator('[data-dim="sector"] .lg.rest').count(), 0, 'tous les secteurs, sans ligne « Autres »');
    // Countries → Economic zones.
    await page.click('[data-lens-geo="zone"]');
    await page.waitForFunction(() => document.querySelector('[data-dim="country"] h3')?.textContent === 'Economic zones');
    const appZones = await page.textContent('[data-dim="country"] .lg-list');
    assert.match(appZones, /North America/);
    assert.match(appZones, /Europe/);
    assert.doesNotMatch(appZones, /\(dév\.\)/, 'plus de mention (dév.)');
    assert.match(appZones, /France, Germany.*…/, 'principaux pays affichés sous Europe');
    assert.equal(await page.locator('[data-dim="country"] .lg.rest').count(), 0, 'toutes les zones affichées');
    await page.locator('[data-dim="country"]').scrollIntoViewIfNeeded();
    await shot(page, 'allocation-lens-zones');
    await page.click('[data-lens-geo="country"]');
    await page.waitForFunction(() => document.querySelector('[data-dim="country"] h3')?.textContent === 'Countries');
    // Liste dépliée : le donut se complète (une tranche par ligne, survol compris).
    await page.click('[data-lens-more="company"]');
    await page.waitForSelector('[data-lens-more="company"]:text("Show less")');
    assert.ok((await page.locator('[data-dim="company"] [data-slice]').count()) > 11, 'tranches des 30 sociétés');
    // Palier suivant : 100 sociétés, puis seulement « Show less ».
    assert.match(await page.textContent('[data-lens-more="company"][data-lens-level="2"]'), /Show top 100/);
    await page.click('[data-lens-more="company"][data-lens-level="2"]');
    await page.waitForSelector('[data-lens-more="company"][data-lens-level="2"]', { state: 'detached' });
    assert.equal(await page.locator('[data-lens-more="company"]').count(), 1, 'à 100 : seulement Show less');
    // À 100, le donut garde les 30 premières ; la suite y forme une tranche grise.
    assert.equal(await page.evaluate(() => Chart.getChart(document.querySelector('#lens-company')).data.labels.length), 31);
    await page.click('[data-slice="lens-company:31"]');
    assert.match(await page.textContent('#lens-company-c'), /%/);
    await page.click('[data-slice="lens-company:20"]');
    assert.match(await page.textContent('#lens-company-c'), /%/);
    await page.locator('[data-dim="company"] canvas').scrollIntoViewIfNeeded();
    await shot(page, 'allocation-lens-touch');
    // « Show less » en bas d'une longue liste : retour en douceur en haut de la carte repliée.
    await page.locator('[data-lens-more="company"][data-lens-level="0"]').scrollIntoViewIfNeeded();
    await page.click('[data-lens-more="company"][data-lens-level="0"]');
    await page.waitForFunction(() => {
      const top = document.querySelector('.lens-donut[data-dim="company"]').getBoundingClientRect().top;
      return top >= 0 && top < 200;
    }, null, { timeout: 3000 });
    // Filtres de la carte Companies : tous les pays et secteurs par défaut, puis France + un secteur.
    assert.equal(await page.locator('[data-dim="filter"]').count(), 0, 'plus de carte séparée');
    assert.equal(await page.inputValue('[data-lens-filter="country"]'), '');
    assert.equal(await page.inputValue('[data-lens-filter="sector"]'), '');
    await page.selectOption('[data-lens-filter="country"]', 'France');
    await page.waitForFunction(() => document.querySelector('[data-lens-filter="country"]')?.value === 'France');
    const fr = await page.locator('[data-dim="company"] .lg .n').allTextContents();
    assert.ok(fr.length > 0 && fr.length <= 101, 'sociétés françaises');
    assert.ok(!fr.includes('NVIDIA'), 'filtre pays appliqué');
    await page.selectOption('[data-lens-filter="sector"]', { index: 1 });
    await page.waitForFunction(() => document.querySelector('[data-lens-filter="sector"]')?.selectedIndex === 1);
    await page.click('[data-slice="lens-sector:0"]');
    await page.locator('[data-dim="sector"] canvas').scrollIntoViewIfNeeded();
    await shot(page, 'allocation-lens-secteur');
    await page.locator('[data-dim="company"] .lens-filters').scrollIntoViewIfNeeded();
    await shot(page, 'allocation-lens-filtre');
    // Recherche par début d'un mot sur la carte Companies (loupe dépliable, combinée avec Pays/Secteur, donut visible).
    assert.equal(await page.getAttribute('#lens [data-lens-search-toggle]', 'aria-expanded'), 'false');
    assert.equal(await page.isVisible('#lens-search-wrap'), false);
    await page.selectOption('[data-lens-filter="sector"]', '');
    await page.click('#lens [data-lens-search-toggle]');
    assert.equal(await page.getAttribute('#lens [data-lens-search-toggle]', 'aria-expanded'), 'true');
    assert.equal(await page.isVisible('#lens-search-wrap'), true);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'lens-filter-query', 'focus sur le champ après clic loupe');
    // Début d'un mot (2e mot : « ste » → SOPRA STERIA, combiné avec Pays = France).
    await page.type('#lens-filter-query', 'ste');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'lens-filter-query', 'focus préservé pendant la saisie');
    assert.ok(await page.isVisible('#lens-company'), 'donut toujours visible pendant la recherche');
    const frHits = await page.locator('[data-dim="company"] .lg:not(.rest) .n').allTextContents();
    assert.ok(frHits.length > 0 && frHits.some((n) => /SOPRA STERIA/i.test(n)), 'correspondance début de 2e mot + pays France');
    assert.ok((await page.locator('[data-dim="company"] .lens-hl').count()) > 0, 'préfixe mis en évidence');
    // Vérification unitaire de matchesCompanyQuery (début de mot, accents, rejet milieu de mot).
    const matchChecks = await page.evaluate(async () => {
      const { matchesCompanyQuery } = await import('/lens-donut.js');
      return {
        start: matchesCompanyQuery('Antofagasta', 'Ant'),
        secondWord: matchesCompanyQuery('Bank of America', 'amer'),
        midWord: matchesCompanyQuery('Banco Santander', 'Ant'),
        accent: matchesCompanyQuery('Électricité de France', 'elec'),
        apostrophe: matchesCompanyQuery("L'Oréal", 'or'),
      };
    });
    assert.deepEqual(matchChecks, { start: true, secondWord: true, midWord: false, accent: true, apostrophe: true });
    // Aucun résultat : message dédié sans erreur.
    await page.fill('#lens-filter-query', 'zzzzzz');
    assert.match(await page.textContent('[data-dim="company"] .lens-empty'), /No companies matching "zzzzzz"/);
    // Bouton × : efface la saisie, garde le focus et réaffiche le donut.
    await page.click('#lens [data-lens-search-clear]');
    assert.equal(await page.inputValue('#lens-filter-query'), '');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'lens-filter-query');
    assert.ok(await page.isVisible('#lens-company'));
    // Échap sur champ vide : referme le bandeau de recherche.
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible('#lens-search-wrap'), false);
    assert.equal(await page.getAttribute('#lens [data-lens-search-toggle]', 'aria-expanded'), 'false');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('appli : un rafraîchissement garde l’écran, le sous-onglet et la position', async () => {
  const { context, page, errors } = await openApp();
  try {
    await page.goto(`${base}/app`);
    await goTo(page, 'allocation');
    await page.click('[data-kind="lens"]');
    await page.waitForSelector('#lens canvas', { state: 'visible' });
    await page.click('[data-lens-more="country"]');
    await page.waitForSelector('[data-lens-more="country"]:text("Show less")');
    await page.evaluate(() => window.scrollTo(0, 900));
    const y = await page.evaluate(() => window.scrollY);
    assert.ok(y > 500, 'page assez longue pour défiler');
    await page.reload();
    await page.waitForSelector('#lens canvas', { state: 'visible' });
    assert.equal(await page.getAttribute('[data-kind="lens"]', 'aria-selected'), 'true', 'toujours sur Composition');
    await page.waitForSelector('[data-lens-more="country"]:text("Show less")');
    await page.waitForFunction((want) => Math.abs(window.scrollY - want) < 2, y, { timeout: 5000 });
    await shot(page, 'refresh-composition');
    // Autre écran, autre sous-onglet : Avenir › Rente.
    await goTo(page, 'avenir');
    await page.click('[data-av-sub="rente"]');
    await page.reload();
    await page.waitForSelector('#main .screen');
    assert.equal(await page.getAttribute('[data-av-sub="rente"]', 'aria-selected'), 'true', 'toujours sur Rente');
    assert.equal(new URL(page.url()).hash, '#avenir/rente');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('appli : « Tester ma cible » ouvre le backtest calqué sur la cible actions', async () => {
  const { context, page, errors } = await openApp();
  try {
    await page.goto(`${base}/app#allocation`);
    await page.waitForSelector('#main .screen');
    await page.click('[data-kind="pocket"]');
    await page.click('[data-alloc-backtest]');
    await page.waitForFunction(() => location.hash === '#avenir/backtest');
    await page.waitForSelector('#bt-value', { timeout: 20000 });
    assert.equal(await page.getAttribute('[data-av-sub="backtest"]', 'aria-selected'), 'true');
    const card = await page.locator('[data-bt-strat="0"]').innerText();
    assert.match(card, /Synced with your equity target/);
    assert.match(card, /My target/);
    const text = await page.locator('#main').innerText();
    assert.match(text, /Max drawdown/);
    assert.doesNotMatch(text, /undefined|NaN|\[object/);
    // Changer de période recalcule sans erreur.
    await page.click('[data-bt-start="2009-03"]');
    await page.waitForSelector('#bt-value');
    assert.match(await page.locator('.bt-verdict').innerText(), /March 2009|Mar 2009/i);
    // Modifier A dans le panneau la détache de la cible.
    await page.click('[data-bt-strat="0"]');
    await page.waitForSelector('.sheet.open');
    await page.click('.sheet [data-bt-preset="world"]');
    await page.goBack();
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForSelector('#bt-value');
    assert.doesNotMatch(await page.locator('[data-bt-strat="0"]').innerText(), /Synced with your equity target/);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('appli : un achat saisi part avec ses quantités en une seule écriture (audit A3)', async () => {
  const { context, page, errors } = await openApp();
  try {
    await page.goto(`${base}/app`);
    await page.waitForSelector('#main .screen');
    await goTo(page, 'portefeuille');
    const before = await (await fetch(`${base}/api/patrimoine/alice`)).json();
    const line = before.positions.findIndex((p) => Number(p.quantity) > 0 && Number(p.price) > 0);
    const target = before.positions[line];
    await page.locator('#main [data-pf-newmv]').first().click();
    await page.waitForSelector('.sheet.open');
    await page.selectOption('.sheet [data-mvf="line"]', String(line));
    await page.fill('.sheet [data-mvf="quantity"]', '3');
    await page.fill('.sheet [data-mvf="price"]', String(target.price));
    const journal = page.waitForResponse((r) => r.url().endsWith('/api/patrimoine/alice/journal'));
    await page.locator('.sheet [data-pf-mvadd]').click();
    assert.equal((await journal).status(), 200);
    await settle(page);
    const after = await (await fetch(`${base}/api/patrimoine/alice`)).json();
    assert.equal(after.movements.length, before.movements.length + 1);
    const q = (d) => Number(d.positions.find((p) => p.label === target.label && p.envelope === target.envelope).quantity);
    assert.ok(Math.abs(q(after) - (q(before) + 3)) < 1e-6, `${q(before)} + 3 ≠ ${q(after)}`);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('appli : signe et couleur des montants dans Mouvements (dividende reçu en vert, vente neutre)', async () => {
  const { context, page, errors } = await openApp();
  try {
    // Un mouvement fictif de chaque type, dans la réponse seulement : rien n'est écrit sur le serveur.
    const line = { envelope: 'CTO', label: 'Support Démo', isin: null, quantity: null, price: null, fees: 0, note: '' };
    const movements = ['reprise', 'achat', 'vente', 'dividende', 'reinvesti', 'impot', 'versement', 'retrait', 'frais']
      .map((type, i) => ({ ...line, type, date: `2026-01-0${i + 1}`, amount: 100 + i }));
    await context.route('**/api/patrimoine/alice', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      return route.fulfill({ response, json: { ...(await response.json()), movements } });
    });
    await page.goto(`${base}/app`);
    await goTo(page, 'portefeuille/mouvements');
    await page.waitForSelector('#main .mv-a');
    await shot(page, 'mouvements-signes');
    const shown = await page.$$eval('#main .mv-a', (els) => {
      const probe = (v) => {
        const i = document.body.appendChild(document.createElement('i'));
        i.style.color = `var(${v})`;
        const c = getComputedStyle(i).color;
        i.remove();
        return c;
      };
      const names = { [probe('--ok')]: 'vert', [probe('--neg')]: 'rouge' };
      return els.map((e) => `${/^[+−]/.exec(e.textContent.trim())?.[0] || ''}${names[getComputedStyle(e).color] || 'neutre'}`);
    });
    // Du plus récent au plus ancien.
    assert.deepEqual(shown.reverse(), ['neutre', 'neutre', 'neutre', '+vert', 'neutre', '−rouge', 'neutre', '−rouge', '−rouge']);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('site : Budget (6 sous-onglets, Sankey, Word Picker) et Réglages Profil/MCP (sans Indicateurs)', async () => {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: 'dark', locale: 'en-US', timezoneId: 'Europe/Paris' });
  await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`Erreur JavaScript : ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`Console : ${m.text()}`));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  try {
    await page.goto(`${base}/patrimoine`);
    await page.waitForSelector('#hero-total', { state: 'visible' });
    assert.equal(await page.locator('#indicators-summary-card').count(), 0, 'encart Indicateurs supprimé de Synthèse');
    assert.equal(await page.locator('#subtabs [data-tab="indicateurs"]').count(), 0, 'sous-onglet Indicateurs supprimé');
    assert.equal(await page.locator('#tab-indicateurs').count(), 0, 'panneau Indicateurs supprimé');

    // 1. Onglet Budget + 6 sous-onglets + Donut Flux (Entrées/Dépenses) + Sankey SVG + Word Picker.
    await page.click('#tabs [data-group="budget"]');
    for (const sub of ['budget-overview', 'budget-flux', 'budget-ops', 'budget-abos', 'budget-envelopes', 'budget-rules']) {
      await page.click(`#subtabs [data-tab="${sub}"]`);
      await settle(page);
      const txt = (await page.locator('#tab-budget').innerText()).trim();
      assert.ok(txt.length > 40, `desktop ${sub} vide`);
      assert.doesNotMatch(txt, /undefined|NaN|\[object/, `desktop ${sub} cassé`);
      if (sub === 'budget-overview') {
        assert.ok(await page.locator('#b-flow-donut').isVisible(), 'Donut Flux visible sur Vue d’ensemble desktop');
        // Enveloppes : la carte s'arrête à son contenu, elle ne s'étire plus à la hauteur des flux.
        const blank = await page.evaluate(() => {
          const card = document.querySelector('.b-side > .card');
          return card.getBoundingClientRect().bottom - card.lastElementChild.getBoundingClientRect().bottom;
        });
        assert.ok(blank < 40, `carte des enveloppes : ${blank} px vides en bas`);
        await page.click('[data-b-flow-tab="income"]');
        await settle(page);
        assert.ok(await page.locator('#b-flow-donut').isVisible(), 'Donut Entrées visible sur desktop');
        await page.click('[data-b-flow-tab="expense"]');
        await settle(page);
      }
      if (sub === 'budget-flux') {
        assert.ok(await page.locator('#tab-budget .sankey-svg').isVisible(), 'Sankey SVG visible sur desktop');
      }
      if (sub === 'budget-ops') {
        await page.locator('#tab-budget [data-b-picker]').first().click();
        await page.waitForSelector('.b-modal', { state: 'visible' });
        assert.ok((await page.locator('.b-word-chip').count()) >= 1, 'Word Picker affiche les jetons');
        await page.locator('.b-modal button[data-pk-close]').first().click();
      }
    }

    // 2. Réglages : Profil fiscal + Accès IA (MCP).
    await page.click('#tabs [data-group="reglages"]');
    await page.waitForSelector('#profile-form');
    await page.waitForSelector('#mcp-key-form');
    assert.match(await page.textContent('#mcp-card'), /read-only by default/i);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('appli : Budget Flux en donut (Entrées/Dépenses) dans Synthèse et filtre de catégorie dans Opérations', async () => {
  const { context, page, errors } = await openApp();
  try {
    await page.goto(`${base}/app#allocation`);
    await page.waitForSelector('#main .screen');
    assert.equal(await page.locator('#main [data-kind="indicators"]').count(), 0, 'sous-onglet Indicateurs supprimé sur mobile');
    await page.goto(`${base}/app#budget`);
    await page.waitForSelector('#main .screen');
    await page.waitForFunction(() => !document.querySelector('#main [aria-busy="true"]'), null, { timeout: 15000 });
    await settle(page);
    assert.equal(await page.locator('#main [data-bg-sub="flux"]').count(), 0, 'onglet Flux séparé supprimé sur mobile');
    assert.ok(await page.locator('#bg-flow-donut').isVisible(), 'donut Flux Dépenses visible dans Synthèse');
    assert.ok((await page.locator('#bg-flow-donut-c').innerText()).includes('%'));
    await page.locator('#bg-flow-donut').scrollIntoViewIfNeeded();
    await shot(page, 'budget-donut-depenses');

    await page.click('[data-bg-flow-tab="income"]');
    await settle(page);
    assert.ok(await page.locator('#bg-flow-donut').isVisible(), 'donut Flux Entrées visible dans Synthèse');
    assert.match(await page.locator('#main').innerText(), /Salary/);
    await shot(page, 'budget-donut-entrees');

    // Filtre de catégorie sur Opérations.
    await page.click('#main [data-bg-sub="ops"]');
    await page.waitForFunction(() => !document.querySelector('#main [aria-busy="true"]'), null, { timeout: 15000 });
    await settle(page);
    assert.ok(await page.locator('#bg-cat-filter').isVisible(), 'filtre de catégorie visible sur Opérations');
    await shot(page, 'budget-ops-filtre');
    const totalBefore = await page.locator('#main [data-bg-tx]').count();
    assert.ok(totalBefore >= 2);
    await page.selectOption('#bg-cat-filter', '__uncat__');
    await page.waitForFunction(() => !document.querySelector('#main [aria-busy="true"]'), null, { timeout: 15000 });
    await settle(page);
    const uncatCount = await page.locator('#main [data-bg-tx]').count();
    assert.ok(uncatCount >= 1 && uncatCount < totalBefore, `filtre Uncategorized réduit la liste (${uncatCount} < ${totalBefore})`);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('site & appli (Lots 1, 2 & 3) : Jeux d’argent net dans Entrées, badge/filtre/1-clic Abonnement et filtre transversal Assurance', async () => {
  const postJson = async (p, body) => {
    const r = await fetch(`${base}${p}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(r.status, 200, `${p}: ${await r.clone().text()}`);
    return r.json();
  };
  const getJson = async (p) => {
    const r = await fetch(`${base}${p}`);
    assert.equal(r.status, 200, `${p}: ${await r.clone().text()}`);
    return r.json();
  };

  // Prépare les catégories & opérations des Lots 1, 2 et 3 sur le cycle en cours.
  const todayIso = new Date().toISOString().slice(0, 10);
  const { accounts } = await getJson('/api/patrimoine/alice/budget/accounts');
  const cc = accounts.find((a) => a.name === 'Compte courant');
  const { categories: initialCats } = await getJson('/api/patrimoine/alice/budget/categories');
  const logAssur = initialCats.find((c) => c.slug === 'assurance-habitation');
  assert.ok(cc && logAssur);

  const { category: jeux } = await postJson('/api/patrimoine/alice/budget/categories', {
    op: 'save', name: 'Jeux d’argent', slug: 'jeux-argent', kind: 'expense', color: '#eab308',
  });
  const { category: sport } = await postJson('/api/patrimoine/alice/budget/categories', {
    op: 'save', name: 'Sport', kind: 'expense', color: '#0ea5e9',
  });
  const { category: sportAssur } = await postJson('/api/patrimoine/alice/budget/categories', {
    op: 'save', name: 'Assurance', parentId: sport.id, kind: 'expense', color: '#0284c7',
  });
  const { category: sportAct } = await postJson('/api/patrimoine/alice/budget/categories', {
    op: 'save', name: 'Activités', slug: 'sport-activites', parentId: sport.id, kind: 'expense', color: '#38bdf8',
  });
  assert.equal(sportAssur.slug, 'assurance-sport');

  await postJson('/api/patrimoine/alice/budget/transactions', {
    op: 'create', date: todayIso, amount: -100, merchantLabel: 'AcmeGaming Stake', categoryId: jeux.id, manualAccountId: cc.id,
  });
  await postJson('/api/patrimoine/alice/budget/transactions', {
    op: 'create', date: todayIso, amount: 150, merchantLabel: 'AcmeGaming Win', categoryId: jeux.id, manualAccountId: cc.id,
  });
  await postJson('/api/patrimoine/alice/budget/transactions', {
    op: 'create', date: todayIso, amount: -18, merchantLabel: 'Lemonade Habitation', categoryId: logAssur.id, manualAccountId: cc.id,
  });
  await postJson('/api/patrimoine/alice/budget/transactions', {
    op: 'create', date: todayIso, amount: -9.5, merchantLabel: 'AcmeGuard Assurance Vélo', categoryId: sportAssur.id, manualAccountId: cc.id,
  });
  await postJson('/api/patrimoine/alice/budget/transactions', {
    op: 'create', date: todayIso, amount: -19.99, merchantLabel: 'Zwift Indoor', categoryId: sportAct.id, manualAccountId: cc.id,
  });

  const transversalVal = `ids:${logAssur.id},${sportAssur.id}`;

  // 1. Desktop (/patrimoine)
  {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: 'dark', locale: 'fr-FR', timezoneId: 'Europe/Paris' });
    await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(`Erreur JS : ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && errors.push(`Console : ${m.text()}`));
    page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
    try {
      await page.goto(`${base}/patrimoine`);
      await page.waitForSelector('#hero-total', { state: 'visible' });
      await page.click('#tabs [data-group="budget"]');
      await settle(page);

      // Lot 1 : gain net Gambling (+50 €) dans le donut Entrées, clic → Opérations filtrées (débit + crédit).
      assert.equal(await page.locator('#b-flow-donut-c .logo.bd-center-logo').count(), 1, 'logo catégorie au centre du donut Dépenses desktop');
      assert.ok((await page.locator('.bd-card .lg-list .lg .logo').count()) >= 1, 'logos catégorie dans la légende Dépenses desktop');
      await page.click('[data-b-flow-tab="income"]');
      await settle(page);
      assert.equal(await page.locator('#b-flow-donut-c .logo.bd-center-logo').count(), 1, 'logo catégorie au centre du donut Entrées desktop');
      const jeuxSlice = page.locator('.bd-card .lg-list .lg', { hasText: 'Gambling' });
      assert.equal(await jeuxSlice.locator('.logo[data-icon="dice"]').count(), 1, 'logo dé sur Gambling dans la légende desktop');
      await jeuxSlice.hover();
      assert.equal(await page.locator('#b-flow-donut-c .logo.bd-center-logo[data-icon="dice"]').count(), 1, 'logo centre donut mis à jour au survol de la légende');
      const jeuxBtn = page.locator(`.bd-card [data-flow-cat="${jeux.id}"]`);
      assert.equal(await jeuxBtn.count(), 1, 'Gambling basculé dans Entrées avec bouton data-flow-cat');
      await jeuxBtn.click();
      await page.locator('#tab-budget .b-tx-table', { hasText: /Acmegaming Stake/i }).waitFor({ state: 'visible', timeout: 5000 });
      const jeuxOpsTxt = await page.locator('#tab-budget .b-tx-table').innerText();
      assert.match(jeuxOpsTxt, /Acmegaming Stake/i);
      assert.match(jeuxOpsTxt, /Acmegaming Win/i);
      assert.doesNotMatch(jeuxOpsTxt, /Zwift Indoor/);

      // Lot 2 : 1-clic "Marquer comme abonnement" sur Zwift + badge coin ↻ + filtre Abonnements uniquement.
      await page.click('[data-b-freset]');
      const zwiftRow = page.locator('#tab-budget .b-tx-table tbody tr', { hasText: 'Zwift Indoor' });
      const lemonadeRow = page.locator('#tab-budget .b-tx-table tbody tr', { hasText: 'Lemonade Habitation' });
      await zwiftRow.locator('[data-b-mark-abo]').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await zwiftRow.locator('.logo[data-merchant-logo] img[src="/logos/marques/zwift.png"]').count(), 1, 'logo de l’enseigne Zwift sur son opération');
      assert.equal(await zwiftRow.locator('.logo .lb-rec').count(), 0, 'pas de badge récurrent avant confirmation');
      assert.equal(await lemonadeRow.locator('.logo[data-merchant-logo] img[src="/logos/marques/lemonade.png"]').count(), 1, 'logo de l’enseigne Lemonade sur son opération');
      assert.equal(await lemonadeRow.locator('.logo .lb-rec').count(), 0, 'pas de badge récurrent sur opération ponctuelle');
      await zwiftRow.locator('[data-b-mark-abo]').click();
      await zwiftRow.locator('.logo.has-badge .lb-rec').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await zwiftRow.locator('.logo.has-badge .lb-rec').count(), 1, 'badge ↻ en coin affiché après 1-clic');
      await page.check('#b-f-rec');
      await page.waitForFunction(() => {
        const tbl = document.querySelector('#tab-budget .b-tx-table');
        return tbl && tbl.innerText.includes('Zwift Indoor') && !tbl.innerText.includes('Lemonade Habitation');
      }, null, { timeout: 5000 });
      await page.uncheck('#b-f-rec');
      await page.locator('#tab-budget .b-tx-table', { hasText: 'Lemonade Habitation' }).waitFor({ state: 'visible', timeout: 5000 });

      // Lot 3 : optgroup Cross-category → All "Insurance" (Housing, Sport).
      assert.equal(await page.locator('#b-f-cat optgroup[label="Cross-category"]').count(), 1, 'optgroup Cross-category présent sur desktop');
      await page.selectOption('#b-f-cat', transversalVal);
      await page.waitForFunction(() => {
        const tbl = document.querySelector('#tab-budget .b-tx-table');
        return tbl && tbl.innerText.includes('Lemonade Habitation') && /Acmeguard Assurance Vélo/i.test(tbl.innerText) && !tbl.innerText.includes('Zwift Indoor');
      }, null, { timeout: 5000 });
      // Lemonade a le logo de son enseigne ; AcmeGuard, inconnue, garde le bouclier de sa catégorie.
      assert.equal(await page.locator('#tab-budget .b-tx-table tbody tr .logo[data-icon="shield"]').count(), 1, 'logo bouclier sur l’assurance sans enseigne reconnue');
      assert.equal(await page.locator('#tab-budget .b-tx-table tbody tr .logo[data-merchant-logo] img[src="/logos/marques/lemonade.png"]').count(), 1, 'logo Lemonade sur Logement › Assurance');

      // Abonnements desktop : logo catégorie + badge ↻ en coin.
      await page.click('#subtabs [data-tab="budget-abos"]');
      await page.click('#tab-budget .b-rec-all > summary');
      await page.locator('#tab-budget .b-table tbody tr .logo.has-badge .lb-rec').first().waitFor({ state: 'visible', timeout: 5000 });
      assert.ok((await page.locator('#tab-budget .b-table tbody tr .logo.has-badge .lb-rec').count()) >= 1, 'logos avec badge ↻ dans Abonnements desktop');
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }

  // 2. Mobile (/app#budget)
  {
    const { context, page, errors } = await openApp();
    try {
      await page.goto(`${base}/app#budget`);
      await page.waitForSelector('#main .screen');
      await page.waitForFunction(() => !document.querySelector('#main [aria-busy="true"]'), null, { timeout: 15000 });
      await settle(page);

      // Lot 1 : donut Entrées affiche Gambling (avec logo centre + légende), clic → Opérations filtrées sur débit + crédit.
      assert.equal(await page.locator('#bg-flow-donut-c .logo.bd-center-logo').count(), 1, 'logo catégorie au centre du donut Dépenses mobile');
      assert.ok((await page.locator('.bd-card .lg-list .lg .logo').count()) >= 1, 'logos catégorie dans la légende Dépenses mobile');
      await page.click('[data-bg-flow-tab="income"]');
      await settle(page);
      const mobJeuxSlice = page.locator('.bd-card .lg-list .lg', { hasText: 'Gambling' });
      assert.equal(await mobJeuxSlice.locator('.logo[data-icon="dice"]').count(), 1, 'logo dé sur Gambling dans la légende mobile');
      await mobJeuxSlice.click();
      assert.equal(await page.locator('#bg-flow-donut-c .logo.bd-center-logo[data-icon="dice"]').count(), 1, 'logo centre donut mobile mis à jour au tap sur la légende');
      const mobJeuxBtn = page.locator(`.bd-card [data-flow-cat="${jeux.id}"]`);
      assert.equal(await mobJeuxBtn.count(), 1, 'Gambling dans Entrées mobile');
      await mobJeuxBtn.click();
      await page.waitForFunction(() => /Acmegaming Stake/i.test(document.querySelector('#main')?.innerText || ''), null, { timeout: 10000 });
      const mobJeuxTxt = await page.locator('#main').innerText();
      assert.match(mobJeuxTxt, /Acmegaming Stake/i);
      assert.match(mobJeuxTxt, /Acmegaming Win/i);

      // Lot 3 : filtre transversal Assurance sur mobile.
      assert.equal(await page.locator('#bg-cat-filter optgroup[label="Cross-category"]').count(), 1, 'optgroup Cross-category présent sur mobile');
      await page.selectOption('#bg-cat-filter', transversalVal);
      await page.waitForFunction(() => {
        const txt = document.querySelector('#main')?.innerText || '';
        return txt.includes('Lemonade Habitation') && /Acmeguard Assurance Vélo/i.test(txt) && !txt.includes('Zwift Indoor');
      }, null, { timeout: 10000 });
      assert.equal(await page.locator('#main [data-bg-tx] .logo[data-icon="shield"]').count(), 1, 'logo bouclier sur l’assurance sans enseigne reconnue (mobile)');
      assert.equal(await page.locator('#main [data-bg-tx] .logo[data-merchant-logo] img[src="/logos/marques/lemonade.png"]').count(), 1, 'logo Lemonade sur son opération (mobile)');

      // Lot 2 : fiche détail mobile → 1-clic "↻ Mark as subscription" sur AcmeGuard + badge coin ↻ + filtre combiné au transversal.
      await page.locator('#main [data-bg-tx]', { hasText: /Acmeguard Assurance Vélo/i }).click();
      await page.waitForSelector('[data-bg-sh-abo]', { state: 'visible' });
      assert.equal(await page.locator('.sheet h3.with-logo .logo.lg[data-icon="shield"]').count(), 1, 'logo bouclier dans la fiche détail txSheet');
      await page.click('[data-bg-sh-abo]');
      await page.locator('.sheet', { hasText: 'Confirmed (↻)' }).waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await page.locator('.sheet h3.with-logo .logo.lg.has-badge .lb-rec').count(), 1, 'badge ↻ en coin dans txSheet après confirmation');
      await page.goBack();
      await page.waitForSelector('.sheet', { state: 'detached' });
      await page.click('[data-bg-toggle-rec]');
      await page.waitForFunction(() => {
        const txt = document.querySelector('#main')?.innerText || '';
        return /Acmeguard Assurance Vélo/i.test(txt) && !txt.includes('Lemonade Habitation');
      }, null, { timeout: 10000 });
      assert.equal(await page.locator('#main [data-bg-tx] .logo.has-badge .lb-rec').count(), 1, 'badge ↻ en coin sur AcmeGuard dans la liste mobile');

      // Onglet Abonnements mobile : logo catégorie + badge ↻ en coin.
      await page.click('#main [data-bg-sub="abos"]');
      await page.click('#main .bg-rec-all > summary');
      await page.locator('#main .bg-list-row .logo.has-badge .lb-rec').first().waitFor({ state: 'visible', timeout: 10000 });
      assert.ok((await page.locator('#main .bg-list-row .logo.has-badge .lb-rec').count()) >= 1, 'logos avec badge ↻ dans Abonnements mobile');
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
});

test('Budget Net | Brut (toggle & persistance) et report du salaire de fin de mois sur desktop (/patrimoine) et mobile (/app)', async () => {
  const postJson = async (p, body) => {
    const r = await fetch(`${base}${p}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(r.status, 200, `${p}: ${await r.clone().text()}`);
    return r.json();
  };
  const getJson = async (p) => {
    const r = await fetch(`${base}${p}`);
    assert.equal(r.status, 200, `${p}: ${await r.clone().text()}`);
    return r.json();
  };

  const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
  const [ty, tm] = todayIso.split('-').map(Number);
  const prevY = tm === 1 ? ty - 1 : ty;
  const prevM = tm === 1 ? 12 : tm - 1;
  const prev28 = `${prevY}-${String(prevM).padStart(2, '0')}-28`;
  const MONTHS_SHORT_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const curMonthLbl = `${MONTHS_SHORT_EN[tm - 1]} ${ty}`;

  const { accounts } = await getJson('/api/patrimoine/alice/budget/accounts');
  const cc = accounts.find((a) => a.name === 'Compte courant');
  const { categories } = await getJson('/api/patrimoine/alice/budget/categories');
  const salaire = categories.find((c) => c.slug === 'salaire');
  const jeux = categories.find((c) => c.slug === 'jeux-argent');
  assert.ok(cc && salaire && jeux);

  // Injecte un salaire tombé le 28 du mois précédent (sera reporté sur le mois courant une fois activé).
  await postJson('/api/patrimoine/alice/budget/transactions', {
    op: 'create', date: prev28, amount: 3456, merchantLabel: 'Salaire FinMois', categoryId: salaire.id, manualAccountId: cc.id,
  });

  // 1. Desktop (/patrimoine)
  {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: 'dark', locale: 'en-US', timezoneId: 'Europe/Paris' });
    await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(`Erreur JS : ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && errors.push(`Console : ${m.text()}`));
    page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
    try {
      await page.goto(`${base}/patrimoine`);
      await page.waitForSelector('#hero-total', { state: 'visible' });
      await page.click('#tabs [data-group="budget"]');
      await settle(page);

      // Lot 1 : par défaut en Net, Gambling (-100 / +150) n'apparaît pas dans Dépenses.
      assert.equal(await page.locator('[data-b-flow-mode="net"]').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator(`.bd-card [data-flow-cat="${jeux.id}"]`).count(), 0);

      // Basculer en Gross : Gambling apparaît dans Expenses avec complément (net +50.00 €), et dans Income.
      await page.click('[data-b-flow-mode="gross"]');
      await page.locator(`.bd-card [data-flow-cat="${jeux.id}"]`).waitFor({ state: 'visible', timeout: 5000 });
      const legendExpTxt = await page.locator('.bd-card .lg-list').innerText();
      assert.match(legendExpTxt, /Gambling/);
      assert.match(legendExpTxt, /net \+50[.,]00/);

      // Vérifier la persistance dans localStorage ('bg-flow-mode') après rechargement de la page.
      assert.equal(await page.evaluate(() => localStorage.getItem('bg-flow-mode')), 'gross');
      await page.reload();
      await page.locator('[data-b-flow-mode="gross"][aria-pressed="true"]').waitFor({ state: 'visible', timeout: 10000 });
      await page.locator(`.bd-card [data-flow-cat="${jeux.id}"]`).waitFor({ state: 'visible', timeout: 5000 });

      // Vérifier le toggle Net | Gross sur le sous-onglet Flux & Dépenses (Sankey).
      await page.click('[data-b-sub="budget-flux"]');
      await page.locator('[data-b-flow-mode="gross"][aria-pressed="true"]').waitFor({ state: 'visible', timeout: 5000 });
      const fluxTableTxt = await page.locator('#tab-budget .b-cat-table').innerText();
      assert.match(fluxTableTxt, /Gambling/);
      assert.match(fluxTableTxt, /net \+50[.,]00/);

      // Lot 2 : activer le report du salaire (jour 25) dans Règles & Catégories + vérifier note si cycleStartDay !== 1.
      await page.click('#subtabs [data-tab="budget-rules"]');
      await page.locator('#b-salary-carryover').waitFor({ state: 'visible', timeout: 5000 });
      await page.check('#b-salary-carryover');
      await page.locator('#b-salary-carryover-day').waitFor({ state: 'visible', timeout: 5000 });
      await page.fill('#b-cycle-day', '15');
      await page.locator('#b-carryover-warn').waitFor({ state: 'visible', timeout: 5000 });
      await page.fill('#b-cycle-day', '1');
      await page.locator('#b-carryover-warn').waitFor({ state: 'hidden', timeout: 5000 });
      await page.click('[data-b-save-cfg]');
      await page.locator('#tab-budget .b-notice', { hasText: /salary carryover from day 25/i }).waitFor({ state: 'visible', timeout: 5000 });

      // Retour sur Synthèse → Entrées → clic sur Salary → Opérations affiche Salaire Finmois avec badge → <mois courant>.
      await page.click('#subtabs [data-tab="budget-overview"]');
      await page.locator('[data-b-flow-tab="income"]').waitFor({ state: 'visible', timeout: 5000 });
      await page.click('[data-b-flow-tab="income"]');
      await page.locator(`.bd-card [data-flow-cat="${salaire.id}"]`).waitFor({ state: 'visible', timeout: 5000 });
      await page.click(`.bd-card [data-flow-cat="${salaire.id}"]`);
      const salRow = page.locator('#tab-budget .b-tx-table tbody tr', { hasText: /Salaire Finmois/i });
      await salRow.waitFor({ state: 'visible', timeout: 5000 });
      const badgeTxt = await salRow.locator('.b-badge.carryover').innerText();
      assert.equal(badgeTxt.trim(), `→ ${curMonthLbl}`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }

  // 2. Mobile (/app#budget)
  {
    const { context, page, errors } = await openApp();
    try {
      await page.goto(`${base}/app#budget`);
      await page.waitForSelector('#main .screen');
      await page.waitForFunction(() => !document.querySelector('#main [aria-busy="true"]'), null, { timeout: 15000 });
      await settle(page);

      // Basculer en Gross sur mobile et vérifier Gambling dans Expenses + persistance au reload.
      await page.click('[data-bg-flow-mode="gross"]');
      await page.locator(`.bd-card [data-flow-cat="${jeux.id}"]`).waitFor({ state: 'visible', timeout: 10000 });
      const mobLegend = await page.locator('.bd-card .lg-list').innerText();
      assert.match(mobLegend, /Gambling/);
      assert.match(mobLegend, /net \+50[.,]00/);
      assert.equal(await page.evaluate(() => localStorage.getItem('bg-flow-mode')), 'gross');

      await page.reload();
      await page.waitForSelector('#main .screen');
      await page.waitForFunction(() => !document.querySelector('#main [aria-busy="true"]'), null, { timeout: 15000 });
      await page.locator('[data-bg-flow-mode="gross"][aria-pressed="true"]').waitFor({ state: 'visible', timeout: 10000 });

      // Clic sur Salary dans Income mobile → Opérations affiche Salaire Finmois avec tag → <mois courant>.
      await page.click('[data-bg-flow-tab="income"]');
      await page.locator(`.bd-card [data-flow-cat="${salaire.id}"]`).waitFor({ state: 'visible', timeout: 10000 });
      await page.click(`.bd-card [data-flow-cat="${salaire.id}"]`);
      const mobSalBtn = page.locator('#main [data-bg-tx]', { hasText: /Salaire Finmois/i });
      await mobSalBtn.waitFor({ state: 'visible', timeout: 10000 });
      assert.equal((await mobSalBtn.locator('.carry-tag').innerText()).trim(), `→ ${curMonthLbl}`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
});

test('Budget : navigation sous-onglets, filtres locaux (0 requête, focus conservé) et cache de périodes sur desktop et mobile', async () => {
  // 1. Desktop (/patrimoine)
  {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: 'dark', locale: 'fr-FR', timezoneId: 'Europe/Paris' });
    await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    const page = await context.newPage();
    const errors = [];
    const budgetReqs = [];
    page.on('pageerror', (e) => errors.push(`Erreur JS : ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && errors.push(`Console : ${m.text()}`));
    page.on('response', (r) => {
      if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`);
      if (r.url().includes('/budget/')) budgetReqs.push(new URL(r.url()).pathname + new URL(r.url()).search);
    });
    try {
      await page.goto(`${base}/patrimoine`);
      await page.waitForSelector('#hero-total', { state: 'visible' });
      // Attend que preloadBadge() ait préchauffé le bundle Budget en arrière-plan.
      await page.waitForFunction(() => document.querySelector('#budget-uncat-count') !== null);
      await settle(page);
      const preloadCount = budgetReqs.length;
      assert.equal(preloadCount, 1, `1 seule requête bundle=full au préchargement desktop (reçu : ${budgetReqs.join(', ')})`);

      // Bascule vers Budget et visite les 6 sous-onglets : 0 requête supplémentaire !
      budgetReqs.length = 0;
      await page.click('#tabs [data-group="budget"]');
      for (const sub of ['budget-overview', 'budget-flux', 'budget-ops', 'budget-abos', 'budget-envelopes', 'budget-rules', 'budget-ops']) {
        await page.click(`#subtabs [data-tab="${sub}"]`);
        await settle(page);
      }
      assert.deepEqual(budgetReqs, [], '0 requête réseau lors du parcours des 6 sous-onglets Budget desktop');

      // Filtrage local sur Opérations : recherche sans perte de focus + filtres + reset → 0 requête.
      await page.click('#b-f-search');
      await page.type('#b-f-search', 'Carrefour');
      await page.waitForFunction(() => {
        const names = [...document.querySelectorAll('#tab-budget .b-tx-table .b-merchant')].map((el) => el.innerText.toLowerCase());
        return names.length > 0 && names.every((n) => n.includes('carrefour'));
      }, null, { timeout: 3000 });
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'b-f-search', 'champ recherche desktop garde le focus');

      // Réinitialiser + filtre statut + filtre abos → toujours 0 requête.
      await page.click('[data-b-freset]');
      await page.selectOption('#b-f-status', 'PDNG');
      await page.waitForFunction(() => {
        const txt = document.querySelector('#b-ops-body')?.innerText || '';
        return txt.includes('Pending');
      }, null, { timeout: 3000 });
      await page.click('[data-b-freset]');
      await page.check('#b-f-rec');
      await page.uncheck('#b-f-rec');
      assert.deepEqual(budgetReqs, [], '0 requête réseau pour recherche, statut, abos et réinitialisation desktop');

      // Sélection d'une ligne : ne reconstruit pas le tableau (la case cochée reste le même nœud DOM).
      const keptNode = await page.evaluate(() => {
        const cb = document.querySelector('#b-ops-body input[data-b-sel]');
        window.__selCb = cb;
        cb.click();
        return document.querySelector('#b-ops-body input[data-b-sel]') === window.__selCb
          && document.querySelector('#b-batch-wrap')?.innerText.includes('1 selected');
      });
      assert.equal(keptNode, true, 'sélection d’une ligne met à jour la barre de lot sans reconstruire le tableau');
      await page.click('[data-b-batch-clear]');

      // Changement de période : 1 seule requête bundle=period à l'aller, 0 au retour (cache de périodes).
      await page.click('[data-b-shift="-1"]');
      await page.waitForFunction(() => !document.querySelector('#tab-budget .b-tx-table')?.innerText.includes('Pending'), null, { timeout: 5000 }).catch(() => {});
      await settle(page);
      assert.equal(budgetReqs.length, 1, `1 seule requête lors du changement de période (reçu : ${budgetReqs.join(', ')})`);
      assert.match(budgetReqs[0], /bundle=period/);

      budgetReqs.length = 0;
      await page.click('[data-b-shift="1"]');
      await settle(page);
      assert.deepEqual(budgetReqs, [], '0 requête réseau au retour sur la période déjà en cache desktop');
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }

  // 2. Mobile (/app#budget)
  {
    const { context, page, errors } = await openApp();
    const budgetReqs = [];
    page.on('response', (r) => {
      if (r.url().includes('/budget/')) budgetReqs.push(new URL(r.url()).pathname + new URL(r.url()).search);
    });
    try {
      await page.goto(`${base}/app#budget`);
      await page.waitForSelector('#main .screen');
      await page.waitForFunction(() => !document.querySelector('#main [aria-busy="true"]'), null, { timeout: 15000 });
      await settle(page);
      assert.equal(budgetReqs.length, 1, `1 seule requête bundle=full à l’ouverture mobile (reçu : ${budgetReqs.join(', ')})`);
      assert.match(budgetReqs[0], /bundle=full/);

      // Parcours des 4 sous-onglets : 0 requête supplémentaire !
      budgetReqs.length = 0;
      for (const sub of ['ops', 'abos', 'envelopes', 'synthese', 'ops']) {
        await page.click(`#main [data-bg-sub="${sub}"]`);
        await settle(page);
      }
      assert.deepEqual(budgetReqs, [], '0 requête réseau lors du parcours des 4 sous-onglets Budget mobile');

      // Filtrage local : recherche sans perte de focus + toggle abos → 0 requête.
      await page.click('#bg-search');
      await page.type('#bg-search', 'Carrefour');
      await page.waitForFunction(() => {
        const list = document.querySelector('#bg-ops-list');
        return list && list.innerText.includes('Carrefour') && !list.innerText.includes('Loyer');
      }, null, { timeout: 3000 });
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'bg-search', 'champ recherche mobile garde le focus');

      await page.fill('#bg-search', '');
      await page.click('[data-bg-toggle-rec]');
      await page.click('[data-bg-toggle-rec]');
      await settle(page);
      assert.deepEqual(budgetReqs, [], '0 requête réseau pour recherche et filtre Abos mobile');

      // Changement de période mobile : 1 seule requête bundle=period à l'aller, 0 au retour.
      await page.click('[data-bg-shift="-1"]');
      await page.waitForFunction(() => !document.querySelector('#main [aria-busy="true"]'), null, { timeout: 10000 });
      await settle(page);
      assert.equal(budgetReqs.length, 1, `1 seule requête lors du changement de période mobile (reçu : ${budgetReqs.join(', ')})`);
      assert.match(budgetReqs[0], /bundle=period/);

      budgetReqs.length = 0;
      await page.click('[data-bg-shift="1"]');
      await settle(page);
      assert.deepEqual(budgetReqs, [], '0 requête réseau au retour sur la période déjà en cache mobile');
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
});

test('Budget › Abonnements : dates sans troncature (375 px), regroupement chronologique, fiche détail mobile et échéancier desktop', async () => {
  const postJson = async (p, body) => {
    const r = await fetch(`${base}${p}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(r.status, 200, `${p}: ${await r.clone().text()}`);
    return r.json();
  };
  const getJson = async (p) => {
    const r = await fetch(`${base}${p}`);
    assert.equal(r.status, 200, `${p}: ${await r.clone().text()}`);
    return r.json();
  };
  const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
  const addDaysIso = (iso, delta) => {
    const d = new Date(`${iso}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + delta);
    return d.toISOString().slice(0, 10);
  };

  const { categories: cats } = await getJson('/api/patrimoine/alice/budget/categories');
  const { accounts: accs } = await getJson('/api/patrimoine/alice/budget/accounts');
  const cc = accs.find((a) => a.source === 'manual') || accs[0];
  const logement = cats.find((c) => c.slug === 'logement' && !c.parentId);
  const energie = cats.find((c) => c.parentId === logement?.id) || cats.find((c) => c.parentId && c.kind === 'expense');

  // Crée des abonnements couvrant En retard, 7 prochains jours (dont 2 même date) et mois suivant.
  await postJson('/api/patrimoine/alice/budget/transactions', {
    op: 'create', date: todayIso, amount: -60, merchantLabel: 'Engie Gaz Elec', categoryId: energie.id, manualAccountId: cc.id,
  });
  await postJson('/api/patrimoine/alice/budget/recurring', {
    op: 'create', label: 'Zwift Ret', amount: 19.99, cadence: 'monthly', direction: 'expense',
    lastDate: addDaysIso(todayIso, -42), nextDueDate: addDaysIso(todayIso, -12), categoryId: energie.id, status: 'confirmed',
  });
  await postJson('/api/patrimoine/alice/budget/recurring', {
    op: 'create', label: 'Engie Gaz Elec', amount: 60, cadence: 'monthly', direction: 'expense',
    lastDate: addDaysIso(todayIso, -28), nextDueDate: addDaysIso(todayIso, 2), categoryId: energie.id, status: 'confirmed',
  });
  // Un prélèvement du week-end ou d'un jour férié passe le jour ouvré suivant.
  const debitOf = (offset) => nextBusinessDay(addDaysIso(todayIso, offset));
  const engieDays = Math.round((Date.parse(debitOf(2)) - Date.parse(todayIso)) / 86400000);
  // Choisit une échéance proche dont le jour de débit est libre de tout autre récurrent (ex. salaire le 1er du mois).
  const existingRecs = (await getJson('/api/patrimoine/alice/budget/recurring')).items || [];
  const takenDates = new Set(existingRecs.flatMap((r) => (r.nextDueDate ? [r.nextDueDate, nextBusinessDay(r.nextDueDate)] : [])));
  const comboOffset = [5, 6, 4, 3, 7, 8, 9].find((d) => !takenDates.has(debitOf(d))) ?? 5;
  await postJson('/api/patrimoine/alice/budget/recurring', {
    op: 'create', label: 'Orange Fibre Optique', amount: 24.99, cadence: 'monthly', direction: 'expense',
    lastDate: addDaysIso(todayIso, -25), nextDueDate: addDaysIso(todayIso, comboOffset), categoryId: energie.id, status: 'confirmed',
  });
  await postJson('/api/patrimoine/alice/budget/recurring', {
    op: 'create', label: 'YouTube Premium Abo', amount: 0.99, cadence: 'monthly', direction: 'expense',
    lastDate: addDaysIso(todayIso, -25), nextDueDate: addDaysIso(todayIso, comboOffset), categoryId: energie.id, status: 'confirmed',
  });
  await postJson('/api/patrimoine/alice/budget/recurring', {
    op: 'create', label: 'OVHcloud Serveur', amount: 45, cadence: 'quarterly', direction: 'expense',
    lastDate: addDaysIso(todayIso, -65), nextDueDate: addDaysIso(todayIso, 25), categoryId: energie.id, status: 'confirmed',
  });

  // 1. Desktop (/patrimoine) : colonne Prochaine enrichie + Échéancier 30 jours groupé par date.
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark', locale: 'fr-FR', timezoneId: 'Europe/Paris' });
    await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
    try {
      await page.goto(`${base}/patrimoine`);
      // Attend le chargement des données : avant, showTab() ignore les clics (et un navigateur fr-FR
      // recharge d'abord la page pour adopter la langue de l'instance).
      await page.waitForSelector('#hero-total', { state: 'visible' });
      await page.click('#tabs [data-group="budget"]');
      await page.waitForSelector('#subtabs [data-tab="budget-abos"]', { state: 'visible' });
      await page.click('#subtabs [data-tab="budget-abos"]');
      await page.waitForSelector('#tab-budget .b-subcal-card', { state: 'visible', timeout: 10000 });

      // Calendrier des prélèvements : Orange Fibre Optique (24.99 €) + YouTube Premium Abo (0.99 €) le même jour.
      const comboDate = debitOf(comboOffset);
      if (comboDate.slice(0, 7) !== todayIso.slice(0, 7)) await page.click('#tab-budget [data-subcal-nav="1"]');
      await page.click(`#tab-budget [data-subcal-day="${comboDate}"]`);
      const comboCell = page.locator(`#tab-budget [data-subcal-day="${comboDate}"]`);
      assert.equal(await comboCell.locator('.subcal-lg').count(), 2, 'deux pastilles le même jour');
      assert.match(await comboCell.innerText(), /26\s*€/);
      const detailTxt = await page.locator('#tab-budget .subcal-detail').innerText();
      assert.match(detailTxt, /Orange Fibre Optique/);
      assert.match(detailTxt, /YouTube Premium Abo/);
      // Logos des organismes reconnus (Orange, YouTube).
      assert.equal(await page.locator('#tab-budget .subcal-detail [data-merchant-logo]').count(), 2);
      // Le jour courant est marqué.
      if (comboDate.slice(0, 7) !== todayIso.slice(0, 7)) await page.click('#tab-budget [data-subcal-nav="0"]');
      assert.equal(await page.locator(`#tab-budget .subcal-cell.today[data-subcal-day="${todayIso}"]`).count(), 1);

      // Liste complète repliée sous le calendrier.
      await page.click('#tab-budget .b-rec-all > summary');
      // Colonne Prochaine : compte à rebours + dernier prélèvement.
      const engieRow = page.locator('#tab-budget .b-table tbody tr', { hasText: 'Engie Gaz Elec' });
      const engieDueTxt = await engieRow.locator('.b-due-col').innerText();
      assert.match(engieDueTxt, new RegExp(`in ${engieDays}d`));
      assert.match(engieDueTxt, /last\s*:/i);

      const zwiftRow = page.locator('#tab-budget .b-table tbody tr', { hasText: 'Zwift Ret' });
      const zwiftDueTxt = await zwiftRow.locator('.b-due-col').innerText();
      assert.match(zwiftDueTxt, /12d overdue/);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }

  // 2. Mobile (/app#budget › Abos) à 375 px : dates non tronquées, groupes chronologiques et bottom-sheet détail.
  {
    const context = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'en-US', timezoneId: 'Europe/Paris' });
    await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    // Composition des indices : réponse fictive (le vrai calcul télécharge les fichiers des fournisseurs).
    await context.route('**/api/compute', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(demoCompute(route.request().postDataJSON())) }));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
    try {
      await page.goto(`${base}/app#budget`);
      await page.waitForSelector('#main .screen');
      await page.waitForFunction(() => !document.querySelector('#main [aria-busy="true"]'), null, { timeout: 15000 });
      await page.click('#main [data-bg-sub="abos"]');
      await page.waitForSelector('#main .subcal-card', { state: 'visible', timeout: 10000 });
      assert.equal(await page.locator(`#main .subcal-cell.today[data-subcal-day="${todayIso}"]`).count(), 1, 'jour courant marqué');
      // OVHcloud Serveur (trimestriel) : pas d'échéance ce mois-ci s'il tombe le mois suivant → liste sous le calendrier.
      const ovhDue = addDaysIso(todayIso, 25);
      const ovhLast = addDaysIso(todayIso, -65);
      if (ovhDue.slice(0, 7) !== todayIso.slice(0, 7) && ovhLast.slice(0, 7) !== todayIso.slice(0, 7)) {
        assert.match(await page.locator('#main .subcal-off').innerText(), /OVHcloud Serveur/);
      }
      await page.click('#main .bg-rec-all > summary');
      await page.waitForSelector('#main .bg-rec-item', { state: 'visible', timeout: 10000 });
      await settle(page);

      // Regroupement chronologique (Overdue, Next 7 days, mois suivant) avec sous-totaux.
      const groupHeaders = await page.locator('#main h2[data-bg-rec-group]').allInnerTexts();
      assert.ok(groupHeaders.some((h) => /overdue/i.test(h) && /€/.test(h)), `groupe Overdue attendu (reçu : ${groupHeaders.join(' | ')})`);
      assert.ok(groupHeaders.some((h) => /next 7 days/i.test(h) && /€/.test(h)), `groupe Next 7 days attendu (reçu : ${groupHeaders.join(' | ')})`);
      assert.ok(groupHeaders.length >= 3, 'au moins 3 groupes chronologiques affichés');

      // Aucun bouton Ignorer permanent sur les lignes confirmées.
      assert.equal(await page.locator('#main .bg-rec-item [data-bg-rec-op="ignore"]').count(), 0, 'plus de bouton Ignorer permanent sur chaque ligne mobile');

      // 100 % des dates d'échéance visibles sans troncature ni dépassement sur 375 px.
      const dueCheck = await page.evaluate(() => {
        const els = [...document.querySelectorAll('#main .bg-rec-item .bg-due')];
        return els.map((el) => {
          const r = el.getBoundingClientRect();
          return {
            text: el.textContent.trim(),
            clipped: el.scrollWidth > el.clientWidth + 1,
            offscreen: r.right > window.innerWidth + 1 || r.width === 0,
          };
        });
      });
      assert.ok(dueCheck.length >= 5, 'toutes les lignes confirmées possèdent un badge de date');
      for (const d of dueCheck) {
        assert.equal(d.clipped, false, `date tronquée sur 375 px : ${d.text}`);
        assert.equal(d.offscreen, false, `date hors écran sur 375 px : ${d.text}`);
      }

      // Cadence affichée uniquement si != mensuelle (OVHcloud = Quarterly) et catégorie feuille sans parent ›.
      const ovhMeta = await page.locator('#main .bg-rec-item', { hasText: 'OVHcloud Serveur' }).locator('.bg-sub-txt').innerText();
      assert.match(ovhMeta, /Quarterly/);
      assert.doesNotMatch(ovhMeta, /›/);
      const engieMeta = await page.locator('#main .bg-rec-item', { hasText: 'Engie Gaz Elec' }).locator('.bg-sub-txt').innerText();
      assert.doesNotMatch(engieMeta, /Monthly/);
      assert.doesNotMatch(engieMeta, /›/);

      // Tap sur Engie → bottom-sheet détail avec dates complètes et "View transactions".
      await page.locator('#main .bg-rec-item', { hasText: 'Engie Gaz Elec' }).click();
      await page.waitForSelector('.sheet', { state: 'visible', timeout: 5000 });
      const sheetTxt = await page.locator('.sheet').innerText();
      assert.match(sheetTxt, /Engie Gaz Elec/);
      assert.match(sheetTxt, new RegExp(`in ${engieDays} days`));
      assert.match(sheetTxt, /Last charge/);
      assert.match(sheetTxt, /View transactions/);
      assert.match(sheetTxt, /\bIgnore\b/);
      assert.match(sheetTxt, /Delete/);

      // Bouton "View transactions" → bascule sur Opérations filtré par Engie Gaz Elec.
      await page.click('.sheet [data-bg-rec-ops]');
      await page.waitForSelector('.sheet', { state: 'detached', timeout: 5000 });
      await page.waitForSelector('#bg-search', { state: 'visible', timeout: 5000 });
      assert.equal(await page.inputValue('#bg-search'), 'Engie Gaz Elec');
      await page.waitForFunction(() => document.querySelector('#bg-ops-list')?.innerText.includes('Engie Gaz Elec'), null, { timeout: 5000 });

      // Retour sur Abos → guidage retard + ignorer Zwift Ret depuis la fiche détail.
      await page.click('#main [data-bg-sub="abos"]');
      await page.waitForSelector('#main .bg-rec-item', { state: 'visible', timeout: 5000 });
      await page.locator('#main .bg-rec-item', { hasText: 'Zwift Ret' }).click();
      await page.waitForSelector('.sheet [data-bg-rec-op="ignore"]', { state: 'visible' });
      const lateSheetTxt = await page.locator('.sheet').innerText();
      assert.match(lateSheetTxt, /No charge detected since .*paused or canceled/);
      assert.equal((await page.locator('.sheet [data-bg-rec-op="ignore"]').innerText()).trim(), 'Pause / Ignore');
      await page.click('.sheet [data-bg-rec-op="ignore"]');
      await page.waitForSelector('.sheet', { state: 'detached', timeout: 5000 });
      await page.waitForFunction(() => !document.querySelector('#main')?.innerText.includes('Zwift Ret'), null, { timeout: 5000 });

      // Supprimer OVHcloud Serveur depuis la fiche détail (double tap confirmTap).
      await page.locator('#main .bg-rec-item', { hasText: 'OVHcloud Serveur' }).click();
      await page.waitForSelector('.sheet [data-bg-rec-op="delete"]', { state: 'visible' });
      await page.click('.sheet [data-bg-rec-op="delete"]');
      await page.click('.sheet [data-bg-rec-op="delete"]');
      await page.waitForSelector('.sheet', { state: 'detached', timeout: 5000 });
      await page.waitForFunction(() => !document.querySelector('#main')?.innerText.includes('OVHcloud Serveur'), null, { timeout: 5000 });

      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
});

test('appli mobile (390×844) : finitions UX (Allocation 2 lignes, #conseils, axe Y Objectif, dédup Budget, tap enveloppe, Fiscalité repliée, passerelle Objectifs, vs aujourd’hui)', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'en-US', timezoneId: 'Europe/Paris' });
  await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await context.route('**/api/compute', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(demoCompute(route.request().postDataJSON())) }));
  const page = await context.newPage();
  const errors = [];
  const budgetOverviewReqs = [];
  page.on('pageerror', (e) => errors.push(`Erreur JS : ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`Console : ${m.text()}`));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`);
    if (r.url().includes('/budget/overview')) budgetOverviewReqs.push(new URL(r.url()).pathname + new URL(r.url()).search);
  });
  try {
    // 1. Navigation initiale #budget/envelopes → Synthèse → Opérations → Abos : 1 seul /budget/overview.
    await page.goto(`${base}/app#budget/envelopes`);
    await page.waitForSelector('#main .bg-env-row', { state: 'visible', timeout: 15000 });
    await page.click('#main [data-bg-sub="synthese"]');
    await page.waitForSelector('#bg-flow-donut', { state: 'visible', timeout: 10000 });
    await page.click('#main [data-bg-sub="ops"]');
    await page.waitForSelector('#bg-ops-list', { state: 'visible', timeout: 10000 });
    await page.click('#main [data-bg-sub="abos"]');
    await page.waitForSelector('#main .subcal-card', { state: 'visible', timeout: 10000 });
    await settle(page);
    assert.equal(budgetOverviewReqs.length, 1, `1 seul appel /budget/overview attendu (reçu : ${budgetOverviewReqs.join(', ')})`);

    // 2. Tap sur une enveloppe depuis Budget › Synthèse (avec chevron ›) → Opérations pré-filtré sur cette catégorie.
    await page.click('#main [data-bg-sub="synthese"]');
    await page.waitForSelector('#main .bg-env-row', { state: 'visible', timeout: 10000 });
    const firstEnv = page.locator('#main .bg-env-row').first();
    assert.equal(await firstEnv.locator('.chev').count(), 1, 'chevron discret présent sur les enveloppes de Synthèse');
    const envCatId = await firstEnv.getAttribute('data-bg-env-ops');
    await firstEnv.click();
    await page.waitForFunction(() => location.hash === '#budget/ops' && document.querySelector('#bg-cat-filter'), null, { timeout: 5000 });
    assert.equal(await page.inputValue('#bg-cat-filter'), envCatId, 'Opérations pré-filtré sur la catégorie de l’enveloppe');

    // 3. Synthèse : mode Objectif (graduation Y haute ronde) et glissement sur Tout (comparaison vs today).
    await goTo(page, 'synthese');
    await page.click('[data-range="goal"]');
    await settle(page);
    const topTick = await page.evaluate(() => {
      const ch = Chart.getChart(document.getElementById('chart-evo'));
      const ticks = ch.scales.y.ticks;
      return { value: ticks.at(-1).value, label: ticks.at(-1).label };
    });
    assert.ok(topTick.value > 0 && topTick.value % 10000 === 0, `graduation haute ronde attendue, reçu ${topTick.value} (${topTick.label})`);
    assert.doesNotMatch(String(topTick.label), /1[.,]19\s*M€/);

    await page.click('[data-range="all"]');
    await settle(page);
    const box = await page.locator('#chart-evo').boundingBox();
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
    await page.mouse.down();
    await settle(page);
    const dragReadout = await page.locator('#readout').innerText();
    assert.match(dragReadout, /today\s*:\s*[+−-]/i, `comparaison vs today attendue dans #readout (« ${dragReadout} »)`);
    await page.mouse.up();

    // 4. Allocation › Actions (390 px) : titre long « Europe Mid/Small Quality » affiché intégralement sans ellipsis ni débordement.
    const liveData = await (await fetch(`${base}/api/patrimoine/alice`)).json();
    const renamedTargets = liveData.targets.map((t) => (t.kind === 'pocket' && t.name === 'Europe Small' ? { ...t, name: 'Europe Mid/Small Quality' } : t));
    const renamedPositions = liveData.positions.map((p) => (p.assetClass === 'Actions' && p.pocket === 'Europe Small' ? { ...p, pocket: 'Europe Mid/Small Quality' } : p));
    await fetch(`${base}/api/patrimoine/alice/targets`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value: renamedTargets, rev: liveData.revisions.targets }) });
    await fetch(`${base}/api/patrimoine/alice/positions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value: renamedPositions, rev: liveData.revisions.positions }) });
    await page.reload();
    await goTo(page, 'allocation');
    await page.click('[data-kind="pocket"]');
    await page.waitForSelector('.alloc-donut .alloc-item', { state: 'visible', timeout: 10000 });
    await settle(page);
    const pocketCheck = await page.evaluate(() => {
      const items = [...document.querySelectorAll('.alloc-donut .alloc-item')];
      const target = items.find((el) => el.textContent.includes('Europe Mid/Small Quality'));
      if (!target) return { found: false };
      const titleEl = target.querySelector('.ai-head .n');
      const gapEl = target.querySelector('.gap');
      const cs = getComputedStyle(titleEl);
      return {
        found: true,
        whiteSpace: cs.whiteSpace,
        textOverflow: cs.textOverflow,
        clipped: titleEl.scrollWidth > titleEl.clientWidth + 1,
        gapShrink: getComputedStyle(gapEl).flexShrink,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    assert.equal(pocketCheck.found, true, 'poche Europe Mid/Small Quality présente');
    assert.equal(pocketCheck.whiteSpace, 'normal');
    assert.equal(pocketCheck.clipped, false, 'titre de poche non tronqué sur 390 px');
    assert.equal(pocketCheck.gapShrink, '0');
    assert.ok(pocketCheck.overflow <= 1, `aucun débordement horizontal sur 390 px (${pocketCheck.overflow} px)`);

    // 5. #conseils : aucune mention "% points" même si une alerte historique en contient en base.
    await context.route('**/api/patrimoine/alice/alerts*', async (route) => {
      const resp = await route.fetch();
      const json = await resp.json();
      json.alerts = [
        ...(json.alerts || []),
        { id: 9999, key: 'legacy:test', kind: 'drift', level: 'warn', title: 'World x2 : écart de 17,3 % points', text: 'Écart de 9,8 % points constaté.', openedAt: new Date().toISOString(), seenAt: new Date().toISOString(), closedAt: new Date().toISOString() },
      ];
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) });
    });
    await page.reload();
    await goTo(page, 'conseils');
    await page.waitForFunction(() => /alerts over the last 30 days/i.test(document.querySelector('#main')?.innerText || ''), null, { timeout: 10000 });
    const conseilsTxt = await page.locator('#main').innerText();
    assert.doesNotMatch(conseilsTxt, /%\s*points/i, 'aucune mention "% points" dans #conseils');
    assert.match(conseilsTxt, /17,3\s*points/);
    assert.match(conseilsTxt, /9,8\s*points/);

    // 6. Portefeuille › Fiscalité : enveloppes sans impôt estimé repliées dans <details class="tax-zero">.
    await goTo(page, 'portefeuille');
    await page.click('[data-pf-sub="tax"]');
    await page.waitForSelector('#main .tax-zero', { state: 'visible', timeout: 10000 });
    const taxZeroSummary = await page.locator('#main .tax-zero summary').innerText();
    assert.match(taxZeroSummary, /accounts?\s+with no estimated tax\s*·/i);
    assert.equal(await page.locator('#main .tax-zero').getAttribute('open'), null, 'bloc replié par défaut');

    // 7. Avenir › Projection : passerelle vers Objectifs lorsque goals.length === 0.
    const curData = await (await fetch(`${base}/api/patrimoine/alice`)).json();
    await fetch(`${base}/api/patrimoine/alice/goals`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value: [], rev: curData.revisions.goals }) });
    await page.reload();
    await goTo(page, 'avenir');
    await page.click('[data-av-sub="projection"]');
    await page.waitForSelector('[data-av-go-goals]', { state: 'visible', timeout: 10000 });
    await page.click('[data-av-go-goals]');
    await page.waitForFunction(() => location.hash === '#avenir/objectifs', null, { timeout: 5000 });
    assert.equal(await page.getAttribute('[data-av-sub="objectifs"]', 'aria-selected'), 'true');

    // Vérification finale débordement horizontal sur 390×844.
    const finalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(finalOverflow <= 1, `débordement horizontal final (${finalOverflow} px)`);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('appli : Synthèse › Répartition en donut compact avec légende sur le côté, logos et exposition intacte', async () => {
  const { context, page, errors } = await openApp();
  try {
    await page.goto(`${base}/app`);
    await page.waitForSelector('.rep-donut canvas#synthese-repartition');
    await settle(page);

    const layout = await page.evaluate(() => {
      const card = document.querySelector('.rep-donut')?.getBoundingClientRect();
      const dn = document.querySelector('.rep-donut .dn')?.getBoundingClientRect();
      const leg = document.querySelector('.rep-donut .rep-legend')?.getBoundingClientRect();
      const items = [...document.querySelectorAll('.rep-donut .rep-item')];
      return {
        dnWidth: dn?.width || 0,
        dnHeight: dn?.height || 0,
        dnSquare: !!(dn && Math.abs(dn.width - dn.height) <= 2),
        legendRightGap: card && leg ? card.right - leg.right : Infinity,
        sideBySide: !!(dn && leg && leg.left >= dn.right - 2),
        count: items.length,
        allHaveLogo: items.every((el) => !!el.querySelector('.logo svg, .logo img')),
        noMonogramFallback: items.every((el) => !!el.querySelector('.logo path, .logo circle, .logo polygon, .logo img')),
        hasExposureBar: !!document.querySelector('#exposure-box .ex-bar'),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    assert.ok(layout.dnWidth >= 140 && layout.dnHeight >= 140, 'donut dessiné avec une taille lisible');
    assert.equal(layout.dnSquare, true, 'le conteneur .dn reste carré (non écrasé par .lens-donut .dn)');
    assert.ok(layout.legendRightGap <= 26, `légende calée à droite de la carte (marge droite ${layout.legendRightGap} px)`);
    assert.equal(layout.sideBySide, true, 'légende placée à droite du donut');
    assert.ok(layout.count >= 4, 'lignes de répartition présentes');
    assert.equal(layout.allHaveLogo, true, 'chaque ligne a un logo');
    assert.equal(layout.noMonogramFallback, true, 'aucun monogramme de repli sur les classes et liquidités');
    assert.equal(layout.hasExposureBar, true, 'barre de progression Exposition actions effective conservée');
    assert.ok(layout.overflow <= 1, `aucun débordement horizontal (${layout.overflow} px)`);

    // Toucher la 2e ligne met à jour le centre du donut et marque la ligne active.
    const secondItem = page.locator('.rep-donut .rep-item').nth(1);
    const secondName = (await secondItem.locator('.rep-name').innerText()).trim();
    await secondItem.click();
    await settle(page);
    const centerText = (await page.locator('#synthese-repartition-c').innerText()).trim();
    assert.ok(centerText.includes(secondName), `centre mis à jour avec ${secondName} (reçu: ${centerText})`);
    assert.equal(await secondItem.evaluate((el) => el.classList.contains('on')), true);

    // Changer la période de la courbe d'évolution laisse le donut Répartition intact.
    await page.locator('[data-range="12"]').click();
    await settle(page);
    const stillAlive = await page.evaluate(() => {
      const c = document.getElementById('synthese-repartition');
      return !!(c && window.Chart?.getChart(c));
    });
    assert.equal(stillAlive, true, 'donut Répartition conservé après changement de période');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('appli & site : jauge du matelas de sécurité dans la Synthèse, réglée depuis son panneau', async () => {
  const { context, page, errors } = await openApp();
  const net = async () => (await (await fetch(`${base}/api/patrimoine/alice/indicators`)).json()).safetyNet;
  const original = (await (await fetch(`${base}/api/patrimoine/alice`)).json()).settings.profile;
  const months = (v) => `${v.toLocaleString('en-GB', { maximumFractionDigits: 1 })} months`;
  try {
    await page.goto(`${base}/app`);
    await page.waitForSelector('#main .sn-card .sn-bar');
    const all = await net();
    assert.equal(all.basis, 'all');
    assert.equal(await page.locator('.sn-card .v').innerText(), months(all.coverageMonths));

    // Panneau : montant fixe, puis retour à toutes les dépenses. La carte suit.
    await page.click('.sn-card');
    await page.waitForSelector('.sheet.open');
    await page.click('.sheet [data-sn-basis="manual"]');
    await page.fill('.sheet #prof-monthlyEssentialOverride', '4000');
    await page.locator('.sheet #prof-monthlyEssentialOverride').blur();
    const fixed = months(Math.round((all.value / 4000) * 10) / 10);
    await page.waitForFunction((t) => document.querySelector('.sheet .td-big .v')?.textContent === t && document.querySelector('#main .sn-card .v')?.textContent === t, fixed);
    assert.equal((await net()).monthlyEssential, 4000);
    // Chiffre retouché puis toucher direct sur un autre choix : le premier toucher compte.
    await page.focus('.sheet #prof-monthlyEssentialOverride');
    await page.keyboard.type('5');
    await page.waitForTimeout(700);
    await page.locator('.sheet [data-sn-basis="all"]').click({ delay: 60 });
    await page.waitForFunction((t) => document.querySelector('.sheet .td-big .v')?.textContent === t, months(all.coverageMonths));
    await page.click('.sheet [data-sn-average="3"]');
    await waitUntil(page, async () => (await (await fetch('/api/patrimoine/alice')).json()).settings.profile.safetyNetAverage === 3);

    // Comptes de l'épargne de précaution : décocher le livret, cocher le livret de projet.
    const box = (label) => page.locator('.sheet .sn-acc', { hasText: label }).locator('input');
    const saved = async () => (await (await fetch(`${base}/api/patrimoine/alice`)).json()).positions;
    assert.equal(await box('Livret A').isChecked(), true);
    assert.equal(await box('Compte courant').isChecked(), false);
    await box('Livret voyage').check();
    await box('Livret A').uncheck();
    await waitUntil(page, async () => (await (await fetch('/api/patrimoine/alice/indicators')).json()).safetyNet.value === 2600);
    assert.deepEqual((await saved()).filter((p) => p.precaution !== null).map((p) => [p.label, p.precaution]), [['Livret A', false], ['Livret voyage', true]]);
    await box('Livret voyage').uncheck();
    await page.waitForFunction(() => /Tick the accounts/.test(document.querySelector('#main .sn-card')?.textContent));
    await box('Livret A').check();
    await waitUntil(page, async (v) => (await (await fetch('/api/patrimoine/alice/indicators')).json()).safetyNet.value === v, all.value);

    // Ordinateur : même jauge, qui ouvre ses réglages ; un montant saisi devient la base du calcul.
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto(`${base}/patrimoine`);
    await page.locator('#kpis .sn-card').click();
    await page.waitForSelector('#profile-safety', { state: 'visible' });
    await page.fill('#profile-form [name="monthlyEssentialOverride"]', '5000');
    assert.equal(await page.locator('#profile-form [name="safetyNetBasis"]').inputValue(), 'manual');
    await page.locator('#profile-form .sn-acc', { hasText: 'Livret voyage' }).locator('input').check();
    await page.click('#profile-form [type="submit"]');
    await page.click('[data-group="synthese"]');
    await page.waitForFunction((t) => document.querySelector('#kpis .sn-card .v')?.textContent === t, months(Math.round(((all.value + 2600) / 5000) * 10) / 10));

    // La même case dans la fiche du compte.
    await page.click('[data-group="portefeuille"]');
    await page.locator('tr[data-pos-open]', { hasText: 'Livret voyage' }).first().click();
    const drawerBox = page.locator('#pos-drawer [data-field="precaution"]');
    assert.equal(await drawerBox.isChecked(), true);
    await drawerBox.uncheck();
    await waitUntil(page, async (v) => (await (await fetch('/api/patrimoine/alice/indicators')).json()).safetyNet.value === v, all.value);
    await shot(page, 'fiche-precaution');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    const now = await (await fetch(`${base}/api/patrimoine/alice`)).json();
    await fetch(`${base}/api/patrimoine/alice/positions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value: now.positions.map((p) => ({ ...p, precaution: null })), rev: now.revisions.positions }) });
    await fetch(`${base}/api/patrimoine/alice/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value: { ...now.settings, profile: original }, rev: now.revisions.settings }) });
  }
});

test('appli : Budget › Synthèse, Perf en boutons de période, synchro bancaire depuis Réglages', async () => {
  const { context, page, errors } = await openApp();
  // Banque fictive : aucune connexion réelle, la synchro demandée est enregistrée ici.
  const syncBodies = [];
  const links = [{ id: 1, aspsp: 'Banque Démo', status: 'ok', validUntil: '2027-03-01T00:00:00Z', daysLeft: 90, syncedAt: '2026-11-30T07:00:00Z', accounts: [] }];
  const status = (at) => ({ configured: true, syncTimes: ['08:00', '12:30', '17:15', '21:30'], links: links.map((l) => ({ ...l, syncedAt: at })) });
  await context.route('**/api/patrimoine/*/bank', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(status('2026-11-30T07:00:00Z')) });
    syncBodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ updated: 1, txInserted: 2, failed: [], status: status('2026-11-30T13:00:00Z') }) });
  });
  try {
    await page.goto(`${base}/app`);
    await page.waitForSelector('#main .screen');

    // Budget › Synthèse : la carte « Net savings » ne colle pas au sélecteur de mois.
    await goTo(page, 'budget');
    await page.locator('[data-bg-sub="synthese"]').click();
    await page.waitForSelector('.bg-period + .card.hero');
    const gap = await page.evaluate(() => document.querySelector('.bg-period + .card.hero').getBoundingClientRect().top - document.querySelector('.bg-period').getBoundingClientRect().bottom);
    assert.ok(gap >= 6, `marge entre le sélecteur de période et l'épargne nette (${gap} px)`);
    await shot(page, 'budget-synthese-marge');

    // Perf : boutons courts à la place de la liste déroulante.
    await goTo(page, 'portefeuille');
    await page.locator('[data-pf-sub="perf"]').click();
    await page.waitForSelector('.pe-periods [data-pe-period]');
    assert.equal(await page.locator('select[data-pe-period]').count(), 0, 'plus de liste déroulante de période');
    const labels = await page.$$eval('.pe-periods button', (els) => els.map((e) => e.textContent.trim()));
    assert.deepEqual(labels, ['YTD', '1Y', '3Y', '5Y', 'All']);
    await page.locator('.pe-periods [data-pe-period="1y"]').click();
    await settle(page);
    assert.equal(await page.locator('.pe-periods [data-pe-period="1y"]').getAttribute('aria-pressed'), 'true');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 1), 'aucun débordement horizontal');
    await shot(page, 'perf-periodes');

    // Positions : mêmes boutons courts (1D … All), sans débordement sur téléphone.
    await page.locator('[data-pf-sub="positions"]').click();
    await page.waitForSelector('.pf-periods [data-pf-period]');
    assert.equal(await page.locator('select[data-pf-period]').count(), 0, 'plus de liste déroulante de période (Positions)');
    assert.deepEqual(await page.$$eval('.pf-periods button', (els) => els.map((e) => e.textContent.trim())), ['1D', '7D', '1M', '3M', '6M', 'YTD', '1Y', '3Y', '5Y', 'All']);
    await page.locator('.pf-periods [data-pf-period="3y"]').click();
    await settle(page);
    assert.match(await page.locator('.hero .chips').innerText(), /3Y|3 years|unavailable|Loading/i);
    await page.locator('.pf-periods [data-pf-period="1m"]').click();
    await settle(page);
    assert.equal(await page.locator('.pf-periods [data-pf-period="1m"]').getAttribute('aria-pressed'), 'true');
    assert.match(await page.locator('.hero .chips').innerText(), /1M|1 month|unavailable|Loading/i);
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.pf-periods button')].every((b) => b.scrollWidth <= b.clientWidth + 1)), 'libellés entiers dans chaque bouton');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 1), 'aucun débordement horizontal (Positions)');
    await shot(page, 'positions-periodes');

    // Réglages : « Sync now » lit toutes les banques (sans linkId).
    await goTo(page, 'reglages');
    await page.waitForSelector('[data-bank-sync-all]');
    await shot(page, 'reglages-banques');
    await page.locator('[data-bank-sync-all]').click();
    await page.waitForSelector('.okmsg');
    assert.equal(syncBodies.length, 1);
    assert.equal(syncBodies[0].op, 'sync');
    assert.equal(syncBodies[0].linkId, undefined, 'toutes les banques');
    assert.match(await page.locator('.okmsg').innerText(), /Banks synced/);
    await shot(page, 'reglages-banques-apres');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('Wealth Lens : Desktop Backtest (equity sleeve capital default), Rebalances (MSCI World), and EN/FR switch', async () => {
  const { seedDemoRebalances } = await import('./demo-data.js');
  const { equityPocketCapital } = await import('../../src/patrimoine-model.js');
  await seedDemoRebalances(server);

  const liveData = await (await fetch(`${base}/api/patrimoine/alice`)).json();
  const expectedEquityCap = equityPocketCapital(liveData.positions, liveData.targets, 10000);
  assert.ok(expectedEquityCap > 10000, `equity sleeve capital expected > 10000 (got ${expectedEquityCap})`);

  // 1. Desktop Backtest + Rebalances + EN/FR toggle
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: 'dark', locale: 'en-US', timezoneId: 'Europe/Paris' });
  await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`JS error: ${e.message}`));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  try {
    await page.goto(`${base}/`);
    await page.waitForSelector('#hero-total', { state: 'visible' });

    // Future > Backtest on Desktop
    await page.click('#tabs [data-group="avenir"]');
    await page.waitForSelector('#subtabs [data-tab="backtest"]', { state: 'visible' });
    await page.click('#subtabs [data-tab="backtest"]');
    await page.waitForSelector('#bt-initial', { state: 'visible', timeout: 20000 });
    const desktopInitial = Number(await page.inputValue('#bt-initial'));
    assert.equal(desktopInitial, expectedEquityCap, `Desktop Backtest initial capital (${desktopInitial}) should equal equity sleeve (${expectedEquityCap})`);
    await page.waitForSelector('#bt-chart-value', { state: 'visible', timeout: 20000 });
    const btTxt = await page.locator('#tab-backtest').innerText();
    assert.match(btTxt, /Max drawdown/i);
    assert.doesNotMatch(btTxt, /undefined|NaN|\[object/);

    // Allocation > Rebalances on Desktop (seeded MSCI World diff + physical ETF priority + full catalog)
    await page.click('#tabs [data-group="allocation"]');
    await page.waitForSelector('#subtabs [data-tab="rebalances"]', { state: 'visible' });
    await page.click('#subtabs [data-tab="rebalances"]');
    await page.waitForSelector('#tab-rebalances .reb-watch-card', { state: 'visible', timeout: 10000 });
    const rebalTxt = await page.locator('#tab-rebalances').innerText();
    assert.match(rebalTxt, /MSCI World/i);
    assert.match(rebalTxt, /2×\/month|Auto-check/i);
    assert.match(rebalTxt, /Physical ETF/i);
    assert.match(rebalTxt, /PALANTIR|Additions|Entries/i);
    assert.doesNotMatch(rebalTxt, /undefined|NaN|\[object/);
    await page.waitForSelector('#reb-custom-url', { state: 'visible' });
    const catValues = await page.$$eval('#reb-cat-key option', (opts) => opts.map((o) => o.value));
    assert.ok(catValues.includes('sp500'), 'Rebalances catalog should include S&P 500');
    assert.ok(catValues.includes('nasdaq100'), 'Rebalances catalog should include Nasdaq-100');
    assert.ok(catValues.includes('msci_world_momentum'), 'Rebalances catalog should include MSCI World Momentum');

    // EN -> FR language switch in header (page reloads and preserves active tab)
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'load' }),
      page.click('#lang-switch label:has(input[value="fr"])'),
    ]);
    await page.waitForSelector('#tabs', { state: 'visible' });
    assert.equal(await page.evaluate(() => localStorage.getItem('wealth-lens-lang')), 'fr');
    const frNav = await page.locator('#tabs').innerText();
    assert.match(frNav, /Synthèse/);
    assert.match(frNav, /Avenir/);
    // Choice saved on the server: a new browser in English (first visit) opens in French.
    assert.equal((await (await fetch(`${base}/api/patrimoine`)).json()).lang, 'fr');
    const other = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: 'dark', locale: 'en-US' });
    try {
      const p2 = await other.newPage();
      await p2.goto(`${base}/patrimoine`);
      await p2.waitForFunction(() => document.documentElement.lang === 'fr' && /Synthèse/.test(document.querySelector('#tabs')?.innerText || ''));
      assert.equal(await p2.evaluate(() => localStorage.getItem('wealth-lens-lang')), 'fr');
    } finally {
      await other.close();
    }

    // Switch back to EN
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'load' }),
      page.click('#lang-switch label:has(input[value="en"])'),
    ]);
    await page.waitForSelector('#tabs', { state: 'visible' });
    const enNav = await page.locator('#tabs').innerText();
    assert.match(enNav, /Overview/);
    assert.match(enNav, /Future/);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }

  // 2. Mobile Backtest equity-sleeve default capital
  {
    const { context: mCtx, page: mPage, errors: mErrs } = await openApp();
    try {
      await mPage.goto(`${base}/app`);
      await mPage.waitForSelector('#nav [data-tab="avenir"]', { state: 'visible', timeout: 15000 });
      await mPage.click('#nav [data-tab="avenir"]');
      await mPage.waitForSelector('[data-av-sub="backtest"]', { state: 'visible', timeout: 10000 });
      await mPage.click('[data-av-sub="backtest"]');
      await mPage.waitForSelector('#bt-value', { state: 'visible', timeout: 20000 });
      const capChip = await mPage.locator('#main').innerText();
      assert.ok(capChip.includes(expectedEquityCap.toLocaleString('en-US')) || capChip.includes(String(Math.round(expectedEquityCap / 1000))), `Mobile Backtest should default to equity sleeve capital (${expectedEquityCap})`);
      assert.deepEqual(mErrs, []);
    } finally {
      await mCtx.close();
    }
  }
});

test('Wealth Lens : 0-profile onboarding on Desktop (/) and Mobile (/app)', async () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wealth-lens-empty-'));
  const prevPeople = process.env.PATRIMOINE_PEOPLE;
  delete process.env.PATRIMOINE_PEOPLE;
  const emptyServer = createAppServer({ patrimoineDb: path.join(emptyDir, 'empty.db'), updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } } });
  let emptyBase;
  try {
    await new Promise((r) => emptyServer.listen(0, '127.0.0.1', r));
    emptyBase = `http://127.0.0.1:${emptyServer.address().port}`;

    // 1. Mobile (/app) shows onboarding when 0 profiles exist
    {
      const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'en-US' });
      await mCtx.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const mPage = await mCtx.newPage();
      const errs = [];
      mPage.on('pageerror', (e) => errs.push(e.message));
      try {
        await mPage.goto(`${emptyBase}/app`);
        await mPage.waitForSelector('#m-onb-name', { state: 'visible', timeout: 10000 });
        assert.match(await mPage.locator('#main').innerText(), /Welcome to Wealth Lens/i);
        assert.deepEqual(errs, []);
      } finally {
        await mCtx.close();
      }
    }

    // 2. Desktop (/) shows onboarding, creates first profile, and loads dashboard
    {
      const dCtx = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: 'dark', locale: 'en-US' });
      await dCtx.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const dPage = await dCtx.newPage();
      const errs = [];
      dPage.on('pageerror', (e) => errs.push(e.message));
      try {
        await dPage.goto(`${emptyBase}/`);
        await dPage.waitForSelector('#onboarding-name', { state: 'visible', timeout: 10000 });
        assert.match(await dPage.locator('#onboarding-screen').innerText(), /Welcome to Wealth Lens/i);
        await dPage.fill('#onboarding-name', 'Alex');
        await dPage.click('#onboarding-create-form button[type="submit"]');
        await dPage.waitForSelector('#hero-total', { state: 'visible', timeout: 10000 });
        const people = await (await fetch(`${emptyBase}/api/patrimoine`)).json();
        assert.equal(people.people.length, 1);
        assert.equal(people.people[0].name, 'Alex');
        assert.deepEqual(errs, []);
      } finally {
        await dCtx.close();
      }
    }
  } finally {
    if (prevPeople !== undefined) process.env.PATRIMOINE_PEOPLE = prevPeople;
    await new Promise((r) => emptyServer.close(r));
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('Wealth Lens : Built-in password auth (onboarding lock, /login, Desktop & Mobile sessions, sign-out)', async () => {
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wealth-lens-auth-'));
  const prevPeople = process.env.PATRIMOINE_PEOPLE;
  delete process.env.PATRIMOINE_PEOPLE;
  const authServer = createAppServer({ patrimoineDb: path.join(authDir, 'auth.db'), updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } } });
  let authBase;
  try {
    await new Promise((r) => authServer.listen(0, '127.0.0.1', r));
    authBase = `http://127.0.0.1:${authServer.address().port}`;

    const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: 'dark', locale: 'en-US' });
    await ctx.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    try {
      // 1. Desktop onboarding with optional password enabled
      await page.goto(`${authBase}/`);
      await page.waitForSelector('#onboarding-name', { state: 'visible', timeout: 10000 });
      await page.fill('#onboarding-name', 'Sam');
      await page.check('#onboarding-protect');
      await page.waitForSelector('#onboarding-pw', { state: 'visible' });
      await page.fill('#onboarding-pw', 'wealth-lens-secret');
      await page.fill('#onboarding-pw-confirm', 'wealth-lens-secret');
      await page.click('#onboarding-create-form button[type="submit"]');
      await page.waitForSelector('#hero-total', { state: 'visible', timeout: 10000 });

      // Topbar Sign-out button is visible now that password protection is active
      await page.waitForSelector('#logout-btn', { state: 'visible' });

      // 2. Settings -> Security shows active badge and current session
      await page.click('#tabs [data-group="reglages"]');
      await page.waitForSelector('#security-card .auth-session-row', { state: 'visible', timeout: 10000 });
      assert.match(await page.locator('#security-card').innerText(), /Password protection active/i);
      assert.match(await page.locator('#security-card').innerText(), /This device/i);

      // 3. Sign out -> lands on /login, and navigating to / redirects back to /login?next=%2F
      await page.click('#logout-btn');
      await page.waitForURL('**/login**', { timeout: 10000 });
      await page.goto(`${authBase}/`);
      await page.waitForURL('**/login?next=%2F', { timeout: 10000 });

      // 4. Wrong password displays error; correct password unlocks Desktop
      await page.fill('#login-password', 'wrong-pass-999');
      await page.click('#login-submit');
      await page.waitForSelector('#login-err', { state: 'visible', timeout: 10000 });
      await page.fill('#login-password', 'wealth-lens-secret');
      await page.click('#login-submit');
      await page.waitForSelector('#hero-total', { state: 'visible', timeout: 10000 });

      // 5. Same session cookie unlocks Mobile (/app) and Settings -> Security sheet
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${authBase}/app#reglages`);
      await page.waitForSelector('[data-rg-open="security"]', { state: 'visible', timeout: 10000 });
      await page.click('[data-rg-open="security"]');
      await page.waitForSelector('[data-m-auth-signout]', { state: 'visible', timeout: 10000 });
      await page.click('[data-m-auth-signout]');
      await page.waitForURL('**/login?next=/app', { timeout: 10000 });
      assert.deepEqual(errs, []);
    } finally {
      await ctx.close();
    }
  } finally {
    if (prevPeople !== undefined) process.env.PATRIMOINE_PEOPLE = prevPeople;
    await new Promise((r) => authServer.close(r));
    fs.rmSync(authDir, { recursive: true, force: true });
  }
});

test('Wealth Lens : Universal mobile app WebView hooks (/login, /app#reglages server switcher, widget &s= origin)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wealth-lens-native-'));
  const prevPeople = process.env.PATRIMOINE_PEOPLE;
  delete process.env.PATRIMOINE_PEOPLE;
  const nativeServer = createAppServer({
    patrimoineDb: path.join(dir, 'native.db'),
    authConfig: { password: 'native-app-password', passwordHash: null, disabled: false, sessionDays: 30 },
    updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } },
  });
  try {
    await new Promise((r) => nativeServer.listen(0, '127.0.0.1', r));
    const nBase = `http://127.0.0.1:${nativeServer.address().port}`;
    const store = await nativeServer.patrimoineStore();
    store.createPerson({ name: 'Alex' });

    // 1. Regular mobile browser UA -> wealth-lens://server switcher stays hidden on /login.
    const webCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', locale: 'en-US' });
    await webCtx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    const webPage = await webCtx.newPage();
    try {
      await webPage.goto(`${nBase}/login`);
      assert.equal(await webPage.locator('#login-switch-server').isVisible(), false, 'server switcher must stay hidden in normal browsers');
    } finally {
      await webCtx.close();
    }

    // 2. Native WealthLensApp/1.0 UA -> switcher visible on /login and in /app#reglages, and widget link syncs &s=<origin>.
    const appCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      colorScheme: 'dark',
      locale: 'en-US',
      userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 WealthLensApp/1.0',
    });
    await appCtx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    const appPage = await appCtx.newPage();
    const errs = [];
    appPage.on('pageerror', (e) => errs.push(e.message));
    try {
      await appPage.goto(`${nBase}/login?next=%2Fapp`);
      await appPage.waitForSelector('#login-switch-server', { state: 'visible', timeout: 10000 });
      assert.equal(await appPage.locator('#login-switch-link').getAttribute('href'), 'wealth-lens://server');

      await appPage.fill('#login-password', 'native-app-password');
      await appPage.click('#login-submit');
      await appPage.waitForSelector('#main .screen', { state: 'visible', timeout: 10000 });

      await appPage.goto(`${nBase}/app#reglages`);
      const serverRow = appPage.locator('a.mrow[href="wealth-lens://server"]');
      await serverRow.waitFor({ state: 'visible', timeout: 10000 });
      assert.ok((await serverRow.innerText()).includes(nBase), 'Server URL row displays current origin');

      // Pairing the widget exposes wealth-lens-widget://link?k=...&s=<encoded origin>.
      await appPage.click('[data-rg-open="widget"]');
      await appPage.waitForSelector('[data-widget-link]', { state: 'visible', timeout: 10000 });
      await appPage.click('[data-widget-link]');
      const sendLink = appPage.locator('a[href^="wealth-lens-widget://link?k="]');
      await sendLink.waitFor({ state: 'visible', timeout: 10000 });
      const href = await sendLink.getAttribute('href');
      assert.ok(href.includes(`&s=${encodeURIComponent(nBase)}`), `expected widget link to include server origin, got ${href}`);
      assert.deepEqual(errs, []);
    } finally {
      await appCtx.close();
    }
  } finally {
    if (prevPeople !== undefined) process.env.PATRIMOINE_PEOPLE = prevPeople;
    await new Promise((r) => nativeServer.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wealth Lens : Layout, margin & styling guard across ALL Desktop (1440×900) and Mobile (390×844) views', async () => {
  // Desktop full sweep across every top tab & subtab.
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-US' });
    await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await ctx.route('**/api/compute', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(demoCompute(route.request().postDataJSON())) }));
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    try {
      await page.goto(`${base}/`);
      await page.waitForSelector('#hero-total', { state: 'visible', timeout: 15000 });

      // Check Settings tab icon has spacing from label.
      const settingsGap = await page.evaluate(() => {
        const icon = document.querySelector('#tabs .tab-settings span[aria-hidden]');
        const lbl = document.querySelector('#tabs .tab-settings .tab-settings-label');
        if (!icon || !lbl) return 0;
        return Math.round(lbl.getBoundingClientRect().left - icon.getBoundingClientRect().right);
      });
      assert.ok(settingsGap >= 4, `Settings tab icon/label gap too tight: ${settingsGap}px`);

      const groups = await page.$$eval('#tabs [data-group]', (els) => els.map((e) => e.dataset.group));
      const checkDesktopView = async (label) => {
        await page.waitForTimeout(250);
        const m = await page.evaluate(() => {
          const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
          const tabs = document.querySelector('#tabs');
          const subtabs = document.querySelector('#subtabs');
          const subVisible = subtabs && !subtabs.hidden && subtabs.getBoundingClientRect().height > 2;
          const anchor = subVisible ? subtabs : tabs;
          const activePanel = [...document.querySelectorAll('.tab-panel, section[id^="tab-"]')].find((el) => {
            const st = getComputedStyle(el);
            return !el.hidden && st.display !== 'none' && st.visibility !== 'hidden' && el.getBoundingClientRect().height > 10;
          });
          let gap = null;
          if (activePanel && anchor) {
            const first = [...activePanel.children].find((el) => {
              const st = getComputedStyle(el);
              const r = el.getBoundingClientRect();
              return !el.hidden && st.display !== 'none' && st.visibility !== 'hidden' && r.height > 2;
            });
            if (first) gap = Math.round(first.getBoundingClientRect().top - anchor.getBoundingClientRect().bottom);
          }
          return { overflow, gap, panelId: activePanel?.id || null };
        });
        assert.equal(m.overflow, 0, `${label}: horizontal overflow ${m.overflow}px`);
        assert.ok(m.gap !== null && m.gap >= 14, `${label} (${m.panelId}): top margin below nav too cramped (${m.gap}px, expected >= 14px)`);
      };

      for (const group of groups) {
        await page.click(`#tabs [data-group="${group}"]`);
        await page.waitForTimeout(250);
        const subtabs = await page.$$eval('#subtabs [data-tab]', (els) =>
          els.filter((e) => !e.hidden && getComputedStyle(e).display !== 'none').map((e) => e.dataset.tab)
        );
        if (subtabs.length) {
          for (const sub of subtabs) {
            await page.click(`#subtabs [data-tab="${sub}"]`);
            if (sub === 'rebalances') await page.waitForSelector('#tab-rebalances .reb-watch-card', { state: 'visible', timeout: 10000 }).catch(() => {});
            await checkDesktopView(`desktop:${group}/${sub}`);

            // Rebalances card delete icon must stay on the top header row (not wrap below subtitle).
            if (sub === 'rebalances') {
              const aligned = await page.evaluate(() => {
                const head = document.querySelector('#tab-rebalances .reb-watch-card .card-head');
                const h3 = head?.querySelector('h3');
                const btn = head?.querySelector('[data-reb-remove]');
                if (!h3 || !btn) return true;
                return Math.abs(btn.getBoundingClientRect().top - h3.getBoundingClientRect().top) <= 12;
              });
              assert.equal(aligned, true, 'Rebalances watch-card delete icon wrapped below header');
            }
          }
        } else {
          await checkDesktopView(`desktop:${group}`);
          // Settings password inputs must use themed dark surface + rounded border (not unstyled browser gray).
          if (group === 'reglages') {
            await page.waitForSelector('#security-section input[type="password"]', { state: 'visible', timeout: 10000 });
            const pwStyle = await page.evaluate(() => {
              const inp = document.querySelector('#security-section input[type="password"]');
              const st = getComputedStyle(inp);
              return { radius: parseFloat(st.borderTopLeftRadius), padY: parseFloat(st.paddingTop), bg: st.backgroundColor };
            });
            assert.ok(pwStyle.radius >= 6, `Password input missing rounded theme border-radius (${pwStyle.radius}px)`);
            assert.ok(pwStyle.padY >= 6, `Password input missing themed padding (${pwStyle.padY}px)`);
          }
        }
      }
      assert.deepEqual(errs, []);
    } finally {
      await ctx.close();
    }
  }

  // Mobile full sweep across every route at 390×844.
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'en-US' });
    await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await ctx.route('**/api/compute', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(demoCompute(route.request().postDataJSON())) }));
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    const routes = [
      'synthese',
      'allocation/pocket', 'allocation/composition',
      'portefeuille/positions', 'portefeuille/perf', 'portefeuille/mouvements',
      'budget/synthese', 'budget/ops', 'budget/abos',
      'avenir/objectifs', 'avenir/backtest',
      'conseils', 'reglages',
    ];
    try {
      for (const r of routes) {
        await page.goto(`${base}/app#${r}`);
        await page.waitForSelector('#main .screen', { state: 'visible', timeout: 15000 });
        await page.waitForTimeout(200);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.equal(overflow, 0, `mobile:${r} horizontal overflow ${overflow}px`);
      }
      assert.deepEqual(errs, []);
    } finally {
      await ctx.close();
    }
  }
});

test('Wealth Lens : In-app update banner, XSS-safe changelog modal, 1-click update, and Mobile APK banner', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wealth-lens-upd-'));
  const prevPeople = process.env.PATRIMOINE_PEOPLE;
  delete process.env.PATRIMOINE_PEOPLE;
  let webhookHits = 0;
  const mockRel = {
    tag_name: 'v1.4.0',
    name: 'Wealth Lens v1.4.0',
    html_url: 'https://github.com/Misterbural/wealth-lens/releases/tag/v1.4.0',
    published_at: '2026-12-01T10:00:00Z',
    body: '## What is new\n- Added 1-click updates\n- Safe <script>window.__xss=1</script> escaping',
    assets: [
      { name: 'wealth-lens-android.apk', browser_download_url: 'https://github.com/Misterbural/wealth-lens/releases/download/v1.4.0/wealth-lens-android.apk' },
    ],
  };
  const updServer = createAppServer({
    patrimoineDb: path.join(dir, 'upd.db'),
    updatesOptions: {
      currentVersion: '1.0.0',
      bootId: 'upd-boot-1',
      inDocker: true,
      isGitRepo: false,
      env: { WEALTH_LENS_UPDATE_WEBHOOK_URL: 'http://watchtower:8080/v1/update', WEALTH_LENS_UPDATE_WEBHOOK_TOKEN: 'tok' },
      fetchFn: async (url) => {
        if (String(url).includes('api.github.com')) return { ok: true, status: 200, json: async () => mockRel };
        webhookHits++;
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      },
    },
  });
  try {
    await new Promise((r) => updServer.listen(0, '127.0.0.1', r));
    const uBase = `http://127.0.0.1:${updServer.address().port}`;
    const store = await updServer.patrimoineStore();
    store.createPerson({ name: 'Alex' });

    // 1. Desktop: banner appears, changelog modal renders markdown safely (no XSS), 1-click update hits webhook, Settings card works.
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-US' });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      try {
        await page.goto(`${uBase}/`);
        await page.waitForSelector('#update-banner', { state: 'visible', timeout: 10000 });
        assert.match(await page.locator('#update-banner').innerText(), /v1\.4\.0/);

        // Open Changelog modal and verify safe HTML rendering (no script execution).
        await page.click('#update-banner [data-upd-changelog]');
        await page.waitForSelector('#update-modal', { state: 'visible', timeout: 10000 });
        assert.match(await page.locator('#update-modal .updates-changelog').innerText(), /Added 1-click updates/);
        assert.equal(await page.evaluate(() => Boolean(window.__xss)), false);
        await page.click('#update-modal [data-upd-close]');

        // Dismiss banner -> hidden on reload, while Settings > Updates still shows the release.
        await page.click('#update-banner [data-upd-dismiss]');
        assert.equal(await page.locator('#update-banner').isVisible(), false);
        await page.click('#tabs [data-group="reglages"]');
        await page.waitForSelector('#updates-card [data-upd-apply]', { state: 'visible', timeout: 10000 });
        assert.match(await page.locator('#updates-card').innerText(), /v1\.4\.0/);

        // Trigger 1-click update via Settings button -> calls webhook.
        await page.click('#updates-card [data-upd-apply]');
        await page.waitForFunction(() => document.querySelector('#updates-card')?.innerText.includes('Waiting for container restart'), { timeout: 10000 });
        assert.equal(webhookHits, 1);
        assert.deepEqual(errs, []);
      } finally {
        await ctx.close();
      }
    }

    // 2. Mobile native Android UA (WealthLensApp/1.0.0): shows APK download banner + Updates sheet with zero overflow.
    {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        colorScheme: 'dark',
        locale: 'en-US',
        userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 WealthLensApp/1.0.0',
      });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      try {
        await page.goto(`${uBase}/app`);
        await page.waitForSelector('#m-update-banner', { state: 'visible', timeout: 10000 });
        const apkHref = await page.locator('#m-update-banner a[href$=".apk"]').getAttribute('href');
        assert.equal(apkHref, mockRel.assets[0].browser_download_url);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);

        // Open Updates bottom sheet directly by tapping the banner text.
        await page.click('#m-update-banner .m-upd-txt');
        await page.waitForSelector('.sheet.open .m-upd-changelog', { state: 'visible', timeout: 10000 });
        assert.match(await page.locator('.sheet.open').innerText(), /Added 1-click updates/);
        assert.deepEqual(errs, []);
      } finally {
        await ctx.close();
      }
    }
  } finally {
    if (prevPeople !== undefined) process.env.PATRIMOINE_PEOPLE = prevPeople;
    await new Promise((r) => updServer.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wealth Lens : Backtest unhydrated state shows 1-click import UI and auto-renders once hydrated (Desktop & Mobile)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wealth-lens-bt-hyd-'));
  const prevPeople = process.env.PATRIMOINE_PEOPLE;
  delete process.env.PATRIMOINE_PEOPLE;
  let imports = 0;
  const btServer = createAppServer({
    patrimoineDb: path.join(dir, 'bt.db'),
    dataDir: dir,
    updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } },
    hydrateOptions: {
      log: () => {},
      backtestUpdater: async ({ dir: btDir }) => {
        imports++;
        writeSyntheticBacktest(btDir, { from: '2000-01-03', to: '2025-12-31' });
        return [{ id: 'msci_world', status: 'ok', added: 500 }];
      },
    },
  });
  try {
    await new Promise((r) => btServer.listen(0, '127.0.0.1', r));
    const bBase = `http://127.0.0.1:${btServer.address().port}`;
    const store = await btServer.patrimoineStore();
    store.createPerson({ name: 'Alex' });

    // 1. Desktop: Backtest initially shows clean import card -> 1-click import hydrates & renders KPIs!
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-US' });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      try {
        await page.goto(`${bBase}/`);
        await page.waitForSelector('#hero-total', { state: 'visible', timeout: 10000 });
        await page.click('#tabs [data-group="avenir"]');
        await page.waitForSelector('#subtabs [data-tab="backtest"]', { state: 'visible', timeout: 10000 });
        await page.click('#subtabs [data-tab="backtest"]');
        await page.waitForSelector('#tab-backtest [data-bt-import]', { state: 'visible', timeout: 10000 });
        assert.match(await page.locator('#tab-backtest').innerText(), /not imported yet/i);

        // Trigger 1-click import -> auto-reloads and renders backtest summary KPIs.
        await page.click('#tab-backtest [data-bt-import]');
        await page.waitForSelector('#tab-backtest .bt-summary-kpis', { state: 'visible', timeout: 10000 });
        assert.equal(imports, 1);
        assert.deepEqual(errs, []);
      } finally {
        await ctx.close();
      }
    }

    // 2. Mobile: Backtest now loads hydrated data cleanly with zero overflow!
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'en-US' });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      try {
        await page.goto(`${bBase}/app`);
        await page.waitForSelector('#nav [data-tab="avenir"]', { state: 'visible', timeout: 10000 });
        await page.click('#nav [data-tab="avenir"]');
        await page.waitForSelector('[data-av-sub="backtest"]', { state: 'visible', timeout: 10000 });
        await page.click('[data-av-sub="backtest"]');
        await page.waitForSelector('#bt-screen .bt-verdict', { state: 'visible', timeout: 10000 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
        assert.deepEqual(errs, []);
      } finally {
        await ctx.close();
      }
    }
  } finally {
    if (prevPeople !== undefined) process.env.PATRIMOINE_PEOPLE = prevPeople;
    await new Promise((r) => btServer.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wealth Lens : 2FA TOTP enrollment (QR SVG + recovery codes), 2-step /login, and Mobile Security sheet', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wealth-lens-2fa-'));
  const prevPeople = process.env.PATRIMOINE_PEOPLE;
  delete process.env.PATRIMOINE_PEOPLE;
  const twoFaServer = createAppServer({
    patrimoineDb: path.join(dir, '2fa.db'),
    dataDir: dir,
    authConfig: { password: 'totp-e2e-password', passwordHash: null, disabled: false, sessionDays: 30, trustProxy: 'proxy' },
    updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } },
  });
  try {
    await new Promise((r) => twoFaServer.listen(0, '127.0.0.1', r));
    const tBase = `http://127.0.0.1:${twoFaServer.address().port}`;
    const store = await twoFaServer.patrimoineStore();
    store.createPerson({ name: 'Alex' });

    let recoveryCode = '';
    let recoveryCode2 = '';

    // 1. Desktop: sign in with password -> Settings > Security -> enable 2FA TOTP (QR SVG + Base32) -> confirm -> get 8 recovery codes -> sign out!
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-US' });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      try {
        await page.goto(`${tBase}/`);
        await page.waitForSelector('#login-password', { state: 'visible', timeout: 10000 });
        await page.fill('#login-password', 'totp-e2e-password');
        await page.click('#login-submit');
        await page.waitForSelector('#hero-total', { state: 'visible', timeout: 10000 });

        await page.click('#tabs [data-group="reglages"]');
        await page.waitForSelector('#auth-totp-start-pw', { state: 'visible', timeout: 10000 });
        await page.fill('#auth-totp-start-pw', 'totp-e2e-password');
        await page.click('#auth-totp-start-form button[type="submit"]');
        await page.waitForSelector('#auth-totp-setup svg', { state: 'visible', timeout: 10000 });

        const secretText = (await page.locator('#auth-totp-secret').innerText()).replace(/\s+/g, '');
        assert.match(secretText, /^[A-Z2-7]{32}$/);
        const liveCode = totpCode(secretText);
        await page.fill('#auth-totp-code', liveCode);
        await page.click('#auth-totp-confirm-form button[type="submit"]');

        await page.waitForSelector('#auth-recovery-box', { state: 'visible', timeout: 10000 });
        const codes = await page.locator('#auth-recovery-box .auth-recovery-grid code').allInnerTexts();
        assert.equal(codes.length, 8);
        recoveryCode = codes[0];
        recoveryCode2 = codes[1];
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);

        // Sign out and verify Step 1 + Step 2 2FA flow on /login using a recovery code.
        await page.click('#logout-btn');
        await page.waitForSelector('#login-password', { state: 'visible', timeout: 10000 });
        await page.fill('#login-password', 'totp-e2e-password');
        await page.click('#login-submit');
        await page.waitForSelector('#totp-form #login-otp', { state: 'visible', timeout: 10000 });
        await page.fill('#login-otp', recoveryCode);
        await page.click('#totp-submit');
        await page.waitForSelector('#hero-total', { state: 'visible', timeout: 10000 });
        assert.deepEqual(errs, []);
      } finally {
        await ctx.close();
      }
    }

    // 2. Mobile: /login -> reject spent recovery code -> sign in with 2nd recovery code -> /app#reglages Security sheet shows Active (TOTP) & 6 / 8!
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'en-US' });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      try {
        await page.goto(`${tBase}/app`);
        await page.waitForSelector('#login-password', { state: 'visible', timeout: 10000 });
        await page.fill('#login-password', 'totp-e2e-password');
        await page.click('#login-submit');
        await page.waitForSelector('#totp-form #login-otp', { state: 'visible', timeout: 10000 });
        // Reusing already-spent recovery code fails cleanly with visible alert!
        await page.fill('#login-otp', recoveryCode);
        await page.click('#totp-submit');
        await page.waitForSelector('#login-err:not([hidden])', { timeout: 10000 });
        // Second unused recovery code unlocks /app cleanly!
        await page.fill('#login-otp', recoveryCode2);
        await page.click('#totp-submit');
        await page.waitForSelector('#main .screen', { state: 'visible', timeout: 10000 });
        await goTo(page, 'reglages');
        await page.waitForSelector('[data-rg-open="security"]', { state: 'visible', timeout: 10000 });
        await page.click('[data-rg-open="security"]');
        await page.waitForSelector('.sheet.open [data-m-totp-disable]', { state: 'visible', timeout: 10000 });
        const sheetTxt = await page.locator('.sheet.open').innerText();
        assert.match(sheetTxt, /Active \(TOTP\)/i);
        assert.match(sheetTxt, /6 \/ 8/);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
        assert.deepEqual(errs, []);
      } finally {
        await ctx.close();
      }
    }
  } finally {
    if (prevPeople !== undefined) process.env.PATRIMOINE_PEOPLE = prevPeople;
    await new Promise((r) => twoFaServer.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wealth Lens : Mobile-browser app download banner (Android APK, iOS PWA + experimental IPA, dismiss persistence, hidden in native/PWA/desktop)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wealth-lens-mob-install-'));
  const prevPeople = process.env.PATRIMOINE_PEOPLE;
  delete process.env.PATRIMOINE_PEOPLE;
  const mockRel = {
    tag_name: 'v1.4.0',
    name: 'Wealth Lens v1.4.0',
    html_url: 'https://github.com/Misterbural/wealth-lens/releases/tag/v1.4.0',
    published_at: '2026-12-01T10:00:00Z',
    body: '## Highlights\n- Universal APK and experimental IPA',
    assets: [
      { name: 'wealth-lens-android.apk', browser_download_url: 'https://github.com/Misterbural/wealth-lens/releases/download/v1.4.0/wealth-lens-android.apk' },
      { name: 'wealth-lens-ios.ipa', browser_download_url: 'https://github.com/Misterbural/wealth-lens/releases/download/v1.4.0/wealth-lens-ios.ipa' },
    ],
  };
  // Server is already on v1.4.0 (up to date) so no update banner competes with the mobile-browser install banner.
  const instServer = createAppServer({
    patrimoineDb: path.join(dir, 'inst.db'),
    dataDir: dir,
    updatesOptions: {
      currentVersion: '1.4.0',
      bootId: 'inst-boot-1',
      env: {},
      fetchFn: async () => ({ ok: true, status: 200, json: async () => mockRel }),
    },
  });
  try {
    await new Promise((r) => instServer.listen(0, '127.0.0.1', r));
    const iBase = `http://127.0.0.1:${instServer.address().port}`;
    const store = await instServer.patrimoineStore();
    store.createPerson({ name: 'Alex' });

    const androidUa = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
    const iosUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

    // 1. Android mobile browser on /app: shows direct .apk link, install sheet with server URL, dismiss persists, still accessible in Settings > Updates.
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'en-US', userAgent: androidUa });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      try {
        await page.goto(`${iBase}/app`);
        await page.waitForSelector('#m-update-banner a[data-m-install-dl][href$=".apk"]', { state: 'visible', timeout: 10000 });
        assert.equal(await page.locator('#m-update-banner a[data-m-install-dl]').getAttribute('href'), mockRel.assets[0].browser_download_url);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);

        // Tap banner text -> Android install sheet opens with direct APK link & server URL.
        await page.click('#m-update-banner [data-m-install-open]');
        await page.waitForSelector('.sheet.open a[data-m-install-dl][href$=".apk"]', { state: 'visible', timeout: 10000 });
        assert.match(await page.locator('.sheet.open').innerText(), /127\.0\.0\.1/);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
        await page.keyboard.press('Escape');
        await page.waitForSelector('.sheet.open', { state: 'detached', timeout: 3000 }).catch(async () => {
          await page.click('.scrim', { position: { x: 10, y: 10 } }).catch(() => {});
          await page.waitForSelector('.sheet.open', { state: 'detached', timeout: 3000 }).catch(() => {});
        });

        // Dismiss banner -> hidden immediately and persists after reload.
        await page.click('#m-update-banner [data-m-install-dismiss]');
        assert.equal(await page.locator('#m-update-banner').isVisible(), false);
        await page.reload();
        await page.waitForSelector('#main .screen', { state: 'visible', timeout: 10000 });
        await page.waitForTimeout(300);
        assert.equal(await page.locator('#m-update-banner').isVisible(), false);

        // Settings > Updates still offers the install mobile app button even after dismissing the banner.
        await goTo(page, 'reglages');
        await page.waitForSelector('[data-rg-open="updates"]', { state: 'visible', timeout: 10000 });
        await page.click('[data-rg-open="updates"]');
        await page.waitForSelector('.sheet.open [data-m-install-open]', { state: 'visible', timeout: 10000 });
        assert.deepEqual(errs, []);
      } finally {
        await ctx.close();
      }
    }

    // 2. iOS mobile browser on /app: shows install banner -> opens iOS sheet with Safari PWA (Recommended) + experimental .ipa GitHub link.
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'en-US', userAgent: iosUa });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      try {
        await page.goto(`${iBase}/app`);
        await page.waitForSelector('#main .screen', { state: 'visible', timeout: 10000 });
        await page.waitForSelector('#m-update-banner .m-upd-btn[data-m-install-open]', { state: 'visible', timeout: 10000 });
        assert.match(await page.locator('#m-update-banner').innerText(), /iOS/i);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);

        await page.click('#m-update-banner .m-upd-btn[data-m-install-open]');
        await page.waitForSelector('.sheet.open a[data-m-install-ipa][href$=".ipa"]', { state: 'visible', timeout: 10000 });
        assert.equal(await page.locator('.sheet.open a[data-m-install-ipa]').getAttribute('href'), mockRel.assets[1].browser_download_url);
        const sheetTxt = await page.locator('.sheet.open').innerText();
        assert.match(sheetTxt, /Add to Home Screen/i);
        assert.match(sheetTxt, /Experimental/i);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
        assert.deepEqual(errs, []);
      } finally {
        await ctx.close();
      }
    }

    // 3. Android mobile browser opening Desktop UI (/): shows #update-banner with direct APK link + dismiss works.
    {
      const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'en-US', userAgent: androidUa });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      try {
        await page.goto(`${iBase}/`);
        await page.waitForSelector('#update-banner a[data-upd-install-dl][href$=".apk"]', { state: 'visible', timeout: 10000 });
        assert.equal(await page.locator('#update-banner a[data-upd-install-dl]').getAttribute('href'), mockRel.assets[0].browser_download_url);
        await page.click('#update-banner [data-upd-install-dismiss]');
        assert.equal(await page.locator('#update-banner').isVisible(), false);
        assert.deepEqual(errs, []);
      } finally {
        await ctx.close();
      }
    }

    // 4. Native WebView (WealthLensApp/1.4.0), installed standalone iOS PWA, and Desktop UA must NEVER show the install banner.
    {
      // 4a. Native Android WebView (already up to date)
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'en-US', userAgent: `${androidUa} WealthLensApp/1.4.0` });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const page = await ctx.newPage();
      try {
        await page.goto(`${iBase}/app`);
        await page.waitForSelector('#main .screen', { state: 'visible', timeout: 10000 });
        await page.waitForTimeout(300);
        assert.equal(await page.locator('#m-update-banner').isVisible(), false, 'banner hidden inside native WealthLensApp WebView');
      } finally {
        await ctx.close();
      }
    }
    {
      // 4b. Installed standalone iOS PWA (navigator.standalone === true)
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'en-US', userAgent: iosUa });
      await ctx.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }); });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const page = await ctx.newPage();
      try {
        await page.goto(`${iBase}/app`);
        await page.waitForSelector('#main .screen', { state: 'visible', timeout: 10000 });
        await page.waitForTimeout(300);
        assert.equal(await page.locator('#m-update-banner').isVisible(), false, 'banner hidden in standalone PWA');
      } finally {
        await ctx.close();
      }
    }
    {
      // 4c. Desktop browser on /
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-US' });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const page = await ctx.newPage();
      try {
        await page.goto(`${iBase}/`);
        await page.waitForSelector('#hero-total', { state: 'visible', timeout: 10000 });
        await page.waitForTimeout(300);
        assert.equal(await page.locator('#update-banner').isVisible(), false, 'banner hidden on Desktop browser');
      } finally {
        await ctx.close();
      }
    }
  } finally {
    if (prevPeople !== undefined) process.env.PATRIMOINE_PEOPLE = prevPeople;
    await new Promise((r) => instServer.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wealth Lens : Settings Index Data list, openable per-index page, two-index comparator, and active-fund monthly history on Desktop & Mobile', async () => {
  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-idx-e2e-'));
  writeSyntheticBacktest(path.join(testDir, 'backtest'));
  const YAML = (await import('yaml')).default;
  const { holdingsFromReport, loadReport } = await import('../../src/report.js');
  const activeFundDir = path.join(testDir, 'active-funds', 'independance-europe-small');
  fs.mkdirSync(activeFundDir, { recursive: true });
  fs.writeFileSync(path.join(activeFundDir, '2026-08-31.yaml'), YAML.stringify({
    label: 'Indépendance AM Europe Small',
    report: 'Rapport mensuel Indépendance AM',
    as_of: '2026-08-31',
    url: 'https://example.invalid/260831-small.pdf',
    invested_pct: 94.0,
    countries: { France: 32, Allemagne: 24, Italie: 20, rest: 24 },
    holdings: [
      { name: 'GTT', country: 'France', sector: 'Énergie', weight: 6.0 },
      { name: 'Ipsos', country: 'France', sector: 'Services de communication', weight: 5.0 },
      { name: 'Danieli', country: 'Italie', sector: 'Industrie' },
    ],
  }));
  fs.writeFileSync(path.join(activeFundDir, '2026-09-30.yaml'), YAML.stringify({
    label: 'Indépendance AM Europe Small',
    report: 'Rapport mensuel Indépendance AM',
    as_of: '2026-09-30',
    url: 'https://example.invalid/260930-small.pdf',
    invested_pct: 96.5,
    countries: { France: 35, Allemagne: 22, Italie: 19, rest: 24 },
    holdings: [
      { name: 'GTT', country: 'France', sector: 'Énergie', weight: 6.8 },
      { name: 'Bilfinger', country: 'Allemagne', sector: 'Industrie', weight: 4.5 },
      { name: 'Danieli', country: 'Italie', sector: 'Industrie' },
    ],
  }));
  const dbPath = path.join(testDir, 'wealth-lens.db');
  const prevPeople = process.env.PATRIMOINE_PEOPLE;
  process.env.PATRIMOINE_PEOPLE = 'alex:Alex';
  const holdingsBefore = [
    { name: 'NVIDIA CORP', weight: 30, country: 'United States', sector: 'Information Technology' },
    { name: 'APPLE INC', weight: 25, country: 'United States', sector: 'Information Technology' },
    { name: 'MICROSOFT CORP', weight: 20, country: 'United States', sector: 'Information Technology' },
    { name: 'NOVO NORDISK', weight: 15, country: 'Denmark', sector: 'Health Care' },
    { name: 'ASML HOLDING', weight: 10, country: 'Netherlands', sector: 'Information Technology' },
  ];
  const holdingsAfter = [
    { name: 'NVIDIA CORP', weight: 28, country: 'United States', sector: 'Information Technology' },
    { name: 'APPLE INC', weight: 24, country: 'United States', sector: 'Information Technology' },
    { name: 'MICROSOFT CORP', weight: 20, country: 'United States', sector: 'Information Technology' },
    { name: 'ASML HOLDING', weight: 10, country: 'Netherlands', sector: 'Information Technology' },
    { name: 'PALANTIR TECHNOLOGIES', weight: 10, country: 'United States', sector: 'Information Technology' },
    { name: 'BROADCOM INC', weight: 8, country: 'United States', sector: 'Information Technology' },
  ];
  const sp500Holdings = [
    { name: 'NVIDIA CORPORATION', weight: 35, country: 'United States', sector: 'Information Technology' },
    { name: 'APPLE INC.', weight: 25, country: 'United States', sector: 'Information Technology' },
    { name: 'MICROSOFT CORPORATION', weight: 20, country: 'United States', sector: 'Information Technology' },
    { name: 'BERKSHIRE HATHAWAY', weight: 12, country: 'United States', sector: 'Financials' },
    { name: 'BROADCOM INC', weight: 8, country: 'United States', sector: 'Information Technology' },
  ];
  let liveHoldings = holdingsAfter;
  const fetchRawBySpec = async (spec) => {
    if (spec?.type === 'report') return holdingsFromReport(loadReport(spec.dir, { dataDir: testDir }));
    const tag = `${spec?.label || ''} ${spec?.url || ''}`;
    if (/IVV|S&P 500|239726/i.test(tag)) return sp500Holdings;
    return liveHoldings;
  };
  const idxServer = createAppServer({
    patrimoineDb: dbPath,
    dataDir: testDir,
    rebalanceFetchRaw: fetchRawBySpec,
    updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } },
  });
  await new Promise((r) => idxServer.listen(0, '127.0.0.1', r));
  const idxBase = `http://127.0.0.1:${idxServer.address().port}`;
  try {
    // Seed a real MSCI World rebalance history (baseline -> rebalance after) in SQLite.
    const { openStore } = await import('../../src/patrimoine-store.js');
    const { openRebalances } = await import('../../src/rebalances.js');
    const seedStore = await openStore(dbPath);
    const seedReb = openRebalances(seedStore, { fetchRawFn: fetchRawBySpec });
    liveHoldings = holdingsBefore;
    await seedReb.checkAll({ onlyKey: 'msci_world', now: new Date('2026-10-01T07:00:00Z') });
    liveHoldings = holdingsAfter;
    await seedReb.checkAll({ onlyKey: 'msci_world', now: new Date('2026-10-15T07:00:00Z') });
    seedStore.close();

    // 1. Desktop (1440x900): Settings > Index Data card -> MSCI World page -> Comparator -> Active Fund history -> back to Settings.
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-US' });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(`JS: ${e.message}`));
      page.on('console', (m) => m.type() === 'error' && errs.push(`Console: ${m.text()}`));
      try {
        await page.goto(`${idxBase}/?onglet=reglages`);
        await page.waitForSelector('#indices-section .idx-card', { state: 'visible', timeout: 10000 });
        const listTxt = await page.locator('#indices-section').innerText();
        assert.match(listTxt, /MSCI World/);
        assert.match(listTxt, /S&P 500/);
        assert.match(listTxt, /Nasdaq-100/);
        assert.ok(await page.locator('#idx-open-compare').isVisible(), 'Desktop Settings should expose Compare two indices button');
        assert.doesNotMatch(listTxt, /CAC 40|MSCI USA Quality/, 'Only the default indices ship in catalog.yaml');

        // Add an index with its own data source: it opens its page, then remove it from the list.
        await page.click('#idx-add-toggle');
        await page.waitForSelector('#idx-add-form', { state: 'visible' });
        await page.fill('#idx-add-label', 'MSCI World Quality');
        // An iShares link shows a warning (iShares blocks servers), another provider hides it.
        const warn = page.locator('.idx-add-panel [data-ishares-warn]');
        assert.equal(await warn.isVisible(), false);
        await page.fill('#idx-add-url', 'https://www.ishares.com/uk/individual/en/products/270054/ishares-msci-world-quality-factor-ucits-etf');
        await warn.waitFor({ state: 'visible' });
        assert.match(await warn.innerText(), /iShares/);
        await page.fill('#idx-add-url', 'https://etf.dws.com/en-gb/IE00BL25JL35-msci-world-quality-factor-ucits-etf-1c/');
        await warn.waitFor({ state: 'hidden' });
        await page.fill('#idx-add-code', '702787');
        await page.click('#idx-add-form button[type="submit"]');
        await page.waitForSelector('#index-detail-page #idx-remove-btn', { state: 'visible', timeout: 10000 });
        assert.match(page.url(), /indice=custom_msci_world_quality/);
        await page.click('#idx-remove-btn');
        await page.click('dialog.confirm-dialog button[value="ok"]');
        await page.waitForSelector('#indices-section .idx-card', { state: 'visible', timeout: 10000 });
        assert.equal(await page.locator('#indices-section [data-idx-open^="custom_"]').count(), 0, 'Removed index leaves the list');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'Desktop Settings Index Data list must have 0px overflow');

        // Click MSCI World to open its dedicated page.
        await page.click('#indices-section [data-idx-open="msci_world"]');
        await page.waitForSelector('#index-detail-page #idx-lens-company', { state: 'visible', timeout: 10000 });
        assert.match(page.url(), /indice=msci_world/);
        assert.equal(await page.locator('#indices-section').isVisible(), false, 'Settings cards hidden while per-index page is open');

        const detailTxt = await page.locator('#index-detail-page').innerText();
        assert.match(detailTxt, /MSCI World/);
        assert.match(detailTxt, /Physical ETF/i);
        assert.match(detailTxt, /Xtrackers MSCI World/i);
        assert.match(detailTxt, /Palantir/i);
        assert.match(detailTxt, /Novo Nordisk/i);
        assert.doesNotMatch(detailTxt, /undefined|NaN|\[object/);

        // All 3 Chart.js composition donuts rendered.
        for (const cid of ['idx-lens-company', 'idx-lens-country', 'idx-lens-sector']) {
          const box = await page.locator(`#${cid}`).boundingBox();
          assert.ok(box && box.width > 80 && box.height > 80, `Desktop index donut #${cid} should be rendered`);
        }

        // Toggle Countries -> Zones inside the index detail page (must not crash or overflow).
        await page.click('#idx-lens-donuts [data-lens-geo="zone"]');
        await page.waitForSelector('#idx-lens-donuts [data-lens-geo="zone"][aria-pressed="true"]');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'Desktop per-index page must have 0px overflow');

        // Open Index Comparator directly from MSCI World detail page (defaults to MSCI World vs S&P 500 -> 80.0% overlap).
        await page.click('#idx-compare-from');
        await page.waitForSelector('#idx-cmp-tbody tr', { state: 'visible', timeout: 10000 });
        assert.match(page.url(), /compare=msci_world(%2C|,)sp500/);
        const cmpTxt = await page.locator('#index-detail-page').innerText();
        assert.match(cmpTxt, /80\.0%/);
        assert.match(cmpTxt, /ASML/i);
        assert.match(cmpTxt, /Berkshire/i);
        assert.doesNotMatch(cmpTxt, /undefined|NaN|\[object/);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'Desktop index comparator must have 0px overflow');

        // Live search filters rows in place without losing input focus.
        await page.focus('#idx-cmp-search');
        await page.fill('#idx-cmp-search', 'Berkshire');
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'idx-cmp-search', 'Search input must keep focus while filtering');
        const filteredRows = await page.locator('#idx-cmp-tbody tr').count();
        assert.equal(filteredRows, 1);

        // Switch tabs (Countries) and swap A <-> B.
        await page.click('[data-idx-cmptab="country"]');
        await page.fill('#idx-cmp-search', '');
        const countryTxt = await page.locator('#idx-cmp-tbody').innerText();
        assert.match(countryTxt, /Netherlands|United States/i);
        await page.click('#idx-cmp-swap');
        await page.waitForFunction(() => document.querySelector('#idx-cmp-a')?.value === 'sp500', { timeout: 10000 });
        assert.equal(await page.inputValue('#idx-cmp-b'), 'msci_world');

        // Direct bookmark URL opens straight to comparator.
        await page.goto(`${idxBase}/?onglet=reglages&compare=msci_world,sp500`);
        await page.waitForSelector('#idx-cmp-tbody tr', { state: 'visible', timeout: 10000 });
        assert.match(await page.locator('#index-detail-page').innerText(), /80\.0%/);

        // Direct bookmark URL opens active fund with monthly manager report history (entries, exits, Top 10).
        await page.goto(`${idxBase}/?onglet=reglages&indice=independance_europe_small`);
        await page.waitForSelector('#idx-fund-history-card .idx-reb-detail', { state: 'visible', timeout: 10000 });
        const fhTxt = await page.locator('#idx-fund-history-card').innerText();
        assert.match(fhTxt, /Bilfinger/i);
        assert.doesNotMatch(fhTxt, /undefined|NaN|\[object/);
        await page.click('[data-idx-fundtab="exits"]');
        assert.match(await page.locator('#idx-fund-history-card').innerText(), /Ipsos/i);
        await page.click('[data-idx-fundtab="top"]');
        assert.match(await page.locator('#idx-fund-history-card').innerText(), /GTT/i);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'Desktop active-fund history page must have 0px overflow');

        // Back button returns to Settings.
        await page.click('#idx-back');
        await page.waitForSelector('#indices-section .idx-card', { state: 'visible', timeout: 10000 });
        assert.doesNotMatch(page.url(), /indice=|compare=/);
        assert.deepEqual(errs, []);
      } finally {
        await ctx.close();
      }
    }

    // 2. Mobile (390x844): /app#reglages -> Index Data sheet -> MSCI World detail -> Comparator -> Active Fund history.
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'en-US' });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(`JS: ${e.message}`));
      page.on('console', (m) => m.type() === 'error' && errs.push(`Console: ${m.text()}`));
      try {
        await page.goto(`${idxBase}/app#reglages`);
        await page.waitForSelector('[data-rg-open="indices"]', { state: 'visible', timeout: 10000 });
        await page.click('[data-rg-open="indices"]');
        await page.waitForSelector('[data-m-idx-open="msci_world"]', { state: 'visible', timeout: 10000 });
        await page.click('[data-m-idx-open="msci_world"]');
        await page.waitForSelector('#m-idx-donuts #m-idx-lens-company', { state: 'visible', timeout: 10000 });

        const sheetTxt = await page.locator('.sheet').innerText();
        assert.match(sheetTxt, /MSCI World/);
        assert.match(sheetTxt, /Physical ETF/i);
        assert.match(sheetTxt, /Palantir/i);
        assert.doesNotMatch(sheetTxt, /undefined|NaN|\[object/);
        for (const cid of ['m-idx-lens-company', 'm-idx-lens-country', 'm-idx-lens-sector']) {
          const box = await page.locator(`#${cid}`).boundingBox();
          assert.ok(box && box.width > 80 && box.height > 80, `Mobile index donut #${cid} should be rendered`);
        }
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'Mobile index detail sheet must have 0px overflow');

        // Open Mobile Index Comparator from MSCI World detail sheet.
        await page.click('[data-m-idx-compare="msci_world"]');
        await page.waitForSelector('#m-idx-cmp-list .m-idx-cmp-item', { state: 'visible', timeout: 10000 });
        const mCmpTxt = await page.locator('.sheet').innerText();
        assert.match(mCmpTxt, /80\.0%/);
        assert.match(mCmpTxt, /ASML/i);
        assert.match(mCmpTxt, /Berkshire/i);
        assert.doesNotMatch(mCmpTxt, /undefined|NaN|\[object/);
        await page.click('[data-m-idx-cmptab="country"]');
        assert.match(await page.locator('#m-idx-cmp-list').innerText(), /Netherlands|United States/i);
        await page.click('[data-m-idx-cmp-swap]');
        await page.waitForFunction(() => document.querySelector('#m-idx-cmp-a')?.value === 'sp500', { timeout: 10000 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'Mobile index comparator sheet must have 0px overflow');

        // Back to all indices -> open Indépendance AM Europe Small -> verify monthly report diff on Mobile.
        await page.click('[data-m-idx-back]');
        await page.waitForSelector('[data-m-idx-open="independance_europe_small"]', { state: 'visible', timeout: 10000 });
        await page.click('[data-m-idx-open="independance_europe_small"]');
        await page.waitForSelector('#m-idx-fund-diff', { state: 'visible', timeout: 10000 });
        const mFundTxt = await page.locator('#m-idx-fund-diff').innerText();
        assert.match(mFundTxt, /Bilfinger/i);
        assert.match(mFundTxt, /Ipsos/i);
        assert.match(mFundTxt, /GTT/i);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'Mobile active-fund history sheet must have 0px overflow');
        assert.deepEqual(errs, []);
      } finally {
        await ctx.close();
      }
    }
  } finally {
    if (prevPeople !== undefined) process.env.PATRIMOINE_PEOPLE = prevPeople;
    await new Promise((r) => idxServer.close(r));
    fs.rmSync(testDir, { recursive: true, force: true });
  }
});







test('Écart de suivi des ETF : fiches ETF à cocher, période commune, ajout d’un ETF et reprise dans le backtest (site & appli)', async () => {
  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-td-e2e-'));
  writeSyntheticBacktest(path.join(testDir, 'backtest'));
  const world = JSON.parse(fs.readFileSync(path.join(testDir, 'backtest', 'msci_world.json'), 'utf8'));
  // Cours fictifs : MSCI World moins un écart annuel propre à chaque ISIN, depuis 2015 (EUNL : depuis
  // 2024). Les ETF du MSCI World Momentum n'ont pas de cours.
  const LAG = { IE0002XZSHO1: 0.3, FR0010342592: 0, IE00B4L5Y983: 0.15, LU1681043599: 0.35, FR001400U5Q4: 0.2, LU2655993207: 0.25, IE00BJ0KDQ92: 0.2, IE00BFY0GT14: 0.12, IE000BI8OT95: 0.1, IE00B4X9L533: 0.25 };
  // Fiches justETF fictives (encours en M€, frais) : 4 PEA et 4 hors PEA dans la liste du MSCI World.
  const INFO = {
    LU1681043599: ['Amundi MSCI World UCITS ETF Acc', 'CW8', 'Oui', '0,38', '6 100'], IE0002XZSHO1: ['iShares MSCI World Swap PEA', 'WPEA', 'Oui', '0,25', '2 400'],
    FR001400U5Q4: ['Amundi PEA Monde (MSCI World)', 'DCAM', 'Oui', '0,20', '1 800'], LU2655993207: ['Amundi MSCI World Swap II', 'EWLD', 'Oui', '0,25', '900'],
    IE00B4L5Y983: ['iShares Core MSCI World', 'EUNL', 'Non', '0,20', '110 000'], IE00BJ0KDQ92: ['Xtrackers MSCI World 1C', 'XDWD', 'Non', '0,12', '17 000'],
    IE00BFY0GT14: ['SPDR MSCI World', 'SPPW', 'Non', '0,12', '12 000'], IE000BI8OT95: ['Amundi Core MSCI World', 'MWRD', 'Non', '0,12', '9 000'],
    IE00B4X9L533: ['HSBC MSCI World', 'HMWO', 'Non', '0,15', '11 000'], FR0010342592: ['Amundi Nasdaq-100 Daily 2x', 'LQQ', 'Oui', '0,60', '1 200'],
  };
  const NAMES = { IE00B4X9L533: 'HSBC MSCI World' };
  const fetchHistory = async (symbol) => {
    const isin = String(symbol).replace(/^TD|\.PA$/g, '');
    if (!(isin in LAG)) return [];
    const from = isin === 'IE00B4L5Y983' ? '2024-01-02' : '2015-01-02';
    const i0 = world.dates.findIndex((d) => d >= from);
    const t0 = Date.parse(world.dates[i0]);
    return world.dates.slice(i0).map((date, j) => ({ date, price: world.levels[i0 + j] * (1 - LAG[isin] / 100) ** ((Date.parse(date) - t0) / (365.25 * 86400000)) }));
  };
  const etfFetchText = async (url) => {
    const isin = /isin=([A-Z0-9]{12})/.exec(url)?.[1];
    const x = INFO[isin];
    if (!x) return null;
    return `<h1>${x[0]}</h1><div>Ticker</div><div>${x[1]}</div><div>Éligible au PEA</div><div>${x[2]}</div><div>Frais totaux sur encours (TER)</div><div>${x[3]}% p.a.</div><div>Taille du fonds</div><div>EUR ${x[4]} M</div><div>Politique de distribution</div><div>Capitalisation</div>`;
  };
  const tdServer = createAppServer({
    patrimoineDb: path.join(testDir, 'p.db'), dataDir: testDir, access: null,
    computeLens: async (b) => demoCompute(b), pushSend: async () => {}, mailSend: async () => {},
    // Pas de rafraîchissement des cours : les lignes gardent leur ISIN sans code de cotation (recherche par ISIN ci-dessous).
    fetchQuotes: async () => [],
    fetchHistory, etfFetchText, searchIsin: async (isin) => ({ symbol: `TD${isin}.PA`, name: NAMES[isin] || null }),
    updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } },
  });
  await new Promise((r) => tdServer.listen(0, '127.0.0.1', r));
  const tdBase = `http://127.0.0.1:${tdServer.address().port}`;
  const post = (url, body) => fetch(tdBase + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  await post('/api/patrimoine-import', demo.data);
  await post('/api/patrimoine/preferences', { lang: 'en' });
  const pressed = (page, sel) => page.locator(`${sel} .td-card[aria-pressed="true"]`).count();
  try {
    // 1. Site : panneau d'une ligne → « Écart à son indice » → volet léger : cette ligne seule, sans
    // la composition de l'indice ; la comparaison sur demande ; retour à la ligne.
    {
      const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: 'dark', locale: 'en-US', timezoneId: 'Europe/Paris' });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      await ctx.route('**/api/compute', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(demoCompute(route.request().postDataJSON())) }));
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(`JS: ${e.message}`));
      page.on('console', (m) => m.type() === 'error' && errs.push(`Console: ${m.text()}`));
      const idxCalls = [];
      page.on('request', (r) => /\/api\/indices\/[a-z0-9_]+(\?|$)/.test(new URL(r.url()).pathname + new URL(r.url()).search) && !/\/tracking/.test(r.url()) && idxCalls.push(r.url()));
      try {
        await page.goto(`${tdBase}/?onglet=positions`);
        await page.waitForSelector('tr[data-pos-open]', { state: 'visible', timeout: 15000 });
        await page.locator('tr[data-pos-open]', { hasText: 'iShares MSCI World Swap PEA' }).first().click();
        await page.click('[data-td-measure="msci_world"]');
        const panel = page.locator('#td-panel');
        await page.waitForSelector('#td-panel .td-kpis-3', { state: 'visible', timeout: 15000 });
        // Vue d'une ligne : ticker face à l'indice, 3 chiffres, courbe, pas de fiches à cocher.
        assert.match(await page.locator('#pos-drawer-title').innerText(), /Gap vs its index[\s\S]*MSCI World/);
        assert.match(await panel.locator('.td-focus-h').innerText(), /WPEA vs MSCI World/);
        assert.match(await panel.locator('.td-kpis').innerText(), /Gap per year[\s\S]*−0\.3\d\s%[\s\S]*Fees[\s\S]*0\.25\s%[\s\S]*Beyond fees/i);
        assert.equal(await panel.locator('.td-card').count(), 0);
        assert.ok(await page.locator('#td-chart').count());
        assert.match(await panel.innerText(), /smoothed/);
        assert.deepEqual(idxCalls, [], 'pas de fiche d’indice (composition) chargée');
        assert.doesNotMatch(await panel.innerText(), /undefined|NaN|\[object/);
        await shot(page, 'desktop-tracking-difference');
        if (SHOTS) await page.locator('#pos-drawer').screenshot({ path: path.join(SHOTS, 'desktop-tracking-focus.png') });
        // « Comparer à d'autres ETF » : fiches de l'indice, ma ligne cochée, date de premier cours.
        await panel.locator('[data-td-compare]').click();
        await page.waitForSelector('#td-panel .td-card', { state: 'visible', timeout: 15000 });
        const txt = await panel.innerText();
        assert.match(await page.locator('#pos-drawer-title').innerText(), /ETFs tracking this index/);
        assert.match(txt, /‹ Only WPEA/);
        assert.match(txt, /IE0002XZSHO1/);
        assert.match(txt, /€2\.4bn/);
        assert.match(await panel.locator('.td-card', { hasText: 'WPEA' }).innerText(), /\d €/, 'prix de la part avec sa devise');
        assert.match(await panel.locator('.td-card', { hasText: 'WPEA' }).innerText(), /since 01\/2015/, 'date du premier cours');
        assert.match(await panel.locator('.td-card', { hasText: 'EUNL' }).innerText(), /since 01\/2024/);
        assert.match(txt, /Mine/);
        assert.doesNotMatch(txt, /Nasdaq-100 Daily 2x|×2/);
        assert.match(txt, /PEA eligible/i);
        assert.match(txt, /Not PEA eligible/i);
        assert.equal(await pressed(page, '#td-panel'), 1);
        // Ma ligne (WPEA), puis les 3 plus gros PEA (CW8, DCAM, EWLD) et hors PEA (EUNL, XDWD, SPPW) ;
        // MWRD (4e hors PEA) reste à ajouter. LWLD n'a pas de cours ici : pas de fiche.
        for (const t of ['CW8', 'DCAM', 'EWLD', 'EUNL', 'XDWD', 'SPPW']) assert.equal(await panel.locator(`.td-card .td-tk:text-is("${t}")`).count(), 1, t);
        assert.equal(await panel.locator('.td-card .td-tk:text-is("LWLD")').count(), 0);
        assert.equal(await panel.locator('.td-card .td-tk:text-is("MWRD")').count(), 0);
        // Deux ETF : tableau sur la plus longue période commune (EUNL : depuis 2024).
        await panel.locator('.td-card', { hasText: 'EUNL' }).click();
        await page.waitForFunction(() => document.querySelectorAll('#td-panel .td-sum tbody tr').length === 2, { timeout: 15000 });
        assert.match(await panel.locator('.td-period').innerText(), /2024/, 'plus longue période commune : depuis le lancement d’EUNL');
        const sum = await panel.locator('.td-sum').innerText();
        assert.match(sum, /Total gap/i);
        assert.match(sum, /Beyond fees/i);
        assert.match(await panel.locator('.td-sum tbody tr', { hasText: 'WPEA' }).innerText(), /−0\.3\d\s%/, 'écart annuel ≈ −0,3 % (moins bien que l’indice)');
        assert.match(await panel.locator('.td-sum tbody tr', { hasText: 'WPEA' }).innerText(), /−0\.0\d\s%|−0\.1\d\s%/, 'hors frais ≈ −0,05 %');
        if (SHOTS) await page.locator('#pos-drawer').screenshot({ path: path.join(SHOTS, 'desktop-tracking-compare.png') });
        // Ajouter un ETF de la liste (MWRD) depuis la fenêtre d'ajout : épinglé et coché.
        await panel.locator('[data-td-picker]').click();
        await page.waitForSelector('#td-panel .td-picker', { state: 'visible' });
        await page.fill('#td-panel [data-td-query]', 'amundi core');
        assert.equal(await panel.locator('.td-pk-row:visible').count(), 1);
        await panel.locator('[data-td-add-isin="IE000BI8OT95"]').click();
        await page.waitForFunction(() => document.querySelector('#td-panel .td-card[data-td-toggle="IE000BI8OT95"][aria-pressed="true"]'), { timeout: 15000 });
        // Clé de contrôle fausse, puis ETF non UCITS : refusés.
        await panel.locator('[data-td-picker]').click();
        await page.fill('#td-panel [name="td-isin"]', 'IE00B4X9L534');
        await page.click('#td-panel .td-add button');
        await page.waitForSelector('#td-panel .td-err', { state: 'visible', timeout: 15000 });
        await page.fill('#td-panel [name="td-isin"]', 'US9220427424');
        await page.click('#td-panel .td-add button');
        await page.waitForFunction(() => /UCITS/.test(document.querySelector('#td-panel .td-err')?.innerText || ''), { timeout: 15000 });
        for (let k = 0; k < 2; k++) {
          const refused = errs.findIndex((e) => / 400 /.test(e));
          if (refused >= 0) errs.splice(refused, 1);
        }
        // ISIN hors liste, nom repris de la fiche.
        await page.fill('#td-panel [name="td-isin"]', 'ie00b4x9l533');
        await page.click('#td-panel .td-add button');
        await page.waitForFunction(() => document.querySelector('#td-panel .td-card[data-td-toggle="IE00B4X9L533"][aria-pressed="true"]'), { timeout: 15000 });
        assert.match(await panel.locator('.td-card', { hasText: 'HMWO' }).innerText(), /HSBC MSCI World/);
        // « Utiliser dans le backtest » (détail par période) : enregistré dans les réglages du profil.
        await panel.locator('.td-more summary').first().click();
        await panel.locator('.td-more tbody tr', { hasText: 'WPEA' }).locator('[data-td-use]').click();
        await page.waitForSelector('#td-panel .td-info', { state: 'visible' });
        await waitUntil(page, async () => {
          const r = await fetch('/api/patrimoine/alice').then((x) => x.json());
          return Math.abs((r.settings.backtestTd || {})['msci_world|1'] - 0.3) < 0.02;
        }, null, { timeout: 10000 });
        // Retirer l'ISIN ajouté (×).
        await panel.locator('[data-td-remove="IE00B4X9L533"]').click();
        await page.waitForFunction(() => !/HMWO/.test(document.querySelector('#td-panel')?.innerText || ''), { timeout: 15000 });
        // « ‹ WPEA seulement » : retour à la vue de la ligne ; « ‹ <ligne> » : retour au volet de la ligne.
        await panel.locator('[data-td-focus]').click();
        await page.waitForSelector('#td-panel .td-kpis-3', { state: 'visible', timeout: 15000 });
        assert.match(await panel.locator('.td-use-btn, .td-used').first().innerText(), /In the backtest/);
        await page.click('[data-td-drawer-back]');
        await page.waitForSelector('[data-td-measure="msci_world"]', { state: 'visible' });
        assert.deepEqual(idxCalls, [], 'toujours pas de fiche d’indice chargée');
        // « Comparer des ETF » de la liste des indices : volet, la liste reste derrière.
        await page.goto(`${tdBase}/?onglet=reglages&indice=msci_world`);
        await page.waitForSelector('#idx-back', { state: 'visible', timeout: 15000 });
        await page.click('#idx-back');
        await page.waitForSelector('#idx-td-pick', { state: 'visible' });
        await page.click('#idx-td-pick');
        // MSCI World ×2 : la ligne ×2, face à l'indice ×2 quotidien reconstitué.
        await page.click('[data-idx-td-open="msci_world_x2"]');
        await page.waitForFunction(() => /Nasdaq-100 Daily 2x/.test(document.querySelector('#td-panel')?.innerText || ''), { timeout: 15000 });
        assert.match(await panel.innerText(), /×2 daily \(rebuilt from the MSCI World net/);
        assert.equal(await pressed(page, '#td-panel'), 1);
        assert.equal(await page.locator('#index-detail-page').isVisible().catch(() => false), false, 'on reste sur la liste des indices');
        await page.click('#pos-drawer-close');
        await page.waitForSelector('#pos-drawer', { state: 'hidden' });
        await page.click('[data-idx-td-open="msci_world_momentum"]');
        await page.waitForFunction(() => /No price history for the ETFs of this index yet/.test(document.querySelector('#td-panel')?.innerText || ''), { timeout: 15000 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'pas de débordement horizontal');
        // Fiche d'un indice : rien chargé à l'ouverture ; « ETF qui répliquent » ouvre le volet.
        const tdCalls = [];
        page.on('request', (r) => /\/tracking(\?|$)/.test(r.url()) && tdCalls.push(r.url()));
        await page.goto(`${tdBase}/?onglet=reglages&indice=msci_world`);
        await page.waitForSelector('.idx-page-actions #idx-td-toggle', { state: 'visible', timeout: 15000 });
        assert.equal(tdCalls.length, 0, 'pas de chargement des ETF à l’ouverture de la fiche');
        await page.click('#idx-td-toggle');
        await page.waitForSelector('#td-panel .td-kpis', { state: 'visible', timeout: 15000 });
        assert.equal(await page.locator('[data-td-drawer-back]').count(), 0);
        // Fonds actif : pas de bouton.
        await page.goto(`${tdBase}/?onglet=reglages&indice=independance_europe_small`);
        await page.waitForSelector('.idx-page-actions #idx-sync-btn', { state: 'visible', timeout: 15000 });
        assert.equal(await page.locator('#idx-td-toggle').count(), 0);
        assert.deepEqual(errs, []);
      } finally {
        await ctx.close();
      }
    }
    // 2. Appli : liste des indices → « Comparer des ETF » → MSCI World (panneau à part) ; ligne du portefeuille.
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'en-US', timezoneId: 'Europe/Paris' });
      await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      await ctx.route('**/api/compute', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(demoCompute(route.request().postDataJSON())) }));
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(`JS: ${e.message}`));
      page.on('console', (m) => m.type() === 'error' && errs.push(`Console: ${m.text()}`));
      page.on('response', (r) => r.status() >= 400 && errs.push(`${r.status()} ${r.url()}`));
      try {
        await page.goto(`${tdBase}/app#reglages`);
        await page.waitForSelector('[data-rg-open="indices"]', { state: 'visible', timeout: 10000 });
        await page.click('[data-rg-open="indices"]');
        await page.waitForSelector('[data-m-td-pick]', { state: 'visible', timeout: 10000 });
        await page.click('[data-m-td-pick]');
        await page.click('[data-m-td-open="msci_world"]');
        const panel = page.locator('#m-td-panel');
        await page.waitForSelector('#m-td-panel .td-kpis', { state: 'visible', timeout: 15000 });
        const txt = await panel.innerText();
        assert.match(txt, /WPEA/);
        assert.match(txt, /−0\.3\d\s%/);
        assert.match(txt, /since 01\/2015/);
        assert.match(await panel.textContent(), /In the backtest/, 'réglage enregistré depuis le site');
        assert.equal(await pressed(page, '#m-td-panel'), 1);
        assert.ok(await page.locator('#td-chart').count());
        await shot(page, 'mobile-tracking-difference');
        // Sélectionner un deuxième ETF : tableau.
        await panel.locator('.td-card', { hasText: 'EUNL' }).click();
        await page.waitForSelector('#m-td-panel .td-sum', { state: 'visible', timeout: 15000 });
        assert.equal(await pressed(page, '#m-td-panel'), 2);
        assert.doesNotMatch(await panel.innerText(), /undefined|NaN|\[object/);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'pas de débordement horizontal (mobile)');
        // « ‹ Indices » : retour à la liste des indices.
        await page.click('[data-m-td-back]');
        await page.waitForSelector('[data-m-idx-open="msci_usa"]', { state: 'visible', timeout: 10000 });
        // Fiche d'un indice : le bouton ouvre le panneau à part, « ‹ MSCI USA » y ramène.
        await page.click('[data-m-idx-open="msci_usa"]');
        await page.waitForSelector('[data-m-idx-td]', { state: 'visible', timeout: 15000 });
        assert.equal(await page.locator('#m-td-panel').count(), 0);
        await page.click('[data-m-idx-td]');
        await page.waitForSelector('#m-td-panel', { state: 'visible', timeout: 15000 });
        await page.click('[data-m-td-back]');
        await page.waitForSelector('[data-m-idx-td]', { state: 'visible', timeout: 15000 });
        // Ligne du portefeuille : « Écart à son indice » → cette ligne seule, retour à la ligne.
        await page.goto(`${tdBase}/app#portefeuille`);
        await page.locator('[data-pf-pos]', { hasText: 'iShares MSCI World Swap PEA' }).first().click();
        await page.waitForSelector('[data-m-td-measure="msci_world"]', { state: 'visible', timeout: 10000 });
        await page.click('[data-m-td-measure="msci_world"]');
        await page.waitForSelector('#m-td-panel .td-kpis-3', { state: 'visible', timeout: 15000 });
        assert.match(await panel.locator('.td-focus-h').innerText(), /WPEA vs MSCI World/);
        assert.equal(await panel.locator('.td-card').count(), 0);
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'mobile-tracking-focus.png') });
        await panel.locator('[data-td-compare]').click();
        await page.waitForSelector('#m-td-panel .td-card', { state: 'visible', timeout: 15000 });
        await page.click('[data-m-td-back]');
        await page.waitForSelector('[data-m-td-measure="msci_world"]', { state: 'visible', timeout: 10000 });
        assert.deepEqual(errs, []);
      } finally {
        await ctx.close();
      }
    }
  } finally {
    await new Promise((r) => tdServer.close(r));
    fs.rmSync(testDir, { recursive: true, force: true });
  }
});

test('site & appli : cible dans le temps (programmer un changement à un âge, étiquette, panneau mobile)', async () => {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1, colorScheme: 'dark', locale: 'en-US', timezoneId: 'Europe/Paris' });
  await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await context.route('**/api/compute', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(demoCompute(route.request().postDataJSON())) }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`Erreur JavaScript : ${e.message}`));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  const mobile = await openApp();
  try {
    await page.goto(`${base}/patrimoine`);
    await page.waitForSelector('#hero-total', { state: 'visible' });
    await page.click('#tabs [data-group="allocation"]');
    await page.waitForSelector('#plan-card [data-plan-new]', { state: 'visible' });
    await page.click('#plan-card [data-plan-new]');
    await page.waitForSelector('.plan-editor');
    await page.fill('[data-plan-field="age"]', '40');
    assert.match(await page.locator('[data-plan-when]').innerText(), /September/);
    const wx = (field) => page.locator(`[data-plan-line="pocket|World x2"][data-plan-field="${field}"]`);
    await wx('pct').fill('10');
    await wx('min').fill('7');
    await wx('max').fill('13');
    // Total à 95 % : signalé, puis 100 % une fois les 5 points reportés.
    assert.match(await page.locator('[data-plan-sum="pocket"]').innerText(), /95/);
    await page.locator('[data-plan-line="pocket|MSCI World"][data-plan-field="pct"]').fill('45');
    assert.match(await page.locator('[data-plan-sum="pocket"]').innerText(), /100/);
    await page.click('[data-plan-save]');
    await page.waitForSelector('#plan-card .plan-item');
    assert.match(await page.locator('#plan-card .plan-item').innerText(), /World x2.*15 → 10\s?%/s);
    assert.match(await page.locator('#tab-allocation').innerText(), /→ 10\s?% · Sept? 2034/);
    await waitUntil(page, async (u) => (await (await fetch(u)).json()).targetPlan?.length === 1, `${base}/api/patrimoine/alice`);
    const saved = await (await fetch(`${base}/api/patrimoine/alice`)).json();
    assert.equal(saved.targetPlan[0].age, 40);
    assert.deepEqual(saved.targetPlan[0].changes.find((c) => c.name === 'World x2'), { kind: 'pocket', name: 'World x2', pct: 10, min: 7, max: 13 });
    // La cible actuelle ne change pas avant la date.
    assert.equal(saved.targets.find((t) => t.name === 'World x2').pct, 15);
    await page.click('.plan-chart-box summary');
    await page.waitForSelector('.plan-canvas canvas');
    await shot(page, 'site--target-plan');
    assert.deepEqual(errors, []);

    // Appli : étiquette sur la ligne, panneau avec la liste et le graphique, suppression en deux appuis.
    const m = mobile.page;
    await m.goto(`${base}/app#allocation`);
    await m.waitForSelector('#main .screen');
    await m.click('[data-kind="pocket"]');
    await m.waitForSelector('.alloc-item .plan-tag');
    assert.ok((await m.locator('.alloc-item .plan-tag').allInnerTexts()).some((t) => /→ 10\s?%/.test(t)));
    await m.click('[data-plan-open]');
    await m.waitForSelector('.sheet.open .plan-item');
    await m.waitForSelector('.sheet canvas#m-plan-chart-pocket');
    await shot(m, 'app--target-plan');
    await m.click('.sheet [data-plan-del="0"]');
    await m.click('.sheet [data-plan-del="0"]');
    await m.waitForSelector('.sheet .plan-empty');
    await waitUntil(m, async (u) => (await (await fetch(u)).json()).targetPlan?.length === 0, `${base}/api/patrimoine/alice`);
    assert.deepEqual(mobile.errors, []);
  } finally {
    await context.close();
    await mobile.context.close();
  }
});

test('Fiscalité ouverte directement (site & appli) : les cours enregistrés sont chargés, comme dans l’onglet Performance', async () => {
  const { context, page, errors } = await openApp();
  const isPrices = (r) => /\/api\/patrimoine\/[^/]+\/prices$/.test(new URL(r.url()).pathname) && r.ok();
  try {
    let loaded = page.waitForResponse(isPrices, { timeout: 10000 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${base}/patrimoine`);
    await page.waitForSelector('#hero-total', { state: 'visible' });
    await page.evaluate(() => document.querySelector('#subtabs [data-tab="fiscalite"]').click());
    await loaded;
    loaded = page.waitForResponse(isPrices, { timeout: 10000 });
    await page.setViewportSize(PHONE);
    await page.goto(`${base}/app`);
    await goTo(page, 'portefeuille');
    await page.click('[data-pf-sub="tax"]');
    await loaded;
    await page.waitForSelector('#main .tax-zero', { state: 'visible', timeout: 10000 });
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
