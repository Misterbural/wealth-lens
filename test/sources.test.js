import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const { analyze, compareIndices, comparePortfolios } = await import('../src/analyze.js');
const { compare } = await import('../src/compare-model.js');
const { loadCatalog } = await import('../src/catalog.js');
const { clearCache, fetchHoldings } = await import('../src/sources.js');
const { mockFetch } = await import('./helpers.js');

test('MSCI : code d’indice dans p_p_resource_id', async (t) => {
  clearCache();
  const calls = mockFetch(t, { 'www-cdn.msci.com/c/portal/layout': 'msci_752969.json' });
  const fund = await fetchHoldings([{ type: 'msci', index_code: '752969' }]);
  assert.equal(fund.stats.rowsKept, 16);
  assert.equal(fund.holdings[0].name, 'NVIDIA');
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get('p_p_resource_id'), '752969');
  assert.equal(url.searchParams.get('p_p_lifecycle'), '2');
  assert.match(calls[0].init.headers.Referer, /index-tools\/constituents/);
});

test('bascule sur la source suivante et signale l’approximation', async (t) => {
  mockFetch(t, { 'ishares.test': 'ishares_ivv.csv' });
  const fund = await fetchHoldings([
    { type: 'msci', index_code: '892400' },
    { type: 'http', url: 'https://ishares.test/x.ajax', label: 'iShares', exact: false },
  ]);
  assert.equal(fund.sourceLabel, 'iShares');
  assert.equal(fund.exact, false);
  assert.equal(fund.errors.length, 1);
  assert.match(fund.errors[0], /MSCI.*HTTP 404/);
});

test('source Nasdaq : POST officiel, remonte les jours sans données', async (t) => {
  const bodies = [];
  mockFetch(t, {
    'indexes.nasdaqomx.com': (url, init) => {
      bodies.push(new URLSearchParams(init.body));
      return bodies.length < 3
        ? { body: '{"aaData": []}', type: 'application/json' }
        : { body: fs.readFileSync(new URL('./fixtures/nasdaq_ndx.json', import.meta.url)), type: 'application/json' };
    },
  });
  const fund = await fetchHoldings([{ type: 'nasdaq', symbol: 'NDX' }]);
  assert.equal(fund.stats.rowsKept, 5);
  assert.equal(bodies.length, 3);
  assert.equal(bodies[0].get('id'), 'NDX');
  assert.match(bodies[0].get('tradeDate'), /^\d{4}-\d{2}-\d{2}T00:00:00\.000$/);
  assert.notEqual(bodies[0].get('tradeDate'), bodies[2].get('tradeDate'));
});

test('toutes les sources en échec : erreur détaillée', async (t) => {
  mockFetch(t, {});
  await assert.rejects(
    fetchHoldings([{ type: 'http', url: 'https://nowhere.test/a.csv' }]),
    /Aucune source disponible[\s\S]*HTTP 404/,
  );
});

test('analyze : bout en bout avec complément pays via la référence', async (t) => {
  clearCache();
  mockFetch(t, {
    'msci.test': 'generic_constituents.json',
    'nasdaq.test': 'nasdaq_ndx.json',
    'ref.test': 'ishares_acwi_reference.csv',
  });
  const entries = [
    { key: 'acwi', label: 'MSCI ACWI', sources: [{ type: 'http', url: 'https://msci.test/acwi.json' }] },
    { key: 'ndx', label: 'Nasdaq-100', sources: [{ type: 'http', url: 'https://nasdaq.test/ndx.json' }] },
  ];
  const references = [
    { type: 'msci', index_code: '664204' }, // ne répond pas (404) : ignorée
    { type: 'http', url: 'https://ref.test/acwi.csv', label: 'Référence test' },
  ];
  const result = await analyze(entries, { acwi: 6_000, ndx: 4_000 }, references, { snapshot: null });
  assert.equal(result.total, 10_000);
  assert.deepEqual(result.reference.used, ['Référence test (4 lignes)']);
  const arm = result.rows.find((r) => r.tickers === 'ARM');
  assert.equal(arm.country, 'Royaume-Uni');
  // Microsoft vient du Nasdaq sans pays, mais MSCI ACWI le fournit : fusion.
  const msft = result.rows.find((r) => /microsoft/i.test(r.company));
  assert.equal(msft.country, 'États-Unis');
  assert.ok(msft.byPosition['MSCI ACWI'] > 0 && msft.byPosition['Nasdaq-100'] > 0);
  assert.equal(result.byCountry.reduce((s, c) => s + c.companies, 0), result.rows.length);
});

