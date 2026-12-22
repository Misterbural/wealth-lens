// Récupération des compositions à chaque utilisation (rien n'est écrit sur disque).
//
// Types de sources (voir catalog.yaml) :
//   msci     – outil public « index constituents » de MSCI (n'importe quel code d'indice).
//   nasdaq   – pondérations officielles publiées par Nasdaq Global Indexes.
//   http    – URL publique renvoyant un CSV / XLSX / JSON / HTML de composition
//             (positions quotidiennes des ETF, Slickcharts…).
//   file    – fichier fourni par l'utilisateur.
//   report  – fonds actif : composition reconstituée à partir du rapport mensuel
//             du gérant (fichier YAML dans data/active-funds/, voir src/report.js).
//
// Chaque indice liste plusieurs sources : la première qui répond est utilisée.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertPublicUrl } from './net-guard.js';
import { cleanHoldings } from './normalize.js';
import { parsePayload } from './parsing.js';
import { describeReport, holdingsFromReport, loadReport } from './report.js';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36',
  Accept:
    'text/html,application/json,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,*/*;q=0.8',
  'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
};
const TIMEOUT_MS = 20_000;

export class SourceError extends Error {}

/** Un code d'indice MSCI ne contient que des chiffres (ex. 892400) : il est inséré dans l'adresse appelée. */
export const isMsciCode = (code) => /^\d{3,10}$/.test(String(code ?? '').trim());

// ------------------------------------------------------------------ HTTP

const MAX_REDIRECTS = 5;

/** GET suivi pas à pas : chaque adresse, redirections comprises, doit être publique (anti-SSRF). */
async function fetchPublic(url, init) {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicUrl(current);
    const response = await fetch(current, { ...init, redirect: 'manual' });
    const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    if (!location) return { response, url: current };
    await response.body?.cancel();
    current = new URL(location, current).href;
  }
  throw new Error('trop de redirections');
}

async function httpFetch(method, url, headers = {}, body = null) {
  let response;
  let finalUrl = url;
  const init = {
    method,
    headers: { ...BROWSER_HEADERS, ...headers },
    body: body ?? undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  };
  try {
    if (method === 'GET') ({ response, url: finalUrl } = await fetchPublic(url, init));
    else response = await fetch(url, init);
  } catch (e) {
    throw new SourceError(`Erreur réseau sur ${url} : ${e.cause?.message || e.message}`);
  }
  if (!response.ok) throw new SourceError(`HTTP ${response.status} sur ${url}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) throw new SourceError(`Réponse vide sur ${url}`);
  return { buffer, contentType: response.headers.get('content-type') || '', url: response.url || finalUrl };
}

async function parseResponse({ buffer, contentType, url }) {
  try {
    return await parsePayload(buffer, { contentType, filename: new URL(url).pathname });
  } catch (e) {
    throw new SourceError(`Format non reconnu (${url}) : ${e.message}`);
  }
}

// ------------------------------------------------------------------ MSCI

// L'outil public des constituants MSCI
// (https://www-cdn.msci.com/web/msci/index-tools/constituents) appelle cette
// ressource, où p_p_resource_id est le code de l'indice. Réponse :
// { "constituents": [{ "security_name": "NVIDIA", "security_weight": "9.797723" }, …] }
// (nom et poids uniquement : pays et secteur viennent des références).
// Si MSCI change l'adresse de sa page, il suffit de mettre à jour MSCI_URL.
const MSCI_URL =
  'https://www-cdn.msci.com/c/portal/layout?p_l_id=54890583&p_p_cacheability=cacheLevelPage' +
  '&p_p_id=indexconstituents_WAR_indexconstituents_INSTANCE_9uV8ur27dV1U&p_p_lifecycle=2&p_p_resource_id=';
const MSCI_HEADERS = {
  Accept: 'application/json, text/javascript, */*; q=0.01',
  Referer: 'https://www-cdn.msci.com/web/msci/index-tools/constituents',
  'X-Requested-With': 'XMLHttpRequest',
};

async function fetchMsci(code) {
  return parseResponse(await httpFetch('GET', MSCI_URL + encodeURIComponent(code), MSCI_HEADERS));
}

// ------------------------------------------------------------------ Nasdaq

const NASDAQ_WEIGHTING_URL = 'https://indexes.nasdaqomx.com/Index/WeightingData';

/** Pondérations officielles Nasdaq : on remonte jusqu'à 7 jours pour trouver la dernière séance publiée. */
async function fetchNasdaq(symbol, now = new Date()) {
  const errors = [];
  for (let back = 0; back < 7; back++) {
    const day = new Date(now.getTime() - back * 86_400_000).toISOString().slice(0, 10);
    const body = new URLSearchParams({ id: symbol, tradeDate: `${day}T00:00:00.000`, timeOfDay: 'SOD' }).toString();
    try {
      const rows = await parseResponse(
        await httpFetch('POST', NASDAQ_WEIGHTING_URL, {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
          Referer: `https://indexes.nasdaqomx.com/Index/Weighting/${symbol}`,
        }, body),
      );
      if (rows.length) return rows;
    } catch (e) {
      errors.push(`${day} : ${e.message}`);
    }
  }
  throw new SourceError(`Pas de pondérations Nasdaq ${symbol} sur les 7 derniers jours (${errors.at(-1) || 'réponse vide'})`);
}

