// Generates clean, privacy-free English dark-mode screenshots for README.md / README.fr.md
// into docs/screenshots/ using synthetic demo data and headless Chromium.
//
// Run: CHROME_PATH=/usr/bin/google-chrome node test/browser/capture-readme-shots.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { createAppServer } from '../../src/server.js';
import { demoCompute, demoData, demoQuotes, seedDemoRebalances } from './demo-data.js';
import { writeSyntheticBacktest } from '../helpers/synthetic-datasets.js';

const OUT_DIR = path.resolve(import.meta.dirname, '../../docs/screenshots');
fs.mkdirSync(OUT_DIR, { recursive: true });

function buildEnglishDemo(now = new Date()) {
  const { data, quotes, total } = demoData(now);
  const src = data.people.alice;

  // Replace French demo strings with clean English labels for public screenshots.
  const renameLabel = (s) => ({
    'SCPI Pierre Démo': 'European REIT Fund',
    'Fonds euros': 'Euro Guaranteed Fund',
    'Espèces PEA': 'Equity Account Cash',
    'Livret A': 'Emergency Savings',
    'Compte courant': 'Checking Account',
    'Livret voyage': 'Travel Savings',
    'Court terme': 'Short-Term Bonds',
    'Liquidités': 'Cash',
    'Précaution': 'Emergency Fund',
    'Projet voyage': 'Travel Goal',
  }[s] || s);

  const renameEnv = (s) => ({
    'Assurance-vie': 'Life Insurance',
    'Livret A': 'Emergency Savings',
    'Compte courant': 'Checking Account',
    'Livret Voyage': 'Travel Savings',
  }[s] || s);

  src.positions = src.positions.map((p) => ({
    ...p,
    envelope: renameEnv(p.envelope),
    label: renameLabel(p.label),
    pocket: renameLabel(p.pocket),
  }));
  src.movements = src.movements.map((m) => ({
    ...m,
    envelope: renameEnv(m.envelope),
    label: renameLabel(m.label),
    note: m.note === 'Position de départ' ? 'Opening position' : m.note,
  }));
  src.accounts = src.accounts.map((a) => ({
    ...a,
    name: renameEnv(a.name),
  }));
  src.todos = [
    { text: 'Invest monthly DCA contribution into PEA', amount: 1500, due: src.todos[0].due, done: false },
    { text: 'Top up Europe Small sleeve', amount: 800, due: null, done: false },
    { text: 'Verify annual fee statement', amount: null, due: null, done: true },
  ];
  src.notes = [
    { title: 'Leverage guardrail', body: 'Keep World 2x between 11% and 19% of the equity sleeve. Trim back to MSCI World above 19%.' },
  ];
  src.goals = [
    { ...src.goals[0], name: 'Japan Trip' },
  ];

  const englishData = { version: 1, people: { alex: src } };
  return { data: englishData, quotes, total };
}