test('analyze : comparaison avec un indice de référence et chevauchement', async (t) => {
  clearCache();
  mockFetch(t, { 'msci.test': 'generic_constituents.json', 'ivv.test': 'ishares_ivv.csv' });
  const acwi = { key: 'acwi', label: 'MSCI ACWI', sources: [{ type: 'http', url: 'https://msci.test/acwi.json' }] };
  const sp = { key: 'sp', label: 'S&P 500', sources: [{ type: 'http', url: 'https://ivv.test/ivv.csv' }] };
  const result = await analyze([sp], { sp: 1_000 }, [], { benchmark: acwi, snapshot: null });
  assert.equal(result.comparison.label, 'MSCI ACWI');
  assert.ok(result.comparison.activeShare > 0 && result.comparison.activeShare < 100);
  // Samsung est dans l'indice mais pas dans le S&P 500.
  const samsung = result.comparison.companies.find((r) => /samsung/i.test(r.company));
  assert.equal(samsung.amount, 0);
  assert.ok(samsung.benchmarkPct > 0);
  assert.ok(!result.rows.some((r) => /samsung/i.test(r.company)));
  assert.ok(result.comparison.notHeld > 0);
  // Berkshire, Linde, Exxon : dans le S&P 500 de test mais pas dans l'ACWI de test.
  assert.equal(result.comparison.outsideIndex, 3);
  assert.equal(result.overlap.pairs.length, 0);
  assert.ok(result.byCurrency.find((c) => c.label === 'USD'));
  // Composition brute de chaque indice, indice de comparaison compris.
  assert.deepEqual(result.compositions.map((c) => [c.label, c.benchmark]), [['S&P 500', false], ['MSCI ACWI', true]]);
  const spRows = result.compositions[0].holdings;
  assert.equal(spRows.length, result.sources[0].rows);
  assert.ok(Math.abs(spRows.reduce((s, h) => s + h.weightPct, 0) - 100) < 1e-6);
  assert.ok(spRows.every((h, i) => i === 0 || spRows[i - 1].weightPct >= h.weightPct));

  const both = await analyze([sp, acwi], { sp: 1_000, acwi: 1_000 }, [], { snapshot: null });
  assert.equal(both.overlap.pairs.length, 1);
  assert.equal(both.comparison, null);
  assert.equal(both.compositions.length, 2);
});

test('catalogue : indices demandés présents avec les bons codes MSCI', () => {
  const { indices, reference } = loadCatalog();
  const msciCode = (key) => indices[key].sources.find((s) => s.type === 'msci')?.index_code;
  assert.equal(msciCode('msci_acwi'), '892400');
  assert.equal(msciCode('msci_world'), '990100');
  assert.equal(msciCode('msci_em'), '891800');
  assert.equal(msciCode('msci_world_momentum'), '703755');
  assert.equal(msciCode('msci_usa'), '984000');
  for (const key of ['sp500', 'nasdaq100', 'euro_stoxx_50', 'stoxx_europe_600']) assert.ok(indices[key]?.sources.length, key);
  assert.ok(reference.length > 0);
  // Uniquement des sources directes : rien à configurer à la main.
  const types = new Set(['msci', 'http', 'nasdaq', 'report']);
  for (const [key, entry] of Object.entries(indices)) {
    for (const spec of entry.sources) assert.ok(types.has(spec.type), `${key} : source ${spec.type}`);
  }
});

