// Garde-fous du serveur : requêtes illisibles, redirections, appareils connus, révocations,
// en-têtes de sécurité, logos importés et adresses sortantes.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { safeNextPath } from '../src/auth.js';
import { openCustomLogos } from '../src/custom-logos.js';
import { assertPublicUrl, isPrivateAddress, isPrivateHost } from '../src/net-guard.js';
import { inlineScripts } from '../src/security-headers.js';
import { createAppServer } from '../src/server.js';
import { fetchRaw } from '../src/sources.js';

const PASSWORD = 'strong-master-password';
const updatesOptions = { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } };

async function start(opts = {}) {
  const server = createAppServer({ patrimoineDb: ':memory:', updatesOptions, ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  return {
    server,
    port,
    base,
    post: (url, body, headers = {}) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }),
    close: () => new Promise((r) => server.close(r)),
  };
}
const envAuth = { password: PASSWORD, passwordHash: null, disabled: false, sessionDays: 30, trustProxy: 'proxy' };
const dbAuth = { ...envAuth, password: null };

/** Cookies posés par une réponse, sous la forme d'un en-tête Cookie. */
const cookies = (res, name = '') => res.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => c.startsWith(name)).join('; ');

/** Première ligne de la réponse à une requête HTTP écrite telle quelle. */
const raw = (port, target) => new Promise((resolve, reject) => {
  let out = '';
  const s = net.connect(port, '127.0.0.1', () => s.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`));
  s.on('data', (d) => { out += d; });
  s.on('end', () => resolve(out.split('\r\n')[0]));
  s.on('error', reject);
});

test('Requêtes inhabituelles : une réponse à chaque fois, et le serveur continue', async () => {
  const { port, base, close } = await start({ authConfig: envAuth });
  try {
    for (const target of ['//', '///', '/\\', '//[', 'http://[', '*', 'http://localhost:99999/', '/%E0%A4%A', '/logos/custom/%']) {
      assert.match(await raw(port, target), /^HTTP\/1\.1 4\d\d /, target);
    }
    assert.equal(await raw(port, 'http://localhost/healthz'), 'HTTP/1.1 200 OK', 'forme absolue acceptée');
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
  } finally {
    await close();
  }
});

test('safeNextPath : toujours un chemin de ce serveur', () => {
  for (const ok of ['/', '/app?p=alex#budget', '/oauth/authorize?redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb&state=a%20b']) assert.equal(safeNextPath(ok), ok);
  for (const bad of ['/\t/example.org/', '/\n/example.org', '/\r//example.org', '/.//example.org', '/a\\b', '/x/../login?next=/', 'app', '', null]) {
    assert.equal(safeNextPath(bad), '/', JSON.stringify(bad));
  }
});

test('Appareil déjà connecté : les échecs des autres ne le bloquent pas, il garde sa propre limite', async () => {
  const { post, close } = await start({ authConfig: envAuth, authNow: () => Date.parse('2026-12-01T10:00:00Z') });
  try {
    const first = await post('/api/auth/login', { password: PASSWORD });
    const device = cookies(first, 'wl_device=');
    assert.ok(device);
    assert.match(first.headers.getSetCookie().find((c) => c.startsWith('wl_device=')), /HttpOnly.*SameSite=Lax.*Max-Age=\d+/);
    assert.equal((await fetch(new URL('/api/patrimoine', first.url), { headers: { Cookie: device } })).status, 401, 'le cookie d’appareil ne donne aucun accès');

    for (let i = 1; i <= 25; i++) await post('/api/auth/login', { password: 'wrong-password' }, { 'X-Forwarded-For': `203.0.113.${i}` });
    const login = (password, headers) => post('/api/auth/login', { password }, { 'X-Forwarded-For': '198.51.100.9', ...headers }).then((r) => r.status);
    assert.equal(await login(PASSWORD), 429, 'inconnu : bloqué');
    assert.equal(await login(PASSWORD, { Cookie: 'wl_device=invented' }), 429, 'cookie inventé : bloqué');
    assert.equal(await login(PASSWORD, { Cookie: device }), 200, 'appareil connu : accepté');
    for (let i = 0; i < 5; i++) assert.equal(await login('wrong-password', { Cookie: device }), 401);
    assert.equal(await login(PASSWORD, { Cookie: device }), 429, 'appareil connu : limité après 5 échecs');
  } finally {
    await close();
  }
});

test('Une session ouverte avant la mise à jour reçoit le cookie d’appareil en ouvrant une page', async () => {
  const { base, post, close } = await start({ authConfig: envAuth });
  try {
    const session = cookies(await post('/api/auth/login', { password: PASSWORD }), 'wl_session=');
    const page = await fetch(`${base}/`, { headers: { Cookie: session } });
    const device = cookies(page, 'wl_device=');
    assert.ok(device);
    assert.equal(cookies(await fetch(`${base}/`, { headers: { Cookie: `${session}; ${device}` } })), '', 'une seule fois');
  } finally {
    await close();
  }
});

test('2FA : le mot de passe est demandé avant de créer ou de remplacer le second facteur', async () => {
  const { base, post, close } = await start({ authConfig: envAuth });
  try {
    const Cookie = cookies(await post('/api/auth/login', { password: PASSWORD }));
    assert.equal((await post('/api/auth/totp/setup', {}, { Cookie })).status, 401);
    assert.equal((await post('/api/auth/totp/setup', { currentPassword: 'nope' }, { Cookie })).status, 401);
    assert.equal((await post('/api/auth/totp/setup', { currentPassword: PASSWORD }, { Cookie })).status, 200);
    const anonymous = await (await fetch(`${base}/api/auth/status`)).json();
    assert.equal('totpEnabled' in anonymous, false, 'état de la 2FA non publié');
    const signedIn = await (await fetch(`${base}/api/auth/status`, { headers: { Cookie } })).json();
    assert.equal(signedIn.totpEnabled, false);
  } finally {
    await close();
  }
});

test('Changer le mot de passe déconnecte les clients IA et les widgets, sauf demande contraire', async () => {
  const { server, base, post, close } = await start({ authConfig: dbAuth });
  try {
    const { person } = await (await post('/api/patrimoine/people', { op: 'create', name: 'Alex' })).json();
    const mcp = (token) => post('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { Authorization: `Bearer ${token}` }).then((r) => r.status);
    const widget = (key) => fetch(`${base}/api/widget`, { headers: { 'X-Widget-Key': key } }).then((r) => r.status);
    const { key: widgetKey } = await (await post(`/api/patrimoine/${person.id}/widget`, { op: 'create' })).json();
    const { key } = await (await post(`/api/patrimoine/${person.id}/mcp`, { op: 'create-key', name: 'Test' })).json();
    const db = (await server.patrimoineStore()).db;
    await server.patrimoineOAuth();
    db.prepare(`INSERT INTO oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES ('c', 'C', '[]', '2026-12-01')`).run();
    db.prepare(`INSERT INTO oauth_tokens (family_id, client_id, client_name, person, scopes, resource, access_prefix, access_hash, refresh_hash, created_at, access_expires_at, refresh_expires_at)
      VALUES ('f', 'c', 'C', ?, '[]', '', 'p', 'a', 'r', '2026-12-01', '2099-01-01', '2099-01-01')`).run(person.id);
    const openGrants = () => db.prepare('SELECT COUNT(*) AS n FROM oauth_tokens WHERE revoked_at IS NULL').get().n;

    const set = await post('/api/auth/password', { newPassword: 'first-password' });
    assert.equal((await set.json()).accessRevoked, false, 'premier mot de passe : rien à révoquer');
    let Cookie = cookies(set);
    const kept = await post('/api/auth/password', { currentPassword: 'first-password', newPassword: 'second-password', revokeAccess: false }, { Cookie });
    assert.equal((await kept.json()).accessRevoked, false);
    assert.deepEqual([await mcp(key.token), await widget(widgetKey), openGrants()], [200, 200, 1]);

    Cookie = cookies(kept);
    const changed = await post('/api/auth/password', { currentPassword: 'second-password', newPassword: 'third-password' }, { Cookie });
    assert.equal((await changed.json()).accessRevoked, true);
    assert.equal(await mcp(key.token), 401);
    assert.notEqual(await widget(widgetKey), 200);
    assert.equal(openGrants(), 0);
  } finally {
    await close();
  }
});

test('En-têtes : CSP des pages avec l’empreinte de leurs scripts, HSTS en HTTPS seulement', async () => {
  const { base, post, close } = await start({ authConfig: envAuth });
  try {
    const Cookie = cookies(await post('/api/auth/login', { password: PASSWORD }));
    for (const page of ['/', '/app', '/login']) {
      const res = await fetch(base + page, { headers: { Cookie } });
      const csp = res.headers.get('content-security-policy');
      const scripts = inlineScripts(await res.text());
      assert.ok(scripts.length, page);
      for (const s of scripts) assert.ok(csp.includes(`'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`), page);
      assert.doesNotMatch(csp.split('; ').find((d) => d.startsWith('script-src')), /unsafe|https?:|\*/);
      const cached = await fetch(base + page, { headers: { Cookie, 'If-None-Match': res.headers.get('etag') } });
      assert.equal(cached.status, 304);
      assert.equal(cached.headers.get('content-security-policy'), csp);
    }
    assert.equal((await fetch(`${base}/healthz`)).headers.get('strict-transport-security'), null);
    assert.equal((await fetch(`${base}/healthz`, { headers: { 'X-Forwarded-Proto': 'https' } })).headers.get('strict-transport-security'), null, 'jamais sur localhost');
  } finally {
    await close();
  }
});

