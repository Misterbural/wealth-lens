#!/usr/bin/env node
// Wealth Lens HTTP server: `npm start` -> http://localhost:3000
//
// By default, binds strictly to loopback (127.0.0.1, ::1, localhost) and verifies
// Host/Origin headers against DNS rebinding and CSRF. In containers behind a reverse
// proxy or Cloudflare Tunnel, set HOST=0.0.0.0 together with ALLOW_NON_LOOPBACK=true.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { analyze } from './analyze.js';
import { fileEntry, loadCatalog, msciEntry } from './catalog.js';
import { amountsFromPercentages } from './portfolio.js';
import { openRebalances } from './rebalances.js';
import { indexEventConditions, indexSourceConditions } from './index-source-status.js';
import { newReportMoves } from './fund-history.js';
import { openIndicesData } from './indices-data.js';
import { defaultDbPath, openStore } from './patrimoine-store.js';
import { openBudgetStore } from './budget-store.js';
import { openBudgetEngine } from './budget-engine.js';
import { computeIndicators } from './patrimoine-indicators.js';
import { openLens } from './lens-cache.js';
import { alertSettings, openAlerts, ruleAlertEmail } from './patrimoine-alerts.js';
import { openPush } from './patrimoine-push.js';
import { missingDayQuotes, openToday } from './patrimoine-today.js';
import { isMobileAgent, mailConfigFromEnv, OPEN_PARAM, openReports } from './patrimoine-report.js';
import { bankConfigFromEnv, openBank, psuHeaders } from './patrimoine-bank.js';
import { activateStaking, previewStaking, stopStaking, syncStaking } from './staking-sync.js';
import { backfillPrices, cryptoPricesAt, parisNow, refreshPrices, startScheduler } from './patrimoine-sync.js';
import { PROJECT_ROOT } from './sources.js';
import { LOGO_FILES } from './brand-logos.js';
import { COMPANY_LOGO_FILES } from './company-logos.js';
import { MERCHANT_LOGO_FILES } from './merchant-logos.js';
import { LOGO_ALIASES } from './logo-aliases.js';
import { accessConfigFromEnv, accessToken, createAccessVerifier } from './cf-access.js';
import { createMcpHandler } from './patrimoine-mcp.js';
import { mcpWriteConfigFromEnv, openMcpStore, WRITE_SCOPES } from './patrimoine-mcp-write.js';
import { openCustomLogos } from './custom-logos.js';
import { parseHistoryCurveText } from './history-import.js';
import { readMsciMonthly } from './backtest-data.js';
import { defaultBacktestDir } from './data-dir.js';
import { createHydrator } from './hydrate.js';
import { loadSnapshot } from './reference.js';
import { authConfigFromEnv, clientIp, isSecureRequest, openAuth, safeNextPath } from './auth.js';
import { authorizationServerMetadata, CONSENT_SCRIPT, openOAuthMcp, protectedResourceMetadata, publicOrigin } from './oauth-mcp.js';
import { HSTS, inlineScripts, pageCsp, SECURITY_HEADERS, UPLOADED_IMAGE_CSP } from './security-headers.js';
import { openUpdates, readPackageVersion } from './updates.js';
import { openEtfInfo } from './etf-info.js';
import { openTracking, sourceEtfIsins } from './tracking-difference.js';

const MAX_BODY = 25 * 1024 * 1024;
// Requests anyone can send before signing in (login, OAuth): a few fields, never a file.
const MAX_PUBLIC_BODY = 32 * 1024;

