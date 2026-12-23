import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

import { createAppServer } from '../src/server.js';
import { isValidRedirectUri } from '../src/oauth-mcp.js';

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
  for (const line of res.headers.getSetCookie?.() || []) {
    const m = /^wl_session=([^;]*)/.exec(line);
    if (m && m[1]) return `wl_session=${m[1]}`;
  }
  return null;
}

function makePkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function extractCsrf(html) {
  const m = /name="csrf" value="([^"]+)"/.exec(html);
  assert.ok(m, 'consent page must include hidden csrf token');
  return m[1];
}

test('isValidRedirectUri accepts https and loopback http, rejects unsafe URLs', () => {
  assert.equal(isValidRedirectUri('https://claude.ai/api/mcp/auth_callback'), true);
  assert.equal(isValidRedirectUri('http://127.0.0.1:4321/callback'), true);
  assert.equal(isValidRedirectUri('http://localhost:8080/cb'), true);
  assert.equal(isValidRedirectUri('http://evil.example.com/cb'), false);
  assert.equal(isValidRedirectUri('https://claude.ai/cb#frag'), false);
  assert.equal(isValidRedirectUri('javascript:alert(1)'), false);
});

test('OAuth 2.1 + PKCE + DCR end-to-end with Claude.ai flow, /mcp tools, refresh rotation, theft protection & Settings revoke', async () => {
  let clock = Date.parse('2026-12-01T12:00:00Z');
  const { server, base, close } = await startServer({
    authConfig: { password: 'master-oauth-password', passwordHash: null, disabled: false, sessionDays: 30 },
    authNow: () => clock,
    mcpWriteConfig: { enabled: true, rawEnabled: true, scopes: ['suivi:write'], writeLimit: 60 },
  });
  try {
    // Seed profile Alex directly in SQLite store
    const store = await server.patrimoineStore();
    store.createPerson({ name: 'Alex' });
    const pid = store.defaultPerson();

    // 1. Unauthenticated POST /mcp returns 401 with RFC 9728 WWW-Authenticate header
    const unauthMcp = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(unauthMcp.status, 401);
    const wwwAuth = unauthMcp.headers.get('www-authenticate') || '';
    assert.match(wwwAuth, /Bearer/i);
    assert.match(wwwAuth, /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource"/);

    // 2. Discovery metadata endpoints (with cross-origin Origin: https://claude.ai + CORS preflight)
    const preflight = await fetch(`${base}/.well-known/oauth-authorization-server`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://claude.ai' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://claude.ai');

    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource`, { headers: { Origin: 'https://claude.ai' } })).json();
    assert.equal(prm.resource, `${base}/mcp`);
    assert.deepEqual(prm.authorization_servers, [base]);

    const prmSub = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    assert.equal(prmSub.resource, `${base}/mcp`);

    const asm = await (await fetch(`${base}/.well-known/oauth-authorization-server`, { headers: { Origin: 'https://claude.ai' } })).json();
    assert.equal(asm.issuer, base);
    assert.equal(asm.authorization_endpoint, `${base}/oauth/authorize`);
    assert.equal(asm.token_endpoint, `${base}/oauth/token`);
    assert.equal(asm.registration_endpoint, `${base}/oauth/register`);
    assert.deepEqual(asm.code_challenge_methods_supported, ['S256']);

    // 3. Dynamic Client Registration (RFC 7591)
    const badDcr = await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://claude.ai' },
      body: JSON.stringify({ client_name: 'Bad', redirect_uris: ['http://evil.example.com/cb'] }),
    });
    assert.equal(badDcr.status, 400);
    assert.equal((await badDcr.json()).error, 'invalid_redirect_uri');

    const dcrRes = await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://claude.ai' },
      body: JSON.stringify({
        client_name: 'Claude.ai',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        token_endpoint_auth_method: 'none',
      }),
    });
    assert.equal(dcrRes.status, 201);
    const client = await dcrRes.json();
    assert.ok(client.client_id.startsWith('wlc_'));

    // 4. Unauthenticated GET /oauth/authorize redirects to /login preserving OAuth query params
    const pkce = makePkce();
    const authUrl = new URL(`${base}/oauth/authorize`);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', client.client_id);
    authUrl.searchParams.set('redirect_uri', 'https://claude.ai/api/mcp/auth_callback');
    authUrl.searchParams.set('code_challenge', pkce.challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', 'xyz-state-123');
    authUrl.searchParams.set('scope', 'mcp:read suivi:write');

    const unauthAuthorize = await fetch(authUrl, { redirect: 'manual' });
    assert.equal(unauthAuthorize.status, 302);
    assert.match(unauthAuthorize.headers.get('location') || '', /^\/login\?next=%2Foauth%2Fauthorize/);

    // 5. Log in with master password to obtain wl_session cookie
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'master-oauth-password' }),
    });
    assert.equal(loginRes.status, 200);
    const sessionCookie = cookieFrom(loginRes);
    assert.ok(sessionCookie);

    // 6. Authenticated GET /oauth/authorize renders consent screen with client name, profile & CSRF
    const consentRes = await fetch(authUrl, { headers: { Cookie: sessionCookie } });
    assert.equal(consentRes.status, 200);
    const consentHtml = await consentRes.text();
    assert.match(consentHtml, /Claude\.ai/);
    assert.match(consentHtml, /Alex/);
    assert.match(consentHtml, /suivi:write/);
    const csrf = extractCsrf(consentHtml);

    // Test Deny flow first on a separate request
    const denyConsent = await fetch(authUrl, { headers: { Cookie: sessionCookie } });
    const denyCsrf = extractCsrf(await denyConsent.text());
    const denyForm = new URLSearchParams({
      csrf: denyCsrf,
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
      state: 'xyz-state-123',
      decision: 'deny',
    });
    const denyRes = await fetch(`${base}/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: sessionCookie },
      body: denyForm,
      redirect: 'manual',
    });
    assert.equal(denyRes.status, 302);
    const denyRedirect = new URL(denyRes.headers.get('location'));
    assert.equal(denyRedirect.searchParams.get('error'), 'access_denied');
    assert.equal(denyRedirect.searchParams.get('state'), 'xyz-state-123');

    // 7. Approve consent (form-urlencoded POST) -> receives authorization code
    const approveForm = new URLSearchParams({
      csrf,
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
      state: 'xyz-state-123',
      person: pid,
      write_scope: 'suivi:write',
      decision: 'approve',
    });
    const approveRes = await fetch(`${base}/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: sessionCookie },
      body: approveForm,
      redirect: 'manual',
    });
    assert.equal(approveRes.status, 302);
    const cbUrl = new URL(approveRes.headers.get('location'));
    assert.equal(cbUrl.origin + cbUrl.pathname, 'https://claude.ai/api/mcp/auth_callback');
    assert.equal(cbUrl.searchParams.get('state'), 'xyz-state-123');
    const code = cbUrl.searchParams.get('code');
    assert.ok(code && code.startsWith('wla_'));

    // 8. Token exchange: wrong PKCE verifier is rejected
    const badVerifier = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://claude.ai' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: client.client_id,
        redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
        code,
        code_verifier: 'invalid-verifier-that-is-at-least-43-characters-long-0000',
      }),
    });
    assert.equal(badVerifier.status, 400);
    assert.equal((await badVerifier.json()).error, 'invalid_grant');

    // 9. Valid PKCE token exchange (form-urlencoded, cross-origin) -> wlo_ access token + wlr_ refresh token
    const tokRes = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://claude.ai' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: client.client_id,
        redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
        code,
        code_verifier: pkce.verifier,
      }),
    });
    assert.equal(tokRes.status, 200);
    const tok = await tokRes.json();
    assert.equal(tok.token_type, 'Bearer');
    assert.equal(tok.expires_in, 3600);
    assert.ok(tok.access_token.startsWith('wlo_'));
    assert.ok(tok.refresh_token.startsWith('wlr_'));

    // 10. OAuth access token works on POST /mcp (with cross-origin Origin: https://claude.ai)
    const mcpInit = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://claude.ai',
        Authorization: `Bearer ${tok.access_token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(mcpInit.status, 200);
    assert.equal(mcpInit.headers.get('access-control-allow-origin'), 'https://claude.ai');
    assert.ok((await mcpInit.json()).result.serverInfo);

    // OAuth token is strictly rejected on non-/mcp API routes (403)
    const leakTry = await fetch(`${base}/api/patrimoine`, {
      headers: { Authorization: `Bearer ${tok.access_token}` },
    });
    assert.equal(leakTry.status, 403);

    // 11. Refresh token rotation works and invalidates previous refresh token
    const refRes = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: client.client_id,
        refresh_token: tok.refresh_token,
      }),
    });
    assert.equal(refRes.status, 200);
    const tok2 = await refRes.json();
    assert.notEqual(tok2.access_token, tok.access_token);
    assert.notEqual(tok2.refresh_token, tok.refresh_token);

    // Settings -> AI Access (MCP) lists the active OAuth 2.1 grant
    const mcpStatus = await (await fetch(`${base}/api/patrimoine/${pid}/mcp`, { headers: { Cookie: sessionCookie } })).json();
    assert.equal(mcpStatus.oauthGrants.length, 1);
    assert.equal(mcpStatus.oauthGrants[0].clientName, 'Claude.ai');

    // New access token works on /mcp
    const mcpList = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok2.access_token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    assert.equal(mcpList.status, 200);
    assert.ok((await mcpList.json()).result.tools.length > 5);

    // 12. Revoking the OAuth grant from Settings immediately locks out the access token on /mcp
    const revRes = await fetch(`${base}/api/patrimoine/${pid}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ op: 'revoke-oauth', familyId: mcpStatus.oauthGrants[0].familyId }),
    });
    assert.equal(revRes.status, 200);
    assert.equal((await revRes.json()).oauthGrants.length, 0);

    const afterRevoke = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok2.access_token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }),
    });
    assert.equal(afterRevoke.status, 401);
    assert.match(afterRevoke.headers.get('www-authenticate') || '', /error="invalid_token"/);
  } finally {
    await close();
  }
});

test('OAuth 2.1 refresh-token replay triggers family revocation and RFC 7009 /oauth/revoke works', async () => {
  const { server, base, close } = await startServer({
    authConfig: { password: null, passwordHash: null, disabled: false, sessionDays: 30 },
  });
  try {
    const store = await server.patrimoineStore();
    store.createPerson({ name: 'Sam' });
    const pid = store.defaultPerson();

    const client = await (await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'ChatGPT', redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'] }),
    })).json();

    const pkce = makePkce();
    const authUrl = `${base}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent(client.redirect_uris[0])}&code_challenge=${pkce.challenge}&code_challenge_method=S256`;
    const csrf = extractCsrf(await (await fetch(authUrl)).text());

    const approveRes = await fetch(`${base}/oauth/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        csrf,
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: client.redirect_uris[0],
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        person: pid,
        decision: 'approve',
      }),
      redirect: 'manual',
    });
    const code = new URL(approveRes.headers.get('location')).searchParams.get('code');

    const t1 = await (await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: client.client_id,
        redirect_uri: client.redirect_uris[0],
        code,
        code_verifier: pkce.verifier,
      }),
    })).json();

    // Rotate once -> t2
    const t2 = await (await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: client.client_id,
        refresh_token: t1.refresh_token,
      }),
    })).json();
    assert.ok(t2.access_token.startsWith('wlo_'));

    // Replaying t1.refresh_token (theft detection) revokes the entire family including t2.access_token!
    const replay = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: client.client_id,
        refresh_token: t1.refresh_token,
      }),
    });
    assert.equal(replay.status, 400);
    assert.equal((await replay.json()).error, 'invalid_grant');

    const t2Use = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t2.access_token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(t2Use.status, 401);

    // RFC 7009 /oauth/revoke always returns 200
    const rev = await fetch(`${base}/oauth/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: t2.refresh_token }),
    });
    assert.equal(rev.status, 200);
  } finally {
    await close();
  }
});

test('Dynamic registration: size limits, and a flood never evicts a client the owner authorized', async () => {
  const { openStore } = await import('../src/patrimoine-store.js');
  const { openOAuthMcp } = await import('../src/oauth-mcp.js');
  const store = await openStore(':memory:');
  let clock = Date.parse('2026-12-01T12:00:00Z');
  const oauth = openOAuthMcp(store, { now: () => clock });
  const redirectUri = 'https://claude.ai/api/mcp/auth_callback';
  assert.throws(() => oauth.registerClient({ redirect_uris: [`https://claude.ai/${'x'.repeat(2000)}`] }), /redirect_uris/);

  store.createPerson({ name: 'Alex' });
  const { client_id: clientId } = oauth.registerClient({ client_name: 'Claude', redirect_uris: [redirectUri] });
  const { client_id: unused } = oauth.registerClient({ client_name: 'Never authorized', redirect_uris: [redirectUri] });
  const { verifier, challenge } = makePkce();
  const params = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: 'S256' });
  params.set('csrf', extractCsrf(await oauth.renderConsentPage(params)));
  params.set('decision', 'approve');
  const code = new URL(await oauth.handleConsentDecision(params)).searchParams.get('code');
  const flood = () => {
    for (let i = 0; i < 250; i++) {
      clock += 1000;
      oauth.registerClient({ redirect_uris: ['https://flood.example/cb'] }, `ip-${i}`);
    }
  };
  // Code issued but not exchanged yet, then tokens issued: the client survives both.
  const count = () => store.db.prepare('SELECT COUNT(*) AS n FROM oauth_clients').get().n;
  flood();
  clock -= 250 * 1000;
  const tokens = oauth.exchangeToken({}, { grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirectUri, code, code_verifier: verifier });
  clock += 3600_000;
  flood();
  assert.match(oauth.exchangeToken({}, { grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token }).access_token, /^wlo_/);
  assert.throws(() => oauth.exchangeToken({}, { grant_type: 'refresh_token', client_id: unused, refresh_token: 'x' }), /Unknown OAuth client_id/);
  assert.equal(count(), 201);
  store.close();
});