test('compareIndices : chevauchement et écarts entre deux indices', async (t) => {
  clearCache();
  mockFetch(t, { 'msci.test': 'generic_constituents.json', 'ivv.test': 'ishares_ivv.csv' });
  const acwi = { key: 'acwi', label: 'MSCI ACWI', sources: [{ type: 'http', url: 'https://msci.test/acwi.json' }] };
  const sp = { key: 'sp', label: 'S&P 500', sources: [{ type: 'http', url: 'https://ivv.test/ivv.csv' }] };
  const r = await compareIndices(sp, acwi, [], { snapshot: null });
  assert.equal(r.a.label, 'S&P 500');
  assert.equal(r.b.label, 'MSCI ACWI');
  const close = (x, y) => Math.abs(x - y) < 1e-6;
  // Chaque indice totalise 100 %, communes + propres.
  assert.ok(close(r.aInB + r.onlyA.pct, 100));
  assert.ok(close(r.bInA + r.onlyB.pct, 100));
  assert.equal(r.a.count, r.common + r.onlyA.count);
  assert.equal(r.b.count, r.common + r.onlyB.count);
  // Berkshire, Linde, Exxon : seulement dans le S&P 500 de test ; Samsung seulement dans l'ACWI.
  assert.equal(r.onlyA.count, 3);
  assert.ok(r.companies.find((x) => /samsung/i.test(x.company)).aPct === 0);
  // Chevauchement = Σ min = 100 − moitié des écarts absolus.
  const half = r.companies.reduce((s, x) => s + Math.abs(x.diffPct), 0) / 2;
  assert.ok(close(r.overlapPct, 100 - half));
  assert.ok(r.overlapPct > 0 && r.overlapPct < Math.min(r.aInB, r.bInA) + 1e-9);
  for (const groups of [r.byCountry, r.bySector, r.byCurrency]) {
    assert.ok(close(groups.reduce((s, g) => s + g.aPct, 0), 100));
    assert.ok(close(groups.reduce((s, g) => s + g.bPct, 0), 100));
  }

  // Un indice comparé à lui-même : chevauchement total.
  const same = await compareIndices(sp, { ...sp, key: 'sp#b' }, [], { snapshot: null });
  assert.ok(close(same.overlapPct, 100));
  assert.equal(same.onlyA.count + same.onlyB.count, 0);
});

test('comparePortfolios : chaque ligne téléchargée une fois, allocations par côté', async (t) => {
  clearCache();
  mockFetch(t, { 'msci.test': 'generic_constituents.json', 'ivv.test': 'ishares_ivv.csv' });
  const acwi = { key: 'acwi', label: 'MSCI ACWI', sources: [{ type: 'http', url: 'https://msci.test/acwi.json' }] };
  const sp = { key: 'sp', label: 'S&P 500', sources: [{ type: 'http', url: 'https://ivv.test/ivv.csv' }] };
  const m = await comparePortfolios(
    { label: 'Cœur', lines: [{ entry: acwi, weight: 80 }, { entry: sp, weight: 20 }] },
    { label: 'Monde', lines: [{ entry: acwi, weight: 100 }] },
    [],
    { snapshot: null },
  );
  assert.deepEqual(m.funds.map((f) => f.label), ['MSCI ACWI', 'S&P 500']);
  assert.deepEqual(m.a.alloc, [80, 20]);
  assert.deepEqual(m.b.alloc, [100, 0]);
  assert.deepEqual(m.a.lines, [{ fund: 0, weight: 80 }, { fund: 1, weight: 20 }]);
  // Chaque ligne totalise 100 % sur l'ensemble des sociétés.
  for (let i = 0; i < m.funds.length; i++) {
    assert.ok(Math.abs(m.companies.reduce((s, c) => s + c.w[i], 0) - 100) < 1e-6);
  }
  const r = compare(m, { a: m.a.alloc, b: m.b.alloc }, { a: m.a.label, b: m.b.label });
  assert.ok(r.overlapPct > 80 - 1e-6 && r.overlapPct < 100);
  assert.equal(r.onlyB.count, 0);
});

