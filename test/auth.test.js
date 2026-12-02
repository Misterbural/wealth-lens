import assert from 'node:assert/strict';
import test from 'node:test';

import { createAppServer } from '../src/server.js';
import { describeDevice, hashPassword, isValidPasswordHash, safeNextPath, verifyPassword } from '../src/auth.js';

async function startServer(opts = {}) {
  const server = createAppServer({ patrimoineDb: ':memory:', ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    server,
    base,
    close: () => new Promise((r) => server.close(r)),
  };
}

function cookieFrom(res) {
  const set = res.headers.getSetCookie?.() || [];
  for (const line of set) {
    const m = /^wl_session=([^;]*)/.exec(line);
    if (m) return m[1] ? `wl_session=${m[1]}` : '';
  }
  return null;
}

test('hashPassword / verifyPassword / safeNextPath / describeDevice', () => {
  const h = hashPassword('correct-horse-battery');
  assert.ok(isValidPasswordHash(h));
  assert.equal(verifyPassword('correct-horse-battery', h), true);
  assert.equal(verifyPassword('wrong-password', h), false);
  assert.throws(() => hashPassword('short'), /at least 8/);
  assert.equal(isValidPasswordHash('plain:notahash'), false);

  assert.equal(safeNextPath('/app#budget'), '/app#budget');
  assert.equal(safeNextPath('//evil.com'), '/');
  assert.equal(safeNextPath('/\\evil.com'), '/');
  assert.equal(safeNextPath('/login?next=/'), '/');
  assert.equal(safeNextPath('https://evil.com'), '/');

  assert.equal(describeDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit/605.1.15 Safari/604.1'), 'Safari on iPhone');
  assert.equal(describeDevice('Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0 Safari/537.36'), 'Chrome on Linux');
});

test('HTTP auth lifecycle: DB password, login, brute-force 429, sessions, sliding renewal, widget & MCP coexistence', async () => {
  let clock = Date.parse('2026-12-01T10:00:00Z');
  const { server, base, close } = await startServer({
    authConfig: { password: null, passwordHash: null, disabled: false, sessionDays: 30 },
    authNow: () => clock,
    publicHosts: ['wealth.example.com'],
  });
  try {
    // 1. Open by default, but exposedWithoutAuth is flagged because publicHosts is non-empty without auth.
    const st0 = await (await fetch(`${base}/api/auth/status`)).json();
    assert.equal(st0.enabled, false);
    assert.equal(st0.authenticated, true);
    assert.equal(st0.exposedWithoutAuth, true);

    // Create a profile, a widget key, and an MCP Bearer key while open.
    const created = await (await fetch(`${base}/api/patrimoine/people`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'create', name: 'Alex' }),
    })).json();
    const pid = created.person.id;
    const widgetRes = await (await fetch(`${base}/api/patrimoine/${pid}/widget`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'create' }),
    })).json();
    const mcpKeyRes = await (await fetch(`${base}/api/patrimoine/${pid}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'create-key', name: 'Claude Test' }),
    })).json();

    // 2. Enable password protection from UI -> immediately returns HttpOnly session cookie.
    const setRes = await fetch(`${base}/api/auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0' },
      body: JSON.stringify({ newPassword: 'super-secret-password' }),
    });
    assert.equal(setRes.status, 200);
    const setCookieHeader = setRes.headers.getSetCookie().join('; ');
    assert.match(setCookieHeader, /HttpOnly/i);
    assert.match(setCookieHeader, /SameSite=Lax/i);
    const cookie1 = cookieFrom(setRes);
    assert.ok(cookie1 && cookie1.startsWith('wl_session='));
    const setBody = await setRes.json();
    assert.equal(setBody.status.enabled, true);
    assert.equal(setBody.status.source, 'db');
    assert.equal(setBody.status.exposedWithoutAuth, false);
    assert.equal(setBody.status.sessions.length, 1);

    // 3. Unauthenticated requests are blocked (302 on HTML nav, 401 on API & unauthenticated MCP).
    const htmlHome = await fetch(`${base}/`, { redirect: 'manual' });
    assert.equal(htmlHome.status, 302);
    assert.equal(htmlHome.headers.get('location'), '/login?next=%2F');

    const htmlApp = await fetch(`${base}/app?p=alex`, { redirect: 'manual' });
    assert.equal(htmlApp.status, 302);
    assert.equal(htmlApp.headers.get('location'), '/login?next=%2Fapp%3Fp%3Dalex');

    const apiUnauth = await fetch(`${base}/api/patrimoine`);
    assert.equal(apiUnauth.status, 401);
    assert.equal((await apiUnauth.json()).authRequired, true);

    const mcpUnauth = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(mcpUnauth.status, 401);

    // 4. Exempt machine endpoints still work cleanly without session cookie: /healthz, /login, /api/widget, /mcp with Bearer key.
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
    assert.equal((await fetch(`${base}/login`)).status, 200);
    const widgetOk = await fetch(`${base}/api/widget`, { headers: { 'X-Widget-Key': widgetRes.key } });
    assert.equal(widgetOk.status, 200);
    const mcpOk = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mcpKeyRes.key.token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(mcpOk.status, 200);

    // 5. Authenticated session cookie unlocks API & HTML.
    assert.equal((await fetch(`${base}/api/patrimoine`, { headers: { Cookie: cookie1 } })).status, 200);
    assert.equal((await fetch(`${base}/`, { headers: { Cookie: cookie1 }, redirect: 'manual' })).status, 200);

    // 6. Rate limiting / brute-force lockout on /api/auth/login (from separate IP).
    for (let i = 0; i < 5; i += 1) {
      const bad = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.42' },
        body: JSON.stringify({ password: 'wrong-password' }),
      });
      assert.equal(bad.status, 401);
    }
    const locked = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.42' },
      body: JSON.stringify({ password: 'super-secret-password' }),
    });
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get('retry-after')) >= 1);

    // 7. Second device login + revoke other sessions.
    const login2 = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.7', 'User-Agent': 'Safari iPhone' },
      body: JSON.stringify({ password: 'super-secret-password', remember: true, next: '/app' }),
    });
    assert.equal(login2.status, 200);
    const cookie2 = cookieFrom(login2);
    assert.ok(cookie2 && cookie2 !== cookie1);
    assert.equal((await login2.json()).redirect, '/app');

    // Sliding renewal after 15 hours on cookie2
    clock += 15 * 3600_000;
    const renewedRes = await fetch(`${base}/api/patrimoine`, { headers: { Cookie: cookie2 } });
    assert.equal(renewedRes.status, 200);
    assert.ok(cookieFrom(renewedRes)?.startsWith('wl_session='), 'sliding session renewal emits refreshed Set-Cookie');

    // Revoke other sessions from device 2 -> device 1 is immediately locked out, device 2 stays in.
    const rev = await fetch(`${base}/api/auth/sessions/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({ others: true }),
    });
    assert.equal(rev.status, 200);
    assert.equal((await fetch(`${base}/api/patrimoine`, { headers: { Cookie: cookie1 } })).status, 401);
    assert.equal((await fetch(`${base}/api/patrimoine`, { headers: { Cookie: cookie2 } })).status, 200);

    // 8. Session expiry after 31 days without activity.
    clock += 31 * 86_400_000;
    assert.equal((await fetch(`${base}/api/patrimoine`, { headers: { Cookie: cookie2 } })).status, 401);

    // 9. Re-login and disable password protection (wrong current password rejected, right one succeeds).
    const login3 = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.7' },
      body: JSON.stringify({ password: 'super-secret-password' }),
    });
    const cookie3 = cookieFrom(login3);
    const badDisable = await fetch(`${base}/api/auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie3 },
      body: JSON.stringify({ currentPassword: 'wrong', disable: true }),
    });
    assert.equal(badDisable.status, 401);

    const okDisable = await fetch(`${base}/api/auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie3 },
      body: JSON.stringify({ currentPassword: 'super-secret-password', disable: true }),
    });
    assert.equal(okDisable.status, 200);
    assert.equal((await fetch(`${base}/api/patrimoine`)).status, 200);
  } finally {
    await close();
  }
});

test('Environment-managed WEALTH_LENS_PASSWORD_HASH locks from boot and blocks UI password edits', async () => {
  const hash = hashPassword('env-master-pass-99');
  const { base, close } = await startServer({
    authConfig: { password: null, passwordHash: hash, disabled: false, sessionDays: 14 },
  });
  try {
    assert.equal((await fetch(`${base}/api/patrimoine`)).status, 401);
    const st = await (await fetch(`${base}/api/auth/status`)).json();
    assert.equal(st.enabled, true);
    assert.equal(st.source, 'env');
    assert.equal(st.authenticated, false);
    assert.equal(st.sessionDays, 14);
    assert.equal(st.sessions, undefined, 'unauthenticated /api/auth/status does not leak session list');

    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'env-master-pass-99' }),
    });
    assert.equal(login.status, 200);
    const cookie = cookieFrom(login);

    // Attempting to change or disable env-managed password from UI returns 400.
    const editRes = await fetch(`${base}/api/auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ currentPassword: 'env-master-pass-99', newPassword: 'another-password' }),
    });
    assert.equal(editRes.status, 400);

    // Logout clears session cleanly.
    const out = await fetch(`${base}/api/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({}),
    });
    assert.equal(out.status, 200);
    assert.equal((await fetch(`${base}/api/patrimoine`, { headers: { Cookie: cookie } })).status, 401);
  } finally {
    await close();
  }
});

test('WEALTH_LENS_AUTH=none silences exposedWithoutAuth warning for external SSO setups', async () => {
  const { base, close } = await startServer({
    authConfig: { password: null, passwordHash: null, disabled: true, sessionDays: 30 },
    publicHosts: ['wealth.example.com'],
  });
  try {
    const st = await (await fetch(`${base}/api/auth/status`)).json();
    assert.equal(st.enabled, false);
    assert.equal(st.exposedWithoutAuth, false);
  } finally {
    await close();
  }
});

test('CLI `node src/cli.js hash-password` generates verifiable scrypt hash and rejects short passwords', async () => {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, ['src/cli.js', 'hash-password', 'my-strong-selfhosted-pass'], { encoding: 'utf8' }).trim();
  assert.ok(isValidPasswordHash(out), `expected valid scrypt hash, got: ${out}`);
  assert.equal(verifyPassword('my-strong-selfhosted-pass', out), true);
  assert.equal(verifyPassword('wrong-pass', out), false);
  assert.throws(() => execFileSync(process.execPath, ['src/cli.js', 'hash-password', 'short'], { stdio: 'pipe' }));
});
