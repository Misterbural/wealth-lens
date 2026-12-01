// Suivi des rebalancements des indices MSCI (World Momentum, USA Quality…).
//
//   node src/cli.js rebalances            # relève les compositions et enregistre les changements
//   node src/cli.js rebalances --dry-run  # relève et compare, sans rien écrire
//
// Lancé chaque jour par GitHub Actions (.github/workflows/index-rebalances.yml)
// pour les indices marqués `watch_rebalances: true` dans catalog.yaml.
//
// MSCI ne publie gratuitement que la composition du jour (outil « index
// constituents », sans date ni historique) : pour voir un avant / après, il faut
// relever la composition soi-même et garder la veille du changement.
//
// Ce qui est enregistré dans data/index-history/<indice>/<date>.json :
//   - « baseline » : premier relevé, point de départ du suivi ;
//   - « before »   : dernière composition avant un changement (la veille) ;
//   - « after »    : première composition après le changement.
// Le relevé de chaque jour sans changement n'est pas versionné (il ferait un
// commit par jour) : il est gardé dans un dossier de travail (`--cache`, mis en
// cache par GitHub Actions) pour servir de « before » le jour où l'indice change.
// Sans ce relevé, l'avant est le dernier fichier enregistré (poids plus anciens).
//
// Un changement = au moins une société entrée ou sortie, ou des poids qui
// bougent nettement d'un jour à l'autre (rotation ≥ 5 %, alors que la simple
// évolution des cours fait moins de 1 % par jour). Il est qualifié de
// « rebalancement » à partir de 4 entrées / sorties ou 5 % de rotation, sinon de
// « changement ponctuel » (fusion, rachat, scission…).

import fs from 'node:fs';
import path from 'node:path';

import { compareIndices } from './analyze.js';
import { companyName } from './company-name.js';
import { loadCatalog } from './catalog.js';
import { cleanHoldings } from './normalize.js';
import { fetchRaw, PROJECT_ROOT } from './sources.js';

export const HISTORY_DIR = process.env.PORTFOLIO_INDEX_HISTORY || path.join(PROJECT_ROOT, 'data', 'index-history');

const DAILY_TURNOVER_THRESHOLD = 5; // % : au-delà, les poids ont été revus (pas seulement les cours)
const REBALANCE_MIN_MOVES = 4; // entrées + sorties à partir desquelles on parle de rebalancement
const RECENT_DAYS = 7; // âge maximal du relevé de la veille pour servir d'« avant »

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const round = (v) => Math.round(v * 1e6) / 1e6;
const day = (d) => d.toISOString().slice(0, 10);
const daysBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

/** Indices suivis : `watch_rebalances: true` et une source MSCI. */
export function watchedIndices(catalog = loadCatalog()) {
  return Object.values(catalog.indices)
    .filter((e) => e.watchRebalances)
    .map((e) => ({ ...e, msci: e.sources.find((s) => s.type === 'msci') }))
    .filter((e) => e.msci);
}

// ------------------------------------------------------------------ fichiers

/** Une ligne par société : les commits montrent clairement ce qui a changé. */
export function serializeSnapshot(s) {
  const { constituents, ...meta } = s;
  const head = JSON.stringify(meta, null, 2).replace(/\n}$/, '');
  const rows = constituents.map((c) => `    ${JSON.stringify(c)}`).join(',\n');
  return `${head},\n  "constituents": [\n${rows}\n  ]\n}\n`;
}

function writeJson(file, snapshot) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, serializeSnapshot(snapshot));
  return file;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Relevés enregistrés d'un indice, du plus ancien au plus récent. */
export function listSnapshots(key, dir = HISTORY_DIR) {
  const folder = path.join(dir, key);
  if (!fs.existsSync(folder)) return [];
  return fs
    .readdirSync(folder)
    .filter((f) => DATE_RE.test(f.replace(/\.json$/, '')) && f.endsWith('.json'))
    .sort()
    .map((f) => readJson(path.join(folder, f)))
    .filter((s) => s?.constituents?.length);
}

export function loadSnapshotOf(key, date, dir = HISTORY_DIR) {
  if (!DATE_RE.test(String(date))) return null;
  return readJson(path.join(dir, key, `${date}.json`));
}

// ------------------------------------------------------------------ comparaison

