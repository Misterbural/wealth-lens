// Automatic first-launch & on-demand hydration of locally cached third-party datasets.
//
// Wealth Lens keeps proprietary third-party data out of Git. On first boot (or on demand
// via POST /api/backtest/refresh or CLI commands), each self-hosted instance fetches its
// own local copy into WEALTH_LENS_DATA_DIR:
//   - backtest/<id>.json + backtest/index.json + backtest/msci-world-eur-net-monthly.json
//   - reference-snapshot.json.gz (optional country/sector reference from catalog ETFs)
//   - active-funds/<fund>/<YYYY-MM-DD>.yaml (monthly active-fund reports)

import fs from 'node:fs';
import path from 'node:path';

import { backtestNeedsUpgrade, isBacktestHydrated, readSeries, SERIES, RATE, updateBacktestData } from './backtest-data.js';
import { loadCatalog } from './catalog.js';
import { defaultBacktestDir, defaultDataDir, defaultSnapshotPath } from './data-dir.js';
import { hasAnyActiveFundReports, updateFunds } from './fund-update.js';
import { backupIndices, restoreIndices } from './indices-backup.js';
import { isEquityRow } from './normalize.js';
import { loadSnapshot, SNAPSHOT_VERSION, writeSnapshot } from './reference.js';
import { describeSource, fetchRaw } from './sources.js';

const REFERENCE_MAX_AGE_MS = 30 * 86_400_000;

/**
 * Build or refresh the local country/sector reference snapshot (`reference-snapshot.json.gz`)
 * from either catalog reference ETFs or user-supplied local CSV/XLSX files.
 */
export async function refreshReferenceSnapshot({
  file = defaultSnapshotPath(),
  files = [],
  catalog = loadCatalog(),
  fetchRawFn = fetchRaw,
  log = () => {},
} = {}) {
  const specs = files.length
    ? files.map((arg) => {
        // « msci:fichier.csv » : positions d'un ETF répliquant un indice MSCI (pays / secteur MSCI, prioritaires).
        const msci = /^msci:/i.test(arg);
        const f = msci ? arg.slice(5) : arg;
        return { type: 'file', filename: path.basename(f), data: fs.readFileSync(f), label: path.basename(f), ...(msci && { classification: 'msci' }) };
      })
    : (catalog?.reference || []);
  const rows = [];
  const sources = [];
  const errors = [];
  for (const spec of specs) {
    try {
      const raw = await fetchRawFn(spec);
      const byClass = raw.some((r) => isEquityRow(r, true));
      const equities = raw.filter((r) => isEquityRow(r, byClass));
      if (!equities.length) throw new Error('aucune ligne action');
      const withCountry = equities.filter((h) => h.country).length;
      log(`  ✓ ${describeSource(spec)} : ${equities.length} titres (${withCountry} avec pays)`);
      rows.push(...(spec.classification === 'msci' ? equities.map((r) => ({ ...r, classification: 'msci' })) : equities));
      sources.push(describeSource(spec));
    } catch (e) {
      const msg = String(e?.message || e).split('\n').at(-1).replace(/^- /, '');
      errors.push(`${describeSource(spec)}: ${msg}`);
      log(`  ✗ ${msg}`);
    }
  }
  if (!sources.length) {
    return { ok: false, file, rows: 0, sources: [], error: errors.join('; ') || 'No reference sources reachable.' };
  }
  const written = writeSnapshot(rows, sources, file);
  return { ok: true, file: written.file, rows: written.rows, sources, error: null };
}

function countBacktestSeries(dir) {
  if (!dir) return 0;
  try {
    const p = path.join(dir, 'index.json');
    if (!fs.existsSync(p)) return 0;
    const m = JSON.parse(fs.readFileSync(p, 'utf8'));
    return Array.isArray(m?.series) ? m.series.length : 0;
  } catch {
    return [...SERIES, RATE].filter((s) => Boolean(readSeries(s.id, dir))).length;
  }
}

/**
 * Create a deduplicated, non-blocking dataset hydrator bound to a server's runtime dataDir.
 */
