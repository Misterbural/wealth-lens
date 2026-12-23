// Built-in OAuth 2.1 + PKCE (S256) + Dynamic Client Registration (RFC 7591) server
// for Wealth Lens MCP (/mcp), enabling Claude.ai (Web & Mobile), ChatGPT Connectors,
// Claude Code, and any MCP-compliant remote client to connect without Cloudflare Access.
//
// Zero external dependencies: uses node:crypto + shared SQLite store.
// Issued access tokens (wlo_...) integrate directly with the MCP double-lock write scopes
// and per-profile isolation in src/patrimoine-mcp.js / src/patrimoine-mcp-write.js.

import crypto from 'node:crypto';
import { SCOPE_LABELS, WRITE_SCOPES } from './patrimoine-mcp-write.js';

/** Inline script of the consent page (applies the chosen theme). Fixed text: its hash is allowed by the page's CSP. */
export const CONSENT_SCRIPT = `
    try {
      const t = localStorage.getItem('theme');
      if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
    } catch {}
  `;

export const OAUTH_ACCESS_PREFIX = 'wlo_';
export const OAUTH_REFRESH_PREFIX = 'wlr_';
export const READ_SCOPE = 'mcp:read';
export const ALL_OAUTH_SCOPES = [READ_SCOPE, ...WRITE_SCOPES];

const ACCESS_TTL_S = 3600; // 1 hour
const REFRESH_TTL_S = 30 * 86_400; // 30 days
const CODE_TTL_S = 300; // 5 minutes
const CSRF_TTL_S = 600; // 10 minutes
const MAX_CLIENTS = 200;
const DCR_WINDOW_MS = 3600_000;
const DCR_MAX_PER_IP = 30;
const MAX_REDIRECT_URI_LEN = 2000;

const OAUTH_SCHEMA = `
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_secret_hash TEXT,
  client_name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  auth_method TEXT NOT NULL DEFAULT 'none',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  person TEXT NOT NULL,
  scopes TEXT NOT NULL,
  resource TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  family_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  person TEXT NOT NULL,
  scopes TEXT NOT NULL,
  resource TEXT,
  access_prefix TEXT NOT NULL,
  access_hash TEXT NOT NULL UNIQUE,
  refresh_hash TEXT UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  access_expires_at TEXT NOT NULL,
  refresh_expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_oauth_tokens_person ON oauth_tokens(person, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_oauth_tokens_family ON oauth_tokens(family_id);
`;

const sha256Hex = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const sha256B64Url = (s) => crypto.createHash('sha256').update(String(s)).digest('base64url');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const OAUTH_ACCESS_RE = /^wlo_([a-f0-9]{8})_([a-f0-9]{32})$/;

function timingEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** Validate an OAuth redirect_uri: https:// anywhere, or http:// strictly on loopback. */
export function isValidRedirectUri(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (u.hash) return false;
    if (u.protocol === 'https:') return Boolean(u.hostname);
    if (u.protocol === 'http:') {
      const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      return h === 'localhost' || h === '127.0.0.1' || h === '::1';
    }
    return false;
  } catch {
    return false;
  }
}

/** Compute canonical external origin (scheme + host) for OAuth discovery metadata. */
export function publicOrigin(req, publicHosts = []) {
  const xfProto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const hostHeader = String(req?.headers?.host || '').trim();
  if (hostHeader) {
    const hostOnly = hostHeader.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
    const isLocal = hostOnly === 'localhost' || hostOnly === '127.0.0.1' || hostOnly === '::1';
    const proto = xfProto === 'https' || xfProto === 'http'
      ? xfProto
      : (req?.socket?.encrypted || !isLocal ? 'https' : 'http');
    return `${proto}://${hostHeader}`;
  }
  if (publicHosts.length) return `https://${publicHosts[0]}`;
  return 'http://127.0.0.1:3000';
}

export function protectedResourceMetadata(origin) {
  return {
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ['header'],
    scopes_supported: ALL_OAUTH_SCOPES,
  };
}

export function authorizationServerMetadata(origin) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: ALL_OAUTH_SCOPES,
  };
}

function parseScopeList(raw) {
  return [...new Set(String(raw || '').split(/\s+/).map((s) => s.trim()).filter((s) => ALL_OAUTH_SCOPES.includes(s)))];
}

