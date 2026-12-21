import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { clientIp, isPrivateOrLoopbackIp, resolveTrustProxy } from '../src/auth.js';
import { encodeQr, renderQrSvg } from '../src/qr.js';
import { createAppServer } from '../src/server.js';
import {
  base32Decode,
  base32Encode,
  buildOtpauthUri,
  formatSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  matchRecoveryCode,
  totpAtCounter,
  totpCode,
  verifyTotp,
} from '../src/totp.js';

function cookieFrom(res) {
  const set = res.headers.getSetCookie?.() || [];
  for (const line of set) {
    const m = /^wl_session=([^;]*)/.exec(line);
    if (m) return m[1] ? `wl_session=${m[1]}` : '';
  }
  return null;
}

test('RFC 6238 TOTP vectors, Base32, clock-skew window, replay protection, recovery codes, and QR SVG encoder', () => {
  // Base32 round-trip.
  const raw = Buffer.from('12345678901234567890', 'ascii');
  const sec = base32Encode(raw);
  assert.equal(sec, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(base32Decode(formatSecret(sec).toLowerCase()), raw);

  // Official RFC 6238 Appendix B SHA-1 test vectors (6 digits).
  const vectors = [
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ];
  for (const [ts, expected] of vectors) {
    assert.equal(totpAtCounter(sec, Math.floor(ts / 30), 6), expected);
  }

  // ±1 step tolerance & replay protection.
  const nowMs = 1_700_000_015_000;
  const curCode = totpCode(sec, { nowMs });
  const prevCode = totpCode(sec, { nowMs: nowMs - 30_000 });
  const okCur = verifyTotp(sec, curCode, { nowMs });
  assert.equal(okCur.ok, true);
  assert.equal(verifyTotp(sec, prevCode, { nowMs }).ok, true);
  // Replay of same or older counter must be rejected.
  assert.equal(verifyTotp(sec, curCode, { nowMs, lastCounter: okCur.counter }).ok, false);
  assert.equal(verifyTotp(sec, prevCode, { nowMs, lastCounter: okCur.counter }).ok, false);
  assert.equal(verifyTotp(sec, '000000', { nowMs: 1_700_000_015_000 }).ok, false);

  // Recovery codes & constant-time matching.
  const codes = generateRecoveryCodes(8);
  assert.equal(codes.length, 8);
  for (const c of codes) assert.match(c, /^[23456789A-HJ-NP-Z]{4}-[23456789A-HJ-NP-Z]{4}$/);
  const salt = '0123456789abcdef';
  const hashes = codes.map((c) => hashRecoveryCode(c, salt));
  assert.equal(matchRecoveryCode(codes[3].toLowerCase().replace('-', ' '), salt, hashes), 3);
  assert.equal(matchRecoveryCode('AAAA-BBBB', salt, hashes), -1);

  // Zero-dependency ISO 18004 QR Code SVG encoder.
  const freshSec = generateTotpSecret();
  const uri = buildOtpauthUri({ secret: freshSec, account: 'wealth.example.com' });
  assert.match(uri, /^otpauth:\/\/totp\/Wealth%20Lens:wealth\.example\.com\?secret=[A-Z2-7]{32}&issuer=Wealth\+Lens/);
  const qr = encodeQr(uri);
  assert.ok(qr.version >= 6 && qr.version <= 10);
  assert.equal(qr.size, 17 + 4 * qr.version);
  // Top-left 7x7 finder outer border is dark.
  for (let i = 0; i < 7; i++) {
    assert.equal(qr.modules[0][i], 1);
    assert.equal(qr.modules[6][i], 1);
    assert.equal(qr.modules[i][0], 1);
    assert.equal(qr.modules[i][6], 1);
  }
  const svg = renderQrSvg(uri);
  assert.ok(svg.startsWith('<svg ') && svg.includes('fill="#ffffff"') && svg.includes('<path fill="#111111"'));
});

test('Anti-spoof clientIp & trust-proxy modes defeat CF-Connecting-IP and X-Forwarded-For spoofing', () => {
  assert.equal(isPrivateOrLoopbackIp('127.0.0.1'), true);
  assert.equal(isPrivateOrLoopbackIp('::ffff:172.18.0.2'), true);
  assert.equal(isPrivateOrLoopbackIp('192.168.1.50'), true);
  assert.equal(isPrivateOrLoopbackIp('203.0.113.5'), false);

  assert.equal(resolveTrustProxy('auto', {}), 'proxy');
  assert.equal(resolveTrustProxy('auto', { CLOUDFLARE_TUNNEL_TOKEN: 'tok' }), 'cloudflare');
  assert.equal(resolveTrustProxy('none', { CLOUDFLARE_TUNNEL_TOKEN: 'tok' }), 'none');

  // Behind Caddy/Nginx (proxy mode): attacker-forged CF-Connecting-IP is ignored, and rightmost non-private XFF wins.
  const reqCaddy = {
    socket: { remoteAddress: '::ffff:127.0.0.1' },
    headers: {
      'cf-connecting-ip': '1.1.1.1',
      'x-forwarded-for': '9.9.9.9, 203.0.113.42, 10.0.0.5',
    },
  };
  assert.equal(clientIp(reqCaddy, { trustProxy: 'proxy' }), '203.0.113.42');

  // Behind Cloudflare Tunnel (cloudflare mode): CF-Connecting-IP is trusted from private peer.
  assert.equal(clientIp(reqCaddy, { trustProxy: 'cloudflare' }), '1.1.1.1');

  // Direct public peer (not behind loopback/private proxy): ALL proxy headers ignored!
  const reqDirect = {
    socket: { remoteAddress: '198.51.100.88' },
    headers: { 'cf-connecting-ip': '1.1.1.1', 'x-forwarded-for': '2.2.2.2' },
  };
  assert.equal(clientIp(reqDirect, { trustProxy: 'cloudflare' }), '198.51.100.88');
  assert.equal(clientIp(reqDirect, { trustProxy: 'proxy' }), '198.51.100.88');
});

test('Global anti-botnet circuit breaker blocks distributed credential stuffing across distinct IPs', async () => {
  let clock = Date.parse('2026-12-01T10:00:00Z');
  const server = createAppServer({
    patrimoineDb: ':memory:',
    authConfig: { password: 'strong-master-password', passwordHash: null, disabled: false, sessionDays: 30, trustProxy: 'proxy' },
    authNow: () => clock,
    updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // 25 failures from 25 distinct IPs (1 fail per IP — never triggers per-IP 5-fail limit).
    for (let i = 1; i <= 25; i++) {
      const r = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `203.0.113.${i}` },
        body: JSON.stringify({ password: 'wrong-password' }),
      });
      assert.equal(r.status, 401);
    }
    // 26th brand-new IP is immediately blocked by global circuit breaker (HTTP 429 + Retry-After)!
    const blocked = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.200' },
      body: JSON.stringify({ password: 'strong-master-password' }),
    });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) >= 25);

    // After cooldown expires (+31s), legitimate login succeeds.
    clock += 31_000;
    const ok = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.200' },
      body: JSON.stringify({ password: 'strong-master-password' }),
    });
    assert.equal(ok.status, 200);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('Full HTTP 2FA TOTP lifecycle: setup, confirm, 2-step login, replay block, recovery codes, disable, and CLI reset-2fa', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-totp-'));
  const dbPath = path.join(dir, 'wl.db');
  let clock = Date.parse('2026-12-01T12:00:00Z');
  const server = createAppServer({
    patrimoineDb: dbPath,
    dataDir: dir,
    authConfig: { password: 'master-password-2fa', passwordHash: null, disabled: false, sessionDays: 30, trustProxy: 'proxy' },
    authNow: () => clock,
    updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // 1. Sign in with password only (2FA not active yet).
    const login0 = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'master-password-2fa' }),
    });
    assert.equal(login0.status, 200);
    const cookie1 = cookieFrom(login0);
    assert.ok(cookie1);

    // 2. Start 2FA setup -> returns Base32 secret, otpauth URI, and inline SVG QR code.
    const setupRes = await fetch(`${base}/api/auth/totp/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ currentPassword: 'master-password-2fa' }),
    });
    assert.equal(setupRes.status, 200);
    const setup = await setupRes.json();
    assert.match(setup.secret, /^[A-Z2-7]{32}$/);
    assert.ok(setup.uri.startsWith('otpauth://totp/'));
    assert.ok(setup.qrSvg.startsWith('<svg '));

    // 3. Reject wrong confirmation code.
    const badConfirm = await fetch(`${base}/api/auth/totp/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ code: '000000' }),
    });
    assert.equal(badConfirm.status, 400);

    // 4. Confirm with valid 6-digit TOTP code -> enables 2FA and issues 8 recovery codes.
    const code1 = totpCode(setup.secret, { nowMs: clock });
    const confirmRes = await fetch(`${base}/api/auth/totp/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ code: code1 }),
    });
    assert.equal(confirmRes.status, 200);
    const confirm = await confirmRes.json();
    assert.equal(confirm.status.totp.enabled, true);
    assert.equal(confirm.status.totp.recoveryRemaining, 8);
    assert.equal(confirm.recoveryCodes.length, 8);

    // 5. New login step 1: password alone returns totpRequired + challengeToken and NO session cookie!
    const step1 = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.10' },
      body: JSON.stringify({ password: 'master-password-2fa', next: '/app' }),
    });
    assert.equal(step1.status, 200);
    assert.equal(cookieFrom(step1), null);
    const s1 = await step1.json();
    assert.equal(s1.totpRequired, true);
    assert.ok(s1.challengeToken);

    // 6. Replaying the exact same TOTP code used at confirmation must fail (replay protection!).
    const replay = await fetch(`${base}/api/auth/login/totp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.10' },
      body: JSON.stringify({ challengeToken: s1.challengeToken, code: code1 }),
    });
    assert.equal(replay.status, 401);

    // 7. Advance clock 30s -> next TOTP code succeeds and issues HttpOnly session cookie!
    clock += 30_000;
    const code2 = totpCode(setup.secret, { nowMs: clock });
    const step2 = await fetch(`${base}/api/auth/login/totp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.10' },
      body: JSON.stringify({ challengeToken: s1.challengeToken, code: code2, next: '/app' }),
    });
    assert.equal(step2.status, 200);
    const cookie2 = cookieFrom(step2);
    assert.ok(cookie2);
    const s2 = await step2.json();
    assert.equal(s2.redirect, '/app');
    assert.equal(s2.usedRecoveryCode, false);

    // Reusing the consumed challengeToken fails.
    const reuse = await fetch(`${base}/api/auth/login/totp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.10' },
      body: JSON.stringify({ challengeToken: s1.challengeToken, code: code2 }),
    });
    assert.equal(reuse.status, 401);

    // 8. Sign in with a single-use recovery code -> succeeds once, then rejected on reuse.
    const step1b = await (await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.11' },
      body: JSON.stringify({ password: 'master-password-2fa' }),
    })).json();
    const recRes = await fetch(`${base}/api/auth/login/totp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.11' },
      body: JSON.stringify({ challengeToken: step1b.challengeToken, code: confirm.recoveryCodes[0].toLowerCase() }),
    });
    assert.equal(recRes.status, 200);
    const recBody = await recRes.json();
    assert.equal(recBody.usedRecoveryCode, true);
    assert.equal(recBody.recoveryRemaining, 7);

    // Reusing the spent recovery code fails.
    const step1c = await (await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.11' },
      body: JSON.stringify({ password: 'master-password-2fa' }),
    })).json();
    const recAgain = await fetch(`${base}/api/auth/login/totp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.11' },
      body: JSON.stringify({ challengeToken: step1c.challengeToken, code: confirm.recoveryCodes[0] }),
    });
    assert.equal(recAgain.status, 401);

    // 9. Regenerate recovery codes requires valid password and invalidates old codes.
    const regenBad = await fetch(`${base}/api/auth/totp/recovery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({ currentPassword: 'wrong' }),
    });
    assert.equal(regenBad.status, 401);

    const regenOk = await (await fetch(`${base}/api/auth/totp/recovery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({ currentPassword: 'master-password-2fa' }),
    })).json();
    assert.equal(regenOk.recoveryCodes.length, 8);
    assert.equal(regenOk.status.totp.recoveryRemaining, 8);

    // 10. Emergency CLI `node src/cli.js reset-2fa --db <path>` clears 2FA while keeping password active!
    const cliOut = execFileSync(process.execPath, ['src/cli.js', 'reset-2fa', '--db', dbPath], { encoding: 'utf8' });
    assert.match(cliOut, /2FA \(TOTP\) has been disabled/);

    const stAfterReset = await (await fetch(`${base}/api/auth/status`, { headers: { Cookie: cookie2 } })).json();
    assert.equal(stAfterReset.enabled, true);
    assert.equal(stAfterReset.totp.enabled, false);

    // Re-enable briefly & verify /api/auth/totp/disable works via HTTP too.
    const s2Setup = await (await fetch(`${base}/api/auth/totp/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie2 }, body: JSON.stringify({ currentPassword: 'master-password-2fa' }) })).json();
    clock += 30_000;
    await fetch(`${base}/api/auth/totp/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({ code: totpCode(s2Setup.secret, { nowMs: clock }) }),
    });
    const disRes = await fetch(`${base}/api/auth/totp/disable`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({ currentPassword: 'master-password-2fa' }),
    });
    assert.equal(disRes.status, 200);
    assert.equal((await disRes.json()).status.totp.enabled, false);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