async function seedEnglishBudget(server, now = new Date()) {
  const budget = await server.patrimoineBudget();
  const bStore = budget.store;
  const engine = budget.engine;
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const curY = today.getUTCFullYear();
  const curM = today.getUTCMonth() + 1;
  const ym = (offset) => {
    const idx = curY * 12 + (curM - 1) + offset;
    return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
  };
  const dOf = (offset, day) => `${ym(offset)}-${String(Math.min(day, 28)).padStart(2, '0')}`;
  const todayIso = today.toISOString().slice(0, 10);

  const cc = bStore.saveManualAccount('alex', { name: 'Main Checking', kind: 'CACC' });
  const sav = bStore.saveManualAccount('alex', { name: 'Savings Account', kind: 'SVGS' });

  const cat = (slug) => bStore.categoryBySlug('alex', slug)?.id ?? null;
  const salaire = cat('salaire');
  const loyer = cat('loyer');
  const energie = cat('energie');
  const telecom = cat('telecom');
  const courses = cat('courses');
  const restau = cat('restaurants');
  const alim = cat('alimentation');
  const transp = cat('transports-commun');
  const num = cat('services-numeriques');
  const loisirs = cat('loisirs');
  const epargne = cat('epargne');

  const tx = (date, amount, merchantLabel, categoryId, acc = cc, extra = {}) =>
    bStore.createManualTransaction('alex', {
      manualAccountId: acc.id,
      date,
      amount,
      merchantLabel,
      categoryId,
      ...extra,
    });

  for (let m = -3; m <= 0; m++) {
    const dt = (day) => {
      const raw = dOf(m, day);
      return raw > todayIso ? todayIso : raw;
    };
    tx(dt(1), 4200, 'ACME Corp Salary', salaire);
    tx(dt(2), -1180, 'City Loft Rent', loyer);
    tx(dt(4), -84.5, 'GreenGrid Electric & Gas', energie);
    tx(dt(6), -34.99, 'Fiber Internet Pro', telecom);
    tx(dt(7), -15.99, 'Netflix Standard', num);
    tx(dt(9), -11.99, 'Spotify Premium', num);
    tx(dt(10), -142.3, 'FreshMart Groceries', courses);
    tx(dt(14), -75, 'Metro Transit Pass', transp);
    tx(dt(16), -128.6, 'Organic Market', courses);
    tx(dt(18), -62.4, 'Downtown Bistro', restau);
    tx(dt(20), -49, 'City Fitness Club', loisirs);
    tx(dt(22), -1100, 'PEA Monthly Investment', epargne);
    // Internal transfer pair (canceled in cashflow)
    tx(dt(24), -300, 'Transfer to Savings', null, cc);
    tx(dt(24), 300, 'Transfer from Checking', null, sav);
  }
  // Pending transaction in current month
  bStore.upsertBankTransactions('alex', null, [{
    externalId: 'demo-pdng-en-1',
    date: todayIso,
    amount: -46.8,
    currency: 'EUR',
    status: 'PDNG',
    counterparty: 'Corner Bakery & Cafe',
    description: 'Pending card payment',
  }], { now, complete: false });
  // Uncategorized item
  tx(todayIso, -32.5, 'Specialty Coffee Roasters', null, cc);

  if (alim) bStore.saveEnvelope('alex', { categoryId: alim, amount: 500 });
  if (loisirs) bStore.saveEnvelope('alex', { categoryId: loisirs, amount: 150 });
  if (num) bStore.saveEnvelope('alex', { categoryId: num, amount: 50 });

  engine.processAfterSync('alex', todayIso);
  for (const r of bStore.listRecurring('alex')) {
    if (r.status === 'suggested') bStore.setRecurringStatus('alex', r.id, 'confirmed');
  }
}

