// Session fermée à distance (téléphone perdu, mot de passe changé) : l'appli mobile efface la copie
// gardée pour le hors ligne dès que le serveur la refuse, et n'affiche plus rien en mode avion.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';

import { createAppServer } from '../../src/server.js';
import { waitUntil } from './wait.js';

const PASSWORD = 'strong-master-password';

test('session fermée à distance : copie hors ligne effacée à la prochaine ouverture', async () => {
  const server = createAppServer({
    patrimoineDb: ':memory:', access: null, fetchQuotes: async () => [], fetchHistory: async () => [], pushSend: async () => {},
    authConfig: { password: PASSWORD, passwordHash: null, disabled: false, sessionDays: 30 },
    updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const store = await server.patrimoineStore();
  store.createPerson({ name: 'Alex' });
  store.write(store.defaultPerson(), 'positions', [{ envelope: 'Livret', label: 'Livret A', assetClass: 'Liquidités', scope: 'securite', value: 12345 }]);
  const post = (url, body, headers = {}) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'fr-FR', isMobile: true, hasTouch: true });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const copies = () => page.evaluate(async () => ({
      storage: Object.keys(localStorage).filter((k) => k === 'patrimoine-app-people' || k.startsWith('patrimoine-app-data-')),
      api: (await caches.has('wealth-lens-app-api-v1')) ? (await (await caches.open('wealth-lens-app-api-v1')).keys()).length : 0,
    }));
    await page.goto(`${base}/login?next=/app`);
    await page.fill('#login-password', PASSWORD);
    await page.click('#login-submit');
    await page.waitForURL(/\/app/);
    await page.waitForFunction(() => /12\s345/.test(document.body.innerText));
    // Deuxième ouverture : la page et les réponses passent par le service worker.
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.reload();
    await page.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('patrimoine-app-data-')));
    await waitUntil(page, async () => (await (await caches.open('wealth-lens-app-api-v1')).keys()).length > 0);

    // Hors ligne avec une session ouverte : la copie s'affiche toujours.
    await context.setOffline(true);
    await page.reload();
    await page.waitForFunction(() => /12\s345/.test(document.body.innerText));
    await context.setOffline(false);

    // Un autre appareil ferme toutes les sessions.
    const other = (await post('/api/auth/login', { password: PASSWORD })).headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    assert.equal((await post('/api/auth/sessions/revoke', { others: true }, { Cookie: other })).status, 200);
    // De retour en ligne, l'appli recharge ses données d'elle-même : refusée, elle peut partir vers /login
    // avant cette ouverture et l'interrompre. Les deux chemins doivent mener à /login, copie effacée.
    await page.goto(`${base}/app`).catch((e) => {
      if (!/ERR_ABORTED|interrupted by another navigation/.test(e.message)) throw e;
    });
    await page.waitForURL(/\/login/);
    await page.waitForFunction(() => document.readyState === 'complete');
    await waitUntil(page, async () => !(await caches.has('wealth-lens-app-api-v1')) || !(await (await caches.open('wealth-lens-app-api-v1')).keys()).length);
    assert.deepEqual(await copies(), { storage: [], api: 0 });

    // En mode avion, plus aucun montant.
    await context.setOffline(true);
    await page.goto(`${base}/app`).catch(() => {});
    await page.waitForTimeout(1500);
    assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /12\s345/);
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
});
