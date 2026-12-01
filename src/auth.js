// Built-in password authentication and persistent SQLite sessions for Wealth Lens.
//
// Zero external dependencies: uses Node's built-in crypto.scryptSync, timingSafeEqual,
// SHA-256 session token hashing, HttpOnly cookies, and per-IP brute-force throttling.
//
// Modes:
// - Localhost / LAN without password: open by default, password optional via Onboarding or Settings -> Security.
// - WEALTH_LENS_PASSWORD or WEALTH_LENS_PASSWORD_HASH in environment: locked from boot (source = 'env').
// - Password set in UI: stored scrypt-hashed in SQLite (source = 'db').
// - PUBLIC_HOSTS set without built-in password, Cloudflare Access, or WEALTH_LENS_AUTH=none:
//   flags exposedWithoutAuth = true so startup logs and the UI warn the operator.

import crypto from 'node:crypto';

export const SESSION_COOKIE = 'wl_session';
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

const RATE_WINDOW_MS = 15 * 60_000;
const RATE_MAX_FAILS = 5;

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

/** Parse environment configuration for built-in authentication. */
export function authConfigFromEnv(env = process.env) {
  const password = String(env.WEALTH_LENS_PASSWORD || '');
  const passwordHash = String(env.WEALTH_LENS_PASSWORD_HASH || '').trim();
  const mode = String(env.WEALTH_LENS_AUTH || '').trim().toLowerCase();
  const disabled = mode === 'none' || mode === 'off' || mode === 'false' || mode === 'disabled';
  const sessionDays = clamp(env.WEALTH_LENS_SESSION_DAYS, 1, 365, DEFAULT_SESSION_DAYS);
  return {
    password: password || null,
    passwordHash: passwordHash || null,
    disabled,
    sessionDays,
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

export function clientIp(req) {
  const cf = String(req?.headers?.['cf-connecting-ip'] || '').trim();
  if (cf) return cf;
  const xff = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  if (xff) return xff;
  return String(req?.socket?.remoteAddress || 'local');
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

function buildCookie(token, req, { maxAge = null, clear = false } = {}) {
  const parts = [
    `${SESSION_COOKIE}=${clear ? '' : token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  if (clear) parts.push('Max-Age=0');
  else if (Number.isFinite(maxAge) && maxAge > 0) parts.push(`Max-Age=${Math.floor(maxAge)}`);
  return parts.join('; ');
}

/**
 * Validate a relative post-login redirect path (blocks open redirects like //evil.com).
 */
export function safeNextPath(value, fallback = '/') {
  const s = String(value || '').trim();
  if (!s || !s.startsWith('/') || s.startsWith('//') || s.startsWith('/\\') || s.startsWith('/login')) return fallback;
  return s;
}

/**
 * Open SQLite-backed built-in authentication manager sharing the main Wealth Lens DB.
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
  `);

  const sessionDays = clamp(config?.sessionDays, 1, 365, DEFAULT_SESSION_DAYS);
  const disabled = Boolean(config?.disabled);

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

  // Per-IP brute-force tracker: ip -> { fails: number[], blockedUntil: number }
  const attempts = new Map();

  function checkRateLimit(ip) {
    const t = now();
    const rec = attempts.get(ip);
    if (!rec) return;
    if (rec.blockedUntil > t) {
      const retryAfter = Math.max(1, Math.ceil((rec.blockedUntil - t) / 1000));
      throw Object.assign(new Error(`Too many failed attempts. Try again in ${retryAfter}s.`), { status: 429, retryAfter });
    }
    rec.fails = rec.fails.filter((ts) => t - ts < RATE_WINDOW_MS);
    if (!rec.fails.length) attempts.delete(ip);
  }

  function recordFailure(ip) {
    const t = now();
    const rec = attempts.get(ip) || { fails: [], blockedUntil: 0 };
    rec.fails = rec.fails.filter((ts) => t - ts < RATE_WINDOW_MS);
    rec.fails.push(t);
    if (rec.fails.length >= RATE_MAX_FAILS) {
      const over = rec.fails.length - RATE_MAX_FAILS;
      const lockMs = Math.min(15 * 60_000, 30_000 * (2 ** Math.min(over, 5)));
      rec.blockedUntil = t + lockMs;
    }
    attempts.set(ip, rec);
  }

  function clearFailures(ip) {
    attempts.delete(ip);
  }

  function activeAuth() {
    if (envHash) return { hash: envHash, source: 'env' };
    const row = db.prepare('SELECT password_hash, updated_at FROM auth_config WHERE id = 1').get();
    if (row?.password_hash) return { hash: row.password_hash, source: 'db', updatedAt: row.updated_at };
    return null;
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

  function login(req, { password, remember = true } = {}) {
    const active = activeAuth();
    if (!active) return { ok: true, cookie: null, session: null };
    const ip = clientIp(req);
    checkRateLimit(ip);
    if (!verifyPassword(String(password ?? ''), active.hash)) {
      recordFailure(ip);
      throw Object.assign(new Error('Invalid password.'), { status: 401 });
    }
    clearFailures(ip);
    const { session, cookie } = createSession(req, { remember: remember !== false });
    return { ok: true, session, cookie };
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
      const ip = clientIp(req);
      checkRateLimit(ip);
      if (!verifyPassword(String(currentPassword ?? ''), active.hash)) {
        recordFailure(ip);
        throw Object.assign(new Error('Current password is incorrect.'), { status: 401 });
      }
      clearFailures(ip);
    }
    if (disable) {
      db.prepare('DELETE FROM auth_config WHERE id = 1').run();
      db.prepare('DELETE FROM auth_sessions').run();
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
    const { session, cookie } = createSession(req, { remember: true });
    return { ok: true, enabled: true, session, cookie };
  }

  function revokeSession(req, { id = null, others = false, all = false } = {}) {
    const current = verifyRequest(req);
    if (all) {
      db.prepare('DELETE FROM auth_sessions').run();
      return { ok: true, signedOut: true, cookie: buildCookie('', req, { clear: true }) };
    }
    if (others) {
      if (current) db.prepare('DELETE FROM auth_sessions WHERE id != ?').run(current.id);
      else db.prepare('DELETE FROM auth_sessions').run();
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
      session: session ? { id: session.id, device: session.device, remember: session.remember, createdAt: session.createdAt, expiresAt: session.expiresAt } : null,
      sessions: enabled ? listSessions(session?.id) : [],
    };
  }

  return {
    isEnabled: () => Boolean(activeAuth()),
    source: () => activeAuth()?.source || null,
    isExposedWithoutAuth: ({ publicHosts = [], cfAccess = false } = {}) => Boolean(publicHosts.length > 0 && !activeAuth() && !cfAccess && !disabled),
    verifyRequest,
    login,
    logout,
    setPassword,
    revokeSession,
    listSessions,
    status,
  };
}