test('Logos importés : contenu actif retiré ou refusé, et servis sans droit d’exécution', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-logos-'));
  const logos = openCustomLogos(dir);
  const save = (svg) => {
    const { file } = logos.save({ name: 'x', dataUrl: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` });
    return logos.read(file).body.toString('utf8');
  };
  const svg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${inner}</svg>`;
  const plain = svg('<style>.a{fill:red}</style><path class="a" d="M0 0h10v10z"/><text>on sale = 3</text>');
  assert.equal(save(plain), plain);
  for (const inner of ['<script>x</script>', '<script href="x"/>', '<scr<script></script>ipt>x</script>', '<circle/onload="x" r="1"/>', '<circle r="1"onload=x />', '<s:script xmlns:s="http://www.w3.org/2000/svg">x</s:script>', '<a href="javascript:x"><path/></a>', '<foreignObject><p/></foreignObject>', '<script>x']) {
    let out = '';
    try {
      out = save(svg(inner));
    } catch (e) {
      assert.match(e.message, /contains scripts/);
    }
    assert.doesNotMatch(out, /script|onload|foreignObject/i, inner);
  }
  const { base, close } = await start({ dataDir: dir });
  try {
    save(plain);
    const csp = (await fetch(`${base}/logos/custom/x.svg`)).headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'.*sandbox/);
  } finally {
    await close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Adresses sortantes : hôtes publics uniquement, y compris après résolution et redirection', async (t) => {
  for (const h of ['localhost', 'localhost.', 'db', 'nas.local', 'a.internal', '127.1', '2130706433', '10.1.2.3', '100.64.0.1', '169.254.169.254', '[::]', '[::1]', '[fd00::1]', '[fe80::1]', '[::ffff:127.0.0.1]', '[::ffff:10.0.0.1]', '[64:ff9b::a00:1]']) {
    assert.equal(isPrivateHost(new URL(`https://${h}/`).hostname), true, h);
  }
  for (const h of ['www.ishares.com', 'fda.gov', 'fc-example.com', '8.8.8.8', '172.32.0.1', '[2606:4700::1]', '[::ffff:8.8.8.8]', '[64:ff9b::808:808]']) {
    assert.equal(isPrivateHost(new URL(`https://${h}/`).hostname), false, h);
  }
  assert.equal(isPrivateAddress('fe80::1%eth0'), true);

  const names = { 'inside.example.com': '10.0.0.5', 'fund.example.com': '93.184.216.34' };
  t.mock.method(dns, 'lookup', async (host) => {
    if (!names[host]) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    return [{ address: names[host], family: 4 }];
  });
  await assert.rejects(assertPublicUrl('https://inside.example.com/a.csv'), /public host/);
  await assertPublicUrl('https://fund.example.com/a.csv');
  await assertPublicUrl('https://unknown.example.com/a.csv');

  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(String(url));
    if (String(url).endsWith('/in')) return new Response('', { status: 302, headers: { location: 'https://inside.example.com/a.csv' } });
    if (String(url).endsWith('/loop')) return new Response('', { status: 302, headers: { location: '/loop' } });
    if (String(url).endsWith('/moved')) return new Response('', { status: 301, headers: { location: '/a.csv' } });
    return new Response('Name,Weight\nApple,60\nMicrosoft,40\n', { headers: { 'content-type': 'text/csv' } });
  });
  const get = (p) => fetchRaw({ type: 'http', url: `https://fund.example.com${p}` });
  assert.equal((await get('/moved')).length, 2);
  await assert.rejects(get('/in'), /public host/);
  assert.ok(!calls.some((u) => u.includes('inside')), 'l’adresse interne n’est jamais appelée');
  await assert.rejects(get('/loop'), /redirections/);
});

test('Session fermée : l’appareil ne reçoit plus de notifications, l’appareil en cours les garde', async () => {
  const { server, post, close } = await start({ authConfig: dbAuth, pushSend: async () => {} });
  try {
    await post('/api/patrimoine/people', { op: 'create', name: 'Alex' });
    const person = (await server.patrimoineStore()).defaultPerson();
    let mine = cookies(await post('/api/auth/password', { newPassword: 'first-password' }));
    const login = async (password) => cookies(await post('/api/auth/login', { password }));
    const endpoint = (n) => `https://push.example/${n}`;
    const subscribe = async (n, Cookie) => assert.equal((await post('/api/push/subscribe', { subscription: { endpoint: endpoint(n), keys: { p256dh: 'p', auth: 'a' } }, people: [person] }, { Cookie })).status, 200);
    const db = (await server.patrimoineStore()).db;
    const devices = () => db.prepare('SELECT endpoint FROM push_subscriptions ORDER BY endpoint').all().map((r) => r.endpoint.split('/').at(-1));

    const phone = await login('first-password');
    await subscribe('moi', mine);
    await subscribe('telephone', phone);
    await post('/api/auth/sessions/revoke', { others: true }, { Cookie: mine });
    assert.deepEqual(devices(), ['moi']);

    await subscribe('telephone', await login('first-password'));
    const changed = await post('/api/auth/password', { currentPassword: 'first-password', newPassword: 'second-password', revokeAccess: false }, { Cookie: mine });
    mine = cookies(changed);
    assert.deepEqual(devices(), ['moi']);

    const again = await login('second-password');
    await subscribe('telephone', again);
    await post('/api/auth/logout', {}, { Cookie: again });
    assert.deepEqual(devices(), ['moi']);
    await post('/api/auth/sessions/revoke', { all: true }, { Cookie: mine });
    assert.deepEqual(devices(), []);
  } finally {
    await close();
  }
});

test('Avant connexion : envois volumineux refusés, sans toucher aux envois une fois connecté', async () => {
  const { base, post, close } = await start({ authConfig: envAuth });
  try {
    const big = 'x'.repeat(40 * 1024);
    assert.equal((await post('/api/auth/login', { password: big })).status, 413);
    assert.equal((await post('/api/auth/login/totp', { code: big })).status, 413);
    assert.equal((await post('/oauth/register', { redirect_uris: [`https://claude.ai/${big}`] })).status, 413);
    // Même limite quand la taille n'est pas annoncée.
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(JSON.stringify({ password: big }))); c.close(); } });
    const chunked = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: stream, duplex: 'half' }).then((r) => r.status, () => 'coupé');
    assert.ok([413, 'coupé'].includes(chunked), String(chunked));
    const Cookie = cookies(await post('/api/auth/login', { password: PASSWORD }));
    assert.equal((await post('/api/compute', { portfolio: {}, note: big }, { Cookie })).status !== 413, true);
  } finally {
    await close();
  }
});

test('/mcp sans mot de passe : un en-tête Bearer mal formé ne lève pas le contrôle d’origine', async () => {
  const { port, close } = await start({ authConfig: { ...dbAuth } });
  // node:http : fetch interdirait de choisir l'en-tête Origin.
  const http = await import('node:http');
  const call = (headers) => new Promise((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', path: '/mcp', method: 'POST', headers: { 'Content-Type': 'application/json', ...headers } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }));
  });
  try {
    const Origin = 'https://evil.example';
    assert.equal(await call({ Origin }), 403);
    assert.equal(await call({ Origin, Authorization: 'Bearer x y' }), 403);
    assert.equal(await call({ Origin, Authorization: 'Bearer x' }), 401);
    assert.equal(await call({}), 200);
  } finally {
    await close();
  }
});
