// Audit (manual tool): renders every desktop tab and mobile screen/sheet in a chosen language
// and prints visible strings that look like the other language. Usage: node test/browser/i18n-audit.mjs fr
import '../people.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createAppServer } from '../../src/server.js';
import { demoCompute, demoData, demoQuotes, seedDemoBudget } from './demo-data.js';
import { writeSyntheticBacktest } from '../helpers/synthetic-datasets.js';

const LANG = process.argv[2] || 'fr';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-audit-'));
writeSyntheticBacktest(path.join(dir, 'backtest'));
const demo = demoData();
const server = createAppServer({ patrimoineDb: path.join(dir, 'p.db'), dataDir: dir, computeLens: async (b) => demoCompute(b), fetchQuotes: demoQuotes(demo.quotes), fetchHistory: async () => [], pushSend: async () => {}, mailSend: async () => {}, access: null, updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } } });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const post = (u, b) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
await post('/api/patrimoine-import', demo.data);
await post('/api/patrimoine/alice/refresh-prices', {});
await seedDemoBudget(server);
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});

const EN = /\b(the|and|of|to|your|you|with|for|from|new|add|edit|delete|save|cancel|this|that|is|are|be|by|not|all|show|hide|open|close|loading|load|update|updated|settings|task|tasks|last|next|set|select|choose|enter|none|per|each|when|will|can|has|have|more|less|than|only|account|accounts|amount|month|months|year|years|day|days|week|monthly|yearly|current|since|between|about|synced|done|pending|view|history|rate|return|returns|loss|buy|sell|deposit|withdrawal|spending|income|expenses|goal|goals|target|price|share|shares|fund|funds|search|filter|import|export|no|yes|or|at|in|on|it|as|if|out|up|off|back|before|after|today|yesterday|ago|left|right|change|refresh|retry|error|failed|unknown|other|weight|holdings|companies|countries|sectors|start|end|chart|table|link|unlink|copy|copied|apply|rules|rule|category|categories|envelope|merchant|subscription|subscriptions|transaction|transactions|label|create|remove|keep|reset|undo|title|name|note|notes|tax|fees|cash|equity|equities|bonds|net|worth|total|average|max|min|drag|drop|click|tap|here|see|use|using|used|make|run|running|connect|connected|bank|banks|sync|via|e\.g\.)\b/i;
const FR = /[éèêàùçôîâ]|\b(le|la|les|des|du|une|un|et|pour|avec|sur|dans|par|aucun|aucune|tous|toutes|mois|ans|jour|jours|semaine)\b/i;

async function collect(page) {
  return page.evaluate(() => {
    const out = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      const p = n.parentElement;
      if (!p || p.closest('script,style,noscript,svg,code,pre,[data-no-i18n]')) continue;
      const s = n.textContent.replace(/\s+/g, ' ').trim();
      if (s.length > 1) out.push(s);
    }
    for (const el of document.querySelectorAll('[placeholder],[title],[aria-label]')) {
      for (const a of ['placeholder', 'title', 'aria-label']) {
        const v = el.getAttribute(a);
        if (v && v.trim().length > 1) out.push(`@${a}: ${v.trim()}`);
      }
    }
    for (const o of document.querySelectorAll('option')) out.push(o.textContent.trim());
    return out;
  });
}

const found = new Map();
function scan(where, strings) {
  for (const s of strings) {
    const looksOther = LANG === 'fr' ? EN.test(s) && !FR.test(s) : FR.test(s);
    if (!looksOther) continue;
    if (!found.has(s)) found.set(s, new Set());
    found.get(s).add(where);
  }
}
const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 200))));