// ------------------------------------------------------------------ JSON API (POST)

const MAX_PAGES = 20;

/** Première valeur non vide trouvée sous la clé `key`, à n'importe quelle profondeur du JSON. */
function findKey(node, key) {
  if (Array.isArray(node)) {
    for (const item of node) {
      const v = findKey(item, key);
      if (v) return v;
    }
  } else if (node && typeof node === 'object') {
    if (node[key]) return node[key];
    for (const value of Object.values(node)) {
      const v = findKey(value, key);
      if (v) return v;
    }
  }
  return null;
}

/**
 * Source `http` avec `body` : POST JSON. Avec `paginate: <variable>` (API GraphQL paginée,
 * Vanguard : 1 500 lignes au plus par page), la valeur de cette clé dans la réponse est
 * renvoyée dans `body.variables` pour demander la page suivante, jusqu'à ce qu'elle soit vide.
 */
async function fetchJsonBody(spec) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json', ...spec.headers };
  const post = (body) => httpFetch(spec.method || 'POST', spec.url, headers, JSON.stringify(body));
  if (!spec.paginate) return parseResponse(await post(spec.body));
  const rows = [];
  let body = spec.body;
  for (let page = 0; page < MAX_PAGES; page++) {
    const response = await post(body);
    rows.push(...(await parseResponse(response)));
    let next = null;
    try {
      next = findKey(JSON.parse(response.buffer.toString('utf8')), spec.paginate);
    } catch {
      // parseResponse a déjà lu la page : pas de clé de pagination exploitable, dernière page.
    }
    if (!next) return rows;
    body = { ...body, variables: { ...body.variables, [spec.paginate]: next } };
  }
  throw new SourceError(`Plus de ${MAX_PAGES} pages sur ${spec.url}`);
}

// ------------------------------------------------------------------ dispatch

export function describeSource(spec, opts = {}) {
  if (spec.label) return spec.label;
  if (spec.type === 'msci') return `MSCI – code ${spec.index_code}`;
  if (spec.type === 'nasdaq') return `Nasdaq Global Indexes – ${spec.symbol}`;
  if (spec.type === 'http') return new URL(spec.url).host;
  if (spec.type === 'report') return describeReport(loadReport(spec.dir || spec.file, opts));
  return spec.type;
}

