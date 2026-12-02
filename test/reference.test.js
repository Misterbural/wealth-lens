import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { analyze } from '../src/analyze.js';
import { loadSnapshot, writeSnapshot } from '../src/reference.js';
import { clearCache } from '../src/sources.js';
import { holdings, mockFetch } from './helpers.js';

test('copie intégrée : écriture compacte puis relecture, doublons retirés', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-'));
  const file = path.join(dir, 'snap.json.gz');
  const rows = await holdings('ishares_acwi_reference.csv');
  const { rows: count } = writeSnapshot([...rows, ...rows, { name: 'SANS INFO' }], ['ACWI'], file, new Date('2026-10-31'));
  assert.equal(count, rows.length);
  const snap = loadSnapshot(file);
  assert.equal(snap.generatedAt.slice(0, 10), '2026-10-31');
  assert.deepEqual(snap.sources, ['ACWI']);
  const arm = snap.rows.find((r) => r.ticker === 'ARM');
  assert.equal(arm.country, 'United Kingdom');
  assert.equal(arm.isin, null);
});

test('analyze : la copie intégrée complète pays et secteur quand iShares refuse (403)', async (t) => {
  clearCache();
  mockFetch(t, { 'msci.test': 'msci_752969.json' }); // ishares.test → 404, comme un 403 depuis un serveur
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-'));
  const file = path.join(dir, 'snap.json.gz');
  const { rows: n } = writeSnapshot(await holdings('ishares_us_names.csv'), ['IVV'], file, new Date('2026-10-31'));
  const entries = [{ key: 'acwi', label: 'MSCI ACWI', sources: [{ type: 'http', url: 'https://msci.test/acwi.json' }] }];
  const references = [{ type: 'http', url: 'https://ishares.test/acwi.csv', label: 'iShares ACWI' }];
  const result = await analyze(entries, { acwi: 1_000 }, references, { snapshot: loadSnapshot(file) });
  assert.deepEqual(result.reference.used, [`copie intégrée du 2026-10-31 (${n} lignes)`]);
  assert.equal(result.reference.errors.length, 1);
  const lilly = result.rows.find((r) => /lilly/i.test(r.company));
  assert.equal(lilly.country, 'États-Unis');
  assert.equal(lilly.sector, 'Santé');
  assert.equal(lilly.currency, 'USD');
  assert.ok(lilly.enriched);
});