/** Comparaison rapide, nom par nom tel qu'écrit par MSCI (sans regroupement des classes d'actions). */
export function quickDiff(before, after) {
  const b = new Map(before.constituents.map(([n, w]) => [n, w]));
  const a = new Map(after.constituents.map(([n, w]) => [n, w]));
  const entries = [...a.keys()].filter((n) => !b.has(n));
  const exits = [...b.keys()].filter((n) => !a.has(n));
  let moved = 0;
  for (const n of new Set([...a.keys(), ...b.keys()])) moved += Math.abs((a.get(n) || 0) - (b.get(n) || 0));
  const turnoverPct = moved / 2;
  const moves = entries.length + exits.length;
  return {
    entries: entries.length,
    exits: exits.length,
    entriesPct: entries.reduce((s, n) => s + a.get(n), 0),
    exitsPct: exits.reduce((s, n) => s + b.get(n), 0),
    turnoverPct,
    countBefore: b.size,
    countAfter: a.size,
    kind: moves >= REBALANCE_MIN_MOVES || turnoverPct >= DAILY_TURNOVER_THRESHOLD ? 'rebalancement' : 'changement ponctuel',
  };
}

/** L'indice a-t-il changé entre deux relevés ? (`consecutive` : relevés de deux jours proches) */
export function hasChanged(diff, consecutive) {
  return diff.entries + diff.exits > 0 || (consecutive && diff.turnoverPct >= DAILY_TURNOVER_THRESHOLD);
}

/** Changements enregistrés : chaque relevé « after » et celui qui le précède. */
export function listEvents(key, dir = HISTORY_DIR) {
  const snaps = listSnapshots(key, dir);
  const events = [];
  snaps.forEach((s, i) => {
    if (s.role !== 'after' || i === 0) return;
    const before = snaps[i - 1];
    events.push({ before: before.date, after: s.date, beforeRole: before.role, ...quickDiff(before, s) });
  });
  return events.reverse();
}

const asEntry = (key, label, snapshot) => ({
  key,
  label,
  sources: [
    {
      type: 'file',
      filename: `${snapshot.date}.json`,
      label: `Relevé MSCI du ${snapshot.date}`,
      data: Buffer.from(JSON.stringify({ constituents: snapshot.constituents.map(([security_name, security_weight]) => ({ security_name, security_weight })) })),
    },
  ],
});

/**
 * Détail d'un changement, société par société (classes d'actions regroupées,
 * pays et secteur complétés par la copie de référence) : entrées, sorties,
 * variations de poids, répartition par pays et par secteur avant / après.
 * Tous les poids en % de l'indice ; diffPct = après − avant.
 */
export async function rebalanceDetail(before, after, references = []) {
  const label = after.label || after.index;
  const cmp = await compareIndices(asEntry('after', `${label} (après)`, after), asEntry('before', `${label} (avant)`, before), references);
  const rows = cmp.companies.map((c) => ({
    company: companyName(c.company),
    country: c.country,
    sector: c.sector,
    beforePct: c.bPct,
    afterPct: c.aPct,
    diffPct: c.diffPct,
  }));
  const sum = (list, f) => list.reduce((s, x) => s + x[f], 0);
  const entries = rows.filter((r) => r.afterPct > 0 && !(r.beforePct > 0)).sort((x, y) => y.afterPct - x.afterPct);
  const exits = rows.filter((r) => r.beforePct > 0 && !(r.afterPct > 0)).sort((x, y) => y.beforePct - x.beforePct);
  const kept = rows.filter((r) => r.beforePct > 0 && r.afterPct > 0);
  const top = (f) => [...rows].filter((r) => r[f] > 0).sort((x, y) => y[f] - x[f]).slice(0, 10);
  const groups = (list) => list.map((g) => ({ label: g.label, beforePct: g.bPct, afterPct: g.aPct, diffPct: g.diffPct }));
  return {
    index: after.index,
    label,
    before: { date: before.date, role: before.role, count: cmp.b.count },
    after: { date: after.date, role: after.role, count: cmp.a.count },
    // Rotation : part de l'indice qui a changé de main (½ Σ |écarts|).
    turnoverPct: sum(rows.map((r) => ({ v: Math.abs(r.diffPct) })), 'v') / 2,
    entries,
    exits,
    entriesPct: sum(entries, 'afterPct'),
    exitsPct: sum(exits, 'beforePct'),
    kept: kept.length,
    changes: [...kept].sort((x, y) => Math.abs(y.diffPct) - Math.abs(x.diffPct)),
    topBefore: top('beforePct'),
    topAfter: top('afterPct'),
    byCountry: groups(cmp.byCountry),
    bySector: groups(cmp.bySector),
    rows,
  };
}