async function settle(page, ms = 350) {
  await page.waitForTimeout(ms);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wealth-lens-shots-'));
writeSyntheticBacktest(path.join(dir, 'backtest'));
const dbPath = path.join(dir, 'demo.db');
const demo = buildEnglishDemo();

const prevPeople = process.env.PATRIMOINE_PEOPLE;
delete process.env.PATRIMOINE_PEOPLE;

const DEMO_WORLD_HOLDINGS = [
  { name: 'NVIDIA CORP', ticker: 'NVDA', weight: 10.5, country: 'United States', sector: 'Information Technology' },
  { name: 'APPLE INC', ticker: 'AAPL', weight: 9.8, country: 'United States', sector: 'Information Technology' },
  { name: 'MICROSOFT CORP', ticker: 'MSFT', weight: 9.0, country: 'United States', sector: 'Information Technology' },
  { name: 'AMAZON COM INC', ticker: 'AMZN', weight: 6.4, country: 'United States', sector: 'Consumer Discretionary' },
  { name: 'ALPHABET INC', ticker: 'GOOGL', weight: 5.8, country: 'United States', sector: 'Communication Services' },
  { name: 'META PLATFORMS INC', ticker: 'META', weight: 4.8, country: 'United States', sector: 'Communication Services' },
  { name: 'BROADCOM INC', ticker: 'AVGO', weight: 4.1, country: 'United States', sector: 'Information Technology' },
  { name: 'ELI LILLY & CO', ticker: 'LLY', weight: 3.6, country: 'United States', sector: 'Health Care' },
  { name: 'JPMORGAN CHASE & CO', ticker: 'JPM', weight: 3.5, country: 'United States', sector: 'Financials' },
  { name: 'VISA INC', ticker: 'V', weight: 3.1, country: 'United States', sector: 'Financials' },
  { name: 'UNITEDHEALTH GROUP', ticker: 'UNH', weight: 2.9, country: 'United States', sector: 'Health Care' },
  { name: 'EXXON MOBIL CORP', ticker: 'XOM', weight: 2.5, country: 'United States', sector: 'Energy' },
  { name: 'ASML HOLDING NV', ticker: 'ASML', weight: 6.4, country: 'Netherlands', sector: 'Information Technology' },
  { name: 'SAP SE', ticker: 'SAP', weight: 5.5, country: 'Germany', sector: 'Information Technology' },
  { name: 'NOVO NORDISK A/S', ticker: 'NOVO B', weight: 5.2, country: 'Denmark', sector: 'Health Care' },
  { name: 'NESTLE SA', ticker: 'NESN', weight: 4.8, country: 'Switzerland', sector: 'Consumer Staples' },
  { name: 'TOYOTA MOTOR CORP', ticker: '7203', weight: 4.5, country: 'Japan', sector: 'Consumer Discretionary' },
  { name: 'LVMH MOET HENNESSY', ticker: 'MC', weight: 4.1, country: 'France', sector: 'Consumer Discretionary' },
  { name: 'ASTRAZENECA PLC', ticker: 'AZN', weight: 3.5, country: 'United Kingdom', sector: 'Health Care' },
];
const DEMO_SP500_HOLDINGS = [
  { name: 'NVIDIA CORPORATION', ticker: 'NVDA', weight: 14.2, country: 'United States', sector: 'Information Technology' },
  { name: 'APPLE INC.', ticker: 'AAPL', weight: 13.4, country: 'United States', sector: 'Information Technology' },
  { name: 'MICROSOFT CORPORATION', ticker: 'MSFT', weight: 12.1, country: 'United States', sector: 'Information Technology' },
  { name: 'AMAZON COM INC', ticker: 'AMZN', weight: 8.8, country: 'United States', sector: 'Consumer Discretionary' },
  { name: 'ALPHABET INC', ticker: 'GOOGL', weight: 7.9, country: 'United States', sector: 'Communication Services' },
  { name: 'META PLATFORMS INC', ticker: 'META', weight: 6.5, country: 'United States', sector: 'Communication Services' },
  { name: 'BROADCOM INC', ticker: 'AVGO', weight: 5.6, country: 'United States', sector: 'Information Technology' },
  { name: 'BERKSHIRE HATHAWAY INC', ticker: 'BRK.B', weight: 5.4, country: 'United States', sector: 'Financials' },
  { name: 'ELI LILLY & CO', ticker: 'LLY', weight: 4.9, country: 'United States', sector: 'Health Care' },
  { name: 'JPMORGAN CHASE & CO', ticker: 'JPM', weight: 4.8, country: 'United States', sector: 'Financials' },
  { name: 'VISA INC', ticker: 'V', weight: 4.2, country: 'United States', sector: 'Financials' },
  { name: 'COSTCO WHOLESALE CORP', ticker: 'COST', weight: 4.1, country: 'United States', sector: 'Consumer Staples' },
  { name: 'UNITEDHEALTH GROUP', ticker: 'UNH', weight: 4.2, country: 'United States', sector: 'Health Care' },
  { name: 'EXXON MOBIL CORP', ticker: 'XOM', weight: 3.9, country: 'United States', sector: 'Energy' },
];

const server = createAppServer({
  patrimoineDb: dbPath,
  dataDir: dir,
  fetchQuotes: demoQuotes(demo.quotes),
  rebalanceFetchRaw: async (spec) => (/IVV|S&P 500|239726/i.test(`${spec?.label || ''} ${spec?.url || ''}`) ? DEMO_SP500_HOLDINGS : DEMO_WORLD_HOLDINGS),
  updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } },
});
let browser;

