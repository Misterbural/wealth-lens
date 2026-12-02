import './people.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import YAML from 'yaml';

import { fundDetail, fundReportDiff, listFunds } from '../src/fund-history.js';
import { createAppServer } from '../src/server.js';

function writeSyntheticFundReports(dataDir) {
  const dir = path.join(dataDir, 'active-funds', 'independance-europe-small');
  fs.mkdirSync(dir, { recursive: true });
  const r1 = {
    label: 'Indépendance AM Europe Small',
    report: 'Rapport mensuel Indépendance AM',
    as_of: '2026-08-31',
    url: 'https://example.invalid/260831-small.pdf',
    invested_pct: 94.0,
    countries: { France: 30, Allemagne: 25, Italie: 20, rest: 25 },
    holdings: [
      { name: 'GTT', country: 'France', sector: 'Énergie', weight: 6.0 },
      { name: 'Ipsos', country: 'France', sector: 'Services de communication', weight: 5.0 },
      { name: 'Technip Energies', country: 'France', sector: 'Énergie', weight: 4.5 },
      { name: 'Danieli', country: 'Italie', sector: 'Industrie' },
      { name: 'Krones', country: 'Allemagne', sector: 'Industrie' },
    ],
  };
  const r2 = {
    label: 'Indépendance AM Europe Small',
    report: 'Rapport mensuel Indépendance AM',
    as_of: '2026-09-30',
    url: 'https://example.invalid/260930-small.pdf',
    invested_pct: 96.5,
    countries: { France: 34, Allemagne: 22, Italie: 18, rest: 26 },
    holdings: [
      { name: 'GTT', country: 'France', sector: 'Énergie', weight: 6.8 },
      { name: 'Technip Energies', country: 'France', sector: 'Énergie', weight: 4.2 },
      { name: 'Bilfinger', country: 'Allemagne', sector: 'Industrie', weight: 4.0 },
      { name: 'Danieli', country: 'Italie', sector: 'Industrie' },
      { name: 'Buzzi', country: 'Italie', sector: 'Matériaux' },
    ],
  };
  fs.writeFileSync(path.join(dir, '2026-08-31.yaml'), YAML.stringify(r1));
  fs.writeFileSync(path.join(dir, '2026-09-30.yaml'), YAML.stringify(r2));
  return { r1, r2 };
}

test('fund-history: computes entries, exits, Top 10 shifts, countries, and sectors from runtime dataDir reports', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-fund-hist-'));
  try {
    const { r1, r2 } = writeSyntheticFundReports(tmpDir);

    const direct = fundReportDiff(r1, r2, 'Indépendance AM Europe Small');
    assert.equal(direct.before.count, 5);
    assert.equal(direct.after.count, 5);
    assert.equal(direct.kept, 3);
    assert.deepEqual(direct.entries.map((x) => x.company).sort(), ['Bilfinger', 'Buzzi']);
    assert.deepEqual(direct.exits.map((x) => x.company).sort(), ['Ipsos', 'Krones']);

    const bilfEntry = direct.entries.find((x) => x.company === 'Bilfinger');
    assert.equal(bilfEntry.weight, 4.0);
    const buzziEntry = direct.entries.find((x) => x.company === 'Buzzi');
    assert.equal(buzziEntry.weight, null);

    const gttTop = direct.topChanges.find((x) => x.company === 'GTT');
    assert.ok(gttTop);
    assert.ok(Math.abs(gttTop.diffPct - 0.8) < 1e-6);

    const frCountry = direct.byCountry.find((c) => c.label === 'France');
    assert.ok(frCountry && Math.abs(frCountry.diffPct - 4.0) < 1e-6);
    assert.ok(direct.bySector.length >= 2);

    const listed = listFunds({ dataDir: tmpDir });
    const small = listed.find((f) => f.key === 'independance_europe_small');
    assert.ok(small);
    assert.equal(small.since, '2026-08-31');
    assert.equal(small.reports.length, 2);
    assert.equal(small.reports[0].asOf, '2026-09-30');
    assert.equal(small.reports[0].entries, 2);
    assert.equal(small.reports[0].exits, 2);
    assert.equal(small.reports[1].first, true);

    const det = fundDetail('independance_europe_small', '2026-09-30', { dataDir: tmpDir });
    assert.equal(det.after.asOf, '2026-09-30');
    assert.equal(det.before.asOf, '2026-08-31');
    assert.equal(det.entries.length, 2);
    assert.equal(det.exits.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('HTTP API /api/indices/:key & /history exposes active-fund monthly reports and month-over-month diff', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-fund-api-'));
  writeSyntheticFundReports(tmpDir);
  const server = createAppServer({ patrimoineDb: ':memory:', dataDir: tmpDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const list = await (await fetch(`${base}/api/indices`)).json();
    const smallRow = list.indices.find((x) => x.key === 'independance_europe_small');
    assert.equal(smallRow.reportsCount, 2);

    const detail = await (await fetch(`${base}/api/indices/independance_europe_small`)).json();
    assert.equal(detail.kind, 'active');
    assert.equal(detail.fundHistory.reports.length, 2);
    assert.equal(detail.fundHistory.since, '2026-08-31');

    const histRes = await fetch(`${base}/api/indices/independance_europe_small/history?date=2026-09-30`);
    assert.equal(histRes.status, 200);
    const hist = await histRes.json();
    assert.equal(hist.before.asOf, '2026-08-31');
    assert.equal(hist.after.asOf, '2026-09-30');
    assert.equal(hist.entries.length, 2);
    assert.equal(hist.exits.length, 2);

    // Mid fund has 0 reports in this tmpDir -> 400.
    assert.equal((await fetch(`${base}/api/indices/independance_europe_mid/history`)).status, 400);
    // Unknown fund -> 404.
    assert.equal((await fetch(`${base}/api/indices/msci_world/history`)).status, 404);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
