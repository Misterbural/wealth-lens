import './people.js';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { test } from 'node:test';

import { accessConfigFromEnv, createAccessVerifier } from '../src/cf-access.js';
import { createAppServer } from '../src/server.js';

const TEAM = 'equipe.cloudflareaccess.com';
const AUD = 'aud-invest';
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const certsFetch = async (url) => {
  assert.equal(url, `https://${TEAM}/cdn-cgi/access/certs`);
  return { ok: true, json: async () => ({ keys: [jwk] }) };
};
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims = {}, { key = privateKey, kid = 'k1', alg = 'RS256' } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg, kid, typ: 'JWT' });
  const body = b64({ iss: `https://${TEAM}`, aud: [AUD], email: 'moi@example.com', iat: now, exp: now + 3600, ...claims });
  return `${head}.${body}.${crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`;
}

test('configuration : activée seulement avec l’équipe et l’AUD', () => {
  assert.equal(accessConfigFromEnv({}), null);
  assert.equal(accessConfigFromEnv({ CF_ACCESS_TEAM_DOMAIN: TEAM }), null);
  assert.deepEqual(accessConfigFromEnv({ CF_ACCESS_TEAM_DOMAIN: `https://${TEAM}/`, CF_ACCESS_AUD: 'a, b', CF_ACCESS_EMAILS: 'Moi@Example.com' }), { teamDomain: TEAM, audiences: ['a', 'b'], mcpAudiences: [], emails: ['moi@example.com'] });
  assert.deepEqual(accessConfigFromEnv({ CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: 'a', CF_ACCESS_MCP_AUD: 'm' }).mcpAudiences, ['m']);
});

test('jeton Cloudflare Access : signature, équipe, application, expiration, adresse', async () => {
  const v = createAccessVerifier({ teamDomain: TEAM, audiences: [AUD], emails: ['moi@example.com'], fetch: certsFetch });
  assert.equal((await v.verify(token())).email, 'moi@example.com');
  const refused = async (t) => assert.rejects(v.verify(t), (e) => e.status === 403);
  await refused(null);
  await refused('pas.un.jeton');
  await refused(token({ aud: ['autre-appli'] }));
  await refused(token({ iss: 'https://autre.cloudflareaccess.com' }));
  await refused(token({ exp: Math.floor(Date.now() / 1000) - 3600 }));
  await refused(token({ email: 'intrus@example.com' }));
  await refused(token({}, { key: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey }));
  await refused(token({}, { alg: 'none' }));
  // Contenu modifié après signature.
  const [h, , s] = token().split('.');
  await refused(`${h}.${b64({ iss: `https://${TEAM}`, aud: [AUD], email: 'moi@example.com', exp: 9e9 })}.${s}`);
});

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path, headers: { Host: `localhost:${port}`, ...headers } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
  });
}

test('serveur : jeton exigé partout sauf widget, lien Android et contrôle de santé', async () => {
  const server = createAppServer({ patrimoineDb: ':memory:', access: { teamDomain: TEAM, audiences: [AUD], emails: [] }, accessFetch: certsFetch });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    assert.equal(await get(port, '/patrimoine'), 403);
    assert.equal(await get(port, '/api/patrimoine'), 403);
    assert.equal(await get(port, '/patrimoine', { 'Cf-Access-Jwt-Assertion': token() }), 200);
    assert.equal(await get(port, '/api/patrimoine', { Cookie: `CF_Authorization=${token()}` }), 200);
    assert.equal(await get(port, '/api/catalog'), 200); // contrôle de santé du script de déploiement
    assert.equal(await get(port, '/healthz'), 200);
    assert.equal(await get(port, '/.well-known/assetlinks.json'), 200);
    assert.notEqual(await get(port, '/api/widget'), 403); // refusé par sa propre clé (400/401), pas par Access
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

function post(port, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: { Host: `localhost:${port}`, 'Content-Type': 'application/json', ...headers } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('serveur MCP : jeton exigé, jeton de l’application MCP limité à /mcp', async () => {
  const MCP = 'aud-mcp';
  const server = createAppServer({ patrimoineDb: ':memory:', fetchQuotes: async () => [], access: { teamDomain: TEAM, audiences: [AUD], mcpAudiences: [MCP], emails: [] }, accessFetch: certsFetch });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
  try {
    assert.equal(await post(port, '/mcp', ping), 403);
    assert.equal(await post(port, '/mcp', ping, { 'Cf-Access-Jwt-Assertion': token({ aud: [MCP] }) }), 200);
    assert.equal(await post(port, '/mcp', ping, { 'Cf-Access-Jwt-Assertion': token() }), 200);
    // Le jeton remis à une IA n'ouvre ni le site ni l'API d'écriture.
    assert.equal(await get(port, '/api/patrimoine', { 'Cf-Access-Jwt-Assertion': token({ aud: [MCP] }) }), 403);
    assert.equal(await post(port, '/api/patrimoine/alice/positions', { value: [] }, { 'Cf-Access-Jwt-Assertion': token({ aud: [MCP] }) }), 403);
    assert.equal(await get(port, '/patrimoine', { 'Cf-Access-Jwt-Assertion': token({ aud: [MCP] }) }), 403);
    assert.equal(await post(port, '/mcp', ping, { 'Cf-Access-Jwt-Assertion': token({ aud: ['autre'] }) }), 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