const STATIC = {
  '/': ['public/patrimoine.html', 'text/html; charset=utf-8'],
  '/patrimoine': ['public/patrimoine.html', 'text/html; charset=utf-8'],
  '/login': ['public/login.html', 'text/html; charset=utf-8'],
  '/style.css': ['public/style.css', 'text/css; charset=utf-8'],
  '/theme.js': ['public/theme.js', 'text/javascript; charset=utf-8'],
  '/favicon.svg': ['public/favicon.svg', 'image/svg+xml'],
  '/favicon.ico': ['public/favicon.svg', 'image/svg+xml'],
  '/i18n.js': ['src/i18n.js', 'text/javascript; charset=utf-8'],
  '/i18n-client.js': ['public/i18n-client.js', 'text/javascript; charset=utf-8'],
  '/local-copy.js': ['public/local-copy.js', 'text/javascript; charset=utf-8'],
  '/history-import.js': ['src/history-import.js', 'text/javascript; charset=utf-8'],
  '/target.js': ['src/target.js', 'text/javascript; charset=utf-8'],
  '/company-name.js': ['src/company-name.js', 'text/javascript; charset=utf-8'],
  '/patrimoine.js': ['public/patrimoine.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-core.js': ['public/patrimoine-core.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-charts.js': ['public/patrimoine-charts.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-overview.js': ['public/patrimoine-overview.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-positions.js': ['public/patrimoine-positions.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-allocation.js': ['public/patrimoine-allocation.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-target-plan.js': ['public/patrimoine-target-plan.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-tracking.js': ['public/patrimoine-tracking.js', 'text/javascript; charset=utf-8'],
  '/mobile-tracking.js': ['public/mobile-tracking.js', 'text/javascript; charset=utf-8'],
  '/target-plan-ui.js': ['public/target-plan-ui.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-goals-ui.js': ['public/patrimoine-goals-ui.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-projection.js': ['public/patrimoine-projection.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-lens.js': ['public/patrimoine-lens.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-events.js': ['public/patrimoine-events.js', 'text/javascript; charset=utf-8'],
  '/patrimoine.css': ['public/patrimoine.css', 'text/css; charset=utf-8'],
  '/patrimoine-model.js': ['src/patrimoine-model.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-ledger.js': ['src/patrimoine-ledger.js', 'text/javascript; charset=utf-8'],
  '/budget-model.js': ['src/budget-model.js', 'text/javascript; charset=utf-8'],
  '/budget-normalizer.js': ['src/budget-normalizer.js', 'text/javascript; charset=utf-8'],
  '/mc-run.js': ['public/mc-run.js', 'text/javascript; charset=utf-8'],
  '/mc-worker.js': ['public/mc-worker.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-perf.js': ['public/patrimoine-perf.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-alerts-ui.js': ['public/patrimoine-alerts-ui.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-bank-ui.js': ['public/patrimoine-bank-ui.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-budget.js': ['public/patrimoine-budget.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-indicators-ui.js': ['public/patrimoine-indicators-ui.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-mcp-ui.js': ['public/patrimoine-mcp-ui.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-auth-ui.js': ['public/patrimoine-auth-ui.js', 'text/javascript; charset=utf-8'],
  '/updates-ui.js': ['public/updates-ui.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-backtest.js': ['public/patrimoine-backtest.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-rebalances.js': ['public/patrimoine-rebalances.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-indices.js': ['public/patrimoine-indices.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-history-import.js': ['public/patrimoine-history-import.js', 'text/javascript; charset=utf-8'],
  '/safety-net-ui.js': ['public/safety-net-ui.js', 'text/javascript; charset=utf-8'],
  '/budget-sankey.js': ['public/budget-sankey.js', 'text/javascript; charset=utf-8'],
  '/confirm-dialog.js': ['public/confirm-dialog.js', 'text/javascript; charset=utf-8'],
  '/sw.js': ['public/sw.js', 'text/javascript; charset=utf-8'],
  '/manifest.webmanifest': ['public/manifest.webmanifest', 'application/manifest+json'],
  '/icon-192.png': ['public/icon-192.png', 'image/png'],
  '/icon-512.png': ['public/icon-512.png', 'image/png'],
  '/apple-touch-icon.png': ['public/apple-touch-icon.png', 'image/png'],
  // Mobile companion UI (/app, wrapped by Android APK / iOS WKWebView / PWA)
  '/app': ['public/mobile.html', 'text/html; charset=utf-8'],
  '/mobile.js': ['public/mobile.js', 'text/javascript; charset=utf-8'],
  '/mobile.css': ['public/mobile.css', 'text/css; charset=utf-8'],
  '/mobile-core.js': ['public/mobile-core.js', 'text/javascript; charset=utf-8'],
  '/mobile-route.js': ['public/mobile-route.js', 'text/javascript; charset=utf-8'],
  '/mobile-budget.js': ['public/mobile-budget.js', 'text/javascript; charset=utf-8'],
  '/mobile-indicators.js': ['public/mobile-indicators.js', 'text/javascript; charset=utf-8'],
  '/mobile-portefeuille.js': ['public/mobile-portefeuille.js', 'text/javascript; charset=utf-8'],
  '/perf-gaps.js': ['public/perf-gaps.js', 'text/javascript; charset=utf-8'],
  '/swap-view.js': ['public/swap-view.js', 'text/javascript; charset=utf-8'],
  '/mobile-perf.js': ['public/mobile-perf.js', 'text/javascript; charset=utf-8'],
  '/mobile-avenir.js': ['public/mobile-avenir.js', 'text/javascript; charset=utf-8'],
  '/mobile-target-plan.js': ['public/mobile-target-plan.js', 'text/javascript; charset=utf-8'],
  '/mobile-backtest.js': ['public/mobile-backtest.js', 'text/javascript; charset=utf-8'],
  '/mobile-conseils.js': ['public/mobile-conseils.js', 'text/javascript; charset=utf-8'],
  '/mobile-reglages.js': ['public/mobile-reglages.js', 'text/javascript; charset=utf-8'],
  '/mobile-lens.js': ['public/mobile-lens.js', 'text/javascript; charset=utf-8'],
  '/lens-donut.js': ['public/lens-donut.js', 'text/javascript; charset=utf-8'],
  '/etf-source-warning.js': ['public/etf-source-warning.js', 'text/javascript; charset=utf-8'],
  '/company-logos.js': ['src/company-logos.js', 'text/javascript; charset=utf-8'],
  '/company-logo-index.js': ['src/company-logo-index.js', 'text/javascript; charset=utf-8'],
  '/countries.js': ['src/countries.js', 'text/javascript; charset=utf-8'],
  '/app.webmanifest': ['public/app.webmanifest', 'application/manifest+json'],
  '/staking.js': ['src/staking.js', 'text/javascript; charset=utf-8'],
  '/staking-ui.js': ['public/staking-ui.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-goals.js': ['src/patrimoine-goals.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-todos.js': ['src/patrimoine-todos.js', 'text/javascript; charset=utf-8'],
  '/patrimoine-indicators.js': ['src/patrimoine-indicators.js', 'text/javascript; charset=utf-8'],
  '/brand-logos.js': ['src/brand-logos.js', 'text/javascript; charset=utf-8'],
  '/merchant-logos.js': ['src/merchant-logos.js', 'text/javascript; charset=utf-8'],
  '/subscription-calendar.js': ['public/subscription-calendar.js', 'text/javascript; charset=utf-8'],
  '/tracking-ui.js': ['public/tracking-ui.js', 'text/javascript; charset=utf-8'],
  '/data/sp500-eur-tr-monthly-1971-2000.json': ['data/sp500-eur-tr-monthly-1971-2000.json', 'application/json; charset=utf-8'],
  '/backtest-engine.js': ['src/backtest-engine.js', 'text/javascript; charset=utf-8'],
  '/vendor/chart.js': ['node_modules/chart.js/dist/chart.umd.min.js', 'text/javascript; charset=utf-8'],
  '/fonts/inter.woff2': ['node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', 'font/woff2'],
};

export const androidConfig = (env = process.env) => ({
  package: String(env.ANDROID_PACKAGE || '').trim() || null,
  certs: String(env.ANDROID_CERT_SHA256 || '').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean),
});
export const assetLinks = (env = process.env) => {
  const a = androidConfig(env);
  if (!a.package || !a.certs.length) return [];
  return [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: a.package, sha256_cert_fingerprints: a.certs },
  }];
};

const LOOPBACK_HOSTS = ['127.0.0.1', '::1', 'localhost'];
const isLoopback = (host) => LOOPBACK_HOSTS.includes(host);

for (const n of [...LOGO_FILES, ...COMPANY_LOGO_FILES, ...MERCHANT_LOGO_FILES]) STATIC[`/logos/${n}.png`] = [`public/logos/${n}.png`, 'image/png'];
for (const [old, n] of Object.entries(LOGO_ALIASES)) STATIC[`/logos/${old}.png`] ||= [`public/logos/${n}.png`, 'image/png'];

const FLAGS_DIR = 'node_modules/flag-icons/flags/1x1';
try {
  for (const f of fs.readdirSync(path.join(PROJECT_ROOT, FLAGS_DIR))) if (/^[a-z]{2}\.svg$/.test(f)) STATIC[`/flags/${f}`] = [`${FLAGS_DIR}/${f}`, 'image/svg+xml'];
} catch {
  // flag-icons unavailable: countries fall back to monogram badges.
}

const PUBLIC_HOSTS = (process.env.PUBLIC_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
const isAllowedHost = (host) => isLoopback(host) || PUBLIC_HOSTS.includes(host) || (process.env.ALLOW_NON_LOOPBACK === 'true' && host === 'wealth-lens');

function hostnameOf(value) {
  try {
    return new URL(value.includes('://') ? value : `http://${value}`).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return null;
  }
}

const OAUTH_CROSS_ORIGIN = new Set([
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-authorization-server',
  '/oauth/register',
  '/oauth/token',
  '/oauth/revoke',
]);
const FORM_POST_PATHS = new Set(['/oauth/token', '/oauth/revoke', '/oauth/authorize']);

/** Token of an `Authorization: Bearer <token>` header, or null when absent or malformed. */
function bearerToken(req) {
  return /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''))?.[1] || null;
}

function rejectForeign(req, url) {
  if (!isAllowedHost(hostnameOf(req.headers.host || ''))) return [403, 'Access restricted to local or configured PUBLIC_HOSTS.'];
  const pathname = url?.pathname || '';
  // Same reading of the header as the token check: a malformed one ("Bearer x y") carries no token,
  // so it must not lift the Origin check either.
  const allowCrossOrigin = OAUTH_CROSS_ORIGIN.has(pathname) || (pathname === '/mcp' && (Boolean(bearerToken(req)) || req.method === 'OPTIONS'));
  const origin = req.headers.origin;
  if (!allowCrossOrigin && origin && origin !== 'null' && !isAllowedHost(hostnameOf(origin))) {
    return [403, 'Request rejected: cross-site Origin header.'];
  }
  if (req.method === 'POST') {
    const ct = req.headers['content-type'] || '';
    const isJson = /^application\/json\b/i.test(ct);
    const isForm = /^application\/x-www-form-urlencoded\b/i.test(ct);
    if (!isJson && !(FORM_POST_PATHS.has(pathname) && isForm)) {
      return [415, 'POST requests must use Content-Type: application/json.'];
    }
  }
  return null;
}

function corsHeaders(req, pathname) {
  const origin = req.headers.origin;
  if (!origin || origin === 'null') return {};
  if (!OAUTH_CROSS_ORIGIN.has(pathname) && pathname !== '/mcp') return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Session-Id, MCP-Protocol-Version',
    'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
    Vary: 'Origin',
  };
}

/** URL of a request, or null when the client sent an unreadable target. Only the path and query are used. */
function requestUrl(target) {
  try {
    return new URL(String(target).startsWith('/') ? `http://localhost${target}` : target);
  } catch {
    return null;
  }
}

/** Set-Cookie header of an auth result: the session and, on a new browser, the device cookie. */
function cookieHeaders(r) {
  const cookies = [r.cookie, r.deviceCookie].filter(Boolean);
  return cookies.length ? { 'Set-Cookie': cookies } : {};
}

function send(res, status, body, type = 'application/json; charset=utf-8', headers = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

const staticCache = new Map();
function sendStaticFile(req, res, full, type) {
  const st = fs.statSync(full);
  const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
  let hit = staticCache.get(full);
  if (!hit || hit.etag !== etag) {
    const body = fs.readFileSync(full);
    hit = { etag, body, csp: type.startsWith('text/html') ? pageCsp({ scripts: inlineScripts(body.toString('utf8')) }) : null };
    staticCache.set(full, hit);
  }
  // private : un proxy comme Cloudflare laisse alors l'en-tête tel quel. Sans lui, il remplace
  // « no-cache » par sa propre durée (4 h par défaut), et le navigateur garde l'ancienne version
  // de l'appli après une mise à jour du serveur.
  const headers = { ETag: etag, 'Cache-Control': 'private, no-cache', ...(hit.csp && { 'Content-Security-Policy': hit.csp }) };
  if (String(req.headers['if-none-match'] || '').split(/\s*,\s*/).some((t) => t.replace(/^W\//, '') === etag)) {
    res.writeHead(304, { ...SECURITY_HEADERS, ...headers });
    return res.end();
  }
  return send(res, 200, hit.body, type, headers);
}

function sendStatic(req, res, file, type) {
  return sendStaticFile(req, res, path.join(PROJECT_ROOT, file), type);
}

async function readText(req, maxBytes = MAX_BODY) {
  const tooLarge = () => Object.assign(new Error('Request body too large.'), { status: 413 });
  if (Number(req.headers['content-length']) > maxBytes) throw tooLarge();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJson(req, maxBytes = MAX_BODY) {
  return JSON.parse((await readText(req, maxBytes)) || '{}');
}

async function readFormOrJson(req) {
  const raw = await readText(req, MAX_PUBLIC_BODY);
  const ct = String(req.headers['content-type'] || '');
  if (/^application\/x-www-form-urlencoded\b/i.test(ct)) {
    const params = new URLSearchParams(raw);
    const obj = {};
    for (const [k, v] of params.entries()) if (!(k in obj)) obj[k] = v;
    return { params, obj };
  }
  const obj = JSON.parse(raw || '{}');
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(obj || {})) {
    if (Array.isArray(v)) for (const item of v) params.append(k, String(item));
    else if (v !== undefined && v !== null) params.set(k, String(v));
  }
  return { params, obj };
}

/**
 * Indices proposés pour relier une position ou une cible : tout le catalogue (ceux
 * qui ne sont pas dans la liste affichée portent `hidden: true`, pour qu'une position
 * déjà liée garde son libellé) puis les indices personnalisés.
 */
/** An index still in the app: in catalog.yaml or added by the user. */
function indexStillListed(db, key) {
  if (loadCatalog().indices[key]) return true;
  try {
    return Boolean(db.prepare("SELECT 1 FROM index_list WHERE key = ? AND kind = 'custom'").get(key));
  } catch {
    return false;
  }
}

/** ETF listés par défaut dans la carte d'écart de suivi : catalogue, sinon l'ETF source d'un indice ajouté. */
function trackingDefaults(key, customEntries = []) {
  const catalog = loadCatalog();
  if (catalog.leveraged?.[key]) return catalog.leveraged[key].trackingEtfs;
  const entry = catalog.indices[key];
  if (entry?.trackingEtfs?.length) return entry.trackingEtfs;
  const custom = (customEntries || []).find((e) => e.key === key) || entry;
  return sourceEtfIsins(custom?.sources || []).map((isin) => ({ isin, name: null, leverage: 1 }));
}

async function apiCatalog(getIndicesData = null) {
  const { indices } = loadCatalog();
  const out = Object.values(indices).map(({ key, label, kind, etfs, isDefault }) => ({ key, label, kind, etfs, ...(isDefault === false && { hidden: true }) }));
  if (!getIndicesData) return { indices: out };
  try {
    const data = await getIndicesData();
    const { indices: shown } = await data.listIndices();
    const shownKeys = new Set(shown.map((x) => x.key));
    for (const row of out) {
      if (shownKeys.has(row.key)) delete row.hidden;
      else row.hidden = true;
    }
    for (const c of data.customEntries()) out.push({ key: c.key, label: c.label, kind: 'custom', etfs: c.etfs || '' });
  } catch {
    // Base indisponible (contrôle de santé) : le catalogue seul suffit.
  }
  return { indices: out };
}

function resolveEntry(indices, p) {
  let entry;
  if (p?.kind === 'catalog') entry = indices[p.key];
  else if (p?.kind === 'msci') entry = msciEntry(p.code, p.label);
  else if (p?.kind === 'file') entry = fileEntry(p.name, Buffer.from(String(p.data || ''), 'base64'));
  if (!entry) throw new Error(`Unknown index: ${p?.key || p?.code || p?.name || '(none)'}`);
  return entry;
}

async function apiCompute(body, { snapshotFile = null, dataDir = null, customEntries = null, storedHoldings = null } = {}) {
  const catalog = loadCatalog();
  const { reference } = catalog;
  // Indices personnalisés : résolus comme ceux du catalogue (clé « custom_… »).
  const custom = customEntries ? await customEntries().catch(() => []) : [];
  const indices = { ...Object.fromEntries(custom.map((c) => [c.key, c])), ...catalog.indices };
  const entries = [];
  const values = {};
  // A line linked to an index that no longer exists (removed from catalog.yaml, or a user index
  // deleted since): left out of the look-through with a warning, instead of failing it all.
  const missing = [];
  const known = (p) => p?.kind !== 'catalog' || indices[p.key] || (missing.push(p.key), false);
  for (const p of body.positions || []) {
    if (!known(p)) continue;
    const entry = resolveEntry(indices, p);
    const value = Number(p.value);
    if (!(value > 0)) continue;
    entries.push(entry);
    values[entry.key] = value;
  }
  let amounts = values;
  let warning = null;
  if (body.mode === 'percent') {
    const res = amountsFromPercentages(values, Number(body.total));
    amounts = res.amounts;
    if (Math.abs(res.entered - 100) > 0.01) {
      warning = `Percentages sum to ${res.entered.toFixed(2)}% and were normalized to 100%.`;
    }
  }
  let benchmark = null;
  if (body.benchmark) {
    benchmark = indices[body.benchmark];
    if (!benchmark) throw new Error(`Unknown benchmark index: ${body.benchmark}`);
  }
  const candidates = [];
  for (const c of Array.isArray(body.candidates) ? body.candidates.slice(0, 20) : []) {
    if (!known(c)) continue;
    const entry = resolveEntry(indices, c);
    if (!(values[entry.key] > 0)) candidates.push(entry);
  }
  const snapshot = snapshotFile ? (loadSnapshot(snapshotFile) || loadSnapshot()) : loadSnapshot();
  // Holdings stored by the daily index download: only for indices of the list (not one-off
  // MSCI codes or uploaded files).
  const store = storedHoldings ? await storedHoldings().catch(() => null) : null;
  const stored = store && {
    get: (key) => (indices[key] ? store.storedFund(key) : null),
    save: (key, fund) => (indices[key] ? store.saveFetchedFund(key, fund) : null),
  };
  if (missing.length) {
    const gone = `Unknown index, left out of the look-through: ${[...new Set(missing)].join(', ')}. Link these lines to an index of the list (Settings › Index data).`;
    warning = warning ? `${warning} ${gone}` : gone;
  }
  return { ...(await analyze(entries, amounts, reference, { benchmark, candidates, snapshot, stored, ...(dataDir && { dataDir }) })), warning };
}

async function apiPatrimoine(req, url, getStore, options) {
  const store = await getStore();
  if (url.pathname === '/api/patrimoine-export' && req.method === 'GET') {
    const dump = store.exportAll();
    const budget = await options.getBudget();
    for (const pid of Object.keys(dump.people)) {
      const b = budget.store.exportPerson(pid);
      if (b) dump.people[pid].budget = b;
    }
    return dump;
  }
  if (url.pathname === '/api/patrimoine-import' && req.method === 'POST') {
    const body = await readJson(req);
    const res = store.importAll(body);
    const budget = await options.getBudget();
    if (body?.people && typeof body.people === 'object') {
      for (const [pid, p] of Object.entries(body.people)) {
        if (p?.budget) {
          budget.store.importPerson(pid, p.budget);
          res.people[pid].budget = budget.store.exportPerson(pid);
        }
      }
    }
    return res;
  }
  if (url.pathname === '/api/patrimoine/preferences' && req.method === 'POST') {
    const body = await readJson(req);
    if (body?.lang !== undefined) store.setLanguage(body.lang);
    return { lang: store.language() };
  }
  if (url.pathname === '/api/patrimoine/people' && req.method === 'POST') {
    const body = await readJson(req);
    if (body.op === 'create') {
      const created = store.createPerson({ name: body.name, id: body.id });
      return { person: created, people: store.people(), defaultPerson: store.defaultPerson() };
    }
    if (body.op === 'rename') {
      const updated = store.renamePerson(body.id, body.name);
      return { person: updated, people: store.people(), defaultPerson: store.defaultPerson() };
    }
    if (body.op === 'set-default') {
      const people = store.setDefaultPerson(body.id);
      return { people, defaultPerson: store.defaultPerson() };
    }
    if (body.op === 'delete') {
      const people = store.deletePerson(body.id);
      return { people, defaultPerson: store.defaultPerson() };
    }
    throw new Error('Unknown profile operation.');
  }

  const [, , , id, action, sub] = url.pathname.split('/');
  if (!id && req.method === 'GET') return { people: store.people(), defaultPerson: store.defaultPerson(), androidPackage: androidConfig().package, lang: store.language() };
  if (id && !action && req.method === 'GET') {
    const pid = decodeURIComponent(id);
    // Sans planificateur (ou avant son passage), un changement de cible arrivé à échéance s'applique à l'ouverture.
    if (store.applyTargetPlan(pid).length) await (await options.getAlerts()).check(pid, { today: parisNow().date }).catch(() => {});
    return { ...store.read(pid), bankSynced: (await options.getBank()).synced(pid) };
  }
  if (id && action === 'budget' && sub) {
    return apiBudget(req, url, decodeURIComponent(id), decodeURIComponent(sub), await options.getBudget(), options);
  }
  if (id && action === 'indicators' && !sub && req.method === 'GET') {
    const pid = decodeURIComponent(id);
    const data = store.read(pid);
    const budget = await options.getBudget();
    const ctx = budget.engine.indicatorsContext(pid);
    return computeIndicators({
      positions: data.positions,
      targets: data.targets,
      settings: data.settings,
      goals: data.goals,
      budgetSummary: ctx.budgetSummary,
      essentialEstimate: ctx.essentialEstimate,
      spendingEstimate: ctx.spendingEstimate,
    });
  }
  if (id && action === 'prices' && req.method === 'GET') return { prices: store.prices(decodeURIComponent(id)) };
  if (id && action === 'price-changes' && req.method === 'GET') return { changes: store.priceChangesAll(decodeURIComponent(id)) };
  if (id && action === 'alerts' && req.method === 'GET') return { alerts: (await options.getAlerts()).list(decodeURIComponent(id)) };
  if (id && action === 'bank' && req.method === 'GET') return (await options.getBank()).status(decodeURIComponent(id));
  if (id && action === 'today' && req.method === 'GET') {
    const today = await options.getToday();
    const pid = decodeURIComponent(id);
    return { ...today.moves(pid, { amounts: !!url.searchParams.get('amounts') }), ...(url.searchParams.get('detail') && { detail: today.detail(pid) }) };
  }
  if (id && action === 'widget' && req.method === 'GET') return (await options.getToday()).status(decodeURIComponent(id));
  if (id && action === 'mcp' && !sub && req.method === 'GET') {
    const pid = decodeURIComponent(id);
    const [st, oauth] = await Promise.all([(await options.getMcpStore()).status(pid), options.getOAuth()]);
    return { ...st, oauthGrants: oauth.listGrants(pid) };
  }
  if (id && action === 'lens' && req.method === 'GET') return (await options.getLens()).get(decodeURIComponent(id));
  if (id && action === 'report' && req.method === 'GET') {
    const pid = decodeURIComponent(id);
    store.read(pid);
    return (await options.getReports()).status(pid);
  }
  if (id && action && !sub && req.method === 'POST') {
    const body = await readJson(req);
    if (action === 'import-history') {
      const pid = decodeURIComponent(id);
      const pts = Array.isArray(body.points) ? body.points : parseHistoryCurveText(body.text || '');
      const hist = Array.isArray(body.history) ? body.history : [];
      if (!pts.length && !hist.length) throw new Error('No valid dated points found to import.');
      return store.mergeHistoryCurve(pid, {
        points: pts,
        history: hist,
        mode: body.mode === 'replace' ? 'replace' : 'merge',
        deriveMonthly: body.deriveMonthly !== false,
      });
    }
    if (action === 'alerts') {
      const alerts = await options.getAlerts();
      const pid = decodeURIComponent(id);
      if (body.seen) alerts.markSeen(pid, Array.isArray(body.seen) ? body.seen : null);
      if (body.check) await alerts.check(pid, { today: parisNow().date });
      return { alerts: alerts.list(pid) };
    }
    if (action === 'bank') return apiBank(req, decodeURIComponent(id), body, await options.getBank());
    if (action === 'mcp') {
      const pid = decodeURIComponent(id);
      const mcpStore = await options.getMcpStore();
      const oauth = await options.getOAuth();
      const withGrants = () => ({ ...mcpStore.status(pid), oauthGrants: oauth.listGrants(pid) });
      if (body.op === 'scopes') {
        const writeScopes = {};
        for (const s of WRITE_SCOPES) {
          if (Object.hasOwn(body.writeScopes || {}, s)) writeScopes[s] = !!body.writeScopes[s];
        }
        store.write(pid, 'settings-patch', { mcp: { writeScopes } });
        return withGrants();
      }
      if (body.op === 'create-key') {
        const key = mcpStore.createKey(pid, { name: body.name, scopes: body.scopes, expiresInDays: body.expiresInDays });
        return { key, status: withGrants() };
      }
      if (body.op === 'revoke-key') {
        mcpStore.revokeKey(pid, body.id);
        return withGrants();
      }
      if (body.op === 'revoke-oauth') {
        oauth.revokeGrant(pid, body.familyId);
        return withGrants();
      }
      throw new Error('Unknown MCP operation.');
    }
    if (action === 'widget') {
      const today = await options.getToday();
      if (body.op === 'create') return today.createKey(decodeURIComponent(id));
      if (body.op === 'revoke') return today.revoke(decodeURIComponent(id));
      throw new Error('Unknown widget operation.');
    }
    if (action === 'report') {
      const pid = decodeURIComponent(id);
      store.read(pid);
      return (await options.getReports()).send(pid, body.month || previousMonth(), { record: false });
    }
    if (action === 'snapshot') return store.snapshot(decodeURIComponent(id), body.month || undefined);
    if (action === 'refresh-prices') return refreshPrices(store, decodeURIComponent(id), { ...options, ifStale: !!body.ifStale });
    if (action === 'staking') {
      const pid = decodeURIComponent(id);
      const net = { fetchRewards: options.fetchRewards };
      if (body.op === 'preview') return previewStaking(store, pid, body, net);
      let data;
      if (body.op === 'activate') data = await activateStaking(store, pid, body, net);
      else if (body.op === 'stop') data = stopStaking(store, pid, body);
      else if (body.op === 'sync') {
        await syncStaking(store, { person: pid, key: body.key, force: true, ...net });
        data = store.read(pid);
      } else throw new Error('Unknown staking operation.');
      options.getLens().then((lens) => lens.invalidate(pid)).catch(() => {});
      return { data };
    }
    if (action === 'price-changes') return { changes: store.setPriceChanges(decodeURIComponent(id), body.key, body.changes || []) };
    if (action === 'journal') {
      const pid = decodeURIComponent(id);
      const written = store.writeJournal(pid, { movements: body.movements, positions: body.positions }, body.revs || {});
      options.getLens().then((lens) => lens.invalidate(pid)).catch(() => {});
      return written;
    }
    if (action === 'price-history') return backfillPrices(store, decodeURIComponent(id), { ...(options.fetchHistory && { fetchHistory: options.fetchHistory }), force: !!body.force });
    const pid = decodeURIComponent(id);
    const written = store.write(pid, action, body.value, typeof body.rev === 'string' ? body.rev : null);
    options.getLens().then((lens) => lens.invalidate(pid)).catch(() => {});
    return written;
  }
  return null;
}

const boolParam = (v) => v === '1' || v === 'true';

async function apiBudget(req, url, pid, sub, budget, options) {
  const { store: bStore, engine } = budget;
  if (req.method === 'GET') {
    const q = url.searchParams;
    if (sub === 'overview') {
      const flowMode = q.get('flowMode') === 'gross' ? 'gross' : 'net';
      const rawBundle = q.get('bundle');
      const bundle = rawBundle === 'full' || rawBundle === 'period' ? rawBundle : null;
      return engine.overview(pid, { mode: q.get('mode') || 'cycle', anchor: q.get('anchor') || null, flowMode, bundle });
    }
    if (sub === 'transactions') {
      let categoryIds = null;
      if (q.get('categoryIds')) {
        categoryIds = q.get('categoryIds').split(',').map(Number).filter(Number.isFinite);
      } else if (q.get('categoryId')) {
        const cid = Number(q.get('categoryId'));
        if (Number.isFinite(cid)) {
          const allCats = bStore.listCategories(pid, { includeArchived: true });
          const children = allCats.filter((c) => c.parentId === cid).map((c) => c.id);
          categoryIds = [cid, ...children];
        }
      }
      return engine.listTransactions(pid, {
        from: q.get('from') || undefined,
        to: q.get('to') || undefined,
        accountKey: q.get('accountKey') || undefined,
        ...(categoryIds?.length && { categoryIds }),
        uncategorized: boolParam(q.get('uncategorized')),
        recurringOnly: boolParam(q.get('recurringOnly')),
        status: q.get('status') || undefined,
        includeExcluded: boolParam(q.get('includeExcluded')),
        search: q.get('search') || undefined,
        minAmount: q.get('minAmount') || undefined,
        maxAmount: q.get('maxAmount') || undefined,
        onlyBudgetAccounts: q.has('onlyBudgetAccounts') ? boolParam(q.get('onlyBudgetAccounts')) : !q.get('accountKey'),
        limit: q.get('limit') ? Number(q.get('limit')) : undefined,
        offset: q.get('offset') ? Number(q.get('offset')) : undefined,
      });
    }
    if (sub === 'categories') return { categories: bStore.listCategories(pid, { includeArchived: boolParam(q.get('includeArchived')) }) };
    if (sub === 'rules') return { rules: bStore.listRules(pid) };
    if (sub === 'envelopes') return { envelopes: bStore.listEnvelopes(pid) };
    if (sub === 'recurring') return engine.recurring(pid);
    if (sub === 'accounts') return { accounts: bStore.listAllAccounts(pid) };
    return null;
  }

  if (req.method === 'POST') {
    const body = await readJson(req);
    if (sub === 'transactions') {
      if (body.op === 'create') {
        const res = bStore.createManualTransaction(pid, body);
        if (!res.deduplicated && !res.transaction.categoryId) engine.categorizeUncategorized(pid);
        return { transaction: bStore.getTransaction(pid, res.transaction.id), deduplicated: res.deduplicated };
      }
      if (body.op === 'update') return { transaction: bStore.updateTransaction(pid, body.id, body) };
      if (body.op === 'delete') return bStore.deleteManualTransaction(pid, body.id);
      if (body.op === 'categorize-batch') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter(Number.isFinite) : [];
        if (!ids.length) throw new Error('Empty transaction list.');
        if (body.categoryId !== null && body.categoryId !== undefined && body.categoryId !== '') bStore.assertLeafCategory(pid, body.categoryId);
        let updated = 0;
        let skipped = 0;
        bStore.tx(() => {
          for (const txId of ids) {
            const existing = bStore.getTransaction(pid, txId);
            if (!existing) { skipped++; continue; }
            if (existing.categoryManual && body.forceManual === false) { skipped++; continue; }
            bStore.updateTransaction(pid, txId, { categoryId: body.categoryId ?? null, categoryManual: body.categoryManual !== false });
            updated++;
          }
        });
        return { updated, skipped };
      }
      throw new Error('Unknown budget transaction operation.');
    }
    if (sub === 'categories') {
      if (body.op === 'save') return { category: bStore.saveCategory(pid, body) };
      if (body.op === 'delete') return bStore.deleteCategory(pid, body.id);
      throw new Error('Unknown category operation.');
    }
    if (sub === 'rules') {
      if (body.op === 'preview') return engine.previewRule(pid, body);
      if (body.op === 'create') return engine.createAndApplyRule(pid, body);
      if (body.op === 'update') {
        const rule = bStore.saveRule(pid, body);
        let applied = 0;
        if (body.applyAll) {
          const res = engine.applyRule(pid, rule);
          applied = res.applied;
        }
        return { rule, applied };
      }
      if (body.op === 'delete') return bStore.deleteRule(pid, body.id);
      if (body.op === 'recategorize') {
        const enriched = engine.enrichTransactions(pid);
        const paired = engine.pairInternalTransfers(pid);
        const cat = engine.categorizeUncategorized(pid);
        return { enriched, paired, ...cat };
      }
      throw new Error('Unknown rule operation.');
    }
    if (sub === 'envelopes') {
      if (body.op === 'save') return { envelope: bStore.saveEnvelope(pid, body) };
      if (body.op === 'delete') return bStore.deleteEnvelope(pid, body.categoryId);
      throw new Error('Unknown envelope operation.');
    }
    if (sub === 'recurring') {
      if (body.op === 'detect') {
        const res = engine.detectRecurring(pid);
        return { ...res, ...engine.recurring(pid) };
      }
      if (body.op === 'create') return { recurring: bStore.saveRecurring(pid, body) };
      if (['confirm', 'ignore', 'ack-price', 'undo', 'delete'].includes(body.op)) {
        return bStore.updateRecurringStatus(pid, body.id, body.op);
      }
      throw new Error('Unknown recurring operation.');
    }
    if (sub === 'accounts') {
      if (body.op === 'save') return { account: bStore.saveManualAccount(pid, body) };
      if (body.op === 'delete') return bStore.deleteManualAccount(pid, body.id);
      if (body.op === 'bank-config') return (await options.getBank()).configureAccount(pid, body.account, { syncTx: body.syncTx, inBudget: body.inBudget });
      throw new Error('Unknown account operation.');
    }
  }
  return null;
}

function bankRedirectUrl(req) {
  const host = String(req.headers.host || 'localhost');
  const proto = isAllowedHost(hostnameOf(host) || '') && !isLoopback(hostnameOf(host) || '') ? 'https' : 'http';
  return `${proto}://${host}/bank/callback`;
}

async function apiBank(req, id, body, bank) {
  if (body.op === 'banks') return { banks: await bank.aspsps(body.country || undefined) };
  if (body.op === 'connect') return bank.connect(id, { aspsp: body.aspsp, country: body.country || undefined, redirectUrl: bankRedirectUrl(req) });
  if (body.op === 'sync') return bank.sync(id, { linkId: body.linkId ?? null, psu: psuHeaders(req) });
  if (body.op === 'link') return bank.link(id, body.account, body.position ?? null);
  if (body.op === 'account-config') return bank.configureAccount(id, body.account, { syncTx: body.syncTx, inBudget: body.inBudget });
  if (body.op === 'remove') return bank.remove(id, body.linkId);
  throw new Error('Unknown bank operation.');
}

export async function bankReturn(url, getBank, toApp = false, defaultPerson = null) {
  const bank = await getBank();
  const q = Object.fromEntries(url.searchParams);
  try {
    const r = await bank.callback(q);
    const status = r.renewed ? 'renouvele' : 'ok';
    const who = r.person && r.person !== defaultPerson ? `p=${encodeURIComponent(r.person)}&` : '';
    return toApp ? `/app?${who}banque=${status}#reglages` : `/?p=${encodeURIComponent(r.person)}&onglet=reglages&banque=${status}#banque`;
  } catch (e) {
    return toApp ? `/app?banque_erreur=${encodeURIComponent(e.message)}#reglages` : `/?onglet=reglages&banque_erreur=${encodeURIComponent(e.message)}#banque`;
  }
}
const fromApp = (req) => /(?:^|;\s*)patrimoine_retour=app(?:;|$)/.test(String(req.headers.cookie || ''));

async function apiPush(req, url, getPush, session = null) {
  const push = await getPush();
  if (url.pathname === '/api/push' && req.method === 'GET') return { publicKey: push.publicKey, devices: push.devices() };
  if (req.method !== 'POST') return null;
  const body = await readJson(req);
  if (url.pathname === '/api/push/status') return push.status(body.endpoint, session);
  if (url.pathname === '/api/push/subscribe') return push.subscribe(body.subscription, body.people, body.label, session);
  if (url.pathname === '/api/push/unsubscribe') return push.unsubscribe(body.endpoint);
  if (url.pathname === '/api/push/test') return push.test(body.endpoint);
  return null;
}

const previousMonth = () => {
  const [y, m] = parisNow().month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

async function reportPreview(url, getStore, getReports) {
  const store = await getStore();
  const id = url.searchParams.get('p') || store.defaultPerson();
  if (!id) throw new Error('No profile created yet.');
  store.read(id);
  const month = url.searchParams.get('month') || previousMonth();
  return (await (await getReports()).build(id, month)).html;
}

const ACCESS_EXEMPT = new Set([
  '/.well-known/assetlinks.json',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-authorization-server',
  '/api/widget',
  '/healthz',
  '/api/catalog',
]);
const AUTH_PUBLIC_GET = new Set([
  '/login',
  '/healthz',
  '/.well-known/assetlinks.json',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-authorization-server',
  '/api/widget',
  '/api/auth/status',
  '/style.css',
  '/theme.js',
  '/i18n.js',
  '/i18n-client.js',
  '/local-copy.js',
  // Imported by /i18n.js (country labels), so the sign-in page needs it too.
  '/countries.js',
  '/favicon.svg',
  '/favicon.ico',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
  '/manifest.webmanifest',
  '/app.webmanifest',
  '/sw.js',
  '/fonts/inter.woff2',
]);
const HTML_NAV_ROUTES = new Set([
  '/',
  '/patrimoine',
  '/app',
  '/oauth/authorize',
  '/report',
  '/patrimoine/bilan',
  '/bank/callback',
  '/patrimoine/banque/retour',
]);

export function createAppServer({
  patrimoineDb,
  dataDir,
  lensFile,
  computeLens,
  fetchQuotes,
  fetchHistory,
  fetchRewards,
  searchIsin,
  // Écart de suivi : rendement total justETF, séries Yahoo brutes (EUR/USD, taux US), valeurs liquidatives Amundi, pages justETF.
  // Avec un fetchHistory injecté (tests), ils ne vont jamais sur le réseau sauf s'ils sont fournis.
  trackingTotalReturn,
  trackingFetchRaw,
  trackingFetchNav,
  etfFetchText,
  rebalanceFetchRaw,
  pushSend,
  mailSend,
  mailConfig,
  bankConfig,
  bankFetch,
  mcpWriteConfig = null,
  access = accessConfigFromEnv(),
  accessFetch,
  authConfig = authConfigFromEnv(),
  authNow,
  publicHosts = PUBLIC_HOSTS,
  updatesOptions = null,
  hydrateOptions = null,
} = {}) {
  const accessVerifier = access ? createAccessVerifier({ ...access, ...(accessFetch && { fetch: accessFetch }) }) : null;
  const activePublicHosts = Array.isArray(publicHosts) ? publicHosts : PUBLIC_HOSTS;
  const dbFile = patrimoineDb ?? defaultDbPath();
  const runtimeDir = dataDir !== undefined
    ? dataDir
    : process.env.WEALTH_LENS_DATA_DIR || (dbFile === ':memory:' ? null : path.dirname(dbFile));
  const customLogos = openCustomLogos(runtimeDir);
  const runtimeBacktestDir = runtimeDir ? path.join(runtimeDir, 'backtest') : null;
  const runtimeSnapshotPath = runtimeDir ? path.join(runtimeDir, 'reference-snapshot.json.gz') : null;
  const hydrator = createHydrator({
    dataDir: runtimeDir,
    backtestDir: runtimeBacktestDir,
    snapshotPath: runtimeSnapshotPath,
    backupsDir: dbFile === ':memory:' ? null : path.join(path.dirname(dbFile), 'backups'),
    ...(hydrateOptions || {}),
  });
  const computeForServer = (body) => apiCompute(body, {
    snapshotFile: runtimeSnapshotPath,
    dataDir: runtimeDir,
    customEntries: async () => (await getIndicesData()).customEntries(),
    storedHoldings: getIndicesData,
  });
  const serverBootId = updatesOptions?.bootId || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const serverVersion = String(updatesOptions?.currentVersion || process.env.WEALTH_LENS_VERSION || readPackageVersion()).trim().replace(/^v/i, '');

  let storePromise = null;
  const getStore = () => {
    storePromise ||= openStore(patrimoineDb).catch((e) => {
      storePromise = null;
      throw e;
    });
    return storePromise;
  };
  let authPromise = null;
  const getAuth = () => (authPromise ||= getStore().then((store) => openAuth(store, {
    config: authConfig,
    ...(authNow && { now: authNow }),
  })).catch((e) => {
    authPromise = null;
    throw e;
  }));
  let updatesPromise = null;
  const getUpdates = () => (updatesPromise ||= getStore().then((store) => openUpdates(store, {
    bootId: serverBootId,
    currentVersion: serverVersion,
    ...(updatesOptions || {}),
  })).catch((e) => {
    updatesPromise = null;
    throw e;
  }));
  let rebalancesPromise = null;
  const getRebalances = () => (rebalancesPromise ||= getStore().then((store) => openRebalances(store, {
    ...(rebalanceFetchRaw && { fetchRawFn: rebalanceFetchRaw }),
  })).catch((e) => {
    rebalancesPromise = null;
    throw e;
  }));
  let indicesDataPromise = null;
  let trackingPromise = null;
  const getTracking = () => (trackingPromise ||= getStore().then((store) => openTracking({
    store,
    backtestDirs: [runtimeBacktestDir, defaultBacktestDir()],
    ...(fetchHistory && { fetchHistory }),
    ...(searchIsin && { searchIsin }),
    ...((trackingTotalReturn || fetchHistory) && { fetchTotalReturn: trackingTotalReturn || (async () => []) }),
    ...((trackingFetchRaw || fetchHistory) && { fetchRaw: trackingFetchRaw || (async () => []) }),
    ...((trackingFetchNav || fetchHistory) && { fetchNav: trackingFetchNav || (async () => null) }),
    etfInfo: openEtfInfo({ store, ...((etfFetchText || fetchHistory) && { fetchText: etfFetchText || (async () => null) }) }),
    listed: async (key) => trackingDefaults(key, await (await getIndicesData()).customEntries()),
    leveragedIndices: () => Object.values(loadCatalog().leveraged || {}),
    justetfList: async (key) => loadCatalog().indices[key]?.justetf || null,
  })));
  const getIndicesData = () => (indicesDataPromise ||= getStore().then((store) => openIndicesData(store, {
    getRebalances,
    dataDir: runtimeDir,
    ...(rebalanceFetchRaw && { fetchRawFn: rebalanceFetchRaw }),
    refreshActiveFundsFn: () => hydrator.hydrateActiveFunds({ force: true }),
  })).catch((e) => {
    indicesDataPromise = null;
    throw e;
  }));
  let pushPromise = null;
  const getPush = () => (pushPromise ||= getStore().then((store) => openPush(store, pushSend ? { send: pushSend } : {})).catch((e) => {
    pushPromise = null;
    throw e;
  }));
  const notify = async (id, list, data) => {
    let mailed = false;
    if (alertSettings(data?.settings).emailRules !== false) {
      try {
        const reports = await getReports();
        const mail = ruleAlertEmail(data?.person?.name || id, list, { siteUrl: reports.siteUrl, personId: id, lang: (await getStore()).language() });
        if (mail) mailed = await reports.sendAlertMessage(id, mail);
      } catch (e) {
        console.log(`wealth-lens ${id}: alert email failed (${e.message})`);
      }
    }
    const pushed = await (await getPush()).notify(id, list, data);
    return pushed !== false || mailed;
  };
  let budgetPromise = null;
  const getBudget = () => (budgetPromise ||= getStore().then((store) => {
    const budgetStore = openBudgetStore(store);
    const engine = openBudgetEngine(store, budgetStore);
    engine.cleanupStaleData();
    return { store: budgetStore, engine };
  }).catch((e) => {
    budgetPromise = null;
    throw e;
  }));
  let bankPromise = null;
  const getBank = () => (bankPromise ||= Promise.all([getStore(), getBudget()]).then(([store, budget]) => openBank(store, {
    config: bankConfig || bankConfigFromEnv(),
    ...(bankFetch && { fetch: bankFetch }),
    mail: async (id, message) => (await getReports()).sendMessage(id, message),
    budgetStore: budget.store,
    onTransactions: (id) => budget.engine.processAfterSync(id),
  })).catch((e) => {
    bankPromise = null;
    throw e;
  }));
  let todayPromise = null;
  const getToday = () => (todayPromise ||= Promise.all([getStore(), getPush()]).then(([store, push]) => openToday(store, {
    push,
    refresh: (id) => {
      const d = store.read(id);
      const crypto = d.positions.some((p) => p.assetClass === 'Crypto' && Number(p.quantity) > 0);
      // Cryptos mises à jour à part par le planificateur : heure la plus récente des deux.
      const at = Math.max(Date.parse(d.pricesAt) || 0, Date.parse(cryptoPricesAt(store, id)) || 0);
      const old = Date.now() - at > 10 * 60_000;
      const refs = store.dayQuotes(id);
      const missing = missingDayQuotes(d.positions, refs) && (!refs.length || old);
      return refreshPrices(store, id, { ...(fetchQuotes && { fetchQuotes }), ifStale: !((crypto && old) || missing) });
    },
  })).catch((e) => {
    todayPromise = null;
    throw e;
  }));
  let alertsPromise = null;
  const getAlerts = () => (alertsPromise ||= Promise.all([getStore(), getBank(), getBudget()]).then(([store, bank, budget]) => openAlerts(store, {
    extra: (id, today, lang) => [
      ...bank.conditions(id, today, undefined, lang),
      ...budget.engine.alertConditions(id, today, lang),
      // Index data is shared by the instance: its source alerts go to the default profile only.
      ...(id === store.defaultPerson()
        ? [
          ...indexSourceConditions(store.db, lang, (key) => indexStillListed(store.db, key)),
          ...indexEventConditions(store.db, lang, (key) => indexStillListed(store.db, key), today),
        ]
        : []),
    ],
  })).catch((e) => {
    alertsPromise = null;
    throw e;
  }));
  let reportsPromise = null;
  const getReports = () => (reportsPromise ||= Promise.all([getStore(), getBudget()]).then(([store, budget]) => openReports(store, {
    config: mailConfig || mailConfigFromEnv(),
    getAlerts,
    ...(mailSend && { send: mailSend }),
    beforeBuild: (id) => backfillPrices(store, id, fetchHistory ? { fetchHistory } : {}),
    budgetMonthSummary: (id, month) => budget.engine.monthSummary(id, month),
  })).catch((e) => {
    reportsPromise = null;
    throw e;
  }));
  let lensPromise = null;
  const getLens = () => (lensPromise ||= getStore().then((store) => openLens(store, {
    compute: computeLens || ((body) => computeForServer({ mode: 'amount', ...body })),
    file: lensFile !== undefined ? lensFile : runtimeDir ? path.join(runtimeDir, 'composition-cache.json') : null,
  })).catch((e) => {
    lensPromise = null;
    throw e;
  }));
  let mcpStorePromise = null;
  const getMcpStore = () => (mcpStorePromise ||= getStore().then((store) => openMcpStore(store, {
    config: mcpWriteConfig || mcpWriteConfigFromEnv(),
  })).catch((e) => {
    mcpStorePromise = null;
    throw e;
  }));
  let oauthPromise = null;
  const getOAuth = () => (oauthPromise ||= getStore().then((store) => openOAuthMcp(store, {
    getMcpStore,
    ...(authNow && { now: authNow }),
  })).catch((e) => {
    oauthPromise = null;
    throw e;
  }));
  const mcp = createMcpHandler({
    getStore,
    getToday,
    getAlerts,
    getBudget,
    getBank,
    getMcpStore,
    refresh: async (id, opts) => refreshPrices(await getStore(), id, { ...(fetchQuotes && { fetchQuotes }), ifStale: opts?.ifStale !== false }),
    compute: computeForServer,
  });

  async function handleRequest(req, res) {
    const url = requestUrl(req.url);
    if (!url) return send(res, 400, { error: 'Invalid request target.' });
    if (isSecureRequest(req) && !isLoopback(hostnameOf(req.headers.host || ''))) res.setHeader('Strict-Transport-Security', HSTS);
    const cors = corsHeaders(req, url.pathname);
    try {
      const refused = rejectForeign(req, url);
      if (refused) return send(res, refused[0], { error: refused[1] }, undefined, cors);
      if (req.method === 'OPTIONS' && (OAUTH_CROSS_ORIGIN.has(url.pathname) || url.pathname === '/mcp')) {
        res.writeHead(204, { ...SECURITY_HEADERS, ...cors });
        return res.end();
      }
      const origin = publicOrigin(req, activePublicHosts);
      const mcpWwwAuth = (err) => ({
        ...cors,
        'WWW-Authenticate': `Bearer realm="Wealth Lens MCP"${err ? `, error="${err}"` : ''}, resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
      });

      const bearer = bearerToken(req);
      if (bearer && /^(?:wlm_|pdm_|wlo_|wlr_)/.test(bearer) && url.pathname !== '/mcp') {
        return send(res, 403, { error: 'Access denied: MCP tokens are restricted to /mcp.' });
      }
      let keyAuth = null;
      if (url.pathname === '/mcp' && bearer) {
        keyAuth = bearer.startsWith('wlo_')
          ? (await getOAuth()).verifyAccessToken(bearer)
          : (await getMcpStore()).verifyKey(bearer);
        if (!keyAuth) return send(res, 401, { error: 'Invalid, revoked, or expired MCP token.' }, undefined, mcpWwwAuth('invalid_token'));
      }
      if (accessVerifier && !(req.method === 'GET' && ACCESS_EXEMPT.has(url.pathname))) {
        const cfToken = accessToken(req);
        if (!(url.pathname === '/mcp' && keyAuth && !cfToken)) {
          try {
            const claims = await accessVerifier.verify(cfToken);
            if (claims.mcpOnly && url.pathname !== '/mcp') return send(res, 403, { error: 'Access denied: this token is restricted to /mcp.' });
          } catch (e) {
            return send(res, 403, { error: e.message });
          }
        }
      }

      // Public OAuth 2.1 Discovery (RFC 9728 / RFC 8414), DCR (RFC 7591), Token & Revocation endpoints
      if (req.method === 'GET' && (url.pathname === '/.well-known/oauth-protected-resource' || url.pathname === '/.well-known/oauth-protected-resource/mcp')) {
        return send(res, 200, protectedResourceMetadata(origin), undefined, cors);
      }
      if (req.method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server') {
        return send(res, 200, authorizationServerMetadata(origin), undefined, cors);
      }
      if (req.method === 'POST' && url.pathname === '/oauth/register') {
        const body = await readJson(req, MAX_PUBLIC_BODY);
        const reg = (await getOAuth()).registerClient(body, clientIp(req));
        return send(res, 201, reg, undefined, cors);
      }
      if (req.method === 'POST' && url.pathname === '/oauth/token') {
        const { obj } = await readFormOrJson(req);
        const tok = (await getOAuth()).exchangeToken(req, obj);
        return send(res, 200, tok, undefined, { ...cors, Pragma: 'no-cache' });
      }
      if (req.method === 'POST' && url.pathname === '/oauth/revoke') {
        const { obj } = await readFormOrJson(req);
        (await getOAuth()).revokeToken(obj.token);
        return send(res, 200, { ok: true }, undefined, cors);
      }

      const auth = await getAuth();
      const authStatus = () => auth.status(req, { publicHosts: activePublicHosts, cfAccess: Boolean(accessVerifier) });
      if (req.method === 'GET' && url.pathname === '/api/auth/status') {
        return send(res, 200, authStatus());
      }
      if (req.method === 'POST' && url.pathname === '/api/auth/login') {
        const body = await readJson(req, MAX_PUBLIC_BODY);
        const r = auth.login(req, { password: body.password, totpCode: body.totpCode ?? body.code ?? null, remember: body.remember !== false });
        if (r.totpRequired) {
          return send(res, 200, { ok: true, totpRequired: true, challengeToken: r.challengeToken });
        }
        return send(
          res,
          200,
          {
            ok: true,
            totpRequired: false,
            redirect: safeNextPath(body.next),
            session: r.session,
            ...(r.usedRecoveryCode ? { usedRecoveryCode: true, recoveryRemaining: r.recoveryRemaining } : {}),
          },
          undefined,
          cookieHeaders(r),
        );
      }
      if (req.method === 'POST' && url.pathname === '/api/auth/login/totp') {
        const body = await readJson(req, MAX_PUBLIC_BODY);
        const r = auth.verifyLoginTotp(req, { challengeToken: body.challengeToken, code: body.code });
        return send(
          res,
          200,
          {
            ok: true,
            redirect: safeNextPath(body.next),
            session: r.session,
            usedRecoveryCode: Boolean(r.usedRecoveryCode),
            recoveryRemaining: r.recoveryRemaining ?? 0,
          },
          undefined,
          cookieHeaders(r),
        );
      }
      if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
        const closed = auth.verifyRequest(req)?.id;
        const r = auth.logout(req);
        if (closed) (await getPush()).closeSession(closed);
        return send(res, 200, { ok: true }, undefined, cookieHeaders(r));
      }
      let authSession = null;
      if (auth.isEnabled()) {
        const publicGet = req.method === 'GET' && AUTH_PUBLIC_GET.has(url.pathname);
        const mcpAuthed = url.pathname === '/mcp' && (Boolean(keyAuth) || Boolean(accessVerifier));
        if (!publicGet && !mcpAuthed) {
          authSession = auth.verifyRequest(req);
          if (!authSession) {
            if (url.pathname === '/mcp') {
              return send(res, 401, { error: 'Authentication required.' }, undefined, mcpWwwAuth());
            }
            if (req.method === 'GET' && HTML_NAV_ROUTES.has(url.pathname)) {
              const next = `${url.pathname}${url.search || ''}`;
              return send(res, 302, '', 'text/plain; charset=utf-8', { Location: `/login?next=${encodeURIComponent(next)}` });
            }
            return send(res, 401, { error: 'Authentication required.', authRequired: true });
          }
          const cookies = [authSession.renewCookie, HTML_NAV_ROUTES.has(url.pathname) && auth.rememberDevice(req)].filter(Boolean);
          if (cookies.length) res.setHeader('Set-Cookie', cookies);
        }
      }
      // Protected OAuth 2.1 Authorization & Consent screen (requires login when built-in auth is enabled)
      if (url.pathname === '/oauth/authorize') {
        const oauth = await getOAuth();
        if (req.method === 'GET') {
          // Language: this browser's choice (cookie), then the instance preference, then Accept-Language.
          const cookieLang = /(?:^|;\s*)wl-lang=(en|fr)\b/.exec(String(req.headers.cookie || ''))?.[1];
          const al = String(req.headers['accept-language'] || '').toLowerCase();
          const lang = cookieLang || (await getStore()).language() || (al.startsWith('fr') ? 'fr' : 'en');
          const html = await oauth.renderConsentPage(url.searchParams, { lang });
          return send(res, 200, html, 'text/html; charset=utf-8', { 'Content-Security-Policy': pageCsp({ scripts: [CONSENT_SCRIPT], formAction: false }) });
        }
        if (req.method === 'POST') {
          const { params } = await readFormOrJson(req);
          const location = await oauth.handleConsentDecision(params);
          return send(res, 302, '', 'text/plain; charset=utf-8', { Location: location });
        }
        return send(res, 405, { error: 'Method not allowed.' }, undefined, { Allow: 'GET, POST' });
      }
      if (req.method === 'POST' && url.pathname === '/api/auth/password') {
        const body = await readJson(req);
        const r = auth.setPassword(req, { currentPassword: body.currentPassword, newPassword: body.newPassword, disable: Boolean(body.disable) });
        // A changed password also closes the other doors (AI clients, widgets) unless asked otherwise.
        const revoked = Boolean(r.changed && body.revokeAccess !== false);
        // Every other session is closed: their devices stop receiving notifications too.
        if (r.changed) (await getPush()).closeSessions({ keep: authSession?.id || null, as: r.session?.id || null });
        if (revoked) {
          (await getMcpStore()).revokeAll();
          (await getOAuth()).revokeAll();
          (await getToday()).revokeAll();
        }
        const curSt = authStatus();
        const st = {
          ...curSt,
          authenticated: true,
          totp: curSt.totp || { enabled: auth.isTotpEnabled(), enabledAt: null, recoveryRemaining: 0 },
          session: r.session || null,
          sessions: r.enabled ? auth.listSessions(r.session?.id) : [],
        };
        return send(res, 200, { ok: true, enabled: r.enabled, accessRevoked: revoked, status: st }, undefined, cookieHeaders(r));
      }
      if (req.method === 'POST' && url.pathname === '/api/auth/totp/setup') {
        const account = activePublicHosts[0] || String(req.headers.host || 'Workspace').split(':')[0] || 'Workspace';
        const body = await readJson(req);
        const setup = auth.beginTotpSetup(req, { currentPassword: body.currentPassword, account, issuer: 'Wealth Lens' });
        return send(res, 200, { ok: true, ...setup });
      }
      if (req.method === 'POST' && url.pathname === '/api/auth/totp/confirm') {
        const body = await readJson(req);
        const r = auth.confirmTotpSetup(req, { code: body.code });
        return send(res, 200, { ok: true, recoveryCodes: r.recoveryCodes, status: authStatus() });
      }
      if (req.method === 'POST' && url.pathname === '/api/auth/totp/disable') {
        const body = await readJson(req);
        auth.disableTotp(req, { currentPassword: body.currentPassword });
        return send(res, 200, { ok: true, status: authStatus() });
      }
      if (req.method === 'POST' && url.pathname === '/api/auth/totp/recovery') {
        const body = await readJson(req);
        const r = auth.regenerateRecoveryCodes(req, { currentPassword: body.currentPassword });
        return send(res, 200, { ok: true, recoveryCodes: r.recoveryCodes, status: authStatus() });
      }
      if (req.method === 'POST' && url.pathname === '/api/auth/sessions/revoke') {
        const body = await readJson(req);
        const r = auth.revokeSession(req, { id: body.id, others: Boolean(body.others), all: Boolean(body.all) });
        const push = await getPush();
        if (body.all) push.closeSessions();
        else if (body.others) push.closeSessions({ keep: authSession?.id || null });
        else push.closeSession(String(body.id));
        return send(
          res,
          200,
          { ok: true, signedOut: r.signedOut, sessions: r.signedOut ? [] : auth.listSessions(authSession?.id) },
          undefined,
          cookieHeaders(r),
        );
      }
      if (url.pathname === '/mcp') {
        if (req.method !== 'POST') return send(res, 405, { error: 'MCP server expects POST.' }, undefined, { ...cors, Allow: 'POST' });
        let body;
        try {
          body = await readJson(req);
        } catch {
          return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON.' } }, undefined, cors);
        }
        const reply = await mcp.handle(body, { keyAuth });
        if (!reply) {
          res.writeHead(202, { 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...cors });
          return res.end();
        }
        return send(res, 200, reply, undefined, cors);
      }
      if (req.method === 'GET' && url.pathname === '/healthz') {
        return send(res, 200, { ok: true, version: serverVersion, bootId: serverBootId });
      }
      if (url.pathname === '/api/updates') {
        const up = await getUpdates();
        if (req.method === 'GET') {
          const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
          const st = await up.status({
            userAgent: req.headers['user-agent'] || '',
            clientVersion: url.searchParams.get('clientVersion') || null,
            clientBootId: url.searchParams.get('clientBootId') || null,
            force,
          });
          return send(res, 200, st);
        }
        if (req.method === 'POST') {
          const body = await readJson(req);
          if (body.op === 'check') {
            const st = await up.status({
              userAgent: req.headers['user-agent'] || '',
              clientVersion: body.clientVersion || null,
              clientBootId: body.clientBootId || null,
              force: true,
            });
            return send(res, 200, st);
          }
          if (body.op === 'apply') {
            return send(res, 200, await up.applyUpdate());
          }
          throw new Error('Unknown updates operation.');
        }
      }
      if (req.method === 'GET' && url.pathname === '/app' && url.searchParams.has(OPEN_PARAM) && !isMobileAgent(req.headers['user-agent'])) {
        const p = url.searchParams.get('p');
        return send(res, 302, '', 'text/plain; charset=utf-8', { Location: `/${p ? `?p=${encodeURIComponent(p)}` : ''}` });
      }
      // Dynamic backtest JSONs & derived monthly MSCI World (stored in runtime WEALTH_LENS_DATA_DIR/backtest/).
      if (req.method === 'GET' && url.pathname === '/api/backtest/status') {
        return send(res, 200, hydrator.status().backtest);
      }
      if (req.method === 'POST' && url.pathname === '/api/backtest/refresh') {
        const body = await readJson(req);
        const task = hydrator.hydrateBacktest({ force: body.force !== false });
        if (body.wait === true) await task;
        return send(res, 200, hydrator.status().backtest);
      }
      if (req.method === 'GET' && url.pathname === '/data/msci-world-eur-net-monthly.json') {
        const monthly = readMsciMonthly(runtimeBacktestDir) || readMsciMonthly(defaultBacktestDir());
        if (monthly) return send(res, 200, monthly, 'application/json; charset=utf-8', { 'Cache-Control': 'no-cache' });
        return send(res, 404, { error: 'Historical MSCI monthly series not imported yet' });
      }
      if (req.method === 'GET' && /^\/data\/backtest\/([a-z0-9_]+\.json)$/.test(url.pathname)) {
        const file = url.pathname.slice('/data/backtest/'.length);
        const candidates = [
          runtimeBacktestDir && path.join(runtimeBacktestDir, file),
          path.join(defaultBacktestDir(), file),
          path.join(PROJECT_ROOT, 'data', 'backtest', file),
        ].filter(Boolean);
        for (const p of candidates) {
          if (fs.existsSync(p)) return sendStaticFile(req, res, p, 'application/json; charset=utf-8');
        }
        return send(res, 404, { error: 'Not found' });
      }
      // Custom uploaded broker logos.
      if (req.method === 'GET' && url.pathname.startsWith('/logos/custom/')) {
        const file = decodeURIComponent(url.pathname.slice('/logos/custom/'.length));
        const hit = customLogos.read(file);
        if (!hit) return send(res, 404, { error: 'Not found' });
        return send(res, 200, hit.body, hit.type, { 'Cache-Control': 'public, max-age=3600', 'Content-Security-Policy': UPLOADED_IMAGE_CSP });
      }
      if (url.pathname === '/api/logos/custom') {
        if (req.method === 'GET') return send(res, 200, { logos: customLogos.list() });
        if (req.method === 'POST') {
          const body = await readJson(req);
          if (body.op === 'delete') {
            customLogos.remove(body.id || body.file);
            return send(res, 200, { logos: customLogos.list() });
          }
          const saved = customLogos.save({ name: body.name, dataUrl: body.dataUrl });
          return send(res, 200, { logo: saved, logos: customLogos.list() });
        }
      }
      if (req.method === 'GET' && STATIC[url.pathname]) {
        const [file, type] = STATIC[url.pathname];
        return sendStatic(req, res, file, type);
      }
      if (req.method === 'GET' && url.pathname === '/.well-known/assetlinks.json') return send(res, 200, assetLinks(), 'application/json', { 'Cache-Control': 'max-age=3600' });
      if (req.method === 'GET' && (url.pathname === '/report' || url.pathname === '/patrimoine/bilan')) {
        return send(res, 200, await reportPreview(url, getStore, getReports), 'text/html; charset=utf-8', { 'Content-Security-Policy': pageCsp({ allowScripts: false }) });
      }
      if (req.method === 'GET' && (url.pathname === '/bank/callback' || url.pathname === '/patrimoine/banque/retour')) {
        return send(res, 302, '', 'text/plain; charset=utf-8', {
          Location: await bankReturn(url, getBank, fromApp(req), (await getStore()).defaultPerson()),
          ...(fromApp(req) && { 'Set-Cookie': 'patrimoine_retour=; Path=/; Max-Age=0; Secure; SameSite=Lax' }),
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/catalog') return send(res, 200, await apiCatalog(getIndicesData));
      if (req.method === 'GET' && url.pathname === '/api/indices') return send(res, 200, await (await getIndicesData()).listIndices());
      if (req.method === 'POST' && url.pathname === '/api/indices') {
        const body = await readJson(req);
        const data = await getIndicesData();
        if (body.op === 'add') {
          return send(res, 200, await data.addIndex({ key: body.key, label: body.label, url: body.url, code: body.code, etfs: body.etfs }));
        }
        if (body.op === 'remove') return send(res, 200, await data.removeIndex(body.key));
        throw new Error('Unknown indices operation.');
      }
      if (req.method === 'GET' && url.pathname === '/api/indices/compare') {
        return send(res, 200, await (await getIndicesData()).compareIndices(url.searchParams.get('a'), url.searchParams.get('b')));
      }
      {
        const mIdx = /^\/api\/indices\/([^/]+?)(?:\/(sync|history|tracking|tracking-universe))?$/.exec(url.pathname);
        if (mIdx) {
          let idxKey = decodeURIComponent(mIdx[1]);
          // « <indice>_x2 » sans fiche à levier dans le catalogue (raccourci d'une ligne ×2) : l'indice de base.
          const levKey = /^(.+)_x([23])$/.exec(idxKey);
          if (levKey && !loadCatalog().leveraged?.[idxKey]) idxKey = levKey[1];
          const idxAct = mIdx[2] || null;
          if (req.method === 'GET' && !idxAct) {
            const fetchIfMissing = url.searchParams.get('cached') !== '1';
            return send(res, 200, await (await getIndicesData()).getIndex(idxKey, { fetchIfMissing }));
          }
          if (req.method === 'GET' && idxAct === 'history') {
            return send(res, 200, (await getIndicesData()).getFundHistoryDetail(idxKey, url.searchParams.get('date')));
          }
          if (idxAct === 'tracking-universe' && req.method === 'GET') {
            return send(res, 200, await (await getTracking()).universe(idxKey));
          }
          if (idxAct === 'tracking') {
            const tracking = await getTracking();
            if (req.method === 'GET') {
              const lang = url.searchParams.get('lang') === 'en' ? 'en' : url.searchParams.get('lang') === 'fr' ? 'fr' : (await getStore()).language() || 'fr';
              const selected = url.searchParams.has('selected') ? url.searchParams.get('selected').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 20) : null;
              return send(res, 200, await tracking.report(idxKey, { person: url.searchParams.get('person') || (await getStore()).defaultPerson(), lang, selected }));
            }
            if (req.method === 'POST') {
              const body = await readJson(req);
              if (body.op === 'add') return send(res, 200, await tracking.addEtf(idxKey, { isin: body.isin, leverage: body.leverage }));
              if (body.op === 'remove') return send(res, 200, tracking.removeEtf(idxKey, body.isin));
              throw new Error('Unknown tracking operation.');
            }
          }
          if (req.method === 'POST' && idxAct === 'sync') {
            return send(res, 200, await (await getIndicesData()).syncIndex(idxKey));
          }
        }
      }
      if (req.method === 'GET' && url.pathname === '/api/rebalances') return send(res, 200, (await getRebalances()).listWatches());
      if (req.method === 'GET' && url.pathname === '/api/rebalances/detail') {
        return send(res, 200, await (await getRebalances()).detail(url.searchParams.get('indice') || url.searchParams.get('index'), url.searchParams.get('date')));
      }
      if (req.method === 'POST' && url.pathname === '/api/rebalances') {
        const body = await readJson(req);
        const reb = await getRebalances();
        if (body.op === 'add') {
          return send(res, 200, reb.addWatch({
            key: body.key,
            etfUrl: body.etfUrl,
            code: body.code,
            label: body.label,
            etfs: body.etfs,
          }));
        }
        if (body.op === 'remove') return send(res, 200, reb.removeWatch(body.key));
        if (body.op === 'check') return send(res, 200, await reb.checkAll({ onlyKey: body.key || null }));
        throw new Error('Unknown rebalances operation.');
      }
      if (req.method === 'POST' && url.pathname === '/api/compute') return send(res, 200, await computeForServer(await readJson(req)));
      if (req.method === 'GET' && url.pathname === '/api/widget') {
        try {
          return send(res, 200, await (await getToday()).widget(req.headers['x-widget-key']));
        } catch (e) {
          return send(res, e.status || 400, { error: e.message });
        }
      }
      if (/^\/api\/push(\/|$)/.test(url.pathname)) {
        const result = await apiPush(req, url, getPush, authSession?.id || null);
        if (result) return send(res, 200, result);
      }
      if (/^\/api\/patrimoine(-export|-import|\/|$)/.test(url.pathname)) {
        const result = await apiPatrimoine(req, url, getStore, { fetchQuotes, fetchHistory, fetchRewards, getAlerts, notify, getReports, getBank, getBudget, getMcpStore, getOAuth, getToday, getLens });
        if (result) return send(res, 200, result);
      }
      return send(res, 404, { error: 'Not found' });
    } catch (e) {
      const code = Number.isInteger(e.status) && e.status >= 400 && e.status < 600 ? e.status : 400;
      const extraHeaders = { ...cors, ...(e.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {}) };
      if (e.oauthCode) {
        return send(res, code, { error: e.oauthCode, error_description: e.oauthDescription || e.message }, undefined, extraHeaders);
      }
      return send(
        res,
        code,
        { error: e.message, ...(code === 409 && { conflict: true }), ...(e.retryAfter && { retryAfter: e.retryAfter }) },
        undefined,
        extraHeaders,
      );
    }
  }

  // Last resort: whatever a request triggers, the server answers and keeps running.
  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((e) => {
      console.error(`Request failed: ${e.message}`);
      if (res.headersSent) res.destroy();
      else send(res, 500, { error: 'Internal server error.' });
    });
  });
  server.on('close', () => {
    lensPromise?.then((l) => l.close()).catch(() => {});
    storePromise?.then((s) => s.close()).catch(() => {});
  });
  server.patrimoineStore = getStore;
  server.patrimoineAuth = getAuth;
  server.patrimoineOAuth = getOAuth;
  server.patrimoineUpdates = getUpdates;
  server.patrimoinePush = getPush;
  server.patrimoineRebalances = getRebalances;
  server.patrimoineIndicesData = getIndicesData;
  server.patrimoineAlerts = getAlerts;
  server.notify = notify;
  server.patrimoineReports = getReports;
  server.patrimoineBank = getBank;
  server.patrimoineBudget = getBudget;
  server.patrimoineMcpStore = getMcpStore;
  server.patrimoineToday = getToday;
  server.patrimoineLens = getLens;
  server.patrimoineTracking = getTracking;
  server.runtimeBacktestDir = runtimeBacktestDir;
  server.hydrator = hydrator;
  return server;
}

/**
 * Index pages computed ahead (composition, donuts), kept in memory until the stored copy or the
 * rebalances change: after the daily download and at night. Stored data only, no download.
 * Returns the list of indices.
 */
export async function warmIndexDetails(getIndicesData) {
  const data = await getIndicesData();
  const list = await data.listIndices();
  for (const ix of list.indices || []) {
    try {
      await data.getIndex(ix.key, { fetchIfMissing: false });
    } catch {
      // Fiche illisible : elle se calculera à l'ouverture.
    }
    // Laisse passer les requêtes en cours entre deux indices.
    await new Promise((r) => setImmediate(r));
  }
  return list;
}

/**
 * Nightly warm-up of the index pages (scheduler, from 05:00 Paris): the list of indices (which
 * reads the rebalance history once, then keeps it in memory until a new snapshot), each index
 * page (warmIndexDetails), and the ETF
 * tracking card of every index for the default profile (Yahoo price histories, kept for the day;
 * justETF profiles, kept a week). One index at a time, with a pause, to stay gentle with Yahoo.
 * Returns the number of indices warmed up.
 */
export async function warmIndexPages({ getIndicesData, getTracking, getStore, pauseMs = 1_500 } = {}) {
  const { indices = [] } = await warmIndexDetails(getIndicesData);
  const tracking = await getTracking();
  const person = (await getStore()).defaultPerson() || null;
  let n = 0;
  for (const ix of indices) {
    if (ix.kind === 'active') continue;
    if (n && pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
    try {
      await tracking.report(ix.key, { person });
      n++;
    } catch {
      // Une fiche qui échoue n'empêche pas les autres : elle se chargera à l'ouverture.
    }
  }
  return n;
}

/**
 * Composition cache at startup. It is then recomputed after the daily index download
 * (startScheduler, afterIndicesRefresh) and in the background after every change to positions,
 * movements or targets (lens-cache.js). It reads the holdings stored in SQLite: no download.
 */
export function startLensSchedule(getLens, { log = console.log } = {}) {
  const run = async () => {
    try {
      const done = await (await getLens()).refreshAll();
      if (done.length) log(`wealth-lens: composition cache refreshed (${done.join(', ')})`);
    } catch (e) {
      log(`wealth-lens: composition cache failed (${e.message})`);
    }
  };
  return setTimeout(run, 5_000).unref();
}

function main() {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';
  const allowNonLoopback = String(process.env.ALLOW_NON_LOOPBACK || '').toLowerCase() === 'true';
  if (!isLoopback(host) && !allowNonLoopback) {
    console.error(
      `Refusing to bind ${host}: Wealth Lens binds to loopback (${LOOPBACK_HOSTS.join(', ')}) by default. ` +
        'Set ALLOW_NON_LOOPBACK=true only inside a private container behind HTTPS (reverse proxy or Cloudflare Tunnel).',
    );
    process.exit(1);
  }
  const server = createAppServer();
  const schedFlag = process.env.WEALTH_LENS_SCHEDULER ?? process.env.PATRIMOINE_SCHEDULER;
  const autoHydrate = String(process.env.WEALTH_LENS_AUTO_HYDRATE ?? 'true').trim().toLowerCase() !== 'false';
  if (schedFlag !== 'off') {
    if (autoHydrate) {
      setTimeout(() => {
        server.hydrator.hydrateAll({ force: false }).catch(() => {});
      }, 1_500).unref();
    }
    startScheduler(server.patrimoineStore, {
      getAlerts: server.patrimoineAlerts,
      notify: server.notify,
      getReports: server.patrimoineReports,
      getBank: server.patrimoineBank,
      getToday: server.patrimoineToday,
      getRebalances: server.patrimoineRebalances,
      getIndicesData: server.patrimoineIndicesData,
      afterIndicesRefresh: async () => {
        const done = await (await server.patrimoineLens()).refreshAll();
        if (done.length) console.log(`wealth-lens: composition cache refreshed (${done.join(', ')})`);
        // New snapshots of the day: the rebalance history and the index pages are computed again now
        // rather than at the next page open.
        await warmIndexDetails(server.patrimoineIndicesData).catch(() => {});
        // Rebalances and new fund reports of the day: in-app alerts + push on the default profile.
        const store = await server.patrimoineStore();
        const id = store.defaultPerson();
        if (id) await (await server.patrimoineAlerts()).check(id, { today: parisNow().date, notify: server.notify });
      },
      getUpdates: server.patrimoineUpdates,
      getPush: server.patrimoinePush,
      refreshBacktest: async () => (await server.hydrator.hydrateBacktest({ force: true }))?.added || 0,
      backupIndices: (date) => server.hydrator.backupBacktest(date),
      refreshActiveFunds: async () => {
        const r = await server.hydrator.hydrateActiveFunds({ force: true });
        return { count: r?.count || 0, moves: newReportMoves(r?.results, { dataDir: server.hydrator.dataDir || undefined }) };
      },
      warmIndexPages: () => warmIndexPages({ getIndicesData: server.patrimoineIndicesData, getTracking: server.patrimoineTracking, getStore: server.patrimoineStore }),
    });
    startLensSchedule(server.patrimoineLens);
  }
  server.listen(port, host, async () => {
    console.log(`Wealth Lens listening on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
    try {
      const auth = await server.patrimoineAuth();
      if (auth.isExposedWithoutAuth({ publicHosts: PUBLIC_HOSTS, cfAccess: Boolean(accessConfigFromEnv()) })) {
        console.warn(
          '[SECURITY WARNING] PUBLIC_HOSTS is set without built-in password authentication or Cloudflare Access. ' +
            'Set WEALTH_LENS_PASSWORD (or WEALTH_LENS_PASSWORD_HASH) in your environment, or configure a password in Settings -> Security. ' +
            'If you protect this instance with an external SSO proxy (Tailscale, Authelia, Authentik), set WEALTH_LENS_AUTH=none to silence this warning.',
        );
      }
    } catch (e) {
      console.error(`Auth initialization error: ${e.message}`);
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
