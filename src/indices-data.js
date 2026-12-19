// Unified index metadata, persistent composition cache, and per-index detail view
// for Settings -> Index Data (source used, sync date, composition donuts, rebalance info).

import path from 'node:path';

import { loadCatalog } from './catalog.js';
import { compare, groupDiff, topDifferences, UNKNOWN } from './compare-model.js';
import { economicZoneOfCountry } from './countries.js';
import { fundDetail, summarizeFundHistory } from './fund-history.js';
import { cleanHoldings, companyKey } from './normalize.js';
import { buildReference, computeBreakdown, groupBy } from './portfolio.js';
import { normalizeEtfHoldingsUrl, prioritizeRebalanceSources } from './rebalances.js';
import { loadSnapshot } from './reference.js';
import { forgetSourceStatus, recordSourceStatus } from './index-source-status.js';
import { describeReport, holdingsFromReport, loadReport } from './report.js';
import { describeSource, evictHoldingsCache, fetchHoldings, fetchHoldingsCached, peekHoldingsCache, tagClassification } from './sources.js';

const INDEX_CACHE_SCHEMA = `
CREATE TABLE IF NOT EXISTS index_composition_cache (
  index_key TEXT PRIMARY KEY,
  source_label TEXT,
  source_kind TEXT,
  source_url TEXT,
  exact INTEGER NOT NULL DEFAULT 1,
  estimated INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT NOT NULL,
  raw_rows INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL
);
`;

// Indices affichés : ceux du catalogue marqués par défaut, plus ceux que
// l'utilisateur ajoute (indice du catalogue non affiché par défaut, ou indice
// personnalisé avec sa propre source). Un indice du catalogue retiré de la liste
// reste résolu par sa clé (positions et cibles qui y sont liées).
const INDEX_LIST_SCHEMA = `
CREATE TABLE IF NOT EXISTS index_list (
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  shown INTEGER NOT NULL DEFAULT 1,
  label TEXT,
  etfs TEXT,
  sources TEXT,
  created_at TEXT NOT NULL
);
`;

// Holdings of each index as downloaded by the daily refresh (refreshAll): the look-through
// (/api/compute) reads them here instead of calling the providers again.
const INDEX_HOLDINGS_SCHEMA = `
CREATE TABLE IF NOT EXISTS index_holdings (
  index_key TEXT PRIMARY KEY,
  fund TEXT NOT NULL,
  synced_at TEXT NOT NULL
);
`;

const MAX_CUSTOM_INDICES = 50;