export function createHydrator({
  dataDir = defaultDataDir(),
  backtestDir = dataDir ? path.join(dataDir, 'backtest') : defaultBacktestDir(),
  snapshotPath = dataDir ? path.join(dataDir, 'reference-snapshot.json.gz') : defaultSnapshotPath(),
  backupsDir = dataDir ? path.join(dataDir, 'backups') : null,
  backtestUpdater = null,
  referenceUpdater = null,
  activeFundsUpdater = null,
  log = console.log,
} = {}) {
  const state = {
    backtest: { loading: false, startedAt: null, finishedAt: null, error: null },
    reference: { loading: false, startedAt: null, finishedAt: null, error: null },
    activeFunds: { loading: false, startedAt: null, finishedAt: null, error: null },
  };
  const inFlight = { backtest: null, reference: null, activeFunds: null };

  const status = () => {
    const btReady = isBacktestHydrated(backtestDir);
    const snap = loadSnapshot(snapshotPath);
    const afReady = hasAnyActiveFundReports({ dataDir });
    return {
      backtest: {
        ready: btReady,
        loading: state.backtest.loading,
        seriesCount: countBacktestSeries(backtestDir),
        error: state.backtest.error,
        startedAt: state.backtest.startedAt,
        finishedAt: state.backtest.finishedAt,
      },
      reference: {
        ready: Boolean(snap?.rows?.length),
        loading: state.reference.loading,
        rows: snap?.rows?.length || 0,
        error: state.reference.error,
        startedAt: state.reference.startedAt,
        finishedAt: state.reference.finishedAt,
      },
      activeFunds: {
        ready: afReady,
        loading: state.activeFunds.loading,
        error: state.activeFunds.error,
        startedAt: state.activeFunds.startedAt,
        finishedAt: state.activeFunds.finishedAt,
      },
    };
  };

  async function hydrateBacktest({ force = false } = {}) {
    if (!backtestDir) return { skipped: true, reason: 'no-data-dir', added: 0 };
    if (!inFlight.backtest) {
      try {
        const restored = restoreIndices({ dir: backtestDir, backupsDir });
        if (restored.length) log(`wealth-lens: backtest series restored from backup (${restored.join(', ')})`);
      } catch (e) {
        log(`wealth-lens: backtest series restore failed (${e.message})`);
      }
    }
    // Séries d'une version antérieure (sans niveaux ni taux en dollars) : complétées, elles restent lisibles entre-temps.
    if (!force && isBacktestHydrated(backtestDir) && !backtestNeedsUpgrade(backtestDir)) return { skipped: true, reason: 'already-ready', added: 0 };
    if (inFlight.backtest) return inFlight.backtest;

    state.backtest.loading = true;
    state.backtest.startedAt = new Date().toISOString();
    state.backtest.error = null;

    const run = (async () => {
      try {
        log('wealth-lens: importing backtest historical market series...');
        const results = backtestUpdater
          ? await backtestUpdater({ dir: backtestDir })
          : await updateBacktestData({ dir: backtestDir, log: () => {} });
        const list = Array.isArray(results) ? results : [];
        const added = list.reduce((s, r) => s + (Number(r?.added) || 0), 0);
        const okCount = list.filter((r) => r?.status === 'ok').length;
        const ready = isBacktestHydrated(backtestDir);
        if (!ready) {
          const errs = list.filter((r) => r?.status === 'error').map((r) => `${r.label || r.id}: ${r.error}`);
          state.backtest.error = errs[0] || 'Could not download historical series (check internet connectivity).';
          log(`wealth-lens: backtest import incomplete (${state.backtest.error})`);
        } else {
          state.backtest.error = null;
          log(`wealth-lens: backtest historical series ready (${countBacktestSeries(backtestDir)} series, +${added} points)`);
          // Une série refusée garde ses anciens points : le journal dit laquelle et pourquoi.
          const failed = list.filter((r) => r?.status === 'error');
          if (failed.length) log(`wealth-lens: backtest series not updated: ${failed.map((r) => r.label || r.id).join(', ')} (${failed[0].error})`);
        }
        return { ok: ready, okCount, added, results: list };
      } catch (e) {
        state.backtest.error = e.message || String(e);
        log(`wealth-lens: backtest import failed (${state.backtest.error})`);
        return { ok: false, added: 0, error: state.backtest.error };
      } finally {
        state.backtest.loading = false;
        state.backtest.finishedAt = new Date().toISOString();
        inFlight.backtest = null;
      }
    })();

    inFlight.backtest = run;
    return run;
  }

  async function hydrateReference({ force = false } = {}) {
    if (!snapshotPath) return { skipped: true, reason: 'no-data-dir' };
    const existing = loadSnapshot(snapshotPath);
    // Copie d'un format antérieur (sans classification MSCI) : régénérée, gardée en cas d'échec.
    // Copie de plus de 30 jours : rafraîchie (nouvelles sociétés entrées dans les indices).
    const fresh = existing && Date.now() - Date.parse(existing.generatedAt || 0) < REFERENCE_MAX_AGE_MS;
    if (!force && existing && existing.version >= SNAPSHOT_VERSION && fresh) return { skipped: true, reason: 'already-ready' };
    if (inFlight.reference) return inFlight.reference;

    state.reference.loading = true;
    state.reference.startedAt = new Date().toISOString();
    state.reference.error = null;

    const run = (async () => {
      try {
        const res = referenceUpdater
          ? await referenceUpdater({ file: snapshotPath })
          : await refreshReferenceSnapshot({ file: snapshotPath, log: () => {} });
        if (res?.ok) {
          state.reference.error = null;
          log(`wealth-lens: reference country/sector snapshot ready (${res.rows} companies)`);
        } else {
          state.reference.error = res?.error || 'Reference sources unavailable.';
          log(`wealth-lens: reference snapshot skipped (${state.reference.error})`);
        }
        return res;
      } catch (e) {
        state.reference.error = e.message || String(e);
        log(`wealth-lens: reference snapshot failed (${state.reference.error})`);
        return { ok: false, error: state.reference.error };
      } finally {
        state.reference.loading = false;
        state.reference.finishedAt = new Date().toISOString();
        inFlight.reference = null;
      }
    })();

    inFlight.reference = run;
    return run;
  }

  async function hydrateActiveFunds({ force = false } = {}) {
    if (!dataDir) return { skipped: true, reason: 'no-data-dir', count: 0 };
    if (!force && hasAnyActiveFundReports({ dataDir })) return { skipped: true, reason: 'already-ready', count: 0 };
    if (inFlight.activeFunds) return inFlight.activeFunds;

    state.activeFunds.loading = true;
    state.activeFunds.startedAt = new Date().toISOString();
    state.activeFunds.error = null;

    const run = (async () => {
      try {
        const results = activeFundsUpdater
          ? await activeFundsUpdater({ dataDir, snapshotFile: snapshotPath })
          : await updateFunds({ dryRun: false, dataDir, snapshotFile: snapshotPath, log: () => {} });
        const list = Array.isArray(results) ? results : [];
        const written = list.filter((r) => r?.file).length;
        const errs = list.filter((r) => r?.error).map((r) => `${r.fund}: ${r.error}`);
        state.activeFunds.error = errs.length && !written ? errs[0] : null;
        if (written) log(`wealth-lens: active-fund reports hydrated (${written} report${written > 1 ? 's' : ''})`);
        return { ok: !state.activeFunds.error, count: written, results: list };
      } catch (e) {
        state.activeFunds.error = e.message || String(e);
        log(`wealth-lens: active-fund hydration failed (${state.activeFunds.error})`);
        return { ok: false, count: 0, error: state.activeFunds.error };
      } finally {
        state.activeFunds.loading = false;
        state.activeFunds.finishedAt = new Date().toISOString();
        inFlight.activeFunds = null;
      }
    })();

    inFlight.activeFunds = run;
    return run;
  }

  async function hydrateAll({ force = false } = {}) {
    // Run backtest in parallel with reference -> activeFunds (so activeFunds can reuse the reference snapshot).
    const btPromise = hydrateBacktest({ force });
    const refAndFundsPromise = (async () => {
      const ref = await hydrateReference({ force });
      const funds = await hydrateActiveFunds({ force });
      return { ref, funds };
    })();
    const [backtest, { ref: reference, funds: activeFunds }] = await Promise.all([btPromise, refAndFundsPromise]);
    return { backtest, reference, activeFunds };
  }

  /** Copie du jour de l'historique des indices ; pas pendant un import, qui la rendrait incomplète. */
  const backupBacktest = (date) => (state.backtest.loading ? null : backupIndices({ dir: backtestDir, backupsDir, date }));

  return {
    dataDir,
    backtestDir,
    backupBacktest,
    snapshotPath,
    status,
    hydrateBacktest,
    hydrateReference,
    hydrateActiveFunds,
    hydrateAll,
  };
}
