// Zero-dependency RFC 6238 TOTP (2FA) & single-use Recovery Codes for Wealth Lens.
//
// Compatible with Apple Passwords, Google Authenticator, 1Password, Bitwarden, Authy,
// Aegis, and any RFC 6238 SHA-1 6-digit 30-second authenticator app.

import crypto from 'node:crypto';

const B32_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const RECOVERY_ALPHA = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // excludes 0/O/1/I/L

export const TOTP_PERIOD = 30;
export const TOTP_DIGITS = 6;

/** Encode a Buffer into an RFC 4648 Base32 string (unpadded). */
export function base32Encode(buf) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  let out = '';
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32_ALPHA[(value >>> bits) & 31];
    }
  }
  if (bits > 0) out += B32_ALPHA[(value << (5 - bits)) & 31];
  return out;
}

/** Decode an RFC 4648 Base32 string (case/space/hyphen-insensitive) into a Buffer. */
export function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[\s=-]+/g, '');
  if (!clean) throw new Error('Empty Base32 secret.');
  const out = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const idx = B32_ALPHA.indexOf(ch);
    if (idx < 0) throw new Error(`Invalid Base32 character: ${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

/** Generate a fresh 160-bit Base32 TOTP secret (32 chars). */
export function generateTotpSecret(bytes = 20) {
  return base32Encode(crypto.randomBytes(bytes));
}

/** Format a Base32 secret into readable 4-character groups for manual entry. */
export function formatSecret(secret) {
  return String(secret || '').toUpperCase().replace(/[^A-Z2-7]/g, '').replace(/(.{4})(?=.)/g, '$1 ');
}

/** Compute an RFC 4226 / RFC 6238 HOTP/TOTP code for a specific time counter. */
export function totpAtCounter(secret, counter, digits = TOTP_DIGITS) {
  const key = base32Decode(secret);
  const msg = Buffer.alloc(8);
  const hi = Math.floor(counter / 0x100000000);
  const lo = counter >>> 0;
  msg.writeUInt32BE(hi, 0);
  msg.writeUInt32BE(lo, 4);
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin = ((hmac[offset] & 0x7f) << 24)
    | ((hmac[offset + 1] & 0xff) << 16)
    | ((hmac[offset + 2] & 0xff) << 8)
    | (hmac[offset + 3] & 0xff);
  return String(bin % (10 ** digits)).padStart(digits, '0');
}

/** Compute the current TOTP code for a Base32 secret. */
export function totpCode(secret, { nowMs = Date.now(), period = TOTP_PERIOD, digits = TOTP_DIGITS } = {}) {
  const counter = Math.floor(nowMs / 1000 / period);
  return totpAtCounter(secret, counter, digits);
}

/**
 * Verify a 6-digit TOTP code with ±window clock-skew tolerance and replay protection.
 * Returns `{ ok: true, counter }` on match or `{ ok: false }` on mismatch/replay.
 */
export function verifyTotp(secret, input, { nowMs = Date.now(), period = TOTP_PERIOD, digits = TOTP_DIGITS, window = 1, lastCounter = null } = {}) {
  const clean = String(input ?? '').replace(/[\s-]+/g, '');
  if (!new RegExp(`^\\d{${digits}}$`).test(clean)) return { ok: false };
  const inputBuf = Buffer.from(clean, 'utf8');
  const current = Math.floor(nowMs / 1000 / period);
  for (let delta = -window; delta <= window; delta++) {
    const counter = current + delta;
    if (counter < 0) continue;
    if (lastCounter != null && counter <= lastCounter) continue;
    const expected = Buffer.from(totpAtCounter(secret, counter, digits), 'utf8');
    if (expected.length === inputBuf.length && crypto.timingSafeEqual(expected, inputBuf)) {
      return { ok: true, counter };
    }
  }
  return { ok: false };
}

/** Build a standard otpauth://totp/ URI for QR scanning by authenticator apps. */
export function buildOtpauthUri({ secret, issuer = 'Wealth Lens', account = 'Workspace' }) {
  const cleanSecret = String(secret || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  const iss = String(issuer || 'Wealth Lens').trim();
  const acc = String(account || 'Workspace').trim();
  const label = `${encodeURIComponent(iss)}:${encodeURIComponent(acc)}`;
  const params = new URLSearchParams({
    secret: cleanSecret,
    issuer: iss,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** Normalize a recovery code (uppercase, stripped of spaces/hyphens). */
export function normalizeRecoveryCode(code) {
  return String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Generate N single-use recovery codes (each 8 unambiguous characters = 40 bits entropy, formatted XXXX-XXXX). */
export function generateRecoveryCodes(count = 8) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const bytes = crypto.randomBytes(8);
    let raw = '';
    for (let j = 0; j < 8; j++) raw += RECOVERY_ALPHA[bytes[j] % RECOVERY_ALPHA.length];
    out.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
  }
  return out;
}

/** Salted SHA-256 hash of a normalized recovery code. */
export function hashRecoveryCode(code, salt) {
  const norm = normalizeRecoveryCode(code);
  return crypto.createHash('sha256').update(`${salt}:${norm}`).digest('hex');
}

/**
 * Constant-time lookup of a recovery code against stored salted hashes.
 * Returns matching index (>= 0) or -1.
 */
export function matchRecoveryCode(input, salt, hashes) {
  const norm = normalizeRecoveryCode(input);
  if (norm.length !== 8 || !salt || !Array.isArray(hashes) || !hashes.length) return -1;
  const candidate = Buffer.from(hashRecoveryCode(norm, salt), 'hex');
  let found = -1;
  for (let i = 0; i < hashes.length; i++) {
    try {
      const target = Buffer.from(String(hashes[i]), 'hex');
      if (target.length === candidate.length && crypto.timingSafeEqual(candidate, target) && found < 0) {
        found = i;
      }
    } catch { /* ignore malformed hash */ }
  }
  return found;
}