async function ctx(mobile) {
  const c = await browser.newContext(mobile ? { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, locale: 'fr-FR' } : { viewport: { width: 1400, height: 900 }, locale: 'fr-FR' });
  await c.addInitScript((l) => localStorage.setItem('wealth-lens-lang', l), LANG);
  await c.route((u) => u.hostname !== '127.0.0.1', (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await c.route('**/api/compute', async (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(demoCompute(r.request().postDataJSON())) }));
  return c;
}

// Desktop
{
  const c = await ctx(false);
  const page = await c.newPage();
  page.on('pageerror', (e) => console.error('pageerror', e.message));
  const tabs = ['synthese', 'allocation', 'analyse', 'rebalances', 'positions', 'mouvements', 'performance', 'fiscalite', 'objectifs', 'projection', 'rente', 'backtest', 'conseils', 'reglages', 'budget-overview', 'budget-flux', 'budget-ops', 'budget-abos', 'budget-envelopes', 'budget-rules'];
  for (const tab of tabs) {
    await page.goto(`${base}/?onglet=${tab}`);
    await page.waitForTimeout(1500);
    await settle(page);
    scan(`desktop:${tab}`, await collect(page));
    // open every button that opens a dialog/drawer, then close
    const btns = await page.$$eval('#tab-' + tab + ' button:not([disabled])', (els) => els.filter((e) => e.offsetParent).length).catch(() => 0);
    for (let i = 0; i < Math.min(btns, 40); i++) {
      const b = page.locator('#tab-' + tab + ' button:not([disabled])').filter({ visible: true }).nth(i);
      if (!(await b.count())) break;
      const txt = (await b.innerText().catch(() => '')).toLowerCase();
      if (/supprimer|delete|effacer|réinitialiser|reset|déconnexion|logout|sign out|revoke|révoquer|sync|synchron|actualiser|refresh|import|restaurer/i.test(txt)) continue;
      page.once('dialog', (d) => d.dismiss().catch(() => {}));
      await b.click({ timeout: 1500 }).catch(() => {});
      await page.waitForTimeout(250);
      scan(`desktop:${tab}:btn(${txt.slice(0, 30)})`, await collect(page));
      await page.keyboard.press('Escape').catch(() => {});
      for (const cl of await page.locator('dialog[open] [data-close], dialog[open] .close, .drawer.open .close').all()) await cl.click({ timeout: 500 }).catch(() => {});
    }
  }
  await c.close();
}

// Mobile
{
  const c = await ctx(true);
  const page = await c.newPage();
  page.on('pageerror', (e) => console.error('pageerror', e.message));
  await page.goto(`${base}/app`);
  await page.waitForSelector('#main .screen');
  const SCREENS = [['synthese'], ['allocation', 'data-kind', ['class', 'pocket', 'bond', 'lens']], ['portefeuille', 'data-pf-sub', ['positions', 'mouvements', 'perf', 'tax']], ['budget', 'data-bg-sub', ['synthese', 'ops', 'abos', 'envelopes']], ['avenir', 'data-av-sub', ['objectifs', 'projection', 'rente', 'backtest']], ['conseils'], ['reglages']];
  const OPENERS = ['data-row', 'data-open', 'data-today', 'data-bg-tx', 'data-bg-newtx', 'data-bg-newenv', 'data-bg-newrec', 'data-bg-rec-open', 'data-av-goal', 'data-av-newgoal', 'data-av-params', 'data-av-mcparams', 'data-todo-new', 'data-todo-edit', 'data-note-new', 'data-note-edit', 'data-pe-row', 'data-pf-pos', 'data-pf-newmv', 'data-pf-cash', 'data-pf-mv', 'data-rg-open', 'data-rg-account', 'data-bt-strat', 'data-bt-params'];
  for (const [route, attr, subs = [null]] of SCREENS) {
    await page.evaluate((r) => { location.hash = r; }, route);
    await page.waitForTimeout(600);
    for (const sub of subs) {
      if (sub) { await page.locator(`#main [${attr}="${sub}"]`).first().click().catch(() => {}); }
      await page.waitForTimeout(1200);
      const label = `mobile:${route}${sub ? '-' + sub : ''}`;
      scan(label, await collect(page));
      for (const a of OPENERS) {
        const values = await page.$$eval(`#main [${a}]`, (els, at) => [...new Set(els.map((e) => e.getAttribute(at)))], a);
        for (const v of values.slice(0, 12)) {
          const t = page.locator(`#main [${a}="${v}"]`).first();
          if (!(await t.count()) || !(await t.isVisible())) continue;
          await t.click().catch(() => {});
          const ok = await page.waitForSelector('.sheet.open', { timeout: 1500 }).catch(() => null);
          if (!ok) continue;
          await settle(page);
          scan(`${label}:${a}=${v}`, await collect(page));
          await page.goBack();
          await page.waitForSelector('.sheet', { state: 'detached', timeout: 2000 }).catch(() => {});
          await settle(page);
        }
      }
    }
  }
  await c.close();
}
// Login page
{
  const c = await ctx(false);
  const page = await c.newPage();
  await page.goto(`${base}/login`);
  await page.waitForTimeout(500);
  scan('login', await collect(page));
  await c.close();
}

await browser.close();
server.close();
fs.rmSync(dir, { recursive: true, force: true });
const rows = [...found].sort((a, b) => a[0].localeCompare(b[0]));
for (const [s, w] of rows) console.log(`${JSON.stringify(s)}  <-  ${[...w].slice(0, 3).join(' | ')}`);
console.error(`\n${rows.length} suspicious strings`);
