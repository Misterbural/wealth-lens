// Persistent runtime data directory for locally hydrated datasets.
//
// Wealth Lens does not bundle third-party proprietary market datasets (MSCI/S&P/Nasdaq
// historical series, iShares reference holdings, active-fund monthly reports) in Git.
// Instead, each self-hosted instance automatically fetches and caches them locally in
// WEALTH_LENS_DATA_DIR (default: sibling of the SQLite database, e.g. /data in Docker
// or ~/.local/share/wealth-lens on bare-metal).

import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function defaultDataDir(env = process.env) {
  if (env.WEALTH_LENS_DATA_DIR) return env.WEALTH_LENS_DATA_DIR;
  const db = env.WEALTH_LENS_DB || env.PATRIMOINE_DB;
  if (db && db !== ':memory:') return path.dirname(db);
  return path.join(os.homedir(), '.local', 'share', 'wealth-lens');
}

export const defaultBacktestDir = (env = process.env) => env.BACKTEST_DATA_DIR || path.join(defaultDataDir(env), 'backtest');
export const defaultSnapshotPath = (env = process.env) => env.PORTFOLIO_REFERENCE_SNAPSHOT || path.join(defaultDataDir(env), 'reference-snapshot.json.gz');
export const defaultActiveFundsDir = (env = process.env) => path.join(defaultDataDir(env), 'active-funds');
