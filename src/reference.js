// Référence pays / secteurs intégrée au dépôt.
//
// Les compositions MSCI (et celles de SPDR, Invesco, Euronext…) ne donnent que le
// nom et le poids des titres. Le pays et le secteur viennent des positions des
// grands ETF iShares, qui couvrent tout le marché mondial. Or iShares refuse les
// requêtes venant d'un serveur (HTTP 403 depuis un VPS) : sans copie locale, tout
// tombait en « Non renseigné ».
//
// Le pays et le secteur d'une société changent rarement : on en garde donc une
// copie compacte dans data/reference-snapshot.json.gz, régénérée de temps en temps
// depuis un ordinateur où iShares répond :
//
//   node src/cli.js reference            # télécharge les références et réécrit la copie
//   node src/cli.js reference a.csv b.csv  # ou à partir de fichiers téléchargés à la main
//
// Les références téléchargées en direct, quand elles répondent, restent
// prioritaires (plus fraîches) ; la copie complète ce qu'elles ne couvrent pas.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { defaultSnapshotPath, PROJECT_ROOT } from './data-dir.js';

export const SNAPSHOT_PATH = defaultSnapshotPath();

// 2 : colonne « classification » (MSCI prioritaire). Une copie plus ancienne est
// régénérée au démarrage (et gardée tant que la régénération échoue).
export const SNAPSHOT_VERSION = 2;

const classificationRank = (row) => (row?.classification === 'msci' ? 0 : 1);

let cached;

function readSnapshotFile(file) {
  if (!file || !fs.existsSync(file)) return null;
  const stat = fs.statSync(file);
  if (cached?.file === file && cached?.mtimeMs === stat.mtimeMs) return cached.value;
  try {
    const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
    // Stockage en colonnes : [name, ticker, isin, country, sector, classification],
    // chaînes vides pour les valeurs absentes (classification : « msci » ou vide).
    const value = {
      version: Number(raw.version) || 1,
      generatedAt: raw.generatedAt,
      sources: raw.sources,
      rows: raw.rows.map(([name, ticker, isin, country, sector, classification]) => ({
        name,
        ticker: ticker || null,
        isin: isin || null,
        country: country || null,
        sector: sector || null,
        ...(classification ? { classification } : {}),
      })),
    };
    cached = { file, mtimeMs: stat.mtimeMs, value };
    return value;
  } catch {
    return null;
  }
}

/**
 * Copie locale : { generatedAt, sources: [label], rows: [{ name, ticker, isin, country, sector }] },
 * ou null si le fichier est absent ou illisible.
 */
export function loadSnapshot(file = null) {
  if (file) return readSnapshotFile(file);
  const runtimeFile = defaultSnapshotPath();
  const hit = readSnapshotFile(runtimeFile);
  if (hit) return hit;
  const legacyFile = path.join(PROJECT_ROOT, 'data', 'reference-snapshot.json.gz');
  if (legacyFile !== runtimeFile) return readSnapshotFile(legacyFile);
  return null;
}

/**
 * Écrit la copie à partir de lignes de positions (déjà nettoyées). Les doublons
 * (même nom, ticker et ISIN) sont retirés ; seules les lignes avec un pays ou
 * un secteur sont gardées.
 */
export function writeSnapshot(rows, sources, file = defaultSnapshotPath(), now = new Date()) {
  const seen = new Set();
  const out = [];
  // Lignes classées par MSCI d'abord : en cas de doublon, c'est leur pays / secteur qui reste.
  const ordered = rows.map((r, i) => [r, i]).sort(([a, i], [b, j]) => classificationRank(a) - classificationRank(b) || i - j);
  for (const [r] of ordered) {
    if (!r.name || (!r.country && !r.sector)) continue;
    const row = [r.name, r.ticker || '', r.isin || '', r.country || '', r.sector || '', r.classification || ''].map((v) => String(v).trim());
    const key = row.slice(0, 3).join('|').toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  const payload = { version: SNAPSHOT_VERSION, generatedAt: now.toISOString(), sources, rows: out };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(payload), { level: 9 }));
  cached = undefined;
  return { file, rows: out.length };
}
