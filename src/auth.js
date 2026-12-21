// Built-in password authentication, RFC 6238 TOTP 2FA (with recovery codes),
// hardened brute-force protection, and persistent SQLite sessions for Wealth Lens.
//
// Zero external dependencies: uses Node's built-in crypto.scryptSync, timingSafeEqual,
// SHA-256 session/recovery token hashing, HttpOnly cookies, RFC 6238 TOTP (src/totp.js),
// inline SVG QR codes (src/qr.js), anti-spoof IP extraction, per-IP exponential backoff,
// and a global anti-botnet circuit breaker (browsers that already signed in keep their own quota).
//
// Modes:
// - Localhost / LAN without password: open by default, password optional via Onboarding or Settings -> Security.
// - WEALTH_LENS_PASSWORD or WEALTH_LENS_PASSWORD_HASH in environment: locked from boot (source = 'env').
// - Password set in UI: stored scrypt-hashed in SQLite (source = 'db').
// - Optional 2FA TOTP (enableable in Settings -> Security whenever password auth is active, db or env).
// - PUBLIC_HOSTS set without built-in password, Cloudflare Access, or WEALTH_LENS_AUTH=none:
//   flags exposedWithoutAuth = true so startup logs and the UI warn the operator.

import crypto from 'node:crypto';

import { renderQrSvg } from './qr.js';
import {
  buildOtpauthUri,
  formatSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  matchRecoveryCode,
  verifyTotp,
} from './totp.js';

export const SESSION_COOKIE = 'wl_session';
export const DEVICE_COOKIE = 'wl_device';
export const MIN_PASSWORD_LEN = 8;
export const MAX_PASSWORD_LEN = 256;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const DEFAULT_SESSION_DAYS = 30;
const EPHEMERAL_SESSION_MS = 24 * 3600_000;
const RENEW_INTERVAL_MS = 12 * 3600_000;
const LAST_SEEN_THROTTLE_MS = 5 * 60_000;
const MAX_SESSIONS = 50;
const DEVICE_COOKIE_DAYS = 365;
const MAX_DEVICES = 20;

const RATE_WINDOW_MS = 15 * 60_000;
const RATE_MAX_FAILS = 5;
const GLOBAL_RATE_MAX_FAILS = 25;
const MAX_TRACKED_IPS = 2000;

const CHALLENGE_TTL_MS = 5 * 60_000;
const CHALLENGE_MAX_FAILS = 5;
const MAX_CHALLENGES = 500;
const PENDING_TOTP_TTL_MS = 10 * 60_000;
const MAX_PENDING_TOTP = 50;

const clamp = (n, lo, hi, fallback) => {
  const v = Number.parseInt(String(n ?? ''), 10);
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;
};

