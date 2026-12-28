// Copie quotidienne de l'historique des indices (backtest/*.json), à côté de celle de la base.
//
// Ces séries ne se retéléchargent pas toujours : MSCI peut refuser le serveur (voir backtest-data.js), et
// certaines (MSCI Europe, World Quality) n'ont pas d'autre source. Un seul fichier compressé par jour,
// backups/indices-AAAA-MM-JJ.json.gz, envoyé hors du serveur avec la base. Une série absente ou illisible
// est remise depuis la copie la plus récente qui la contient, au démarrage et avant chaque mise à jour.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { filePath, RATE, readSeries, SERIES, USD_RATE, writeManifest } from './backtest-data.js';

const IDS = [...SERIES, RATE, USD_RATE].map((s) => s.id);
const NAME = /^indices-\d{4}-\d{2}-\d{2}\.json\.gz$/;
const valid = (s) => s?.dates?.length > 0 && s.levels?.length === s.dates.length;

/** Copies présentes, la plus récente d'abord. */
const copies = (backupsDir) => (fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir).filter((f) => NAME.test(f)).sort().reverse() : []);

/** Copie du jour. Renvoie son chemin, ou null si elle existe déjà, s'il n'y a rien à copier ou si une série est illisible. */
export function backupIndices({ dir, backupsDir, date, keep = 14 }) {
  if (!dir || !backupsDir || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
  const target = path.join(backupsDir, `indices-${date}.json.gz`);
  if (fs.existsSync(target)) return null;
  const present = IDS.filter((id) => fs.existsSync(filePath(id, dir)));
  const series = present.map((id) => readSeries(id, dir));
  if (!series.length || !series.every(valid)) return null;
  fs.mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
  // Écrite à part puis renommée : jamais de copie du jour à moitié écrite.
  fs.writeFileSync(`${target}.tmp`, zlib.gzipSync(JSON.stringify({ date, series })), { mode: 0o600 });
  fs.renameSync(`${target}.tmp`, target);
  for (const f of copies(backupsDir).slice(keep)) fs.rmSync(path.join(backupsDir, f), { force: true });
  return target;
}

/** Remet les séries absentes ou illisibles ; celles en place ne sont jamais remplacées. Renvoie leurs identifiants. */
export function restoreIndices({ dir, backupsDir }) {
  if (!dir || !backupsDir) return [];
  const missing = new Set(IDS.filter((id) => !valid(readSeries(id, dir))));
  const restored = [];
  for (const f of missing.size ? copies(backupsDir) : []) {
    let series;
    try {
      series = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(backupsDir, f)))).series;
    } catch {
      continue; // copie abîmée : la précédente
    }
    for (const s of Array.isArray(series) ? series : []) {
      if (!missing.has(s?.id) || !valid(s)) continue;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(filePath(s.id, dir), `${JSON.stringify(s)}\n`);
      missing.delete(s.id);
      restored.push(s.id);
    }
    if (!missing.size) break;
  }
  if (restored.length) writeManifest(dir);
  return restored;
}
