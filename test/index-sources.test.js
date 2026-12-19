// Règles des indices : liste par défaut, indices ajoutés par l'utilisateur (avec leur
// source, persistés), formats SPDR / Xtrackers, classification MSCI prioritaire et
// noms harmonisés d'un indice à l'autre.
import './people.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import ExcelJS from 'exceljs';

import { loadCatalog } from '../src/catalog.js';
import { createHydrator } from '../src/hydrate.js';
import { cleanHoldings } from '../src/normalize.js';
import { parsePayload } from '../src/parsing.js';
import { buildReference, computeBreakdown } from '../src/portfolio.js';
import { loadSnapshot, SNAPSHOT_VERSION, writeSnapshot } from '../src/reference.js';
import { createAppServer } from '../src/server.js';
import { tagClassification } from '../src/sources.js';

async function xlsx(rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Holdings');
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test('catalogue : seulement les 10 indices + fonds Indépendance AM par défaut, ETF physique non iShares en premier', () => {
  const { indices } = loadCatalog();
  const shown = Object.keys(indices);
  assert.deepEqual(shown, [
    'msci_world', 'msci_acwi', 'msci_em', 'msci_world_momentum', 'msci_usa', 'sp500', 'nasdaq100',
    'euro_stoxx_50', 'stoxx_europe_600', 'ftse_global_all_cap', 'independance_europe_small', 'independance_europe_mid',
  ]);
  for (const key of ['msci_world', 'msci_acwi', 'msci_em', 'msci_world_momentum', 'msci_usa', 'sp500', 'nasdaq100', 'euro_stoxx_50', 'stoxx_europe_600', 'ftse_global_all_cap']) {
    const [first] = indices[key].sources;
    assert.equal(first.type, 'http', `${key}: physical ETF first`);
    assert.doesNotMatch(first.url, /ishares\.com/, `${key}: iShares refuses servers, it must not come first`);
    assert.equal(indices[key].sources.at(-1).type === 'msci' || !key.startsWith('msci'), true, `${key}: MSCI tool last`);
  }
  // Les ETF répliquant un indice MSCI portent la classification MSCI.
  for (const key of ['msci_world', 'msci_acwi', 'msci_em', 'msci_world_momentum', 'msci_usa']) {
    assert.ok(indices[key].sources.filter((s) => s.type === 'http').every((s) => s.classification === 'msci'), key);
  }
  assert.ok(!indices.sp500.sources.some((s) => s.classification === 'msci'));
  assert.ok(!indices.ftse_global_all_cap.sources.some((s) => s.classification === 'msci'));
  // Aucune source iShares (catalogue ni référence) : iShares bloque les serveurs.
  const { reference } = loadCatalog();
  for (const spec of [...Object.values(indices).flatMap((e) => e.sources), ...reference]) {
    assert.doesNotMatch(spec.url || '', /ishares\.com/, spec.label || spec.url);
  }
});

test('positions SPDR (xlsx) : « Percent of Fund », pays et secteur GICS', async () => {
  const buf = await xlsx([
    ['Fund Name:', 'SPDR MSCI World UCITS ETF'],
    ['Holdings As Of:', '01-Dec-2026'],
    [],
    ['ISIN', 'SEDOL', 'Security Name', 'Currency', 'Number of Shares', 'Percent of Fund', 'Trade Country Name', 'Local Price', 'Sector Classification', 'Industry Classification', 'Base Market Value'],
    ['US0378331005', '2046251', 'Apple Inc.', 'USD', '100', '5.9', 'United States', '351', 'Information Technology', 'Technology Hardware Storage & Peripherals', '1E9'],
    ['DK0062498333', 'BP6KMJ1', 'Novo Nordisk A/S Class B', 'DKK', '100', '0.4', 'Denmark', '300', 'Health Care', 'Pharmaceuticals', '1E8'],
    ['NL0009805522', 'B5BSZB3', 'Nebius Group N.V. Class A', 'USD', '0', '0.0', 'Netherlands', '0', 'Information Technology', 'Software', '0'],
    [],
    ['Marketing communication'],
  ]);
  const { holdings } = cleanHoldings(await parsePayload(buf, { filename: 'holdings.xlsx' }));
  assert.equal(holdings.length, 2);
  assert.equal(holdings[0].name, 'Apple Inc.');
  assert.equal(holdings[0].country, 'United States');
  assert.equal(holdings[0].sector, 'Information Technology'); // secteur, pas l'industrie
  assert.equal(holdings[0].isin, 'US0378331005');
});

test('positions Xtrackers (xlsx) : « Industry Classification » = secteur, liquidités et futures retirés', async () => {
  const buf = await xlsx([
    ['Although information in this document has been obtained from sources believed to be reliable…'],
    [null, 'Name', 'ISIN', 'Country', 'Currency', 'Exchange', 'Type of Security', 'Rating', 'Primary Listing', 'Industry Classification', 'Weighting'],
    [1, 'Micron Technology Inc', 'US5951121038', 'United States', 'USD', 'NASDAQ', 'Equities', 'Ba3', 'NASDAQ', 'Information Technology', 0.05],
    [2, 'ASML Holding NV', 'NL0010273215', 'Netherlands', 'EUR', 'Euronext Amsterdam', 'Equities', '-', 'Euronext', 'Information Technology', 0.04],
    [3, 'Samsung Electronics Co Ltd', 'US7960502018', 'South Korea', 'USD', 'London Stock Exchange', 'Depository Receipts', '-', 'LSE', 'Information Technology', 0.01],
    [4, 'USD CASH', '-', '-', 'USD', '-', 'Cash', '-', '-', '-', 0.002],
    [5, 'S&P500 EMINI DEC 26', '-', '-', 'USD', '-', 'Future', '-', '-', '-', 0.001],
  ]);
  const { holdings, stats } = cleanHoldings(await parsePayload(buf, { filename: 'constituent' }));
  assert.deepEqual(holdings.map((h) => h.name), ['Micron Technology Inc', 'ASML Holding NV', 'Samsung Electronics Co Ltd']);
  assert.equal(stats.rowsDropped, 2);
  assert.equal(holdings[1].country, 'Netherlands');
  assert.equal(holdings[1].sector, 'Information Technology');
});

test('cohérence : une société a le même pays, secteur et nom dans tous les indices (MSCI prioritaire)', () => {
  // Référence : la ligne S&P arrive en premier, mais la ligne MSCI l'emporte.
  const reference = buildReference([
    { name: 'LINDE PLC', isin: 'IE000S9YS762', country: 'United Kingdom', sector: 'Materials' },
    { name: 'Linde plc', isin: 'IE000S9YS762', country: 'United States', sector: 'Materials', classification: 'msci' },
    { name: 'NVIDIA Corporation', isin: 'US67066G1040', country: 'United States', sector: 'Information Technology', classification: 'msci' },
  ]);
  // S&P 500 (classification S&P, nom « LINDE PLC ») et MSCI World (sans pays ni secteur, nom « LINDE »).
  const sp = [
    { name: 'LINDE PLC', isin: 'IE000S9YS762', weight: 0.5, country: 'Ireland', sector: 'Industrials' },
    { name: 'NVIDIA CORP', weight: 0.5, country: 'United States', sector: 'Information Technology' },
  ];
  const world = [
    { name: 'LINDE', weight: 0.4 },
    { name: 'NVIDIA', weight: 0.6 },
  ];
  const rowsOf = (key, h) => computeBreakdown([{ key, label: key, amount: 100 }], { [key]: h }, reference).rows;
  const spRows = rowsOf('sp', sp);
  const worldRows = rowsOf('world', world);
  const linde = (rows) => rows.find((r) => /linde/i.test(r.company));
  assert.equal(linde(spRows).country, 'États-Unis');
  assert.equal(linde(worldRows).country, 'États-Unis');
  assert.equal(linde(spRows).sector, linde(worldRows).sector);
  assert.equal(linde(spRows).sector, 'Matériaux');
  // Même nom affiché dans les deux indices.
  assert.equal(linde(spRows).company, linde(worldRows).company);
  assert.equal(spRows.find((r) => /nvidia/i.test(r.company)).company, worldRows.find((r) => /nvidia/i.test(r.company)).company);

  // Une ligne classée MSCI n'est pas remplacée par une référence qui ne l'est pas.
  const spOnlyRef = buildReference([{ name: 'ACME CORP', country: 'Canada', sector: 'Energy' }]);
  const msciLine = tagClassification([{ name: 'ACME', weight: 1, country: 'United States', sector: 'Utilities' }], { classification: 'msci' });
  const [acme] = computeBreakdown([{ key: 'x', label: 'x', amount: 1 }], { x: msciLine }, spOnlyRef).rows;
  assert.equal(acme.country, 'États-Unis');
});

test('copie de référence v2 : classification gardée, MSCI en premier ; une copie v1 est régénérée au démarrage', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-ref-'));
  const file = path.join(dir, 'reference-snapshot.json.gz');
  try {
    writeSnapshot(
      [
        { name: 'LINDE PLC', isin: 'IE000S9YS762', country: 'Ireland', sector: 'Materials' },
        { name: 'LINDE PLC', isin: 'IE000S9YS762', country: 'United States', sector: 'Materials', classification: 'msci' },
      ],
      ['test'],
      file,
    );
    const snap = loadSnapshot(file);
    assert.equal(snap.version, SNAPSHOT_VERSION);
    assert.equal(snap.rows.length, 1);
    assert.equal(snap.rows[0].country, 'United States');
    assert.equal(snap.rows[0].classification, 'msci');

    // Copie v1 (sans classification) : le démarrage la régénère.
    let calls = 0;
    const hydrator = createHydrator({
      dataDir: dir,
      snapshotPath: file,
      referenceUpdater: async () => {
        calls++;
        return { ok: true, rows: 1 };
      },
      log: () => {},
    });
    assert.equal((await hydrator.hydrateReference()).reason, 'already-ready');
    assert.equal(calls, 0);
    const zlib = await import('node:zlib');
    fs.writeFileSync(file, zlib.gzipSync(JSON.stringify({ generatedAt: new Date().toISOString(), sources: [], rows: [['A', '', '', 'France', 'Energy']] })));
    await hydrator.hydrateReference();
    assert.equal(calls, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP API : ajouter / retirer un indice du catalogue ou personnalisé (avec sa source), persistant', async (t) => {
  const fetched = [];
  const fetchRawFn = async (spec) => {
    fetched.push(spec);
    return [
      { name: 'SAP SE', weight: 60, country: 'Germany', sector: 'Information Technology' },
      { name: 'ASML HOLDING NV', weight: 40, country: 'Netherlands', sector: 'Information Technology' },
    ];
  };
  const server = createAppServer({ patrimoineDb: ':memory:', rebalanceFetchRaw: fetchRawFn });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  // Aucun appel réseau : seules les requêtes vers le serveur de test passent.
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, init) =>
    String(url).startsWith(base) ? realFetch(url, init) : Promise.resolve(new Response('offline', { status: 503 })),
  );
  const post = async (body) => {
    const res = await fetch(`${base}/api/indices`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const list = async () => (await fetch(`${base}/api/indices`)).json();
  try {
    // Un indice par défaut peut être masqué, puis rajouté.
    assert.deepEqual((await list()).available, []);
    const rmEm = await post({ op: 'remove', key: 'msci_em' });
    assert.ok(!rmEm.body.indices.some((x) => x.key === 'msci_em'));
    assert.ok((await list()).available.some((x) => x.key === 'msci_em'));
    const catalogHidden = await (await fetch(`${base}/api/catalog`)).json();
    assert.equal(catalogHidden.indices.find((x) => x.key === 'msci_em').hidden, true);
    const addEm = await post({ op: 'add', key: 'msci_em' });
    assert.equal(addEm.status, 200);
    assert.ok(addEm.body.list.indices.some((x) => x.key === 'msci_em'));
    // Clé inconnue du catalogue : refusée (un nouvel indice se crée avec un nom et une source).
    assert.equal((await post({ op: 'add', key: 'cac40' })).status, 404);
    // Indice suivi (rebalancements) : le retirer de la liste arrête aussi son suivi.
    const rmWorld = await post({ op: 'remove', key: 'msci_world' });
    assert.equal(rmWorld.status, 200);
    assert.ok(!rmWorld.body.indices.some((x) => x.key === 'msci_world'));
    const watches = await (await fetch(`${base}/api/rebalances`)).json();
    assert.ok(!watches.indices.some((w) => w.key === 'msci_world'));
    assert.equal((await post({ op: 'add', key: 'msci_world' })).status, 200);

    // Indice personnalisé : page produit Xtrackers convertie, code MSCI de secours.
    const added = await post({
      op: 'add',
      label: 'MSCI Europe Small Cap',
      url: 'https://etf.dws.com/en-gb/LU0322253906-msci-europe-small-cap-ucits-etf-1c/',
      code: '991800',
      etfs: 'Xtrackers MSCI Europe Small Cap (XXSC)',
    });
    assert.equal(added.status, 200);
    const key = added.body.key;
    assert.match(key, /^custom_msci_europe_small_cap/);
    const row = added.body.list.indices.find((x) => x.key === key);
    assert.equal(row.userDefined, true);
    assert.equal(row.kind, 'custom');

    const detail = await (await fetch(`${base}/api/indices/${key}`)).json();
    assert.equal(detail.source.configuredSources[0].url, 'https://etf.deutsche-am.com/etfdata/export/GBR/ENG/excel/product/constituent/LU0322253906/');
    assert.equal(detail.source.configuredSources[1].indexCode, '991800');
    assert.equal(fetched.at(-1).classification, 'msci');
    assert.equal(detail.composition.count, 2);
    assert.ok(detail.composition.byCountry.some((c) => c.label === 'Allemagne'));

    // Proposé pour relier une position, et utilisable pour le calcul d'exposition.
    const catalog = await (await fetch(`${base}/api/catalog`)).json();
    assert.ok(catalog.indices.some((x) => x.key === key && x.kind === 'custom'));
    assert.equal(catalog.indices.find((x) => x.key === 'msci_world').hidden, undefined);
    const compute = await fetch(`${base}/api/compute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'amount', positions: [{ kind: 'catalog', key, value: 1000 }] }),
    });
    // Le calcul télécharge réellement la composition (pas de réseau en test) : seule la
    // résolution de la clé est vérifiée ici.
    assert.doesNotMatch((await compute.json()).error || '', /Unknown index/i);

    // Validation : une source est obligatoire, hôtes privés refusés, code MSCI numérique.
    assert.equal((await post({ op: 'add', label: 'Sans source' })).status, 400);
    assert.equal((await post({ op: 'add', label: 'SSRF', url: 'https://127.0.0.1/holdings.csv' })).status, 400);
    assert.equal((await post({ op: 'add', label: 'Code', code: 'abc' })).status, 400);
    assert.equal((await post({ op: 'add', label: '' , code: '990100' })).status, 400);

    // Supprimé : plus listé, plus résolu.
    const removed = await post({ op: 'remove', key });
    assert.ok(!removed.body.indices.some((x) => x.key === key));
    assert.equal((await fetch(`${base}/api/indices/${key}`)).status, 404);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('alerte de source : fournisseur d’ETF en échec, bascule ou aucune source', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { indexSourceConditions, recordSourceStatus } = await import('../src/index-source-status.js');
  const db = new DatabaseSync(':memory:');
  recordSourceStatus(db, { key: 'msci_world', label: 'MSCI World', usedSource: 'SPDR', errors: ['Xtrackers: HTTP 403'], now: new Date('2026-12-02T08:00:00Z') });
  recordSourceStatus(db, { key: 'msci_em', label: 'MSCI EM', errors: ['SPDR: HTTP 500', 'MSCI: HTTP 404'] });
  recordSourceStatus(db, { key: 'sp500', label: 'S&P 500', usedSource: 'SPDR', errors: [] });
  recordSourceStatus(db, { key: 'gone', label: 'Removed', usedSource: 'X', errors: ['Y: HTTP 403'] });
  const conds = indexSourceConditions(db, 'fr', (k) => k !== 'gone');
  assert.deepEqual(conds.map((c) => [c.key, c.level]), [['index:source:msci_em', 'alert'], ['index:source:msci_world', 'warn']]);
  assert.match(conds[1].title, /MSCI World : fournisseur d’ETF indisponible/);
  assert.match(conds[1].text, /02\/12\/2026.*SPDR.*Xtrackers: HTTP 403/);
  assert.match(indexSourceConditions(db, 'en')[0].title, /no source answered|ETF provider unavailable/);
  // Le premier fournisseur répond de nouveau : l'alerte disparaît.
  recordSourceStatus(db, { key: 'msci_world', label: 'MSCI World', usedSource: 'Xtrackers', errors: [] });
  assert.ok(!indexSourceConditions(db, 'fr').some((c) => c.key === 'index:source:msci_world'));
});

test('alerte de source : visible dans les alertes de l’app après une synchro en secours', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idx-src-'));
  const HOLDINGS = [
    { name: 'NVIDIA', ticker: 'NVDA', weight: 60, country: 'United States', sector: 'Information Technology' },
    { name: 'APPLE', ticker: 'AAPL', weight: 40, country: 'United States', sector: 'Information Technology' },
  ];
  const fetchRawFn = async (spec) => {
    if (/deutsche-am\.com/.test(spec.url || '')) throw new Error('HTTP 403');
    return HOLDINGS;
  };
  const server = createAppServer({ patrimoineDb: path.join(dir, 'p.db'), rebalanceFetchRaw: fetchRawFn });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
  try {
    const synced = await post('/api/indices/msci_world/sync');
    assert.match(synced.source?.usedLabel || '', /SPDR/);
    const { alerts } = await post('/api/patrimoine/alice/alerts', { check: true });
    const a = alerts.find((x) => x.key === 'index:source:msci_world');
    assert.ok(a, 'alerte attendue pour MSCI World');
    assert.equal(a.level, 'warn');
    assert.match(a.text, /Xtrackers.*HTTP 403/);
    // Les données de l'instance ne remontent que sur le patrimoine par défaut.
    const other = await post('/api/patrimoine/bob/alerts', { check: true });
    assert.ok(!other.alerts.some((x) => x.key.startsWith('index:source:')));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('téléchargement quotidien : un appel par indice, stocké en base, rebalancements analysés', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idx-daily-'));
  let calls = 0;
  let day = 1;
  const base = [
    { name: 'NVIDIA', ticker: 'NVDA', weight: 30, country: 'United States', sector: 'Information Technology' },
    { name: 'APPLE', ticker: 'AAPL', weight: 25, country: 'United States', sector: 'Information Technology' },
    { name: 'MICROSOFT', ticker: 'MSFT', weight: 20, country: 'United States', sector: 'Information Technology' },
    { name: 'ASML HOLDING', ticker: 'ASML', weight: 14, country: 'Netherlands', sector: 'Information Technology' },
    { name: 'NESTLE', ticker: 'NESN', weight: 10, country: 'Switzerland', sector: 'Consumer Staples' },
    { name: 'CASH USD', ticker: 'USD', weight: 1, assetClass: 'Cash' },
  ];
  const fetchRawFn = async () => {
    calls++;
    if (day === 2) {
      // Séance suivante : les cours bougent un peu, mêmes sociétés.
      return base.map((h) => (h.ticker === 'NVDA' ? { ...h, weight: 30.6 } : h.ticker === 'AAPL' ? { ...h, weight: 24.4 } : h));
    }
    if (day === 3) {
      // Vrai rebalancement : 4 sorties remplacées par 4 entrées.
      return [
        base[0],
        { name: 'META PLATFORMS', ticker: 'META', weight: 25, country: 'United States', sector: 'Communication Services' },
        { name: 'AMAZON', ticker: 'AMZN', weight: 20, country: 'United States', sector: 'Consumer Discretionary' },
        { name: 'SAP', ticker: 'SAP', weight: 14, country: 'Germany', sector: 'Information Technology' },
        { name: 'NOVO NORDISK', ticker: 'NOVO', weight: 10, country: 'Denmark', sector: 'Health Care' },
      ];
    }
    return base;
  };
  const server = createAppServer({ patrimoineDb: path.join(dir, 'p.db'), rebalanceFetchRaw: fetchRawFn });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const data = await server.patrimoineIndicesData();
    const listed = (await data.listIndices()).indices;
    // Les indices à levier (MSCI USA ×2…) reprennent la composition de leur indice de base : pas de téléchargement.
    assert.ok(listed.some((x) => x.leveragedOf === 'msci_usa' && x.key === 'msci_usa_x2'));
    const n = listed.filter((x) => !x.leveragedOf).length;
    const r1 = await data.refreshAll({ now: new Date('2026-12-01T05:00:00Z'), pauseMs: 0 });
    // Un téléchargement par indice de la liste, rien d'autre.
    assert.equal(calls, n);
    assert.equal(r1.changes.length, 0);
    assert.ok(r1.results.every((r) => r.status !== 'error'), JSON.stringify(r1.results.filter((r) => r.status === 'error')));

    // La fiche et le look-through lisent la base : aucun nouvel appel.
    const page = await (await fetch(`${url}/api/indices/msci_acwi`)).json();
    assert.equal(page.composition.count, 5, 'ligne de cash exclue');
    assert.ok(Math.abs(page.composition.companies.reduce((t, c) => t + c.pct, 0) - 100) < 1e-6, 'poids ramenés à 100 %');
    assert.ok(page.composition.companies.every((c) => c.country && c.sector));
    const lens = await fetch(`${url}/api/compute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ positions: [{ kind: 'catalog', key: 'msci_acwi', value: 1000 }, { kind: 'catalog', key: 'sp500', value: 500 }] }),
    });
    assert.equal(lens.status, 200);
    assert.equal(calls, n, 'look-through calculé depuis la base');
    // Ligne reliée à un indice retiré du catalogue (ex. CAC 40) : écartée avec un avertissement.
    const gone = await fetch(`${url}/api/compute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ positions: [{ kind: 'catalog', key: 'cac40', value: 300 }, { kind: 'catalog', key: 'msci_acwi', value: 1000 }] }),
    });
    assert.equal(gone.status, 200);
    const goneBody = await gone.json();
    assert.equal(goneBody.total, 1000);
    assert.match(goneBody.warning, /cac40/);

    // Séance suivante : pondérations un peu différentes, pas de rebalancement.
    day = 2;
    const r2 = await data.refreshAll({ now: new Date('2026-12-02T05:00:00Z'), pauseMs: 0 });
    assert.equal(r2.changes.length, 0);
    assert.ok(r2.results.some((r) => r.index === 'msci_acwi' && r.status === 'unchanged'));

    // Entrées / sorties : rebalancement détecté, pour chaque indice (suivi automatique).
    day = 3;
    const r3 = await data.refreshAll({ now: new Date('2026-12-03T05:00:00Z'), pauseMs: 0 });
    const acwi = r3.changes.find((c) => c.index === 'msci_acwi');
    assert.ok(acwi, 'rebalancement attendu sur MSCI ACWI');
    assert.equal(acwi.entries, 4);
    assert.equal(acwi.exits, 4);
    assert.equal(acwi.kind, 'rebalancement');
    assert.ok(!r3.results.some((r) => r.index.startsWith('independance') && r.status === 'changed'), 'fonds actifs hors rebalancements');

    // Suivi désactivé par l'utilisateur : plus analysé, même s'il est encore téléchargé.
    const reb = await server.patrimoineRebalances();
    reb.removeWatch('msci_acwi');
    day = 1;
    const r4 = await data.refreshAll({ now: new Date('2026-12-04T05:00:00Z'), pauseMs: 0 });
    assert.equal(r4.results.find((r) => r.index === 'msci_acwi').status, 'stored');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('planificateur : téléchargement des indices une fois par jour à partir de 10 h, puis recalcul du look-through', async () => {
  const { runPeriodicJobs } = await import('../src/patrimoine-sync.js');
  const store = { defaultPerson: () => null, read: () => ({}) };
  let refreshed = 0;
  let lens = 0;
  const getIndicesData = async () => ({ refreshAll: async () => { refreshed++; return { results: [{ status: 'stored' }], changes: [] }; } });
  const state = {};
  const opts = (iso) => ({ now: new Date(iso), getIndicesData, afterIndicesRefresh: async () => { lens++; }, state });
  await runPeriodicJobs(store, opts('2026-12-02T08:30:00Z')); // 9 h 30 à Paris
  assert.equal(refreshed, 0);
  await runPeriodicJobs(store, opts('2026-12-02T09:05:00Z')); // 10 h 05
  await runPeriodicJobs(store, opts('2026-12-02T17:00:00Z'));
  assert.equal(refreshed, 1);
  assert.equal(lens, 1);
  await runPeriodicJobs(store, opts('2026-12-03T09:10:00Z'));
  assert.equal(refreshed, 2);
});

test('planificateur : fonds actifs vérifiés avant les indices, rebalancements et nouveaux rapports en alertes', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { runPeriodicJobs } = await import('../src/patrimoine-sync.js');
  const { indexEventConditions } = await import('../src/index-source-status.js');
  const db = new DatabaseSync(':memory:');
  const store = { db, defaultPerson: () => 'alice', read: () => ({}) };
  const order = [];
  const change = { index: 'msci_world', label: 'MSCI World', status: 'changed', date: '2026-12-02', entries: 5, exits: 4, turnoverPct: 1.2, kind: 'rebalancement' };
  await runPeriodicJobs(store, {
    now: new Date('2026-12-02T09:30:00Z'),
    state: {},
    refreshActiveFunds: async () => {
      order.push('funds');
      return { count: 1, moves: [{ key: 'independance_europe_small', label: 'Indépendance Europe Small', asOf: '2026-11-28', entries: 2, exits: 1, count: 48 }] };
    },
    getIndicesData: async () => ({ refreshAll: async () => { order.push('indices'); return { results: [change], changes: [change] }; } }),
    afterIndicesRefresh: async () => order.push('lens+alerts'),
  });
  assert.deepEqual(order, ['funds', 'indices', 'lens+alerts']);
  const fr = indexEventConditions(db, 'fr', () => true, '2026-12-02');
  assert.deepEqual(fr.map((c) => [c.key, c.kind]), [
    ['index:fund-report:independance_europe_small:2026-11-28', 'event'],
    ['index:rebalance:msci_world:2026-12-02', 'event'],
  ]);
  assert.match(fr[0].title, /Indépendance Europe Small : nouveau rapport mensuel \(28\/11\/2026\)/);
  assert.match(fr[0].text, /2 entrées, 1 sortie \(48 lignes\)/);
  assert.match(fr[1].title, /MSCI World : rebalancement/);
  assert.match(fr[1].text, /5 entrées, 4 sorties \(rotation 1,2 %\)/);
  const en = indexEventConditions(db, 'en', () => true, '2026-12-02');
  assert.match(en[1].title, /^MSCI World: rebalance$/);
  // Au-delà de 7 jours, l'évènement reste dans l'historique des alertes mais n'est plus proposé.
  assert.equal(indexEventConditions(db, 'fr', () => true, '2026-12-20').length, 0);
});

test('fonds actifs : mouvements du gérant pour un nouveau rapport', async () => {
  const { newReportMoves } = await import('../src/fund-history.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fund-moves-'));
  const catalog = { indices: { fund_x: { key: 'fund_x', label: 'Fonds X', kind: 'active', sources: [{ type: 'report', dir: 'active-funds/fund-x' }] } } };
  const fdir = path.join(dir, 'active-funds', 'fund-x');
  fs.mkdirSync(fdir, { recursive: true });
  const yaml = (asOf, names) => `as_of: "${asOf}"\nlabel: Fonds X\ninvested_pct: 95\nholdings:\n${names.map((n, i) => `  - name: ${n}\n    country: France\n    sector: Industrials\n${i < 2 ? '    weight: 5\n' : ''}`).join('')}`;
  fs.writeFileSync(path.join(fdir, '2026-10-31.yaml'), yaml('2026-10-31', ['ALPHA', 'BETA', 'GAMMA', 'DELTA']));
  fs.writeFileSync(path.join(fdir, '2026-11-28.yaml'), yaml('2026-11-28', ['ALPHA', 'BETA', 'EPSILON', 'ZETA', 'ETA']));
  const moves = newReportMoves([{ key: 'fund_x', asOf: '2026-11-28', file: 'x' }, { key: 'fund_x', asOf: '2026-11-28', error: 'boom' }], { dataDir: dir, catalog });
  assert.deepEqual(moves, [{ key: 'fund_x', label: 'Fonds X', asOf: '2026-11-28', entries: 3, exits: 2, count: 5 }]);
});