// ------------------------------------------------------------------ relevé quotidien

async function fetchSnapshot(entry, now) {
  const { holdings } = cleanHoldings(await fetchRaw(entry.msci));
  if (!holdings.length) throw new Error('composition vide');
  return {
    index: entry.key,
    label: entry.label,
    index_code: String(entry.msci.index_code),
    date: day(now),
    fetched_at: now.toISOString(),
    count: holdings.length,
    constituents: holdings.map((h) => [h.name, round(h.weight * 100)]).sort((x, y) => y[1] - x[1]),
  };
}

/**
 * Relève un indice et le compare au relevé précédent.
 * Renvoie { status: 'baseline' | 'unchanged' | 'changed', … } ; avec `dryRun`, n'écrit rien.
 */
export async function checkIndex(entry, { dir = HISTORY_DIR, cacheDir = null, now = new Date(), dryRun = false } = {}) {
  const current = await fetchSnapshot(entry, now);
  const stored = listSnapshots(entry.key, dir);
  const last = stored.at(-1);
  const cacheFile = cacheDir ? path.join(cacheDir, `${entry.key}.json`) : null;
  const saveCache = () => !dryRun && cacheFile && writeJson(cacheFile, { ...current, role: 'daily' });
  const base = { index: entry.key, label: entry.label, date: current.date, count: current.count };

  if (!last) {
    const file = dryRun ? null : writeJson(path.join(dir, entry.key, `${current.date}.json`), { ...current, role: 'baseline' });
    saveCache();
    return { ...base, status: 'baseline', file };
  }

  // Relevé de la veille (dossier de travail), s'il est plus récent que le dernier fichier enregistré.
  let previous = last;
  const cached = cacheFile ? readJson(cacheFile) : null;
  if (
    cached?.constituents?.length &&
    cached.index === entry.key &&
    cached.date > last.date &&
    cached.date < current.date &&
    daysBetween(cached.date, current.date) <= RECENT_DAYS
  ) {
    previous = cached;
  }
  // Déjà enregistré aujourd'hui (relance manuelle) : rien de plus à faire.
  if (last.date >= current.date) return { ...base, status: 'unchanged', previous: last.date };

  // Garde-fou : une liste soudain réduite de moitié est plus probablement une réponse partielle de MSCI.
  if (current.count < previous.constituents.length / 2) {
    throw new Error(`${entry.label} : ${current.count} sociétés au lieu de ${previous.constituents.length}, relevé ignoré`);
  }

  const consecutive = daysBetween(previous.date, current.date) <= RECENT_DAYS;
  const diff = quickDiff(previous, current);
  if (!hasChanged(diff, consecutive)) {
    saveCache();
    return { ...base, status: 'unchanged', previous: previous.date, turnoverPct: diff.turnoverPct };
  }

  const files = [];
  if (!dryRun) {
    if (previous === cached) files.push(writeJson(path.join(dir, entry.key, `${previous.date}.json`), { ...cached, role: 'before' }));
    files.push(writeJson(path.join(dir, entry.key, `${current.date}.json`), { ...current, role: 'after' }));
  }
  saveCache();
  return { ...base, status: 'changed', previous: previous.date, previousRole: previous === cached ? 'before' : previous.role, files, ...diff };
}

/** Relève tous les indices suivis ; une erreur sur un indice n'empêche pas les autres. */
export async function checkRebalances(options = {}) {
  const results = [];
  for (const entry of options.indices || watchedIndices()) {
    try {
      results.push(await checkIndex(entry, options));
    } catch (e) {
      results.push({ index: entry.key, label: entry.label, status: 'error', error: e.message });
    }
  }
  return results;
}

// ------------------------------------------------------------------ alerte

