import './people.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';

import { isBacktestHydrated, readSeries } from '../src/backtest-data.js';
import { createHydrator } from '../src/hydrate.js';
import { backupIndices, restoreIndices } from '../src/indices-backup.js';
import { offsiteBackup } from '../src/patrimoine-sync.js';
import { writeSyntheticBacktest } from './helpers/synthetic-datasets.js';

const setup = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-idx-bak-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'backtest');
  writeSyntheticBacktest(dir, { from: '2024-01-01', to: '2024-06-28' });
  return { root, dir, backupsDir: path.join(root, 'backups') };
};

test('historique des indices : une copie par jour, 14 gardées, la base laissée tranquille', (t) => {
  const { dir, backupsDir } = setup(t);
  const first = backupIndices({ dir, backupsDir, date: '2026-11-01' });
  assert.equal(path.basename(first), 'indices-2026-11-01.json.gz');
  assert.equal(fs.statSync(first).mode & 0o777, 0o600);
  assert.equal(backupIndices({ dir, backupsDir, date: '2026-11-01' }), null, 'déjà faite ce jour-là');
  fs.writeFileSync(path.join(backupsDir, 'wealth-lens-2026-01-01.db'), 'base');
  for (let d = 2; d <= 20; d++) backupIndices({ dir, backupsDir, date: `2026-11-${String(d).padStart(2, '0')}` });
  const files = fs.readdirSync(backupsDir).sort();
  assert.equal(files.length, 15);
  assert.equal(files[0], 'indices-2026-11-07.json.gz');
  assert.ok(files.includes('wealth-lens-2026-01-01.db'));

  // Une série illisible : pas de nouvelle copie, qui pousserait dehors les bonnes.
  fs.writeFileSync(path.join(dir, 'msci_europe.json'), '{"dates":[');
  assert.equal(backupIndices({ dir, backupsDir, date: '2026-11-21' }), null);
  assert.equal(backupIndices({ dir: path.join(dir, 'absent'), backupsDir, date: '2026-11-21' }), null);
  assert.equal(backupIndices({ dir, backupsDir, date: '../x' }), null);
});

test('restauration : séries absentes ou illisibles seulement, depuis la copie la plus récente qui les a', (t) => {
  const { dir, backupsDir } = setup(t);
  const europe = readSeries('msci_europe', dir);
  const world = readSeries('msci_world', dir);
  assert.deepEqual(restoreIndices({ dir, backupsDir }), [], 'aucune copie');
  backupIndices({ dir, backupsDir, date: '2026-11-01' });
  fs.rmSync(path.join(dir, 'msci_europe.json'));
  backupIndices({ dir, backupsDir, date: '2026-11-02' }); // copie sans MSCI Europe
  fs.writeFileSync(path.join(backupsDir, 'indices-2026-11-03.json.gz'), 'abîmée');
  fs.writeFileSync(path.join(backupsDir, 'indices-2026-11-04.json.gz'), zlib.gzipSync(JSON.stringify({ series: [{ id: '../../pirate', dates: ['2026-01-01'], levels: [1] }, { id: 'msci_europe', dates: ['2026-01-01'], levels: [] }] })));
  fs.writeFileSync(path.join(dir, 'msci_world.json'), 'illisible');
  const local = { ...readSeries('msci_usa', dir), variant: 'plus récente' };
  fs.writeFileSync(path.join(dir, 'msci_usa.json'), JSON.stringify(local));
  assert.deepEqual(restoreIndices({ dir, backupsDir }).sort(), ['msci_europe', 'msci_world']);
  assert.deepEqual(readSeries('msci_europe', dir), europe);
  assert.deepEqual(readSeries('msci_world', dir), world);
  assert.deepEqual(readSeries('msci_usa', dir), local, 'série en place gardée');
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')).series.some((s) => s.id === 'msci_europe'));
  assert.ok(!fs.existsSync(path.join(dir, '../../pirate.json')));
});

test('serveur perdu : la copie posée dans backups suffit à retrouver les séries au démarrage', async (t) => {
  const { root, dir, backupsDir } = setup(t);
  const europe = readSeries('msci_europe', dir);
  let during;
  const make = (updater) => createHydrator({ dataDir: root, log: () => {}, backtestUpdater: updater });
  const before = make(async () => {
    during = before.backupBacktest('2026-11-02');
    return [];
  });
  assert.ok(before.backupBacktest('2026-11-01'));
  fs.rmSync(dir, { recursive: true });

  let ready;
  const after = make(async ({ dir: d }) => {
    ready = isBacktestHydrated(d); // séries remises avant la mise à jour, qui peut donc les compléter
    return [];
  });
  await after.hydrateBacktest({ force: true });
  assert.equal(ready, true);
  assert.deepEqual(readSeries('msci_europe', dir), europe);
  await before.hydrateBacktest({ force: true });
  assert.equal(during, null, 'pas de copie pendant un import');
  assert.ok(before.backupBacktest('2026-11-02'));
  assert.equal(createHydrator({ dataDir: null, backtestDir: null, snapshotPath: null }).backupBacktest('2026-11-02'), null);
  assert.equal(fs.readdirSync(backupsDir).length, 2);
});

test('envoi hors serveur : la copie des indices part avec la base, chacune une fois', async (t) => {
  const { dir, backupsDir } = setup(t);
  fs.mkdirSync(backupsDir, { recursive: true });
  const db = path.join(backupsDir, 'wealth-lens-2027-02-01.db');
  fs.writeFileSync(db, 'base');
  const store = { backupFile: () => db };
  const sent = [];
  let refuse = false;
  const upload = async (file) => {
    if (refuse) throw new Error('réseau');
    sent.push(path.basename(file));
    return path.basename(file);
  };
  const send = () => offsiteBackup(store, '2027-02-01', () => {}, { config: {}, upload });
  assert.equal(await send(), 'wealth-lens-2027-02-01.db');
  assert.equal(await send(), null);
  backupIndices({ dir, backupsDir, date: '2027-02-01' }); // copie faite plus tard, après un import
  refuse = true;
  assert.equal(await send(), null);
  refuse = false;
  assert.equal(await send(), 'indices-2027-02-01.json.gz');
  assert.equal(await send(), null);
  assert.deepEqual(sent, ['wealth-lens-2027-02-01.db', 'indices-2027-02-01.json.gz']);
});