function customKey(label, existing) {
  const base = String(label || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'index';
  let key = `custom_${base}`;
  for (let i = 2; existing.has(key); i++) key = `custom_${base}_${i}`;
  return key;
}

/**
 * Sources d'un indice personnalisé : URL d'un ETF physique (CSV / XLSX / JSON, pages
 * produit iShares et Xtrackers converties), puis code MSCI de secours. Un indice
 * MSCI (code fourni ou « MSCI » dans le nom) est marqué `classification: msci`.
 */
export function customIndexSources({ label = '', url = '', code = '', allowInsecure = false } = {}) {
  const cleanCode = String(code || '').trim();
  if (cleanCode && !/^\d{3,10}$/.test(cleanCode)) throw new Error('Invalid MSCI index code (digits only, e.g. 990100).');
  const cleanUrl = String(url || '').trim() ? normalizeEtfHoldingsUrl(url, { allowInsecure }) : '';
  if (!cleanUrl && !cleanCode) throw new Error('Provide a physical ETF holdings URL or an MSCI index code.');
  const msci = Boolean(cleanCode) || /\bMSCI\b/i.test(label);
  const sources = [];
  if (cleanUrl) {
    let host = cleanUrl;
    try {
      host = new URL(cleanUrl).hostname.replace(/^www\./, '');
    } catch {}
    sources.push({ type: 'http', url: cleanUrl, label: `Physical ETF (${host})`, ...(msci && { classification: 'msci' }) });
  }
  if (cleanCode) sources.push({ type: 'msci', index_code: cleanCode });
  return sources;
}

export function classifySourceKind(spec) {
  if (!spec) return 'etf';
  if (spec.type === 'report') return 'report';
  if (spec.type === 'msci') return 'msci';
  if (spec.type === 'nasdaq' || /euronext\.com/i.test(spec.url || '')) return 'official';
  return 'etf';
}

function safeDescribeSource(spec, opts = {}) {
  try {
    return describeSource(spec, opts);
  } catch {
    if (spec.label) return spec.label;
    if (spec.type === 'report') return spec.discovery?.slug || spec.dir || 'Active fund report';
    if (spec.type === 'msci') return `MSCI – code ${spec.index_code}`;
    if (spec.type === 'nasdaq') return `Nasdaq Global Indexes – ${spec.symbol}`;
    if (spec.type === 'http') {
      try {
        return new URL(spec.url).host;
      } catch {
        return spec.url || 'HTTP source';
      }
    }
    return spec.type || 'Unknown';
  }
}

// Version des règles appliquées aux compositions mises en cache (classification MSCI
// prioritaire, noms harmonisés…). Une composition calculée avec une version
// antérieure est ignorée et recalculée.
export const COMPOSITION_RULES_VERSION = 2;

const referenceMaps = new WeakMap();

function loadReferenceMap(dataDir) {
  const snap = (dataDir ? loadSnapshot(path.join(dataDir, 'reference-snapshot.json.gz')) : null) || loadSnapshot();
  if (!snap?.rows?.length) return null;
  if (!referenceMaps.has(snap)) referenceMaps.set(snap, buildReference(snap.rows));
  return referenceMaps.get(snap);
}

function toTickersList(v) {
  if (Array.isArray(v)) return v.map((s) => String(s || '').trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}

function buildComposition(key, label, holdings, { exact = true, estimated = false, rawRows = null, dataDir = null } = {}) {
  if (!holdings?.length) return null;
  // La référence sert toujours, même quand la source donne pays et secteur : c'est
  // elle qui garantit qu'une société a la même classification dans tous les indices.
  const reference = loadReferenceMap(dataDir);
  const breakdown = computeBreakdown([{ key, label, amount: 100 }], { [key]: holdings }, reference);
  return {
    rulesVersion: COMPOSITION_RULES_VERSION,
    count: breakdown.rows.length,
    rawRows: rawRows ?? holdings.length,
    exact: Boolean(exact),
    estimated: Boolean(estimated),
    companies: breakdown.rows.map((r) => ({
      company: r.company,
      pct: r.weightPct,
      country: r.country || null,
      sector: r.sector || null,
      market: r.market || null,
      region: r.region || null,
      tickers: toTickersList(r.tickers),
    })),
    byCountry: groupBy(breakdown, 'country').map((g) => ({ label: g.label, pct: g.weightPct })),
    bySector: groupBy(breakdown, 'sector').map((g) => ({ label: g.label, pct: g.weightPct })),
    byRegion: groupBy(breakdown, 'region').map((g) => ({ label: g.label, pct: g.weightPct })),
    byMarket: groupBy(breakdown, 'market').map((g) => ({ label: g.label, pct: g.weightPct })),
  };
}

function holdingsFromSnapshot(snap) {
  if (!snap?.constituents?.length) return [];
  const raw = snap.constituents.map(([name, weight, country, sector]) => ({
    name,
    weight,
    ...(country ? { country } : {}),
    ...(sector ? { sector } : {}),
  }));
  return cleanHoldings(raw).holdings;
}

function readLocalActiveReport(spec, opts = {}) {
  if (!spec || spec.type !== 'report') return null;
  try {
    const report = loadReport(spec.dir || spec.file, opts);
    const { holdings, stats } = cleanHoldings(holdingsFromReport(report));
    const reportDate = report.date ? `${String(report.date).slice(0, 10)}T00:00:00.000Z` : new Date().toISOString();
    return {
      holdings,
      stats,
      sourceLabel: describeReport(report),
      sourceKind: 'report',
      sourceUrl: report.source_url || spec.discovery?.site || null,
      exact: false,
      estimated: true,
      syncedAt: reportDate,
      origin: 'report',
    };
  } catch {
    return null;
  }
}

function inferKindFromLabel(label, sources = []) {
  const s = String(label || '');
  if (s) {
    const matched = sources.find((src) => safeDescribeSource(src) === s || (src.type === 'msci' && s.includes(String(src.index_code))));
    if (matched) return classifySourceKind(matched);
    if (/\bMSCI\b/i.test(s) && /code\s+\d+|outil|constituents/i.test(s)) return 'msci';
    if (/euronext|nasdaq global/i.test(s)) return 'official';
    if (/rapport|report/i.test(s)) return 'report';
  }
  return classifySourceKind(sources[0]);
}

function inferUrlFromLabel(label, sources = []) {
  const matched = sources.find((src) => src.type === 'http' && (safeDescribeSource(src) === label || (src.label && src.label === label)));
  if (matched) return matched.url;
  const firstHttp = sources.find((src) => src.type === 'http');
  if (firstHttp && classifySourceKind(firstHttp) === inferKindFromLabel(label, sources)) return firstHttp.url;
  return null;
}

/**
 * Self-hosted index data inspector & sync manager backed by SQLite + in-memory cache + rebalances.
 */
export function openIndicesData(
  store,
  {
    getRebalances,
    dataDir = null,
    fetchRawFn = null,
    loadCatalogFn = loadCatalog,
    refreshActiveFundsFn = null,
  } = {},
) {
  const { db } = store;
  db.exec(INDEX_CACHE_SCHEMA);
  db.exec(INDEX_LIST_SCHEMA);
  db.exec(INDEX_HOLDINGS_SCHEMA);

  const listRows = () => db.prepare('SELECT key, kind, shown, label, etfs, sources, created_at FROM index_list ORDER BY created_at ASC').all();
  const customEntries = () =>
    listRows()
      .filter((r) => r.kind === 'custom')
      .map((r) => {
        let sources = [];
        try {
          sources = JSON.parse(r.sources || '[]');
        } catch {}
        return { key: r.key, label: r.label || r.key, kind: 'custom', etfs: r.etfs || '', sources, userDefined: true };
      });
  /** Indice du catalogue affiché : choix de l'utilisateur, sinon `default` du catalogue. */
  const catalogShown = (e, rows) => {
    const row = rows.find((r) => r.key === e.key && r.kind === 'catalog');
    return row ? Boolean(row.shown) : e.isDefault !== false;
  };
  const fetchOpts = dataDir ? { dataDir } : {};

  const readCacheRow = (key) => {
    const row = db
      .prepare('SELECT index_key, source_label, source_kind, source_url, exact, estimated, synced_at, raw_rows, payload FROM index_composition_cache WHERE index_key = ?')
      .get(key);
    if (!row) return null;
    try {
      return {
        sourceLabel: row.source_label || null,
        sourceKind: row.source_kind || null,
        sourceUrl: row.source_url || null,
        exact: Boolean(row.exact),
        estimated: Boolean(row.estimated),
        syncedAt: row.synced_at || null,
        rawRows: row.raw_rows || 0,
        composition: JSON.parse(row.payload),
      };
    } catch {
      return null;
    }
  };

  // Fiches d'indice déjà calculées (getIndex), tant que la copie stockée et les rebalancements ne changent pas.
  const detailMemo = new Map();

  const writeCacheRow = (key, meta, composition) => {
    if (!composition) return;
    db.prepare(
      `INSERT OR REPLACE INTO index_composition_cache
       (index_key, source_label, source_kind, source_url, exact, estimated, synced_at, raw_rows, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      key,
      meta.sourceLabel || null,
      meta.sourceKind || 'etf',
      meta.sourceUrl || null,
      meta.exact === false ? 0 : 1,
      meta.estimated ? 1 : 0,
      meta.syncedAt || new Date().toISOString(),
      composition.rawRows || composition.count || 0,
      JSON.stringify(composition),
    );
  };

  async function buildEntriesMap() {
    const catalog = loadCatalogFn();
    const reb = await getRebalances();
    const watchesPayload = reb.listWatches();
    const watchByKey = new Map((watchesPayload.indices || []).map((w) => [w.key, w]));
    const entries = new Map();
    const rows = listRows();
    const hidden = [];

    for (const e of Object.values(catalog.indices || {})) {
      const watch = watchByKey.get(e.key) || null;
      // Un indice suivi (rebalancements) reste affiché tant que le suivi est actif.
      if (!watch && !catalogShown(e, rows)) {
        hidden.push({ key: e.key, label: e.label, kind: e.kind === 'active' ? 'active' : 'index', etfs: e.etfs || '' });
        continue;
      }
      const isActive = e.kind === 'active';
      const sources = [];
      if (watch?.sourceUrl) {
        let hostLabel = watch.sourceLabel || watch.etfs || '';
        if (!hostLabel) {
          try {
            hostLabel = new URL(watch.sourceUrl).host;
          } catch {
            hostLabel = 'Physical ETF';
          }
        }
        sources.push({ type: 'http', url: watch.sourceUrl, label: hostLabel });
      }
      const catSources = isActive ? (e.sources || []) : prioritizeRebalanceSources(e.sources || []);
      for (const s of catSources) {
        if (watch?.sourceUrl && s.type === 'http' && s.url === watch.sourceUrl) continue;
        sources.push(s);
      }
      const msci = (e.sources || []).find((s) => s.type === 'msci');
      const indexCode = watch?.indexCode || (msci?.index_code ? String(msci.index_code) : '');
      if (indexCode && !sources.some((s) => s.type === 'msci' && String(s.index_code) === indexCode)) {
        sources.push({ type: 'msci', index_code: indexCode });
      }
      entries.set(e.key, {
        key: e.key,
        label: watch?.label || e.label,
        kind: isActive ? 'active' : 'index',
        etfs: watch?.etfs || e.etfs || '',
        indexCode,
        sources,
        watch,
        canWatch: !isActive && sources.some((s) => s.type !== 'report'),
      });
    }

    // Indices personnalisés (source choisie par l'utilisateur, enregistrés en base).
    for (const c of customEntries()) {
      const watch = watchByKey.get(c.key) || null;
      entries.set(c.key, {
        ...c,
        indexCode: c.sources.find((s) => s.type === 'msci')?.index_code || '',
        sources: prioritizeRebalanceSources(c.sources),
        watch,
        canWatch: c.sources.length > 0,
      });
    }

    // Include custom watched indices added by the user (custom physical ETF URL or MSCI code).
    for (const w of watchesPayload.indices || []) {
      if (entries.has(w.key)) continue;
      const sources = [];
      if (w.sourceUrl) {
        let hostLabel = w.sourceLabel || w.etfs || '';
        if (!hostLabel) {
          try {
            hostLabel = new URL(w.sourceUrl).host;
          } catch {
            hostLabel = 'Physical ETF';
          }
        }
        sources.push({ type: 'http', url: w.sourceUrl, label: hostLabel });
      }
      if (w.indexCode) {
        sources.push({ type: 'msci', index_code: String(w.indexCode) });
      }
      entries.set(w.key, {
        key: w.key,
        label: w.label,
        kind: 'custom',
        etfs: w.etfs || '',
        indexCode: w.indexCode || '',
        sources: prioritizeRebalanceSources(sources),
        watch: w,
        canWatch: true,
      });
    }

    // Indices à levier quotidien (MSCI USA ×2…) : juste après leur indice de base, dont ils reprennent
    // la composition ; ni téléchargement ni suivi des rebalancements propres.
    const levDefs = Object.values(catalog.leveraged || {});
    if (levDefs.length) {
      const ordered = new Map();
      for (const [k, e] of entries) {
        ordered.set(k, e);
        for (const d of levDefs.filter((x) => x.base === k)) {
          ordered.set(d.key, { ...e, key: d.key, label: d.label, etfs: '', leveragedOf: k, leverage: d.leverage, watch: null, canWatch: false });
        }
      }
      return { entries: ordered, reb, cadence: watchesPayload.cadence || 'daily', hidden };
    }
    return { entries, reb, cadence: watchesPayload.cadence || 'daily', hidden };
  }

  /** Fiche d'un indice à levier : celle de son indice de base, sous son nom, sans rebalancements. */
  const asLeveraged = (entry, d) => ({
    ...d,
    key: entry.key,
    label: entry.label,
    etfs: '',
    leveragedOf: entry.leveragedOf,
    leverage: entry.leverage,
    removable: false,
    rebalance: { ...d.rebalance, watched: false, canWatch: false, since: null, latest: null, sourceUrl: null, events: [] },
  });

  /** Stores downloaded holdings (same shape as sources.js fetchHoldings) for the look-through. */
  function saveFund(key, live) {
    if (!live?.holdings?.length) return;
    const fund = {
      holdings: live.holdings,
      stats: live.stats || null,
      sourceLabel: live.sourceLabel || null,
      sourceType: live.sourceKind === 'msci' ? 'msci' : live.sourceKind === 'report' ? 'report' : 'http',
      sourceUrl: live.sourceUrl || null,
      exact: live.exact !== false,
      estimated: Boolean(live.estimated),
      errors: live.errors || [],
      fetchedAt: live.syncedAt || new Date().toISOString(),
    };
    db.prepare('INSERT OR REPLACE INTO index_holdings (index_key, fund, synced_at) VALUES (?, ?, ?)').run(key, JSON.stringify(fund), fund.fetchedAt);
  }

  function storedFund(key) {
    const row = db.prepare('SELECT fund FROM index_holdings WHERE index_key = ?').get(String(key || ''));
    if (!row) return null;
    try {
      return JSON.parse(row.fund);
    } catch {
      return null;
    }
  }

  /** Live download + record of which source answered (in-app alert when an ETF provider failed). */
  async function fetchLiveForEntry(entry, opts = {}) {
    try {
      const live = await fetchLiveRaw(entry, opts);
      recordSourceStatus(db, { key: entry.key, label: entry.label, usedSource: live.sourceLabel, errors: live.errors });
      saveFund(entry.key, live);
      return live;
    } catch (e) {
      recordSourceStatus(db, { key: entry.key, label: entry.label, errors: e.sourceErrors || [e.message] });
      throw e;
    }
  }

  async function fetchLiveRaw(entry, { force = false } = {}) {
    if (!entry.sources.length) throw new Error('No source configured for this index.');
    if (fetchRawFn) {
      const errors = [];
      for (const spec of entry.sources) {
        const label = safeDescribeSource(spec, fetchOpts);
        try {
          const { holdings, stats } = cleanHoldings(await fetchRawFn(spec, fetchOpts));
          if (!holdings.length) throw new Error('empty holdings');
          return {
            holdings: tagClassification(holdings, spec),
            stats,
            sourceLabel: label,
            sourceKind: classifySourceKind(spec),
            sourceUrl: spec.type === 'http' ? spec.url : null,
            exact: spec.exact !== false && spec.type !== 'report',
            estimated: spec.type === 'report',
            syncedAt: new Date().toISOString(),
            origin: 'live',
            errors,
          };
        } catch (e) {
          errors.push(`${label}: ${e.message}`);
        }
      }
      const err = new Error(errors.join(' · ') || 'Unable to fetch index holdings.');
      err.sourceErrors = errors;
      throw err;
    }

    if (force) {
      evictHoldingsCache(entry.sources, fetchOpts);
      if (entry.kind === 'active' && refreshActiveFundsFn) {
        await refreshActiveFundsFn().catch(() => {});
      }
    }
    const fetched = force
      ? await fetchHoldings(entry.sources, fetchOpts)
      : await fetchHoldingsCached(entry.sources, fetchOpts);
    return {
      holdings: fetched.holdings,
      stats: fetched.stats,
      sourceLabel: fetched.sourceLabel,
      sourceKind: classifySourceKind({ type: fetched.sourceType, url: fetched.sourceUrl }),
      sourceUrl: fetched.sourceUrl || null,
      exact: fetched.exact,
      estimated: Boolean(fetched.estimated),
      syncedAt: fetched.fetchedAt || new Date().toISOString(),
      origin: 'live',
      errors: fetched.errors || [],
    };
  }

  function resolveLocalState(entry, reb, { withComposition = false } = {}) {
    const candidates = [];

    // 1. Warm in-memory source cache (0 network calls).
    const mem = !fetchRawFn ? peekHoldingsCache(entry.sources, fetchOpts) : null;
    if (mem?.holdings?.length) {
      candidates.push({
        syncedAt: mem.fetchedAt || '',
        sourceLabel: mem.sourceLabel,
        sourceKind: classifySourceKind({ type: mem.sourceType, url: mem.sourceUrl }),
        sourceUrl: mem.sourceUrl || null,
        exact: mem.exact,
        estimated: Boolean(mem.estimated),
        origin: 'live-cache',
        errors: mem.errors || [],
        count: mem.stats?.rowsKept ?? mem.holdings.length,
        getComposition: () => buildComposition(entry.key, entry.label, mem.holdings, {
          exact: mem.exact,
          estimated: mem.estimated,
          rawRows: mem.stats?.rowsKept ?? mem.holdings.length,
          dataDir,
        }),
      });
    }

    // 2. Persistent SQLite composition cache (only if computed with the current rules).
    const dbHit = readCacheRow(entry.key);
    if (dbHit?.composition && dbHit.composition.rulesVersion === COMPOSITION_RULES_VERSION) {
      candidates.push({
        syncedAt: dbHit.syncedAt || '',
        sourceLabel: dbHit.sourceLabel,
        sourceKind: dbHit.sourceKind || inferKindFromLabel(dbHit.sourceLabel, entry.sources),
        sourceUrl: dbHit.sourceUrl || inferUrlFromLabel(dbHit.sourceLabel, entry.sources),
        exact: dbHit.exact,
        estimated: dbHit.estimated,
        origin: 'cache',
        errors: [],
        count: dbHit.composition.count,
        getComposition: () => dbHit.composition,
      });
    }

    // 3. Rebalance SQLite snapshot (daily cache or latest baseline/after snapshot).
    const snap = entry.watch ? reb.latestSnapshot(entry.key) : null;
    if (snap?.constituents?.length) {
      const snapTime = snap.fetched_at || (snap.date ? `${snap.date}T00:00:00.000Z` : '');
      const sLabel = snap.source_label || entry.watch?.sourceLabel || safeDescribeSource(entry.sources[0], fetchOpts);
      const sKind = snap.source_kind || inferKindFromLabel(sLabel, entry.sources);
      candidates.push({
        syncedAt: snapTime,
        sourceLabel: sLabel,
        sourceKind: sKind,
        sourceUrl: inferUrlFromLabel(sLabel, entry.sources),
        exact: true,
        estimated: false,
        origin: 'snapshot',
        errors: [],
        count: snap.count || snap.constituents.length,
        getComposition: () => buildComposition(entry.key, entry.label, holdingsFromSnapshot(snap), {
          exact: true,
          estimated: false,
          rawRows: snap.count || snap.constituents.length,
          dataDir,
        }),
      });
    }

    // 4. Local active-fund monthly YAML report.
    if (entry.kind === 'active' && entry.sources[0]?.type === 'report') {
      const rep = readLocalActiveReport(entry.sources[0], fetchOpts);
      if (rep) {
        candidates.push({
          syncedAt: rep.syncedAt,
          sourceLabel: rep.sourceLabel,
          sourceKind: 'report',
          sourceUrl: rep.sourceUrl,
          exact: false,
          estimated: true,
          origin: 'report',
          errors: [],
          count: rep.holdings.length,
          getComposition: () => buildComposition(entry.key, entry.label, rep.holdings, {
            exact: false,
            estimated: true,
            rawRows: rep.stats?.rowsKept ?? rep.holdings.length,
            dataDir,
          }),
        });
      }
    }

    candidates.sort((a, b) => String(b.syncedAt || '').localeCompare(String(a.syncedAt || '')));
    const best = candidates[0] || null;
    if (!best) return null;
    if (withComposition === 'lazy') {
      return {
        sourceLabel: best.sourceLabel,
        sourceKind: best.sourceKind,
        sourceUrl: best.sourceUrl,
        exact: best.exact,
        estimated: best.estimated,
        syncedAt: best.syncedAt || null,
        origin: best.origin,
        errors: best.errors || [],
        count: best.count,
        getComposition: best.getComposition,
      };
    }
    return {
      sourceLabel: best.sourceLabel,
      sourceKind: best.sourceKind,
      sourceUrl: best.sourceUrl,
      exact: best.exact,
      estimated: best.estimated,
      syncedAt: best.syncedAt || null,
      origin: best.origin,
      errors: best.errors || [],
      count: best.count,
      composition: withComposition ? best.getComposition() : null,
    };
  }

  function formatConfiguredSources(entry, activeLabel, activeUrl, activeKind) {
    let marked = false;
    return entry.sources.map((s) => {
      const label = safeDescribeSource(s, fetchOpts);
      const url = s.type === 'http' ? s.url : null;
      const kind = classifySourceKind(s);
      const match =
        !marked &&
        ((activeUrl && url && activeUrl === url) ||
          (activeLabel && label === activeLabel) ||
          (!activeUrl && !activeLabel && false) ||
          (activeKind === 'msci' && s.type === 'msci'));
      if (match) marked = true;
      return {
        type: s.type,
        kind,
        label,
        url,
        indexCode: s.type === 'msci' ? String(s.index_code) : null,
        active: Boolean(match),
      };
    });
  }

  function formatDetail(entry, state, { cadence, syncError = null, rebalanceCheck = null } = {}) {
    const primary = entry.sources[0] || null;
    const usedLabel = state?.sourceLabel || entry.watch?.sourceLabel || (primary ? safeDescribeSource(primary, fetchOpts) : '');
    const usedKind = state?.sourceKind || (primary ? classifySourceKind(primary) : 'etf');
    const usedUrl = state?.sourceUrl ?? (primary?.type === 'http' ? primary.url : null);
    const configuredSources = formatConfiguredSources(entry, state ? usedLabel : null, state ? usedUrl : null, state ? usedKind : null);

    const reportSpec = entry.kind === 'active' ? entry.sources.find((s) => s.type === 'report' && s.dir) : null;
    const fundHistory = reportSpec ? summarizeFundHistory({ ...entry, report: reportSpec }, { dataDir }) : null;

    return {
      key: entry.key,
      label: entry.label,
      kind: entry.kind,
      etfs: entry.etfs,
      indexCode: entry.indexCode,
      userDefined: Boolean(entry.userDefined),
      removable: entry.kind !== 'custom' || Boolean(entry.userDefined),
      source: {
        usedLabel,
        usedKind,
        usedUrl,
        origin: state?.origin || 'none',
        syncedAt: state?.syncedAt || null,
        exact: state ? state.exact : entry.kind !== 'active',
        estimated: state ? state.estimated : entry.kind === 'active',
        errors: state?.errors || [],
        configuredSources,
      },
      syncError,
      composition: state?.composition || null,
      ...(fundHistory ? { fundHistory } : {}),
      rebalance: {
        watched: Boolean(entry.watch),
        canWatch: entry.canWatch,
        cadence,
        since: entry.watch?.since || null,
        latest: entry.watch?.latest || null,
        sourceUrl: entry.watch?.sourceUrl || null,
        events: entry.watch?.events || [],
        ...(rebalanceCheck ? { lastCheck: rebalanceCheck } : {}),
      },
    };
  }

  return {
    /** Fast, zero-network summary of all catalog & custom indices for Settings -> Index Data. */
    async listIndices() {
      const { entries, reb, cadence, hidden } = await buildEntriesMap();
      const list = [];
      for (const item of entries.values()) {
        // Indice à levier : l'état (source, date, nombre de lignes) de son indice de base.
        const entry = item.leveragedOf ? { ...(entries.get(item.leveragedOf) || item), key: item.key, label: item.label, etfs: '', watch: null, canWatch: false, leveragedOf: item.leveragedOf, leverage: item.leverage } : item;
        const local = resolveLocalState(item.leveragedOf ? entries.get(item.leveragedOf) || item : entry, reb, { withComposition: false });
        const primary = entry.sources[0] || null;
        const usedLabel = local?.sourceLabel || entry.watch?.sourceLabel || (primary ? safeDescribeSource(primary, fetchOpts) : '');
        const usedKind = local?.sourceKind || (primary ? classifySourceKind(primary) : 'etf');
        const usedUrl = local?.sourceUrl ?? (primary?.type === 'http' ? primary.url : null);
        const events = entry.watch?.events || [];
        const reportSpec = entry.kind === 'active' ? entry.sources.find((s) => s.type === 'report' && s.dir) : null;
        const reportsCount = reportSpec ? summarizeFundHistory({ ...entry, report: reportSpec }, { dataDir }).reports.length : 0;
        list.push({
          key: entry.key,
          label: entry.label,
          kind: entry.kind,
          etfs: entry.etfs,
          indexCode: entry.indexCode,
          activeSource: {
            label: usedLabel,
            kind: usedKind,
            url: usedUrl,
          },
          syncedAt: local?.syncedAt || null,
          origin: local?.origin || 'none',
          count: local?.count ?? entry.watch?.latest?.count ?? null,
          estimated: local ? local.estimated : entry.kind === 'active',
          configuredSourcesCount: entry.sources.length,
          removable: !entry.leveragedOf && (entry.kind !== 'custom' || Boolean(entry.userDefined)),
          userDefined: Boolean(entry.userDefined),
          ...(entry.leveragedOf ? { leveragedOf: entry.leveragedOf, leverage: entry.leverage } : {}),
          ...(entry.kind === 'active' ? { reportsCount } : {}),
          rebalance: {
            watched: Boolean(entry.watch),
            canWatch: entry.canWatch,
            since: entry.watch?.since || null,
            latestDate: entry.watch?.latest?.date || null,
            eventsCount: events.length,
            lastEvent: events[0] || null,
          },
        });
      }
      return { cadence, indices: list, available: hidden };
    },

    /** Indices personnalisés (pour la transparence des positions et le calcul d'exposition). */
    customEntries,

    /**
     * Ajoute un indice à la liste : un indice du catalogue (`key`) ou un indice
     * personnalisé (`label` + `url` d'ETF physique et/ou `code` MSCI). Persistant (SQLite).
     */
    async addIndex({ key = null, label = '', url = '', code = '', etfs = '', allowInsecure = false } = {}) {
      const catalog = loadCatalogFn();
      const k = String(key || '').trim();
      if (k) {
        if (!catalog.indices?.[k]) {
          const err = new Error(`Unknown index: ${k}`);
          err.status = 404;
          throw err;
        }
        db.prepare(
          `INSERT INTO index_list (key, kind, shown, created_at) VALUES (?, 'catalog', 1, ?)
           ON CONFLICT(key) DO UPDATE SET shown = 1`,
        ).run(k, new Date().toISOString());
        return { key: k, list: await this.listIndices() };
      }
      const cleanLabel = String(label || '').trim().slice(0, 120);
      if (!cleanLabel) throw new Error('Index name is required.');
      const customs = customEntries();
      if (customs.length >= MAX_CUSTOM_INDICES) throw new Error(`At most ${MAX_CUSTOM_INDICES} custom indices.`);
      const sources = customIndexSources({ label: cleanLabel, url, code, allowInsecure });
      const taken = new Set([...Object.keys(catalog.indices || {}), ...listRows().map((r) => r.key)]);
      const newKey = customKey(cleanLabel, taken);
      db.prepare('INSERT INTO index_list (key, kind, shown, label, etfs, sources, created_at) VALUES (?, ?, 1, ?, ?, ?, ?)').run(
        newKey,
        'custom',
        cleanLabel,
        String(etfs || '').trim().slice(0, 200) || null,
        JSON.stringify(sources),
        new Date().toISOString(),
      );
      return { key: newKey, list: await this.listIndices() };
    },

    /** Retire un indice de la liste (catalogue : masqué ; personnalisé : supprimé avec son cache). */
    async removeIndex(key) {
      const k = String(key || '').trim();
      const { entries } = await buildEntriesMap();
      const entry = entries.get(k);
      if (!entry) {
        const err = new Error(`Unknown index: ${k || '(empty)'}`);
        err.status = 404;
        throw err;
      }
      if (entry.leveragedOf) throw new Error('A leveraged index follows its base index: hide the base index instead.');
      if (entry.kind === 'custom' && !entry.userDefined) {
        throw new Error('This index comes from rebalance tracking: remove it from Rebalances.');
      }
      // Removed from the list: no more daily download, so no more rebalance tracking either.
      const { reb } = await buildEntriesMap();
      if (entry.watch) reb.removeWatch(k, { optOut: false });
      db.prepare('DELETE FROM index_holdings WHERE index_key = ?').run(k);
      if (entry.userDefined) {
        db.prepare('DELETE FROM index_list WHERE key = ?').run(k);
        db.prepare('DELETE FROM index_composition_cache WHERE index_key = ?').run(k);
        forgetSourceStatus(db, k);
      } else if (entry.kind !== 'custom') {
        db.prepare(
          `INSERT INTO index_list (key, kind, shown, created_at) VALUES (?, 'catalog', 0, ?)
           ON CONFLICT(key) DO UPDATE SET shown = 0`,
        ).run(k, new Date().toISOString());
      } else {
        throw new Error('This index comes from rebalance tracking: remove it from Rebalances.');
      }
      return this.listIndices();
    },

    /** Full detail for a single index page (source, sync date, composition donuts, rebalance info). */
    async getIndex(key, { fetchIfMissing = true } = {}) {
      const k = String(key || '').trim();
      const { entries, reb, cadence } = await buildEntriesMap();
      const entry = entries.get(k);
      if (!entry) {
        const err = new Error(`Unknown index: ${k || '(empty)'}`);
        err.status = 404;
        throw err;
      }
      if (entry.leveragedOf) return asLeveraged(entry, await this.getIndex(entry.leveragedOf, { fetchIfMissing }));

      const lazy = resolveLocalState(entry, reb, { withComposition: 'lazy' });
      // Même copie stockée, mêmes rebalancements : la fiche déjà calculée (la composition d'un grand
      // indice prend du temps à reconstruire, la page doit s'ouvrir tout de suite).
      const sig = lazy ? JSON.stringify([lazy.origin, lazy.syncedAt, lazy.count, cadence, entry.label, entry.watch?.latest?.date || null, (entry.watch?.events || []).length, entry.watch?.events?.[0]?.after || null, entry.sources, entry.etfs]) : null;
      const memo = sig ? detailMemo.get(k) : null;
      if (memo && memo.sig === sig) return memo.detail;

      let state = lazy ? { ...lazy, composition: lazy.getComposition() } : null;
      if (state) delete state.getComposition;
      let syncError = null;

      // Persist snapshot/live-cache derived composition to SQLite cache for fast subsequent loads.
      if (state?.composition && state.origin === 'live-cache') {
        writeCacheRow(entry.key, state, state.composition);
      }

      // Never downloaded yet (index just added): download now. Otherwise the daily refresh
      // (refreshAll) keeps the stored copy up to date.
      if (!state && fetchIfMissing) {
        try {
          const live = await fetchLiveForEntry(entry, { force: false });
          const composition = buildComposition(entry.key, entry.label, live.holdings, {
            exact: live.exact,
            estimated: live.estimated,
            rawRows: live.stats?.rowsKept ?? live.holdings.length,
            dataDir,
          });
          state = { ...live, count: composition?.count ?? live.holdings.length, composition };
          writeCacheRow(entry.key, state, composition);
        } catch (e) {
          syncError = e.message;
        }
      }

      const detail = formatDetail(entry, state, { cadence, syncError });
      if (sig && !syncError) detailMemo.set(k, { sig, detail });
      return detail;
    },

    /** Holdings stored by the last download of an index (null if never downloaded). */
    storedFund,
    /** Stores holdings downloaded by the look-through (index never downloaded before). */
    saveFetchedFund(key, fund) {
      if (!fund?.holdings?.length) return;
      const fetchedAt = fund.fetchedAt || new Date().toISOString();
      db.prepare('INSERT OR REPLACE INTO index_holdings (index_key, fund, synced_at) VALUES (?, ?, ?)').run(key, JSON.stringify({ ...fund, fetchedAt }), fetchedAt);
    },

    /**
     * Daily refresh: downloads every index of the list once (default, user-added and tracked
     * indices), stores holdings and composition in SQLite, then compares each one with its last
     * rebalance snapshot. The look-through and index pages read these stored copies all day.
     * Indices are downloaded one after the other, with a pause, to stay gentle with providers.
     */
    async refreshAll({ now = new Date(), pauseMs = 2_000 } = {}) {
      const { entries, reb } = await buildEntriesMap();
      const results = [];
      let first = true;
      for (const entry of entries.values()) {
        if (!entry.sources.length || entry.leveragedOf) continue;
        if (!first && pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
        first = false;
        try {
          const live = await fetchLiveForEntry(entry, { force: true });
          // Active funds come from monthly reports: their changes are the manager's moves, shown on
          // their own page, not index rebalances.
          const check = entry.kind === 'active' || live.estimated ? null : reb.checkFetched(entry, live, { now });
          // A download that loses or gains dozens of companies outside an index review is an
          // incomplete or reformatted file (see rebalances.js isSuspect): the stored composition
          // (look-through, index pages) keeps the previous download.
          if (check?.status !== 'suspect') {
            const composition = buildComposition(entry.key, entry.label, live.holdings, {
              exact: live.exact,
              estimated: live.estimated,
              rawRows: live.stats?.rowsKept ?? live.holdings.length,
              dataDir,
            });
            writeCacheRow(entry.key, { ...live, count: composition?.count ?? live.holdings.length }, composition);
          }
          results.push(check || { index: entry.key, label: entry.label, status: 'stored', count: live.holdings.length, sourceLabel: live.sourceLabel });
        } catch (e) {
          results.push({ index: entry.key, label: entry.label, status: 'error', error: e.message });
        }
      }
      const changes = results.filter((r) => r.status === 'changed');
      return { results, changes };
    },

    /** Force-refresh a single index live (updates SQLite composition cache + runs rebalance check if watched). */
    async syncIndex(key) {
      const k = String(key || '').trim();
      const { entries, reb } = await buildEntriesMap();
      const entry = entries.get(k);
      if (!entry) {
        const err = new Error(`Unknown index: ${k || '(empty)'}`);
        err.status = 404;
        throw err;
      }
      if (entry.leveragedOf) return asLeveraged(entry, await this.syncIndex(entry.leveragedOf));

      let rebalanceCheck = null;
      if (entry.watch) {
        try {
          const r = await reb.checkAll({ onlyKey: k });
          rebalanceCheck = r.results?.[0] || null;
        } catch (e) {
          rebalanceCheck = { status: 'error', error: e.message };
        }
      }

      let state = null;
      let syncError = null;
      try {
        const live = await fetchLiveForEntry(entry, { force: true });
        const composition = buildComposition(entry.key, entry.label, live.holdings, {
          exact: live.exact,
          estimated: live.estimated,
          rawRows: live.stats?.rowsKept ?? live.holdings.length,
          dataDir,
        });
        state = { ...live, count: composition?.count ?? live.holdings.length, composition };
        writeCacheRow(entry.key, state, composition);
      } catch (e) {
        syncError = e.message;
        // Fall back to existing local state so previously cached composition remains visible.
        const refreshed = await buildEntriesMap();
        state = resolveLocalState(refreshed.entries.get(k) || entry, refreshed.reb, { withComposition: true });
      }

      const refreshed = await buildEntriesMap();
      const freshEntry = refreshed.entries.get(k) || entry;
      return formatDetail(freshEntry, state, { cadence: refreshed.cadence, syncError, rebalanceCheck });
    },

    /** Compare two indices (catalog, active fund, or custom ETF) using cached/live compositions. */
    async compareIndices(keyA, keyB) {
      const kA = String(keyA || '').trim();
      const kB = String(keyB || '').trim();
      if (!kA || !kB) throw new Error('Select two indices to compare.');
      if (kA === kB) throw new Error('Select two distinct indices to compare.');

      const [aDetail, bDetail] = await Promise.all([
        this.getIndex(kA, { fetchIfMissing: true }),
        this.getIndex(kB, { fetchIfMissing: true }),
      ]);
      if (!aDetail.composition?.companies?.length) {
        throw new Error(`${aDetail.label}: ${aDetail.syncError || 'composition unavailable'}`);
      }
      if (!bDetail.composition?.companies?.length) {
        throw new Error(`${bDetail.label}: ${bDetail.syncError || 'composition unavailable'}`);
      }

      const merged = new Map();
      const addSide = (rows, slot) => {
        for (const c of rows) {
          const id = companyKey(c.company) || String(c.company || '').toUpperCase();
          if (!id) continue;
          const cTickers = toTickersList(c.tickers);
          let rec = merged.get(id);
          if (!rec) {
            rec = {
              company: c.company,
              country: c.country || null,
              sector: c.sector || null,
              zone: null,
              tickers: cTickers,
              w: [0, 0],
            };
            merged.set(id, rec);
          } else {
            if (!rec.country && c.country) rec.country = c.country;
            if (!rec.sector && c.sector) rec.sector = c.sector;
            if (cTickers.length) rec.tickers = [...new Set([...rec.tickers, ...cTickers])];
          }
          rec.w[slot] += Number(c.pct) || 0;
        }
      };
      addSide(aDetail.composition.companies, 0);
      addSide(bDetail.composition.companies, 1);

      for (const rec of merged.values()) {
        rec.zone = rec.country && rec.country !== UNKNOWN ? economicZoneOfCountry(rec.country) || UNKNOWN : UNKNOWN;
      }

      const model = {
        funds: [
          { key: aDetail.key, label: aDetail.label },
          { key: bDetail.key, label: bDetail.label },
        ],
        companies: [...merged.values()],
      };
      const cmp = compare(model, { a: [100, 0], b: [0, 100] }, { a: aDetail.label, b: bDetail.label });
      return {
        a: { key: aDetail.key, label: aDetail.label, count: cmp.a.count, source: aDetail.source },
        b: { key: bDetail.key, label: bDetail.label, count: cmp.b.count, source: bDetail.source },
        overlapPct: cmp.overlapPct,
        activeSharePct: Math.max(0, 100 - cmp.overlapPct),
        common: cmp.common,
        aInB: cmp.aInB,
        bInA: cmp.bInA,
        onlyA: cmp.onlyA,
        onlyB: cmp.onlyB,
        topDifferences: topDifferences(cmp, { kinds: ['country', 'sector', 'company'], minPct: 0.15 }).slice(0, 12),
        companies: cmp.companies,
        onlyACompanies: cmp.companies.filter((c) => c.aPct > 0 && !c.bPct).sort((x, y) => y.aPct - x.aPct),
        onlyBCompanies: cmp.companies.filter((c) => c.bPct > 0 && !c.aPct).sort((x, y) => y.bPct - x.bPct),
        byCountry: cmp.byCountry,
        byZone: groupDiff(cmp.companies, 'zone'),
        bySector: cmp.bySector,
      };
    },

    /** Month-over-month diff between two successive monthly reports of an active fund. */
    getFundHistoryDetail(key, date = null) {
      return fundDetail(String(key || '').trim(), date || null, { dataDir, catalog: loadCatalogFn() });
    },
  };
}