export async function fetchRaw(spec, opts = {}) {
  switch (spec.type) {
    case 'msci':
      if (!spec.index_code) throw new SourceError('Code MSCI non renseigné (champ index_code dans catalog.yaml).');
      if (!isMsciCode(spec.index_code)) throw new SourceError(`Code MSCI invalide : « ${spec.index_code} » (chiffres uniquement).`);
      return fetchMsci(spec.index_code);
    case 'nasdaq':
      return fetchNasdaq(spec.symbol);
    case 'http':
      // `body` (an object) is sent as JSON with POST: API sources such as Amundi's or Vanguard's.
      if (spec.body) return fetchJsonBody(spec);
      return parseResponse(await httpFetch(spec.method || 'GET', spec.url, spec.headers));
    case 'file':
      try {
        return await parsePayload(spec.data, { filename: spec.filename || '' });
      } catch (e) {
        throw new SourceError(`Fichier illisible (${spec.filename}) : ${e.message}`);
      }
    case 'report':
      try {
        return holdingsFromReport(loadReport(spec.dir || spec.file, opts));
      } catch (e) {
        throw new SourceError(`Rapport illisible (${spec.dir || spec.file}) : ${e.message}`);
      }
    default:
      throw new SourceError(`Type de source inconnu : ${spec.type}`);
  }
}

/**
 * Marque les lignes dont le pays / secteur sont ceux de MSCI (`classification: msci`
 * dans catalog.yaml) : en cas de désaccord entre sources, ils l'emportent.
 */
export function tagClassification(holdings, spec) {
  if (spec?.classification !== 'msci') return holdings;
  return holdings.map((h) => ({ ...h, classification: 'msci' }));
}

/** Essaie les sources dans l'ordre ; renvoie la première exploitable et les erreurs rencontrées. */
export async function fetchHoldings(sources, opts = {}) {
  const errors = [];
  for (const spec of sources) {
    let label;
    try {
      label = describeSource(spec, opts);
      const { holdings, stats } = cleanHoldings(await fetchRaw(spec, opts));
      return {
        holdings: tagClassification(holdings, spec),
        stats,
        sourceLabel: label,
        sourceType: spec.type,
        sourceUrl: spec.type === 'http' ? spec.url : null,
        // Fonds actif : seules les premières lignes ont un poids publié.
        exact: spec.exact !== false && spec.type !== 'report',
        estimated: spec.type === 'report',
        fetchedAt: new Date().toISOString(),
        errors,
      };
    } catch (e) {
      errors.push(`${label || spec.type} : ${e.message}`);
    }
  }
  const err = new SourceError(`Aucune source disponible :\n- ${errors.join('\n- ')}`);
  err.sourceErrors = errors;
  throw err;
}

// Cache mémoire (13 h) : évite de retélécharger à chaque calcul, rien n'est stocké sur disque.
// Les compositions changent au plus chaque jour ; le serveur vide ce cache et recalcule la
// composition du patrimoine à 7 h et 19 h (voir lens-cache.js), le cache reste donc chaud.
const cache = new Map();
const CACHE_TTL_MS = 13 * 3_600_000;

const cacheKeyFor = (sources, opts = {}) => JSON.stringify([sources, opts.dataDir || '']);

export function peekHoldingsCache(sources, opts = {}) {
  if (!sources?.length || sources.some((s) => s.type === 'file')) return null;
  const hit = cache.get(cacheKeyFor(sources, opts));
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  return null;
}

export function evictHoldingsCache(sources, opts = {}) {
  if (!sources?.length) return;
  cache.delete(cacheKeyFor(sources, opts));
}

export async function fetchHoldingsCached(sources, opts = {}) {
  if (sources.some((s) => s.type === 'file')) return fetchHoldings(sources, opts);
  const key = cacheKeyFor(sources, opts);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  const value = await fetchHoldings(sources, opts);
  cache.set(key, { at: Date.now(), value });
  return value;
}

export function clearCache() {
  cache.clear();
}