try {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  // Import English profile (Alex)
  const impRes = await fetch(`${base}/api/patrimoine-import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(demo.data),
  });
  if (!impRes.ok) throw new Error(`Import failed: ${impRes.status} ${await impRes.text()}`);
  const store = await server.patrimoineStore();
  store.renamePerson('alex', 'Alex');

  // Synthetic MSCI World benchmark series (~11 %/yr with noise) so the Performance tab
  // can show the "vs index" columns and curve without any network call.
  {
    const pts = [];
    const start = new Date(Date.UTC(new Date().getUTCFullYear() - 4, 0, 1));
    let v = 70;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
    for (let d = new Date(start); d <= new Date(); d.setUTCDate(d.getUTCDate() + 1)) {
      if ([0, 6].includes(d.getUTCDay())) continue;
      v *= 1 + 0.11 / 252 + rnd() * 0.018;
      pts.push({ key: 'indice|msci-world', date: d.toISOString().slice(0, 10), price: Math.round(v * 100) / 100, source: 'indice' });
    }
    store.addPrices('alex', pts);
  }

  await seedEnglishBudget(server);
  await seedDemoRebalances(server);

  const execPath = process.env.CHROME_PATH || process.env.CHROMIUM_PATH || undefined;
  browser = await chromium.launch({ executablePath: execPath, headless: true, args: ['--no-sandbox'] });

  // ------------------------------------------------------------------ Desktop screenshots (1440x900)
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark', locale: 'en-US', timezoneId: 'Europe/Paris' });
    await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await ctx.route('**/api/compute', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(demoCompute(route.request().postDataJSON())) }));
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('[desktop pageerror]', e.message));

    await page.goto(`${base}/`);
    await page.waitForSelector('#hero-total', { state: 'visible', timeout: 15000 });
    await page.waitForSelector('#today-chip', { state: 'visible', timeout: 15000 }).catch(() => {});
    await settle(page, 600);
    await page.screenshot({ path: path.join(OUT_DIR, 'desktop-overview.png') });
    console.log('✓ desktop-overview.png');

    // Allocation (2-in-1 donuts + target bars)
    await page.click('#tabs [data-group="allocation"]');
    await page.waitForSelector('#site-alloc-class', { state: 'visible' });
    await settle(page, 500);
    await page.screenshot({ path: path.join(OUT_DIR, 'desktop-allocation.png') });
    console.log('✓ desktop-allocation.png');

    // Composition (Look-through Companies / Countries / Sectors)
    await page.click('#subtabs [data-tab="analyse"]');
    await page.waitForSelector('#lens-donuts canvas', { state: 'visible', timeout: 15000 });
    await settle(page, 600);
    await page.screenshot({ path: path.join(OUT_DIR, 'desktop-composition.png') });
    console.log('✓ desktop-composition.png');

    // Rebalances (MSCI World diff)
    await page.setViewportSize({ width: 1440, height: 1020 });
    await page.click('#subtabs [data-tab="rebalances"]');
    await page.waitForSelector('#tab-rebalances .reb-watch-card', { state: 'visible', timeout: 10000 });
    await settle(page, 500);
    await page.screenshot({ path: path.join(OUT_DIR, 'desktop-rebalances.png') });
    console.log('✓ desktop-rebalances.png');
    await page.setViewportSize({ width: 1440, height: 900 });

    // Performance (TWR vs benchmark, curve of the first fund)
    await page.setViewportSize({ width: 1440, height: 1500 });
    await page.click('#tabs [data-group="performance"]');
    await page.waitForSelector('#perf-table tr[data-chart]', { state: 'visible', timeout: 20000 });
    await page.click('#perf-table tr[data-chart]');
    await page.waitForSelector('#perf-chart-wrap', { state: 'visible', timeout: 10000 }).catch(() => {});
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page, 700);
    await page.screenshot({ path: path.join(OUT_DIR, 'desktop-performance.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    console.log('✓ desktop-performance.png');

    // Portfolio > Transactions (ledger of buys, sells, contributions, dividends)
    await page.click('#tabs [data-group="portefeuille"]');
    await page.waitForSelector('#subtabs [data-tab="mouvements"]', { state: 'visible' });
    await page.click('#subtabs [data-tab="mouvements"]');
    await page.waitForSelector('#mv-table tr', { state: 'visible', timeout: 10000 });
    await settle(page, 500);
    await page.screenshot({ path: path.join(OUT_DIR, 'desktop-movements.png') });
    console.log('✓ desktop-movements.png');

    // Budget > Cashflow & Spending (Sankey SVG)
    await page.click('#tabs [data-group="budget"]');
    await page.waitForSelector('#subtabs [data-tab="budget-flux"]', { state: 'visible' });
    await page.click('#subtabs [data-tab="budget-flux"]');
    await page.waitForSelector('#tab-budget .sankey-svg', { state: 'visible', timeout: 10000 });
    await settle(page, 500);
    await page.screenshot({ path: path.join(OUT_DIR, 'desktop-budget.png') });
    console.log('✓ desktop-budget.png');

    // Future > Backtest (equity-sleeve default capital)
    await page.setViewportSize({ width: 1440, height: 1120 });
    await page.click('#tabs [data-group="avenir"]');
    await page.waitForSelector('#subtabs [data-tab="backtest"]', { state: 'visible' });
    await page.click('#subtabs [data-tab="backtest"]');
    await page.waitForSelector('#bt-chart-value', { state: 'visible', timeout: 20000 });
    await settle(page, 700);
    await page.screenshot({ path: path.join(OUT_DIR, 'desktop-backtest.png') });
    console.log('✓ desktop-backtest.png');

    // Settings > Index Data > Two-Index Comparator (MSCI World vs S&P 500)
    await fetch(`${base}/api/indices/msci_world/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    await page.setViewportSize({ width: 1440, height: 1040 });
    await page.click('#tabs [data-group="reglages"]');
    await page.waitForSelector('#idx-open-compare', { state: 'visible', timeout: 10000 });
    await page.click('#idx-open-compare');
    await page.waitForSelector('#idx-cmp-tbody tr', { state: 'visible', timeout: 10000 });
    await settle(page, 500);
    await page.screenshot({ path: path.join(OUT_DIR, 'desktop-index-compare.png') });
    console.log('✓ desktop-index-compare.png');

    await ctx.close();
  }

  // ------------------------------------------------------------------ Animated demo (docs/screenshots/demo.gif)
  // Records a short desktop tour with Playwright, then converts it with ffmpeg (skipped if
  // ffmpeg is missing or WEALTH_LENS_DEMO_GIF=false).
  if (process.env.WEALTH_LENS_DEMO_GIF !== 'false' && spawnSync('ffmpeg', ['-version']).status === 0) {
    const videoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wealth-lens-video-'));
    const size = { width: 1280, height: 800 };
    const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: 1, colorScheme: 'dark', locale: 'en-US', timezoneId: 'Europe/Paris', recordVideo: { dir: videoDir, size } });
    await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await ctx.route('**/api/compute', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(demoCompute(route.request().postDataJSON())) }));
    const page = await ctx.newPage();
    const scroll = async (dy, steps = 12) => {
      for (let i = 0; i < steps; i++) {
        await page.mouse.wheel(0, dy / steps);
        await page.waitForTimeout(40);
      }
    };
    const top = () => page.evaluate(() => window.scrollTo(0, 0));

    await page.goto(`${base}/`);
    await page.waitForSelector('#hero-total', { state: 'visible', timeout: 15000 });
    await page.mouse.move(640, 400);
    await settle(page, 2200);
    await scroll(520);
    await settle(page, 1400);

    await top();
    await page.click('#tabs [data-group="allocation"]');
    await page.waitForSelector('#site-alloc-class', { state: 'visible' });
    await settle(page, 2000);

    await page.click('#subtabs [data-tab="analyse"]');
    await page.waitForSelector('#lens-donuts canvas', { state: 'visible', timeout: 15000 });
    await settle(page, 2200);

    await page.click('#tabs [data-group="performance"]');
    await page.waitForSelector('#perf-table tr[data-chart]', { state: 'visible', timeout: 20000 });
    await page.click('#perf-table tr[data-chart]');
    await settle(page, 1500);
    await scroll(560);
    await settle(page, 1800);

    await top();
    await page.click('#tabs [data-group="portefeuille"]');
    await page.click('#subtabs [data-tab="mouvements"]');
    await page.waitForSelector('#mv-table tr', { state: 'visible', timeout: 10000 });
    await settle(page, 1200);
    await scroll(420);
    await settle(page, 1200);

    await top();
    await page.click('#tabs [data-group="budget"]');
    await page.click('#subtabs [data-tab="budget-flux"]');
    await page.waitForSelector('#tab-budget .sankey-svg', { state: 'visible', timeout: 10000 });
    await settle(page, 2200);

    await page.click('#tabs [data-group="avenir"]');
    await page.click('#subtabs [data-tab="backtest"]');
    await page.waitForSelector('#bt-chart-value', { state: 'visible', timeout: 20000 });
    await settle(page, 2400);

    const video = page.video();
    await ctx.close();
    const webm = await video.path();
    const gif = path.join(OUT_DIR, 'demo.gif');
    // Skip the blank first frames, 6 fps, 880 px wide, shared palette for a small file.
    const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', '0.6', '-i', webm,
      '-vf', 'fps=6,scale=880:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle',
      '-loop', '0', gif], { stdio: 'inherit' });
    if (r.status === 0) console.log('✓ demo.gif');
    else console.error('demo.gif: ffmpeg failed');
    fs.rmSync(videoDir, { recursive: true, force: true });
  }

  // ------------------------------------------------------------------ Mobile screenshots (390x844)
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'en-US', timezoneId: 'Europe/Paris' });
    await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await ctx.route('**/api/compute', async (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(demoCompute(route.request().postDataJSON())) }));
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('[mobile pageerror]', e.message));

    await page.goto(`${base}/app`);
    await page.waitForSelector('#main .screen', { state: 'visible', timeout: 15000 });
    await settle(page, 700);
    await page.screenshot({ path: path.join(OUT_DIR, 'mobile-overview.png') });
    console.log('✓ mobile-overview.png');

    await page.click('#nav [data-tab="portefeuille"]');
    await page.waitForSelector('.pf-periods [data-pf-period]', { state: 'visible', timeout: 10000 });
    await settle(page, 500);
    await page.screenshot({ path: path.join(OUT_DIR, 'mobile-portfolio.png') });
    console.log('✓ mobile-portfolio.png');

    await page.click('#nav [data-tab="budget"]');
    await page.waitForSelector('#bg-flow-donut', { state: 'visible', timeout: 15000 });
    await settle(page, 600);
    await page.screenshot({ path: path.join(OUT_DIR, 'mobile-budget.png') });
    console.log('✓ mobile-budget.png');

    await page.click('#nav [data-tab="avenir"]');
    await page.waitForSelector('[data-av-sub="backtest"]', { state: 'visible', timeout: 10000 });
    await page.click('[data-av-sub="backtest"]');
    await page.waitForSelector('#bt-value', { state: 'visible', timeout: 20000 });
    await settle(page, 700);
    await page.screenshot({ path: path.join(OUT_DIR, 'mobile-backtest.png') });
    console.log('✓ mobile-backtest.png');

    await ctx.close();
  }
} finally {
  if (prevPeople !== undefined) process.env.PATRIMOINE_PEOPLE = prevPeople;
  await browser?.close();
  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
}