const fmt = (v, d = 2) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const frDate = (d) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }).replace(/^1 /, '1er ');
const pts = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmt(Math.abs(v))} pt`;

/** Texte Markdown du ticket d'alerte (récapitulatif d'un changement). */
export function alertMarkdown(detail, { pageUrl = null, max = 15 } = {}) {
  const list = (rows, f) =>
    rows.slice(0, max).map((r) => `| ${r.company} | ${r.country || '–'} | ${r.sector || '–'} | ${fmt(r[f])} % |`);
  const more = (rows) => (rows.length > max ? [`| … et ${rows.length - max} autres | | | |`] : []);
  const lines = [
    `## ${detail.label} : ${detail.entries.length} entrée(s), ${detail.exits.length} sortie(s)`,
    '',
    `Composition du ${frDate(detail.before.date)} comparée à celle du ${frDate(detail.after.date)}` +
      (detail.before.role === 'before' ? ' (veille du changement).' : ' (dernier relevé enregistré : les poids ont aussi bougé avec les cours).'),
    '',
    `- Sociétés : ${detail.before.count} → ${detail.after.count}`,
    `- Rotation : ${fmt(detail.turnoverPct, 1)} % de l'indice`,
    `- Entrées : ${detail.entries.length} (${fmt(detail.entriesPct, 1)} % du nouvel indice)`,
    `- Sorties : ${detail.exits.length} (${fmt(detail.exitsPct, 1)} % de l'ancien indice)`,
    '',
  ];
  if (detail.entries.length) {
    lines.push('### Entrées', '', '| Société | Pays | Secteur | Poids après |', '|---|---|---|---:|', ...list(detail.entries, 'afterPct'), ...more(detail.entries), '');
  }
  if (detail.exits.length) {
    lines.push('### Sorties', '', '| Société | Pays | Secteur | Poids avant |', '|---|---|---|---:|', ...list(detail.exits, 'beforePct'), ...more(detail.exits), '');
  }
  const moved = detail.changes.filter((r) => Math.abs(r.diffPct) >= 0.1).slice(0, 10);
  if (moved.length) {
    lines.push('### Plus fortes variations de poids', '', '| Société | Avant | Après | Écart |', '|---|---:|---:|---:|');
    lines.push(...moved.map((r) => `| ${r.company} | ${fmt(r.beforePct)} % | ${fmt(r.afterPct)} % | ${pts(r.diffPct)} |`), '');
  }
  const sectors = detail.bySector.filter((g) => Math.abs(g.diffPct) >= 0.5).sort((x, y) => Math.abs(y.diffPct) - Math.abs(x.diffPct));
  if (sectors.length) {
    lines.push('### Secteurs', '', '| Secteur | Avant | Après | Écart |', '|---|---:|---:|---:|');
    lines.push(...sectors.map((g) => `| ${g.label} | ${fmt(g.beforePct, 1)} % | ${fmt(g.afterPct, 1)} % | ${pts(g.diffPct)} |`), '');
  }
  if (pageUrl) lines.push(`Détail complet (avant / après, pays, secteurs) : ${pageUrl}`);
  return lines.join('\n');
}

// ------------------------------------------------------------------ self-hosted SQLite store

const REBALANCE_SCHEMA = `
CREATE TABLE IF NOT EXISTS rebalance_watches (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  index_code TEXT NOT NULL,
  etfs TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rebalance_snapshots (
  index_key TEXT NOT NULL,
  date TEXT NOT NULL,
  role TEXT NOT NULL,
  label TEXT NOT NULL,
  index_code TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  count INTEGER NOT NULL,
  constituents TEXT NOT NULL,
  PRIMARY KEY (index_key, date, role)
);
CREATE TABLE IF NOT EXISTS rebalance_daily_cache (
  index_key TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  payload TEXT NOT NULL
);
`;

const ROLE_ORDER = { baseline: 0, before: 1, after: 2 };

/**
 * Self-hosted SQLite store for MSCI index rebalance tracking.
 * Seeds MSCI World (990100) by default on first open; users can add or remove any MSCI index
 * (from catalog.yaml or by custom MSCI numeric code) directly in the desktop UI.
 */