/** Hash a password with a fresh 16-byte salt using scrypt. */
export function hashPassword(password) {
  const pw = String(password ?? '');
  if (pw.length < MIN_PASSWORD_LEN) throw Object.assign(new Error(`Password must be at least ${MIN_PASSWORD_LEN} characters.`), { status: 400 });
  if (pw.length > MAX_PASSWORD_LEN) throw Object.assign(new Error(`Password must be at most ${MAX_PASSWORD_LEN} characters.`), { status: 400 });
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(pw, salt, SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

/** Check whether a string has a valid scrypt hash format produced by hashPassword(). */
export function isValidPasswordHash(stored) {
  const parts = String(stored || '').trim().split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(N) || N < 1024 || N > 1048576 || (N & (N - 1)) !== 0) return false;
  if (!Number.isInteger(r) || r < 1 || r > 64) return false;
  if (!Number.isInteger(p) || p < 1 || p > 16) return false;
  return /^[0-9a-f]{16,128}$/i.test(parts[4]) && /^[0-9a-f]{32,256}$/i.test(parts[5]);
}

/** Verify a password against a stored scrypt hash in constant time. */
export function verifyPassword(password, stored) {
  if (typeof password !== 'string' || !password || password.length > MAX_PASSWORD_LEN) return false;
  if (!isValidPasswordHash(stored)) return false;
  const [, nStr, rStr, pStr, saltHex, hashHex] = String(stored).trim().split('$');
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  try {
    const derived = crypto.scryptSync(password, salt, expected.length, {
      N: Number(nStr),
      r: Number(rStr),
      p: Number(pStr),
      maxmem: 64 * 1024 * 1024,
    });
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/** Resolve reverse-proxy IP trust mode: 'none' | 'proxy' | 'cloudflare' | 'auto'. */
export function resolveTrustProxy(mode, env = process.env) {
  const raw = String(mode ?? env?.WEALTH_LENS_TRUST_PROXY ?? 'auto').trim().toLowerCase();
  if (raw === 'none' || raw === 'off' || raw === 'false') return 'none';
  if (raw === 'cloudflare' || raw === 'cf') return 'cloudflare';
  if (raw === 'proxy' || raw === 'xff') return 'proxy';
  // 'auto': trust CF-Connecting-IP only when Cloudflare is actually configured; otherwise trust rightmost non-private XFF hop.
  if (env?.CF_ACCESS_TEAM_DOMAIN || env?.CLOUDFLARE_TUNNEL_TOKEN) return 'cloudflare';
  return 'proxy';
}

/** Parse environment configuration for built-in authentication. */
export function authConfigFromEnv(env = process.env) {
  const password = String(env.WEALTH_LENS_PASSWORD || '');
  const passwordHash = String(env.WEALTH_LENS_PASSWORD_HASH || '').trim();
  const mode = String(env.WEALTH_LENS_AUTH || '').trim().toLowerCase();
  const disabled = mode === 'none' || mode === 'off' || mode === 'false' || mode === 'disabled';
  const sessionDays = clamp(env.WEALTH_LENS_SESSION_DAYS, 1, 365, DEFAULT_SESSION_DAYS);
  const trustProxy = resolveTrustProxy(env.WEALTH_LENS_TRUST_PROXY, env);
  return {
    password: password || null,
    passwordHash: passwordHash || null,
    disabled,
    sessionDays,
    trustProxy,
  };
}

export function parseCookies(req) {
  const out = {};
  const raw = String(req?.headers?.cookie || '');
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k && !(k in out)) out[k] = v;
  }
  return out;
}

export function isSecureRequest(req) {
  if (req?.socket?.encrypted) return true;
  const xf = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return xf === 'https';
}

function normalizeIp(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.replace(/^::ffff:/i, '');
}

/** Returns true when an IP belongs to loopback or a private RFC1918/ULA/link-local proxy hop. */
export function isPrivateOrLoopbackIp(raw) {
  const ip = normalizeIp(raw).toLowerCase();
  if (!ip || ip === 'local' || ip === 'localhost' || ip === '::1') return true;
  if (/^127\./.test(ip) || /^10\./.test(ip) || /^192\.168\./.test(ip)) return true;
  const m172 = /^172\.(\d+)\./.exec(ip);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  if (/^169\.254\./.test(ip) || /^f[cd][0-9a-f]{2}:/.test(ip) || /^fe80:/.test(ip)) return true;
  return false;
}

/**
 * Extract the client IP while resisting header spoofing:
 * - Only honors forwarded headers when the TCP peer itself is loopback/private (trusted proxy hop).
 * - Only honors CF-Connecting-IP when Cloudflare trust mode is active (prevents spoofing behind Caddy/Nginx).
 * - Reads X-Forwarded-For from RIGHT to LEFT, picking the rightmost non-private IP appended by the edge proxy.
 */
export function clientIp(req, { trustProxy = resolveTrustProxy(undefined, process.env) } = {}) {
  const peer = normalizeIp(req?.socket?.remoteAddress || 'local') || 'local';
  if (trustProxy === 'none' || !isPrivateOrLoopbackIp(peer)) return peer;

  if (trustProxy === 'cloudflare') {
    const cf = normalizeIp(req?.headers?.['cf-connecting-ip']);
    if (cf) return cf;
  }

  const rawXff = String(req?.headers?.['x-forwarded-for'] || '');
  if (rawXff) {
    const hops = rawXff.split(',').map((h) => normalizeIp(h)).filter(Boolean);
    for (let i = hops.length - 1; i >= 0; i--) {
      if (!isPrivateOrLoopbackIp(hops[i])) return hops[i];
    }
    if (hops.length) return hops[0];
  }
  return peer;
}

export function describeDevice(ua = '') {
  const s = String(ua || '');
  if (!s) return 'Unknown device';
  let os = '';
  if (/iphone/i.test(s)) os = 'iPhone';
  else if (/ipad/i.test(s)) os = 'iPad';
  else if (/android/i.test(s)) os = 'Android';
  else if (/mac os x|macintosh/i.test(s)) os = 'macOS';
  else if (/windows/i.test(s)) os = 'Windows';
  else if (/linux/i.test(s)) os = 'Linux';
  let browser = '';
  if (/edg\//i.test(s)) browser = 'Edge';
  else if (/opr\/|opera/i.test(s)) browser = 'Opera';
  else if (/firefox\/|fxios/i.test(s)) browser = 'Firefox';
  else if (/chrome\/|crios/i.test(s)) browser = 'Chrome';
  else if (/safari\//i.test(s)) browser = 'Safari';
  else if (/wealthlens/i.test(s)) browser = 'Wealth Lens App';
  if (browser && os) return `${browser} on ${os}`;
  return browser || os || s.slice(0, 48);
}

const sha256Hex = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

function buildCookie(token, req, { name = SESSION_COOKIE, maxAge = null, clear = false } = {}) {
  const parts = [
    `${name}=${clear ? '' : token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  if (clear) parts.push('Max-Age=0');
  else if (Number.isFinite(maxAge) && maxAge > 0) parts.push(`Max-Age=${Math.floor(maxAge)}`);
  return parts.join('; ');
}

const SAME_ORIGIN_BASE = 'http://wealth-lens.invalid';

/**
 * Validate a post-login redirect: always a path on this server. The value is resolved the way
 * browsers do, and anything they would rewrite silently (backslashes, control characters) is refused.
 * public/login.html applies the same rule in the browser.
 */
export function safeNextPath(value, fallback = '/') {
  const s = String(value || '').trim();
  if (!s.startsWith('/') || s.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(s)) return fallback;
  let url;
  try {
    url = new URL(s, SAME_ORIGIN_BASE);
  } catch {
    return fallback;
  }
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (url.origin !== SAME_ORIGIN_BASE || next.startsWith('//') || next.startsWith('/login')) return fallback;
  return next;
}

/**
 * Open SQLite-backed built-in authentication & 2FA TOTP manager sharing the main Wealth Lens DB.
 */
export function openAuth(store, { config = authConfigFromEnv(), now = () => Date.now() } = {}) {
  const db = store.db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      password_hash TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      device TEXT NOT NULL,
      remember INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);
    CREATE TABLE IF NOT EXISTS auth_devices (
      id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_totp (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      secret TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      last_counter INTEGER,
      enabled_at TEXT,
      recovery_salt TEXT NOT NULL DEFAULT '',
      recovery_hashes TEXT NOT NULL DEFAULT '[]'
    );
  `);

  const sessionDays = clamp(config?.sessionDays, 1, 365, DEFAULT_SESSION_DAYS);
  const disabled = Boolean(config?.disabled);
  const trustProxy = config?.trustProxy || resolveTrustProxy(undefined, process.env);

  // Environment password or hash takes precedence over DB config (immutable from UI).
  let envHash = null;
  if (config?.passwordHash) {
    if (!isValidPasswordHash(config.passwordHash)) {
      throw new Error('Invalid WEALTH_LENS_PASSWORD_HASH format. Generate one with: node src/cli.js hash-password');
    }
    envHash = config.passwordHash;
  } else if (config?.password) {
    if (config.password.length < MIN_PASSWORD_LEN) {
      throw new Error(`WEALTH_LENS_PASSWORD must be at least ${MIN_PASSWORD_LEN} characters.`);
    }
    envHash = hashPassword(config.password);
  }

  // Per-IP brute-force tracker (bounded memory) + global anti-botnet circuit breaker.
  const attempts = new Map();
  const globalAttempts = { fails: [], blockedUntil: 0 };
  const pendingChallenges = new Map();
  const pendingSetups = new Map();

  /** Browser that already signed in here (long-lived cookie, grants no access by itself), or null. */
  function knownDevice(req) {
    const token = parseCookies(req)[DEVICE_COOKIE];
    if (!token) return null;
    return db.prepare('SELECT id FROM auth_devices WHERE token_hash = ?').get(sha256Hex(token)) || null;
  }

  /** Cookie remembering this browser, or null when it is already known. */
  function rememberDevice(req) {
    const at = new Date(now()).toISOString();
    const known = knownDevice(req);
    if (known) {
      db.prepare('UPDATE auth_devices SET last_seen_at = ? WHERE id = ?').run(at, known.id);
      return null;
    }
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO auth_devices (id, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?)')
      .run(crypto.randomBytes(8).toString('hex'), sha256Hex(token), at, at);
    db.prepare(`
      DELETE FROM auth_devices
      WHERE id NOT IN (SELECT id FROM auth_devices ORDER BY last_seen_at DESC, rowid DESC LIMIT ?)
    `).run(MAX_DEVICES);
    return buildCookie(token, req, { name: DEVICE_COOKIE, maxAge: DEVICE_COOKIE_DAYS * 86_400 });
  }

  /**
   * Who a failed attempt is counted against. A known browser or an open session has its own quota,
   * apart from the global breaker: strangers' failures must not lock the owner out.
   */
  function actorOf(req) {
    const device = knownDevice(req);
    if (device) return { key: `device:${device.id}`, known: true };
    const session = verifyRequest(req);
    if (session) return { key: `session:${session.id}`, known: true };
    return { key: clientIp(req, { trustProxy }), known: false };
  }

  function pruneAttempts(t) {
    for (const [k, rec] of attempts) {
      if (rec.blockedUntil <= t) {
        rec.fails = rec.fails.filter((ts) => t - ts < RATE_WINDOW_MS);
        if (!rec.fails.length) attempts.delete(k);
      }
    }
    while (attempts.size >= MAX_TRACKED_IPS) {
      const oldest = attempts.keys().next().value;
      if (oldest === undefined) break;
      attempts.delete(oldest);
    }
  }

  function checkRateLimit({ key, known }) {
    const t = now();
    if (!known && globalAttempts.blockedUntil > t) {
      const retryAfter = Math.max(1, Math.ceil((globalAttempts.blockedUntil - t) / 1000));
      throw Object.assign(new Error(`Too many failed attempts. Try again in ${retryAfter}s.`), { status: 429, retryAfter });
    }
    globalAttempts.fails = globalAttempts.fails.filter((ts) => t - ts < RATE_WINDOW_MS);

    const rec = attempts.get(key);
    if (!rec) return;
    if (rec.blockedUntil > t) {
      const retryAfter = Math.max(1, Math.ceil((rec.blockedUntil - t) / 1000));
      throw Object.assign(new Error(`Too many failed attempts. Try again in ${retryAfter}s.`), { status: 429, retryAfter });
    }
    rec.fails = rec.fails.filter((ts) => t - ts < RATE_WINDOW_MS);
    if (!rec.fails.length) attempts.delete(key);
  }

  function recordFailure({ key, known }) {
    const t = now();
    if (!attempts.has(key) && attempts.size >= MAX_TRACKED_IPS) pruneAttempts(t);
    const rec = attempts.get(key) || { fails: [], blockedUntil: 0 };
    rec.fails = rec.fails.filter((ts) => t - ts < RATE_WINDOW_MS);
    rec.fails.push(t);
    if (rec.fails.length >= RATE_MAX_FAILS) {
      const over = rec.fails.length - RATE_MAX_FAILS;
      const lockMs = Math.min(15 * 60_000, 30_000 * (2 ** Math.min(over, 5)));
      rec.blockedUntil = t + lockMs;
    }
    attempts.set(key, rec);
    if (known) return;

    // Global anti-botnet tracker across all unknown clients.
    globalAttempts.fails = globalAttempts.fails.filter((ts) => t - ts < RATE_WINDOW_MS);
    globalAttempts.fails.push(t);
    if (globalAttempts.fails.length >= GLOBAL_RATE_MAX_FAILS) {
      const over = globalAttempts.fails.length - GLOBAL_RATE_MAX_FAILS;
      const lockMs = Math.min(15 * 60_000, 30_000 * (2 ** Math.min(over, 5)));
      globalAttempts.blockedUntil = Math.max(globalAttempts.blockedUntil, t + lockMs);
    }
  }

  function clearFailures({ key }) {
    attempts.delete(key);
  }

  function pruneChallenges(t) {
    for (const [k, ch] of pendingChallenges) {
      if (ch.expiresAt <= t) pendingChallenges.delete(k);
    }
    while (pendingChallenges.size >= MAX_CHALLENGES) {
      const oldest = pendingChallenges.keys().next().value;
      if (oldest === undefined) break;
      pendingChallenges.delete(oldest);
    }
  }

  function prunePendingSetups(t) {
    for (const [k, s] of pendingSetups) {
      if (s.expiresAt <= t) pendingSetups.delete(k);
    }
    while (pendingSetups.size >= MAX_PENDING_TOTP) {
      const oldest = pendingSetups.keys().next().value;
      if (oldest === undefined) break;
      pendingSetups.delete(oldest);
    }
  }

  function activeAuth() {
    if (envHash) return { hash: envHash, source: 'env' };
    const row = db.prepare('SELECT password_hash, updated_at FROM auth_config WHERE id = 1').get();
    if (row?.password_hash) return { hash: row.password_hash, source: 'db', updatedAt: row.updated_at };
    return null;
  }

  function activeTotp() {
    if (!activeAuth()) return null;
    const row = db.prepare('SELECT secret, enabled, last_counter, enabled_at, recovery_salt, recovery_hashes FROM auth_totp WHERE id = 1').get();
    if (!row || !row.enabled || !row.secret) return null;
    let recoveryHashes = [];
    try {
      const parsed = JSON.parse(row.recovery_hashes || '[]');
      if (Array.isArray(parsed)) recoveryHashes = parsed;
    } catch { /* empty */ }
    return {
      secret: row.secret,
      lastCounter: row.last_counter ?? null,
      enabledAt: row.enabled_at || null,
      recoverySalt: row.recovery_salt || '',
      recoveryHashes,
    };
  }

  function verifySecondFactor(totp, code) {
    const t = now();
    const res = verifyTotp(totp.secret, code, { nowMs: t, window: 1, lastCounter: totp.lastCounter });
    if (res.ok) {
      db.prepare('UPDATE auth_totp SET last_counter = ? WHERE id = 1').run(res.counter);
      return { ok: true, usedRecoveryCode: false, recoveryRemaining: totp.recoveryHashes.length };
    }
    const idx = matchRecoveryCode(code, totp.recoverySalt, totp.recoveryHashes);
    if (idx >= 0) {
      const next = totp.recoveryHashes.filter((_, i) => i !== idx);
      db.prepare('UPDATE auth_totp SET recovery_hashes = ? WHERE id = 1').run(JSON.stringify(next));
      return { ok: true, usedRecoveryCode: true, recoveryRemaining: next.length };
    }
    return { ok: false };
  }

  function pruneExpired() {
    const nowIso = new Date(now()).toISOString();
    db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(nowIso);
  }

  function createSession(req, { remember = true } = {}) {
    pruneExpired();
    const t = now();
    const id = crypto.randomBytes(8).toString('hex');
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(token);
    const device = describeDevice(req?.headers?.['user-agent']);
    const ttlMs = remember ? sessionDays * 86_400_000 : EPHEMERAL_SESSION_MS;
    const createdAt = new Date(t).toISOString();
    const expiresAt = new Date(t + ttlMs).toISOString();

    db.prepare(`
      INSERT INTO auth_sessions (id, token_hash, device, remember, created_at, last_seen_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, tokenHash, device, remember ? 1 : 0, createdAt, createdAt, expiresAt);

    // Keep session table bounded.
    db.prepare(`
      DELETE FROM auth_sessions
      WHERE id NOT IN (SELECT id FROM auth_sessions ORDER BY last_seen_at DESC LIMIT ?)
    `).run(MAX_SESSIONS);

    const cookie = buildCookie(token, req, { maxAge: remember ? sessionDays * 86_400 : null });
    return {
      session: { id, device, remember: Boolean(remember), createdAt, lastSeenAt: createdAt, expiresAt },
      cookie,
      deviceCookie: rememberDevice(req),
    };
  }

  function verifyRequest(req) {
    const cookies = parseCookies(req);
    const token = cookies[SESSION_COOKIE];
    if (!token) return null;
    const tokenHash = sha256Hex(token);
    const row = db.prepare('SELECT id, device, remember, created_at, last_seen_at, expires_at FROM auth_sessions WHERE token_hash = ?').get(tokenHash);
    if (!row) return null;
    const t = now();
    if (Date.parse(row.expires_at) <= t) {
      db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(row.id);
      return null;
    }
    const lastSeenMs = Date.parse(row.last_seen_at) || 0;
    let renewCookie = null;
    let expiresAt = row.expires_at;
    let lastSeenAt = row.last_seen_at;
    if (t - lastSeenMs > LAST_SEEN_THROTTLE_MS) {
      lastSeenAt = new Date(t).toISOString();
      if (row.remember && t - lastSeenMs > RENEW_INTERVAL_MS) {
        expiresAt = new Date(t + sessionDays * 86_400_000).toISOString();
        renewCookie = buildCookie(token, req, { maxAge: sessionDays * 86_400 });
      }
      db.prepare('UPDATE auth_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?').run(lastSeenAt, expiresAt, row.id);
    }
    return {
      id: row.id,
      device: row.device,
      remember: Boolean(row.remember),
      createdAt: row.created_at,
      lastSeenAt,
      expiresAt,
      renewCookie,
    };
  }

  function listSessions(currentId = null) {
    pruneExpired();
    return db.prepare('SELECT id, device, remember, created_at, last_seen_at, expires_at FROM auth_sessions ORDER BY last_seen_at DESC').all().map((r) => ({
      id: r.id,
      device: r.device,
      remember: Boolean(r.remember),
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      expiresAt: r.expires_at,
      current: r.id === currentId,
    }));
  }

  function login(req, { password, totpCode = null, remember = true } = {}) {
    const active = activeAuth();
    if (!active) return { ok: true, totpRequired: false, cookie: null, session: null };
    const actor = actorOf(req);
    checkRateLimit(actor);
    if (!verifyPassword(String(password ?? ''), active.hash)) {
      recordFailure(actor);
      throw Object.assign(new Error('Invalid password.'), { status: 401 });
    }
    const totp = activeTotp();
    if (totp) {
      if (totpCode != null && String(totpCode).trim() !== '') {
        const second = verifySecondFactor(totp, totpCode);
        if (!second.ok) {
          recordFailure(actor);
          throw Object.assign(new Error('Invalid verification code.'), { status: 401 });
        }
        clearFailures(actor);
        const { session, cookie, deviceCookie } = createSession(req, { remember: remember !== false });
        return {
          ok: true,
          totpRequired: false,
          session,
          cookie,
          deviceCookie,
          usedRecoveryCode: second.usedRecoveryCode,
          recoveryRemaining: second.recoveryRemaining,
        };
      }
      const t = now();
      pruneChallenges(t);
      const challengeToken = crypto.randomBytes(32).toString('base64url');
      pendingChallenges.set(challengeToken, {
        remember: remember !== false,
        createdAt: t,
        expiresAt: t + CHALLENGE_TTL_MS,
        failedAttempts: 0,
      });
      return { ok: true, totpRequired: true, challengeToken, session: null, cookie: null };
    }
    clearFailures(actor);
    const { session, cookie, deviceCookie } = createSession(req, { remember: remember !== false });
    return { ok: true, totpRequired: false, session, cookie, deviceCookie };
  }

  function verifyLoginTotp(req, { challengeToken = '', code = '' } = {}) {
    const active = activeAuth();
    if (!active) return { ok: true, cookie: null, session: null };
    const actor = actorOf(req);
    checkRateLimit(actor);
    const t = now();
    pruneChallenges(t);
    const tok = String(challengeToken || '').trim();
    const ch = tok ? pendingChallenges.get(tok) : null;
    if (!ch || ch.expiresAt <= t) {
      pendingChallenges.delete(tok);
      throw Object.assign(new Error('Verification session expired. Please sign in again.'), { status: 401 });
    }
    const totp = activeTotp();
    if (!totp) {
      pendingChallenges.delete(tok);
      const { session, cookie, deviceCookie } = createSession(req, { remember: ch.remember });
      return { ok: true, session, cookie, deviceCookie, usedRecoveryCode: false, recoveryRemaining: 0 };
    }
    const second = verifySecondFactor(totp, code);
    if (!second.ok) {
      ch.failedAttempts += 1;
      if (ch.failedAttempts >= CHALLENGE_MAX_FAILS) pendingChallenges.delete(tok);
      recordFailure(actor);
      throw Object.assign(new Error('Invalid verification code.'), { status: 401 });
    }
    pendingChallenges.delete(tok);
    clearFailures(actor);
    const { session, cookie, deviceCookie } = createSession(req, { remember: ch.remember });
    return {
      ok: true,
      session,
      cookie,
      deviceCookie,
      usedRecoveryCode: second.usedRecoveryCode,
      recoveryRemaining: second.recoveryRemaining,
    };
  }

  function logout(req) {
    const cookies = parseCookies(req);
    const token = cookies[SESSION_COOKIE];
    if (token) {
      db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(sha256Hex(token));
    }
    return { ok: true, cookie: buildCookie('', req, { clear: true }) };
  }

  function setPassword(req, { currentPassword = '', newPassword = '', disable = false } = {}) {
    const active = activeAuth();
    if (active?.source === 'env') {
      throw Object.assign(new Error('Password is managed via WEALTH_LENS_PASSWORD / WEALTH_LENS_PASSWORD_HASH on the server.'), { status: 400 });
    }
    if (active) {
      const actor = actorOf(req);
      checkRateLimit(actor);
      if (!verifyPassword(String(currentPassword ?? ''), active.hash)) {
        recordFailure(actor);
        throw Object.assign(new Error('Current password is incorrect.'), { status: 401 });
      }
      clearFailures(actor);
    }
    if (disable) {
      db.prepare('DELETE FROM auth_config WHERE id = 1').run();
      db.prepare('DELETE FROM auth_totp WHERE id = 1').run();
      db.prepare('DELETE FROM auth_sessions').run();
      db.prepare('DELETE FROM auth_devices').run();
      pendingChallenges.clear();
      pendingSetups.clear();
      return { ok: true, enabled: false, cookie: buildCookie('', req, { clear: true }) };
    }
    const hashed = hashPassword(newPassword);
    const updatedAt = new Date(now()).toISOString();
    db.prepare(`
      INSERT INTO auth_config (id, password_hash, updated_at) VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET password_hash = excluded.password_hash, updated_at = excluded.updated_at
    `).run(hashed, updatedAt);
    // Invalidate previous sessions on password set/change and keep current browser signed in.
    db.prepare('DELETE FROM auth_sessions').run();
    db.prepare('DELETE FROM auth_devices').run();
    pendingChallenges.clear();
    pendingSetups.clear();
    const { session, cookie, deviceCookie } = createSession(req, { remember: true });
    return { ok: true, enabled: true, changed: Boolean(active), session, cookie, deviceCookie };
  }

  function setupKey(req) {
    return verifyRequest(req)?.id || 'default';
  }

  function beginTotpSetup(req, { currentPassword = '', account = 'Workspace', issuer = 'Wealth Lens' } = {}) {
    const active = activeAuth();
    if (!active) {
      throw Object.assign(new Error('Enable password protection before setting up 2FA.'), { status: 400 });
    }
    const actor = actorOf(req);
    checkRateLimit(actor);
    if (!verifyPassword(String(currentPassword ?? ''), active.hash)) {
      recordFailure(actor);
      throw Object.assign(new Error('Current password is incorrect.'), { status: 401 });
    }
    clearFailures(actor);
    const t = now();
    prunePendingSetups(t);
    const secret = generateTotpSecret(20);
    const uri = buildOtpauthUri({ secret, issuer, account });
    const qrSvg = renderQrSvg(uri);
    pendingSetups.set(setupKey(req), { secret, expiresAt: t + PENDING_TOTP_TTL_MS });
    return { secret, formattedSecret: formatSecret(secret), uri, qrSvg };
  }

  function issueRecoveryCodes() {
    const recoveryCodes = generateRecoveryCodes(8);
    const recoverySalt = crypto.randomBytes(16).toString('hex');
    const recoveryHashes = recoveryCodes.map((c) => hashRecoveryCode(c, recoverySalt));
    return { recoveryCodes, recoverySalt, recoveryHashes };
  }

  function confirmTotpSetup(req, { code = '' } = {}) {
    if (!activeAuth()) {
      throw Object.assign(new Error('Enable password protection before setting up 2FA.'), { status: 400 });
    }
    const actor = actorOf(req);
    checkRateLimit(actor);
    const t = now();
    prunePendingSetups(t);
    const key = setupKey(req);
    const pending = pendingSetups.get(key);
    if (!pending || pending.expiresAt <= t) {
      pendingSetups.delete(key);
      throw Object.assign(new Error('2FA setup expired. Please start setup again.'), { status: 400 });
    }
    const match = verifyTotp(pending.secret, code, { nowMs: t, window: 1 });
    if (!match.ok) {
      recordFailure(actor);
      throw Object.assign(new Error('Invalid 6-digit code. Check your authenticator app and try again.'), { status: 400 });
    }
    clearFailures(actor);
    pendingSetups.delete(key);
    const enabledAt = new Date(t).toISOString();
    const { recoveryCodes, recoverySalt, recoveryHashes } = issueRecoveryCodes();
    db.prepare(`
      INSERT INTO auth_totp (id, secret, enabled, last_counter, enabled_at, recovery_salt, recovery_hashes)
      VALUES (1, ?, 1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        secret = excluded.secret,
        enabled = 1,
        last_counter = excluded.last_counter,
        enabled_at = excluded.enabled_at,
        recovery_salt = excluded.recovery_salt,
        recovery_hashes = excluded.recovery_hashes
    `).run(pending.secret, match.counter, enabledAt, recoverySalt, JSON.stringify(recoveryHashes));
    pendingChallenges.clear();
    return {
      ok: true,
      recoveryCodes,
      totp: { enabled: true, enabledAt, recoveryRemaining: recoveryCodes.length },
    };
  }

  function disableTotp(req, { currentPassword = '' } = {}) {
    const active = activeAuth();
    if (!active) throw Object.assign(new Error('Password authentication is not enabled.'), { status: 400 });
    if (!activeTotp()) throw Object.assign(new Error('2FA is not enabled.'), { status: 400 });
    const actor = actorOf(req);
    checkRateLimit(actor);
    if (!verifyPassword(String(currentPassword ?? ''), active.hash)) {
      recordFailure(actor);
      throw Object.assign(new Error('Current password is incorrect.'), { status: 401 });
    }
    clearFailures(actor);
    db.prepare('DELETE FROM auth_totp WHERE id = 1').run();
    pendingChallenges.clear();
    pendingSetups.clear();
    return { ok: true, totp: { enabled: false, enabledAt: null, recoveryRemaining: 0 } };
  }

  function regenerateRecoveryCodes(req, { currentPassword = '' } = {}) {
    const active = activeAuth();
    const totp = activeTotp();
    if (!active || !totp) throw Object.assign(new Error('2FA is not enabled.'), { status: 400 });
    const actor = actorOf(req);
    checkRateLimit(actor);
    if (!verifyPassword(String(currentPassword ?? ''), active.hash)) {
      recordFailure(actor);
      throw Object.assign(new Error('Current password is incorrect.'), { status: 401 });
    }
    clearFailures(actor);
    const { recoveryCodes, recoverySalt, recoveryHashes } = issueRecoveryCodes();
    db.prepare('UPDATE auth_totp SET recovery_salt = ?, recovery_hashes = ? WHERE id = 1')
      .run(recoverySalt, JSON.stringify(recoveryHashes));
    return {
      ok: true,
      recoveryCodes,
      totp: { enabled: true, enabledAt: totp.enabledAt, recoveryRemaining: recoveryCodes.length },
    };
  }

  /** Emergency CLI reset: disables 2FA TOTP while preserving the master password. */
  function resetTotp() {
    const row = db.prepare('SELECT enabled FROM auth_totp WHERE id = 1').get();
    db.prepare('DELETE FROM auth_totp WHERE id = 1').run();
    pendingChallenges.clear();
    pendingSetups.clear();
    return { ok: true, hadTotp: Boolean(row?.enabled) };
  }

  function revokeSession(req, { id = null, others = false, all = false } = {}) {
    const current = verifyRequest(req);
    if (all) {
      db.prepare('DELETE FROM auth_sessions').run();
      db.prepare('DELETE FROM auth_devices').run();
      return { ok: true, signedOut: true, cookie: buildCookie('', req, { clear: true }) };
    }
    if (others) {
      if (current) db.prepare('DELETE FROM auth_sessions WHERE id != ?').run(current.id);
      else db.prepare('DELETE FROM auth_sessions').run();
      db.prepare('DELETE FROM auth_devices WHERE id != ?').run(knownDevice(req)?.id || '');
      return { ok: true, signedOut: false, cookie: null };
    }
    if (id) {
      db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(String(id));
      const isSelf = current && current.id === String(id);
      return { ok: true, signedOut: Boolean(isSelf), cookie: isSelf ? buildCookie('', req, { clear: true }) : null };
    }
    throw Object.assign(new Error('Specify id, others, or all.'), { status: 400 });
  }

  function status(req, { publicHosts = [], cfAccess = false } = {}) {
    const active = activeAuth();
    const enabled = Boolean(active);
    const totp = activeTotp();
    const session = enabled ? verifyRequest(req) : null;
    const authenticated = !enabled || Boolean(session);
    const exposedWithoutAuth = Boolean(publicHosts.length > 0 && !enabled && !cfAccess && !disabled);
    const base = {
      enabled,
      source: active?.source || null,
      authenticated,
      cfAccess: Boolean(cfAccess),
      exposedWithoutAuth,
      sessionDays,
    };
    if (!authenticated) return base;
    return {
      ...base,
      totpEnabled: Boolean(totp),
      totp: {
        enabled: Boolean(totp),
        enabledAt: totp?.enabledAt || null,
        recoveryRemaining: totp ? totp.recoveryHashes.length : 0,
      },
      session: session ? { id: session.id, device: session.device, remember: session.remember, createdAt: session.createdAt, expiresAt: session.expiresAt } : null,
      sessions: enabled ? listSessions(session?.id) : [],
    };
  }

  return {
    isEnabled: () => Boolean(activeAuth()),
    isTotpEnabled: () => Boolean(activeTotp()),
    source: () => activeAuth()?.source || null,
    isExposedWithoutAuth: ({ publicHosts = [], cfAccess = false } = {}) => Boolean(publicHosts.length > 0 && !activeAuth() && !cfAccess && !disabled),
    verifyRequest,
    rememberDevice,
    login,
    verifyLoginTotp,
    logout,
    setPassword,
    beginTotpSetup,
    confirmTotpSetup,
    disableTotp,
    regenerateRecoveryCodes,
    resetTotp,
    revokeSession,
    listSessions,
    status,
  };
}