function extractClientAuth(req, body) {
  const auth = String(req?.headers?.authorization || '');
  const m = /^Basic\s+(\S+)$/i.exec(auth);
  if (m) {
    try {
      const decoded = Buffer.from(m[1], 'base64').toString('utf8');
      const idx = decoded.indexOf(':');
      if (idx >= 0) {
        return {
          clientId: decodeURIComponent(decoded.slice(0, idx)),
          clientSecret: decodeURIComponent(decoded.slice(idx + 1)),
        };
      }
    } catch {}
  }
  return {
    clientId: String(body?.client_id || '').trim(),
    clientSecret: body?.client_secret !== undefined ? String(body.client_secret) : '',
  };
}

function oauthError(code, description, status = 400) {
  return Object.assign(new Error(description), { status, oauthCode: code, oauthDescription: description });
}

/**
 * Open SQLite-backed OAuth 2.1 + PKCE + DCR provider for MCP.
 */
export function openOAuthMcp(store, { getMcpStore, now = () => Date.now() } = {}) {
  const { db } = store;
  db.exec(OAUTH_SCHEMA);

  // Ephemeral CSRF tokens for the /oauth/authorize consent form: token -> { expiresAt, paramsKey }
  const csrfTokens = new Map();
  // Per-IP registration rate-limit buckets
  const dcrBuckets = new Map();

  function pruneCsrf() {
    const t = now();
    for (const [k, v] of csrfTokens.entries()) {
      if (v.expiresAt <= t) csrfTokens.delete(k);
    }
  }

  function issueCsrf(paramsKey) {
    pruneCsrf();
    const token = crypto.randomBytes(24).toString('base64url');
    csrfTokens.set(token, { expiresAt: now() + CSRF_TTL_S * 1000, paramsKey });
    return token;
  }

  function consumeCsrf(token, paramsKey) {
    pruneCsrf();
    const rec = csrfTokens.get(String(token || ''));
    if (!rec) return false;
    csrfTokens.delete(String(token));
    return rec.expiresAt > now() && rec.paramsKey === paramsKey;
  }

  function checkDcrRateLimit(ip) {
    const t = now();
    if (dcrBuckets.size > 1000) for (const [k, v] of dcrBuckets) if (t - v.at(-1) >= DCR_WINDOW_MS) dcrBuckets.delete(k);
    const hits = (dcrBuckets.get(ip) || []).filter((ts) => t - ts < DCR_WINDOW_MS);
    if (hits.length >= DCR_MAX_PER_IP) {
      throw oauthError('temporarily_unavailable', 'Too many dynamic client registrations. Try again later.', 429);
    }
    hits.push(t);
    dcrBuckets.set(ip, hits);
  }

  function getClient(clientId) {
    const row = db.prepare('SELECT client_id, client_secret_hash, client_name, redirect_uris, auth_method, created_at FROM oauth_clients WHERE client_id = ?').get(String(clientId || ''));
    if (!row) return null;
    return {
      clientId: row.client_id,
      clientSecretHash: row.client_secret_hash,
      clientName: row.client_name,
      redirectUris: JSON.parse(row.redirect_uris),
      authMethod: row.auth_method,
      createdAt: row.created_at,
    };
  }

  /** RFC 7591 Dynamic Client Registration. */
  function registerClient(body, ip = 'local') {
    checkDcrRateLimit(ip);
    const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.map((u) => String(u).trim()).filter(Boolean) : [];
    if (!uris.length || uris.length > 10 || !uris.every((u) => u.length <= MAX_REDIRECT_URI_LEN && isValidRedirectUri(u))) {
      throw oauthError('invalid_redirect_uri', 'redirect_uris must be a non-empty array of valid https:// (or loopback http://) URLs.', 400);
    }
    const clientName = String(body?.client_name || '').trim().slice(0, 80) || new URL(uris[0]).hostname;
    const rawMethod = String(body?.token_endpoint_auth_method || 'none').trim();
    const authMethod = ['none', 'client_secret_post', 'client_secret_basic'].includes(rawMethod) ? rawMethod : 'none';
    const clientId = `wlc_${crypto.randomBytes(12).toString('hex')}`;
    const issuedAt = Math.floor(now() / 1000);
    const createdAt = new Date(now()).toISOString();

    let clientSecret = null;
    let secretHash = null;
    if (authMethod !== 'none') {
      clientSecret = `wls_${crypto.randomBytes(24).toString('hex')}`;
      secretHash = sha256Hex(clientSecret);
    }

    db.prepare(`
      INSERT INTO oauth_clients (client_id, client_secret_hash, client_name, redirect_uris, auth_method, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(clientId, secretHash, clientName, JSON.stringify(uris), authMethod, createdAt);

    // Anyone can register a client: keep the newest ones, and never drop one the owner has authorized
    // (tokens issued or code pending), or a flood of registrations would disconnect their AI clients.
    db.prepare(`
      DELETE FROM oauth_clients
      WHERE client_id NOT IN (SELECT client_id FROM oauth_tokens)
        AND client_id NOT IN (SELECT client_id FROM oauth_codes)
        AND client_id NOT IN (SELECT client_id FROM oauth_clients ORDER BY created_at DESC LIMIT ?)
    `).run(MAX_CLIENTS);

    return {
      client_id: clientId,
      ...(clientSecret && { client_secret: clientSecret, client_secret_expires_at: 0 }),
      client_id_issued_at: issuedAt,
      client_name: clientName,
      redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: authMethod,
    };
  }

  /** Validate /oauth/authorize query/form parameters. */
  function validateAuthorizeParams(params) {
    const responseType = String(params.get('response_type') || '');
    const clientId = String(params.get('client_id') || '');
    const redirectUri = String(params.get('redirect_uri') || '');
    const codeChallenge = String(params.get('code_challenge') || '');
    const codeChallengeMethod = String(params.get('code_challenge_method') || '');
    const state = String(params.get('state') || '');
    const scope = String(params.get('scope') || '');
    const resource = String(params.get('resource') || '');

    const client = getClient(clientId);
    if (!client) throw oauthError('invalid_client', 'Unknown OAuth client_id.', 400);
    if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
      throw oauthError('invalid_redirect_uri', 'redirect_uri is not registered for this client.', 400);
    }
    if (responseType !== 'code') {
      throw oauthError('unsupported_response_type', 'Only response_type=code is supported.', 400);
    }
    if (codeChallengeMethod !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
      throw oauthError('invalid_request', 'PKCE S256 code_challenge is required (OAuth 2.1).', 400);
    }
    const requestedScopes = parseScopeList(scope);
    return {
      client,
      clientId,
      redirectUri,
      codeChallenge,
      codeChallengeMethod,
      state,
      requestedScopes: requestedScopes.length ? requestedScopes : [READ_SCOPE],
      resource: resource || null,
    };
  }

  /** Render bilingual consent HTML page for GET /oauth/authorize. */
  async function renderConsentPage(params, { lang = 'en' } = {}) {
    const authReq = validateAuthorizeParams(params);
    const people = store.people();
    const defaultPerson = store.defaultPerson();
    const mcpStore = getMcpStore ? await getMcpStore() : null;
    const serverWriteScopes = mcpStore?.config?.enabled ? (mcpStore.config.scopes || []) : [];
    const paramsKey = sha256Hex(`${authReq.clientId}|${authReq.redirectUri}|${authReq.codeChallenge}|${authReq.state}`);
    const csrf = issueCsrf(paramsKey);
    const redirectHost = new URL(authReq.redirectUri).host;
    const fr = lang === 'fr';
    const tr = (en, f) => (fr ? f : en);

    const profileSection = people.length
      ? `<div class="field">
          <label for="oauth-person">${esc(tr('Profile to share', 'Profil à partager'))}</label>
          <select id="oauth-person" name="person" required>
            ${people.map((p) => `<option value="${esc(p.id)}" ${p.id === defaultPerson ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
          </select>
        </div>`
      : `<div class="warn">${esc(tr(
        'No profile exists yet. Open Wealth Lens first to create your profile, then retry connecting your AI client.',
        'Aucun profil n’existe encore. Ouvrez d’abord Wealth Lens pour créer votre premier profil, puis relancez la connexion.',
      ))}</div>`;

    const writeScopeRows = serverWriteScopes.length
      ? `<div class="scopes">
          <div class="scopes-title">${esc(tr('Optional write permissions (double-lock protected)', 'Permissions d’écriture optionnelles (double verrou)'))}</div>
          ${serverWriteScopes.map((sc) => {
            const checked = authReq.requestedScopes.includes(sc) ? 'checked' : '';
            return `<label class="scope-row">
              <input type="checkbox" name="write_scope" value="${esc(sc)}" ${checked}>
              <span><strong>${esc(sc)}</strong><small>${esc(SCOPE_LABELS[sc] || '')}</small></span>
            </label>`;
          }).join('')}
        </div>`
      : `<p class="hint">${esc(tr(
        'Server write tools are disabled (read-only mode). This AI client will only be able to inspect data and run simulations.',
        'Les outils d’écriture sont désactivés côté serveur (mode lecture seule). Ce client IA pourra uniquement consulter et simuler.',
      ))}</p>`;

    return `<!doctype html>
<html lang="${fr ? 'fr' : 'en'}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(tr('Authorize AI Client · Wealth Lens', 'Autoriser un client IA · Wealth Lens'))}</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="stylesheet" href="/style.css">
  <script>${CONSENT_SCRIPT}</script>
  <style>
    .oauth-page { min-height: 100dvh; display: flex; flex-direction: column; background: var(--bg); color: var(--text); }
    .oauth-main { flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px 16px 48px; }
    .oauth-card { width: 100%; max-width: 480px; padding: 28px 26px; border-radius: 18px; background: var(--surface); border: 1px solid var(--border); box-shadow: 0 20px 60px rgba(0, 0, 0, .28); }
    .oauth-brand { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; }
    .oauth-brand-icon { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; background: linear-gradient(135deg, #2b2762, #1b1726 65%, #4a331c); border: 1px solid rgba(241, 192, 134, .25); }
    .oauth-brand-icon svg { width: 18px; height: 18px; fill: #f1c086; }
    .oauth-card h1 { margin: 0 0 6px; font-size: 1.32rem; letter-spacing: -0.02em; }
    .oauth-client { margin: 0 0 18px; color: var(--muted); font-size: .92rem; line-height: 1.45; }
    .oauth-client strong { color: var(--text); }
    .field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 16px; }
    .field label { font-size: .84rem; color: var(--muted); font-weight: 500; }
    .field select { width: 100%; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--border); background: var(--bg); color: var(--text); font-size: .95rem; }
    .scopes { margin: 12px 0 16px; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--bg); display: grid; gap: 10px; }
    .scopes-title { font-size: .82rem; font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
    .scope-row { display: flex; flex-direction: row; align-items: flex-start; gap: 10px; cursor: pointer; font-size: .88rem; }
    .scope-row input { width: 16px; height: 16px; margin: 2px 0 0; flex: none; accent-color: #f1c086; }
    .scope-row span { display: flex; flex-direction: column; gap: 2px; }
    .scope-row small { color: var(--muted); font-size: .8rem; line-height: 1.35; }
    .perm-read { padding: 10px 12px; border-radius: 10px; background: rgba(38, 201, 151, .1); border: 1px solid rgba(38, 201, 151, .3); font-size: .86rem; margin-bottom: 14px; }
    .hint { font-size: .84rem; color: var(--muted); margin: 0 0 18px; line-height: 1.45; }
    .warn { padding: 12px; border-radius: 10px; background: rgba(217, 119, 6, .14); border: 1px solid rgba(217, 119, 6, .4); font-size: .88rem; margin-bottom: 16px; }
    .actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 18px; }
    .actions button { padding: 11px 14px; border-radius: 10px; font-weight: 600; font-size: .94rem; cursor: pointer; text-align: center; justify-content: center; }
    .foot { margin-top: 14px; text-align: center; font-size: .78rem; color: var(--muted); }
  </style>
</head>
<body class="oauth-page">
  <main class="oauth-main">
    <section class="oauth-card">
      <div class="oauth-brand">
        <span class="oauth-brand-icon" aria-hidden="true">
          <svg viewBox="0 0 16 16"><path d="M4.5 7.4V13.9A1.1 1.1 0 0 1 3.4 15H2.2A1.1 1.1 0 0 1 1.1 13.9V10.8A3.4 3.4 0 0 1 4.5 7.4Z"/><path d="M9.6 4.1V13.9A1.1 1.1 0 0 1 8.5 15H7.3A1.1 1.1 0 0 1 6.2 13.9V7.5A3.4 3.4 0 0 1 9.6 4.1Z"/><path d="M14.7 0.8V13.9A1.1 1.1 0 0 1 13.6 15H12.4A1.1 1.1 0 0 1 11.3 13.9V4.2A3.4 3.4 0 0 1 14.7 0.8Z"/></svg>
        </span>
        <strong>Wealth Lens</strong>
      </div>
      <h1>${esc(tr('Authorize MCP access', 'Autoriser l’accès MCP'))}</h1>
      <p class="oauth-client">${tr(
        `<strong>${esc(authReq.client.clientName)}</strong> (<code>${esc(redirectHost)}</code>) wants to connect to your Wealth Lens MCP server.`,
        `<strong>${esc(authReq.client.clientName)}</strong> (<code>${esc(redirectHost)}</code>) demande à se connecter à votre serveur MCP Wealth Lens.`,
      )}</p>
      <div class="perm-read">✓ ${esc(tr('Read-only access to net worth, portfolio, budget, and simulations (mcp:read)', 'Accès en lecture au patrimoine, portefeuille, budget et simulations (mcp:read)'))}</div>
      <form method="POST" action="/oauth/authorize">
        <input type="hidden" name="csrf" value="${esc(csrf)}">
        <input type="hidden" name="response_type" value="code">
        <input type="hidden" name="client_id" value="${esc(authReq.clientId)}">
        <input type="hidden" name="redirect_uri" value="${esc(authReq.redirectUri)}">
        <input type="hidden" name="code_challenge" value="${esc(authReq.codeChallenge)}">
        <input type="hidden" name="code_challenge_method" value="S256">
        <input type="hidden" name="state" value="${esc(authReq.state)}">
        <input type="hidden" name="scope" value="${esc(authReq.requestedScopes.join(' '))}">
        <input type="hidden" name="resource" value="${esc(authReq.resource || '')}">
        ${profileSection}
        ${writeScopeRows}
        <div class="actions">
          <button type="submit" name="decision" value="deny" class="btn-secondary">${esc(tr('Deny', 'Refuser'))}</button>
          <button type="submit" name="decision" value="approve" class="btn-primary" ${people.length ? '' : 'disabled'}>${esc(tr('Authorize', 'Autoriser'))}</button>
        </div>
      </form>
      <p class="foot">${esc(tr('You can revoke this connection anytime in Settings → AI Access (MCP).', 'Vous pourrez révoquer cet accès à tout moment dans Réglages → Accès IA (MCP).'))}</p>
    </section>
  </main>
</body>
</html>`;
  }

  /** Handle POST /oauth/authorize consent form submission. Returns redirect URL string. */
  async function handleConsentDecision(formParams) {
    const authReq = validateAuthorizeParams(formParams);
    const paramsKey = sha256Hex(`${authReq.clientId}|${authReq.redirectUri}|${authReq.codeChallenge}|${authReq.state}`);
    if (!consumeCsrf(formParams.get('csrf'), paramsKey)) {
      throw oauthError('invalid_request', 'Invalid or expired authorization form token. Please retry.', 400);
    }

    const redirect = new URL(authReq.redirectUri);
    const decision = String(formParams.get('decision') || '');
    if (decision !== 'approve') {
      redirect.searchParams.set('error', 'access_denied');
      redirect.searchParams.set('error_description', 'User denied access.');
      if (authReq.state) redirect.searchParams.set('state', authReq.state);
      return redirect.toString();
    }

    const person = String(formParams.get('person') || store.defaultPerson() || '');
    if (!person) throw oauthError('invalid_request', 'No profile selected.', 400);
    store.read(person); // verifies profile exists

    const mcpStore = getMcpStore ? await getMcpStore() : null;
    const allowedWrite = mcpStore?.config?.enabled ? (mcpStore.config.scopes || []) : [];
    const chosenWrite = formParams.getAll('write_scope').filter((s) => allowedWrite.includes(s));
    const grantedScopes = [READ_SCOPE, ...new Set(chosenWrite)];

    const code = `wla_${crypto.randomBytes(24).toString('base64url')}`;
    const t = now();
    const createdAt = new Date(t).toISOString();
    const expiresAt = new Date(t + CODE_TTL_S * 1000).toISOString();

    db.prepare(`
      INSERT INTO oauth_codes (code_hash, client_id, redirect_uri, code_challenge, person, scopes, resource, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(sha256Hex(code), authReq.clientId, authReq.redirectUri, authReq.codeChallenge, person, JSON.stringify(grantedScopes), authReq.resource, createdAt, expiresAt);

    // Opportunistic cleanup of expired authorization codes
    db.prepare('DELETE FROM oauth_codes WHERE expires_at <= ?').run(createdAt);

    redirect.searchParams.set('code', code);
    if (authReq.state) redirect.searchParams.set('state', authReq.state);
    return redirect.toString();
  }

  function verifyClientCredentials(client, clientSecret) {
    if (client.authMethod === 'none') return;
    if (!client.clientSecretHash || !timingEqualStr(sha256Hex(clientSecret), client.clientSecretHash)) {
      throw oauthError('invalid_client', 'Invalid client_secret.', 401);
    }
  }

  function mintTokenPair({ familyId, client, person, scopes, resource }) {
    const t = now();
    const accessPrefix = crypto.randomBytes(4).toString('hex');
    const accessSecret = crypto.randomBytes(16).toString('hex');
    const accessToken = `${OAUTH_ACCESS_PREFIX}${accessPrefix}_${accessSecret}`;
    const refreshToken = `${OAUTH_REFRESH_PREFIX}${crypto.randomBytes(4).toString('hex')}_${crypto.randomBytes(16).toString('hex')}`;
    const createdAt = new Date(t).toISOString();
    const accessExpiresAt = new Date(t + ACCESS_TTL_S * 1000).toISOString();
    const refreshExpiresAt = new Date(t + REFRESH_TTL_S * 1000).toISOString();

    db.prepare(`
      INSERT INTO oauth_tokens (family_id, client_id, client_name, person, scopes, resource, access_prefix, access_hash, refresh_hash, created_at, access_expires_at, refresh_expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      familyId,
      client.clientId,
      client.clientName,
      person,
      JSON.stringify(scopes),
      resource || null,
      accessPrefix,
      sha256Hex(accessToken),
      sha256Hex(refreshToken),
      createdAt,
      accessExpiresAt,
      refreshExpiresAt,
    );

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TTL_S,
      refresh_token: refreshToken,
      scope: scopes.join(' '),
    };
  }

  /** Handle POST /oauth/token (authorization_code with PKCE S256 & refresh_token with rotation). */
  function exchangeToken(req, body) {
    const grantType = String(body?.grant_type || '').trim();
    const { clientId, clientSecret } = extractClientAuth(req, body);
    const client = getClient(clientId);
    if (!client) throw oauthError('invalid_client', 'Unknown OAuth client_id.', 401);
    verifyClientCredentials(client, clientSecret);

    if (grantType === 'authorization_code') {
      const code = String(body?.code || '');
      const redirectUri = String(body?.redirect_uri || '');
      const codeVerifier = String(body?.code_verifier || '');
      if (!code || !redirectUri || !codeVerifier) {
        throw oauthError('invalid_request', 'Missing code, redirect_uri, or code_verifier.', 400);
      }
      const row = db.prepare('SELECT * FROM oauth_codes WHERE code_hash = ?').get(sha256Hex(code));
      if (!row) throw oauthError('invalid_grant', 'Invalid authorization code.', 400);
      if (row.used_at) {
        // OAuth 2.1 replay protection: revoke any active tokens for this client/person issued recently.
        const nowIso = new Date(now()).toISOString();
        db.prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE client_id = ? AND person = ? AND revoked_at IS NULL').run(nowIso, row.client_id, row.person);
        throw oauthError('invalid_grant', 'Authorization code has already been used.', 400);
      }
      if (Date.parse(row.expires_at) <= now()) {
        throw oauthError('invalid_grant', 'Authorization code expired.', 400);
      }
      if (row.client_id !== client.clientId || row.redirect_uri !== redirectUri) {
        throw oauthError('invalid_grant', 'Authorization code does not match client_id or redirect_uri.', 400);
      }
      if (!/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier) || !timingEqualStr(sha256B64Url(codeVerifier), row.code_challenge)) {
        throw oauthError('invalid_grant', 'PKCE code_verifier verification failed.', 400);
      }
      db.prepare('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ?').run(new Date(now()).toISOString(), row.code_hash);
      const scopes = JSON.parse(row.scopes);
      const familyId = crypto.randomBytes(12).toString('hex');
      return mintTokenPair({ familyId, client, person: row.person, scopes, resource: row.resource });
    }

    if (grantType === 'refresh_token') {
      const refreshToken = String(body?.refresh_token || '');
      if (!refreshToken) throw oauthError('invalid_request', 'Missing refresh_token.', 400);
      const row = db.prepare('SELECT * FROM oauth_tokens WHERE refresh_hash = ?').get(sha256Hex(refreshToken));
      if (!row || row.client_id !== client.clientId) {
        throw oauthError('invalid_grant', 'Invalid refresh token.', 400);
      }
      const nowIso = new Date(now()).toISOString();
      if (row.revoked_at) {
        // Refresh token reuse detection: revoke the entire token family!
        db.prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL').run(nowIso, row.family_id);
        throw oauthError('invalid_grant', 'Refresh token was already revoked or rotated.', 400);
      }
      if (Date.parse(row.refresh_expires_at) <= now()) {
        throw oauthError('invalid_grant', 'Refresh token expired.', 400);
      }
      // Rotate refresh token: mark previous row revoked and mint a new token pair in the same family.
      db.prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE id = ?').run(nowIso, row.id);
      const scopes = JSON.parse(row.scopes);
      return mintTokenPair({ familyId: row.family_id, client, person: row.person, scopes, resource: row.resource });
    }

    throw oauthError('unsupported_grant_type', 'Supported grant_types: authorization_code, refresh_token.', 400);
  }

  /** RFC 7009 token revocation (revokes the token's entire refresh family). */
  function revokeToken(token) {
    const s = String(token || '').trim();
    if (!s) return { ok: true };
    const hash = sha256Hex(s);
    const row = db.prepare('SELECT family_id FROM oauth_tokens WHERE access_hash = ? OR refresh_hash = ?').get(hash, hash);
    if (row) {
      db.prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL').run(new Date(now()).toISOString(), row.family_id);
    }
    return { ok: true };
  }

  /**
   * Verify a Bearer wlo_... access token on POST /mcp.
   * Returns the same keyAuth shape used by mcpStore.verifyKey() so all double-lock
   * write scopes, per-profile isolation, rate limits, and audit logs apply seamlessly.
   */
  function verifyAccessToken(token) {
    const s = String(token || '');
    const m = OAUTH_ACCESS_RE.exec(s);
    if (!m) return null;
    const row = db.prepare('SELECT * FROM oauth_tokens WHERE access_hash = ?').get(sha256Hex(s));
    if (!row || row.revoked_at) return null;
    const t = now();
    if (Date.parse(row.access_expires_at) <= t) return null;
    db.prepare('UPDATE oauth_tokens SET last_used_at = ? WHERE id = ?').run(new Date(t).toISOString(), row.id);
    const allScopes = JSON.parse(row.scopes);
    return {
      id: `oauth:${row.id}`,
      person: row.person,
      name: `${row.client_name} (OAuth)`,
      prefix: row.access_prefix,
      scopes: allScopes.filter((sc) => WRITE_SCOPES.includes(sc)),
      oauth: true,
      clientId: row.client_id,
      familyId: row.family_id,
    };
  }

  /** List active OAuth client grants for a profile (shown in Settings -> AI Access (MCP)). */
  function listGrants(person) {
    const t = now();
    const rows = db.prepare(`
      SELECT family_id, client_id, client_name, scopes, created_at, last_used_at, refresh_expires_at
      FROM oauth_tokens
      WHERE person = ? AND revoked_at IS NULL
      ORDER BY id DESC
    `).all(String(person || ''));
    const byFamily = new Map();
    for (const r of rows) {
      if (Date.parse(r.refresh_expires_at) <= t) continue;
      if (byFamily.has(r.family_id)) continue;
      byFamily.set(r.family_id, {
        familyId: r.family_id,
        clientId: r.client_id,
        clientName: r.client_name,
        scopes: JSON.parse(r.scopes),
        createdAt: r.created_at,
        lastUsedAt: r.last_used_at,
        expiresAt: r.refresh_expires_at,
      });
    }
    return [...byFamily.values()];
  }

  /** Revoke an OAuth client grant family from Settings -> AI Access (MCP). */
  function revokeGrant(person, familyId) {
    db.prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE person = ? AND family_id = ? AND revoked_at IS NULL')
      .run(new Date(now()).toISOString(), String(person || ''), String(familyId || ''));
    return listGrants(person);
  }

  /** Revoke every OAuth token and pending authorization code (password change). */
  function revokeAll() {
    db.prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE revoked_at IS NULL').run(new Date(now()).toISOString());
    db.prepare('DELETE FROM oauth_codes WHERE used_at IS NULL').run();
  }

  return {
    registerClient,
    validateAuthorizeParams,
    renderConsentPage,
    handleConsentDecision,
    exchangeToken,
    revokeToken,
    verifyAccessToken,
    listGrants,
    revokeGrant,
    revokeAll,
  };
}