test('Amundi : source http avec body envoyé en POST JSON, positions imbriquées, liquidités et futures retirés', async (t) => {
  clearCache();
  const item = (name, type, weight, sector, countryOfRisk) => ({ compositionCharacteristics: { name, type, weight, sector, countryOfRisk, isin: 'X' }, weight });
  const payload = {
    products: [{
      productId: 'LU0908500753',
      composition: {
        compositionData: [
          item('ASML HOLDING NV', 'EQUITY_ORDINARY', 0.035, 'Information Technology', 'Netherlands'),
          item('ROCHE HOLDING AG', 'EQUITY_ORDINARY', 0.023, 'Health Care', 'Switzerland'),
          item('EUR CASH', 'CASH', 0.002, null, null),
          item('STOXX 600 FUT DEC26', 'FUTURE', 0.001, null, null),
        ],
      },
    }],
  };
  const calls = mockFetch(t, { 'amundietf.fr/mapi/ProductAPI/getProductsData': () => ({ body: JSON.stringify(payload), type: 'application/json' }) });
  const spec = loadCatalog().indices.stoxx_europe_600.sources.find((s) => /amundi/i.test(s.label));
  const fund = await fetchHoldings([spec]);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].init.body).productIds, ['LU0908500753']);
  assert.deepEqual(fund.holdings.map((h) => [h.name, h.country, h.sector]), [
    ['ASML HOLDING NV', 'Netherlands', 'Information Technology'],
    ['ROCHE HOLDING AG', 'Switzerland', 'Health Care'],
  ]);
  assert.equal(fund.stats.rowsDropped, 2);
});

test('Vanguard FTSE Global All Cap : API GraphQL paginée (lastItemKey), champs renommés, hors actions retirés', async (t) => {
  clearCache();
  const item = (name, assetClass, weight, sector, country) => ({ name, isin: null, ticker: null, sector, country, assetClass, weight });
  const pages = [
    { items: [item('Apple Inc', 'EQ.STOCK', 4.2, 'Information Technology', 'US'), item('Welltower Inc', 'EQ.REIT', 0.13, 'Real Estate', 'US')], lastItemKey: '{"skey":0.1}' },
    { items: [item('Samsung Electronics Co Ltd', 'EQ.PREF', 0.09, 'Information Technology', 'KR'), item('PTT PCL', 'EQ.FSH', 0.02, 'Energy', 'TH'), item('PDD Holdings Inc', 'EQ.DRCPT', 0.05, 'Consumer Discretionary', 'IE')], lastItemKey: '{"skey":0.01}' },
    { items: [item('USD', 'CRNY', 1.3, null, null), item('CME E-Mini S&P 500 Future', 'DE.IND', 1.05, null, null), item('Vidrala SA', 'EQ.RIGHT', 0.00001, null, 'ES')], lastItemKey: null },
  ];
  const calls = mockFetch(t, {
    'www.fr.vanguard/gpx/graphql': (url, init) => {
      const page = calls.length - 1;
      return { body: JSON.stringify({ data: { borHoldings: [{ holdings: { ...pages[page], totalHoldings: 8 } }] } }), type: 'application/json' };
    },
  });
  const spec = loadCatalog().indices.ftse_global_all_cap.sources[0];
  const fund = await fetchHoldings([spec]);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['x-consumer-id'], 'fr0');
  const bodies = calls.map((c) => JSON.parse(c.init.body));
  assert.deepEqual(bodies.map((b) => b.variables.lastItemKey ?? null), [null, '{"skey":0.1}', '{"skey":0.01}']);
  assert.deepEqual(bodies[0].variables.portIds, ['E161']);
  assert.deepEqual(fund.holdings.map((h) => h.name).sort(), ['Apple Inc', 'PDD Holdings Inc', 'PTT PCL', 'Samsung Electronics Co Ltd', 'Welltower Inc']);
  assert.equal(fund.holdings.find((h) => h.name === 'Apple Inc').sector, 'Information Technology');
  assert.ok(fund.holdings.every((h) => h.country), 'ISO country codes are kept');
  assert.equal(fund.stats.rowsDropped, 3);
  assert.equal(fund.exact, false);
});