export function openRebalances(store, { fetchRawFn = fetchRaw, loadCatalogFn = loadCatalog } = {}) {
  const { db } = store;
  db.exec(REBALANCE_SCHEMA);
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');

  if (!db.prepare('SELECT 1 FROM meta WHERE key = ?').get('rebalances:seeded')) {
    const defaults = watchedIndices(loadCatalogFn());
    const toSeed = defaults.length
      ? defaults
      : [{ key: 'msci_world', label: 'MSCI World', etfs: 'Amundi MSCI World, iShares Core MSCI World', msci: { index_code: '990100' } }];
    const ins = db.prepare('INSERT OR IGNORE INTO rebalance_watches (key, label, index_code, etfs, sort, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    const nowIso = new Date().toISOString();
    toSeed.forEach((e, i) => ins.run(e.key, e.label, String(e.msci.index_code), e.etfs || null, i, nowIso));
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('rebalances:seeded', nowIso);
  }

  const catalogMsciOptions = () =>
    Object.values(loadCatalogFn().indices || {})
      .map((e) => ({ key: e.key, label: e.label, etfs: e.etfs || '', msci: (e.sources || []).find((s) => s.type === 'msci') }))
      .filter((e) => e.msci)
      .map((e) => ({ key: e.key, label: e.label, etfs: e.etfs, indexCode: String(e.msci.index_code) }));

  const loadSnaps = (key) =>
    db
      .prepare('SELECT index_key, date, role, label, index_code, fetched_at, count, constituents FROM rebalance_snapshots WHERE index_key = ? ORDER BY date ASC')
      .all(key)
      .sort((a, b) => a.date.localeCompare(b.date) || (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9))
      .map((r) => ({
        index: r.index_key,
        date: r.date,
        role: r.role,
        label: r.label,
        index_code: r.index_code,
        fetched_at: r.fetched_at,
        count: r.count,
        constituents: JSON.parse(r.constituents || '[]'),
      }));

  const eventsFromSnaps = (snaps) => {
    const events = [];
    snaps.forEach((s, i) => {
      if (s.role !== 'after' || i === 0) return;
      const before = snaps[i - 1];
      events.push({ before: before.date, after: s.date, beforeRole: before.role, ...quickDiff(before, s) });
    });
    return events.reverse();
  };

  const getWatches = () =>
    db.prepare('SELECT key, label, index_code, etfs, sort, created_at FROM rebalance_watches ORDER BY sort ASC, created_at ASC').all();

  const saveSnap = (snap) => {
    db.prepare(
      'INSERT OR REPLACE INTO rebalance_snapshots (index_key, date, role, label, index_code, fetched_at, count, constituents) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(snap.index, snap.date, snap.role, snap.label, snap.index_code, snap.fetched_at, snap.count, JSON.stringify(snap.constituents));
  };

  const saveDailyCache = (snap) => {
    db.prepare('INSERT OR REPLACE INTO rebalance_daily_cache (index_key, date, payload) VALUES (?, ?, ?)').run(
      snap.index,
      snap.date,
      JSON.stringify({ ...snap, role: 'daily' }),
    );
  };

  const readDailyCache = (key) => {
    const row = db.prepare('SELECT payload FROM rebalance_daily_cache WHERE index_key = ?').get(key);
    try {
      return row ? JSON.parse(row.payload) : null;
    } catch {
      return null;
    }
  };

  async function checkWatch(w, { dryRun = false, now = new Date() } = {}) {
    const spec = { type: 'msci', index_code: String(w.index_code) };
    const { holdings } = cleanHoldings(await fetchRawFn(spec));
    if (!holdings.length) throw new Error('Empty MSCI composition');
    const current = {
      index: w.key,
      label: w.label,
      index_code: String(w.index_code),
      date: day(now),
      fetched_at: now.toISOString(),
      count: holdings.length,
      constituents: holdings.map((h) => [h.name, round(h.weight * 100)]).sort((x, y) => y[1] - x[1]),
    };
    const snaps = loadSnaps(w.key);
    const last = snaps.at(-1);
    const base = { index: w.key, label: w.label, date: current.date, count: current.count };

    if (!last) {
      if (!dryRun) {
        saveSnap({ ...current, role: 'baseline' });
        saveDailyCache(current);
      }
      return { ...base, status: 'baseline' };
    }

    let previous = last;
    const cached = readDailyCache(w.key);
    if (
      cached?.constituents?.length &&
      cached.index === w.key &&
      cached.date > last.date &&
      cached.date < current.date &&
      daysBetween(cached.date, current.date) <= RECENT_DAYS
    ) {
      previous = cached;
    }
    if (last.date >= current.date) return { ...base, status: 'unchanged', previous: last.date };
    if (current.count < previous.constituents.length / 2) {
      throw new Error(`${w.label}: ${current.count} constituents instead of ${previous.constituents.length}, snapshot ignored`);
    }

    const consecutive = daysBetween(previous.date, current.date) <= RECENT_DAYS;
    const diff = quickDiff(previous, current);
    if (!hasChanged(diff, consecutive)) {
      if (!dryRun) saveDailyCache(current);
      return { ...base, status: 'unchanged', previous: previous.date, turnoverPct: diff.turnoverPct };
    }

    if (!dryRun) {
      if (previous === cached) saveSnap({ ...cached, role: 'before' });
      saveSnap({ ...current, role: 'after' });
      saveDailyCache(current);
    }
    return { ...base, status: 'changed', previous: previous.date, previousRole: previous === cached ? 'before' : previous.role, ...diff };
  }

  return {
    catalogMsciOptions,
    listWatches() {
      const watches = getWatches();
      const watchedSet = new Set(watches.map((w) => w.key));
      return {
        indices: watches.map((w) => {
          const snaps = loadSnaps(w.key);
          return {
            key: w.key,
            label: w.label,
            etfs: w.etfs || '',
            indexCode: String(w.index_code),
            since: snaps[0]?.date || null,
            latest: snaps.at(-1) ? { date: snaps.at(-1).date, count: snaps.at(-1).count } : null,
            events: eventsFromSnaps(snaps),
          };
        }),
        availableCatalog: catalogMsciOptions().filter((c) => !watchedSet.has(c.key)),
      };
    },
    addWatch({ key = null, code = null, label = null, etfs = null } = {}) {
      const cat = catalogMsciOptions();
      let entry = key ? cat.find((c) => c.key === String(key).trim()) : null;
      if (!entry && code) {
        const cleanCode = String(code).trim();
        if (!/^\d{3,10}$/.test(cleanCode)) throw new Error('Invalid MSCI index code (digits only, e.g. 990100).');
        const byCatCode = cat.find((c) => c.indexCode === cleanCode);
        if (byCatCode) {
          entry = byCatCode;
        } else {
          const cleanLabel = String(label || '').trim().slice(0, 120) || `MSCI ${cleanCode}`;
          entry = { key: `msci_${cleanCode}`, label: cleanLabel, indexCode: cleanCode, etfs: String(etfs || '').trim().slice(0, 200) };
        }
      }
      if (!entry) throw new Error('Select a catalog MSCI index or provide a numeric MSCI index code.');
      const maxSort = db.prepare('SELECT MAX(sort) AS m FROM rebalance_watches').get()?.m ?? -1;
      db.prepare('INSERT OR REPLACE INTO rebalance_watches (key, label, index_code, etfs, sort, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        entry.key,
        entry.label,
        entry.indexCode,
        entry.etfs || null,
        maxSort + 1,
        new Date().toISOString(),
      );
      return this.listWatches();
    },
    removeWatch(key) {
      const k = String(key || '').trim();
      if (!k) throw new Error('Missing index key.');
      db.prepare('DELETE FROM rebalance_watches WHERE key = ?').run(k);
      db.prepare('DELETE FROM rebalance_snapshots WHERE index_key = ?').run(k);
      db.prepare('DELETE FROM rebalance_daily_cache WHERE index_key = ?').run(k);
      return this.listWatches();
    },
    async detail(key, afterDate = null) {
      const w = db.prepare('SELECT key, label FROM rebalance_watches WHERE key = ?').get(String(key || ''));
      if (!w) throw new Error(`Index not watched: ${key || '(none)'}`);
      const snaps = loadSnaps(w.key);
      const events = eventsFromSnaps(snaps);
      const ev = (afterDate && events.find((e) => e.after === afterDate)) || events[0];
      if (!ev) throw new Error(`No rebalance event recorded yet for ${w.label}.`);
      const afterSnap = snaps.find((s) => s.date === ev.after && s.role === 'after');
      const idx = snaps.indexOf(afterSnap);
      const beforeSnap = idx > 0 ? snaps[idx - 1] : null;
      if (!beforeSnap || !afterSnap) throw new Error(`Snapshot pair missing for ${w.label}.`);
      return rebalanceDetail(beforeSnap, afterSnap);
    },
    async checkAll({ dryRun = false, now = new Date(), onlyKey = null } = {}) {
      const watches = getWatches().filter((w) => !onlyKey || w.key === onlyKey);
      const results = [];
      for (const w of watches) {
        try {
          results.push(await checkWatch(w, { dryRun, now }));
        } catch (e) {
          results.push({ index: w.key, label: w.label, status: 'error', error: e.message });
        }
      }
      const changes = results.filter((r) => r.status === 'changed');
      return { results, changes, watches: this.listWatches() };
    },
  };
}

