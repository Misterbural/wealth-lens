import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { writeSyntheticActiveFunds } from './helpers/synthetic-datasets.js';

const { analyze } = await import('../src/analyze.js');
const { loadCatalog } = await import('../src/catalog.js');
const { holdingsFromReport, loadReport } = await import('../src/report.js');
const { fetchHoldings } = await import('../src/sources.js');

const sum = (rows) => rows.reduce((s, r) => s + r.weight, 0);

test('rapport : poids publiés repris, reste estimé dans les bornes', () => {
  const rows = holdingsFromReport({
    invested_pct: 98,
    holdings: [
      { name: 'A', country: 'France', weight: 10 },
      { name: 'B', country: 'Italy', weight: 5 },
      { name: 'C', country: 'France' },
      { name: 'D', country: 'Spain' },
    ],
  });
  assert.equal(rows.find((r) => r.name === 'A').weight, 10);
  assert.equal(rows.find((r) => r.name === 'A').estimated, false);
  const c = rows.find((r) => r.name === 'C');
  assert.equal(c.estimated, true);
  // 98 − 15 = 83 à répartir, mais pas plus que la plus petite ligne publiée (5).
  assert.equal(c.weight, 5);
  assert.equal(rows.find((r) => r.name === 'Liquidités').weight, 2);
});

test('rapport : la répartition par pays publiée guide l’estimation', () => {
  const rows = holdingsFromReport({
    invested_pct: 100,
    countries: { France: 50, Italy: 30, rest: 20 },
    holdings: [
      { name: 'A', country: 'France', weight: 20 },
      { name: 'B', country: 'Italy', weight: 20 },
      { name: 'C', country: 'France' },
      { name: 'D', country: 'France' },
      { name: 'E', country: 'Italy' },
      { name: 'F', country: 'Germany' },
      { name: 'G', country: 'Spain' },
    ],
  });
  const w = Object.fromEntries(rows.map((r) => [r.name, r.weight]));
  assert.ok(Math.abs(w.C - 15) < 1e-9 && Math.abs(w.D - 15) < 1e-9);
  assert.ok(Math.abs(w.E - 10) < 1e-9);
  assert.ok(Math.abs(w.F - 10) < 1e-9 && Math.abs(w.G - 10) < 1e-9);
  assert.ok(Math.abs(sum(rows) - 100) < 1e-9);
});

for (const key of ['independance_europe_small', 'independance_europe_mid']) {
  test(`catalogue : ${key} se charge depuis WEALTH_LENS_DATA_DIR sans réseau et respecte le rapport`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-report-'));
    try {
      writeSyntheticActiveFunds(dir);
      const entry = loadCatalog().indices[key];
      assert.equal(entry.kind, 'active');
      const report = loadReport(entry.sources[0].dir, { dataDir: dir });
      const fund = await fetchHoldings(entry.sources, { dataDir: dir });
      assert.equal(fund.exact, false);
      assert.equal(fund.estimated, true);
      assert.equal(fund.holdings.length, report.holdings.length);
      // Ligne de liquidités seulement si le fonds n'est pas investi à 100 % ce mois-ci.
      const cash = Number(report.invested_pct ?? 100) < 100 ? ['Liquidités'] : [];
      assert.deepEqual(fund.stats.droppedExamples, cash);
      const published = report.holdings.filter((h) => h.weight != null);
      const cap = Math.min(...published.map((h) => h.weight));
      for (const h of fund.holdings) {
        assert.ok(h.country && h.sector, `${h.name} : pays et secteur renseignés`);
        if (h.estimated) assert.ok(h.weight * report.invested_pct <= cap + 1e-9, `${h.name} sous la 10e ligne`);
      }
      // Les 10 premières lignes gardent leur poids publié (rapporté aux actions).
      const top = fund.holdings.find((h) => h.name === published[0].name);
      assert.ok(Math.abs(top.weight * report.invested_pct - published[0].weight) < 1e-9);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('analyse : deux fonds actifs, sociétés communes regroupées, sans référence', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-report-analyze-'));
  try {
    const { sharedCount } = writeSyntheticActiveFunds(dir);
    const { indices } = loadCatalog();
    const entries = [indices.independance_europe_small, indices.independance_europe_mid];
    const r = await analyze(entries, { independance_europe_small: 6000, independance_europe_mid: 4000 }, [], { snapshot: null, dataDir: dir });
    assert.ok(!r.byCountry.some((c) => c.label === 'Non renseigné'));
    const shared = r.rows.find((x) => /Shared EuroCo 1$/i.test(x.company));
    assert.ok(shared.byPosition['Indépendance AM Europe Small'] > 0 && shared.byPosition['Indépendance AM Europe Mid'] > 0);
    assert.equal(r.overlap.pairs.length, 1);
    assert.equal(r.overlap.pairs[0].common, sharedCount);
    assert.ok(r.sources.every((s) => s.estimated));
    assert.ok(r.compositions[0].holdings.some((h) => h.estimated));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
