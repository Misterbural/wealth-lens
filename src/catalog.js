// Lecture du catalogue d'indices (catalog.yaml).

import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import { isMsciCode, PROJECT_ROOT } from './sources.js';

export const CATALOG_PATH = process.env.PORTFOLIO_CATALOG || path.join(PROJECT_ROOT, 'catalog.yaml');

function trackingList(list) {
  return (list || [])
    .filter((x) => x && /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(String(x.isin || '')))
    .map((x) => ({
      isin: String(x.isin),
      name: x.name ? String(x.name) : null,
      pea: x.pea === true ? true : x.pea === false ? false : null,
      yahoo: x.yahoo ? String(x.yahoo) : null,
      leverage: [2, 3].includes(Number(x.leverage)) ? Number(x.leverage) : 1,
      leverageBase: x.leverage_base === 'USD' || x.leverage_base === 'EUR' ? x.leverage_base : null,
      ter: Number.isFinite(Number(x.ter)) && x.ter !== undefined ? Number(x.ter) : null,
      // Date d'où partent des données comparables, et particularité à signaler ({ fr, en }).
      since: /^\d{4}-\d{2}-\d{2}$/.test(String(x.since || '')) ? String(x.since) : null,
      note: x.note?.fr && x.note?.en ? { fr: String(x.note.fr), en: String(x.note.en) } : null,
    }));
}

/** Indice à levier du catalogue d'après sa clé (ou null). */
export function leveragedIndex(key, catalog = loadCatalog()) {
  return catalog.leveraged?.[key] || null;
}

export function loadCatalog(file = CATALOG_PATH) {
  const data = YAML.parse(fs.readFileSync(file, 'utf8')) || {};
  const indices = {};
  for (const [key, value] of Object.entries(data.indices || {})) {
    indices[key] = {
      key,
      label: value.label,
      kind: value.kind || 'index',
      etfs: value.etfs || '',
      // ETF offered in the tracking-difference card: [{ isin, name, pea, yahoo, leverage, leverageBase, ter }].
      trackingEtfs: trackingList(value.tracking_etfs),
      // justETF page listing every ETF of the index (https://www.justetf.com/fr/how-to/<page>.html).
      justetf: typeof value.justetf === 'string' && /^[a-z0-9-]{3,80}$/.test(value.justetf) ? value.justetf : null,
      sources: value.sources || [],
      watchRebalances: value.watch_rebalances === true,
      // Rebalance alerts: `changes` (smart beta: significant changes, detail) or `entries`
      // (broad indices, default: only a company entering with a significant weight).
      rebalanceTracking: value.rebalance_tracking === 'changes' ? 'changes' : value.rebalance_tracking === 'entries' ? 'entries' : null,
      // Shown in the default index list unless `default: false` (still resolvable by key).
      isDefault: value.default !== false,
    };
  }
  // Versions à levier quotidien d'un indice par défaut : leur propre fiche et leur liste d'ETF, la
  // composition de l'indice de base (clé « <base>_x<levier> »).
  const leveraged = {};
  for (const [key, value] of Object.entries(data.leveraged_indices || {})) {
    const base = indices[value?.base];
    const leverage = [2, 3].includes(Number(value?.leverage)) ? Number(value.leverage) : null;
    if (!base || !leverage || key !== `${base.key}_x${leverage}`) continue;
    const leverageBase = value.leverage_base === 'USD' || value.leverage_base === 'EUR' ? value.leverage_base : null;
    const leverageRule = value.leverage_rule === 'select' ? 'select' : null;
    leveraged[key] = {
      key,
      label: value.label || `${base.label} ×${leverage}`,
      base: base.key,
      leverage,
      leverageBase,
      leverageRule,
      trackingEtfs: trackingList(value.tracking_etfs).map((x) => ({ ...x, leverage, leverageBase: x.leverageBase || leverageBase, leverageRule })),
    };
  }
  return { indices, leveraged, reference: data.reference || [] };
}

/** Indice MSCI saisi à la volée par son code. */
export function msciEntry(code, label) {
  const c = String(code).trim();
  if (!isMsciCode(c)) throw new Error(`Code MSCI invalide : « ${c} ». Un code MSCI ne contient que des chiffres (ex. 703755).`);
  return { key: `msci_${c}`, label: label || `MSCI – indice ${c}`, etfs: '', sources: [{ type: 'msci', index_code: c }] };
}

/** Composition fournie sous forme de fichier (export MSCI, émetteur…). */
export function fileEntry(filename, data) {
  return {
    key: `file_${filename}`,
    label: filename.replace(/\.[^.]+$/, ''),
    etfs: '',
    sources: [{ type: 'file', filename, data, label: `Fichier ${filename}` }],
  };
}
