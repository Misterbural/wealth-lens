import './people.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { msciEntry } from '../src/catalog.js';
import { createAppServer } from '../src/server.js';
import { fetchHoldings } from '../src/sources.js';

async function withServer(fn) {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await fn(server.address().port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

// Requête brute : fetch ne permet pas de forger les en-têtes Host / Origin.
function request(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('page locale : accès normal (GET et POST JSON de la même origine)', async () => {
  await withServer(async (port) => {
    const home = await request(port, { headers: { Host: `localhost:${port}` } });
    assert.equal(home.status, 200); // Wealth Lens desktop app served directly at /
    assert.match(home.body, /<title>Wealth Lens/);
    const legacy = await request(port, { path: '/patrimoine', headers: { Host: `localhost:${port}` } });
    assert.equal(legacy.status, 200);
    // Standalone pages removed in Wealth Lens single-app edition.
    for (const gone of ['/portefeuille', '/comparer', '/rebalancements']) {
      assert.equal((await request(port, { path: gone, headers: { Host: `localhost:${port}` } })).status, 404, gone);
    }
    const catalog = await request(port, { path: '/api/catalog', headers: { Host: `127.0.0.1:${port}` } });
    assert.equal(catalog.status, 200);
    assert.ok(JSON.parse(catalog.body).indices.length > 0);
    const compute = await request(port, {
      method: 'POST',
      path: '/api/compute',
      headers: { Host: `localhost:${port}`, Origin: `http://localhost:${port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ positions: [] }),
    });
    assert.equal(compute.status, 400);
    assert.match(JSON.parse(compute.body).error, /montant|amount/i);
  });
});

test('fichiers statiques : ETag et réponse 304 si la copie du navigateur est à jour', async () => {
  await withServer(async (port) => {
    const Host = `localhost:${port}`;
    const first = await request(port, { path: '/patrimoine.js', headers: { Host } });
    assert.equal(first.status, 200);
    assert.ok(first.body.length > 0);
    // « private » : sans lui, Cloudflare remplace no-cache par 4 h de cache dans le navigateur.
    assert.equal(first.headers['cache-control'], 'private, no-cache');
    const etag = first.headers.etag;
    assert.match(etag, /^"[0-9a-z]+-[0-9a-z]+"$/);
    const again = await request(port, { path: '/patrimoine.js', headers: { Host, 'If-None-Match': etag } });
    assert.equal(again.status, 304);
    assert.equal(again.body, '');
    // ETag affaibli par un proxy qui compresse (Cloudflare) : toujours reconnu.
    assert.equal((await request(port, { path: '/patrimoine.js', headers: { Host, 'If-None-Match': `W/${etag}` } })).status, 304);
    assert.equal((await request(port, { path: '/patrimoine.js', headers: { Host, 'If-None-Match': '"autre"' } })).status, 200);
    // Les réponses d'API restent sans cache.
    assert.equal((await request(port, { path: '/api/catalog', headers: { Host } })).headers['cache-control'], 'no-store');
  });
});

test('refuse un en-tête Host non local (DNS rebinding)', async () => {
  await withServer(async (port) => {
    const r = await request(port, { path: '/api/catalog', headers: { Host: `evil.example:${port}` } });
    assert.equal(r.status, 403);
  });
});

test('refuse une requête envoyée depuis un autre site', async () => {
  await withServer(async (port) => {
    const r = await request(port, {
      method: 'POST',
      path: '/api/compute',
      headers: { Host: `localhost:${port}`, Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'amount', positions: [] }),
    });
    assert.equal(r.status, 403);
  });
});

test('refuse un POST qui n’est pas du JSON (formulaire « simple » d’un autre site)', async () => {
  await withServer(async (port) => {
    const r = await request(port, {
      method: 'POST',
      path: '/api/compute',
      headers: { Host: `localhost:${port}`, 'Content-Type': 'text/plain' },
      body: '{"mode":"amount"}',
    });
    assert.equal(r.status, 415);
  });
});

test('refuse de démarrer sur une adresse autre que locale', () => {
  const server = fileURLToPath(new URL('../src/server.js', import.meta.url));
  const run = spawnSync(process.execPath, [server], { env: { ...process.env, HOST: '0.0.0.0', PORT: '0', ALLOW_NON_LOOPBACK: '' }, encoding: 'utf8', timeout: 10_000 });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /ALLOW_NON_LOOPBACK/);
});

test('codes MSCI : chiffres uniquement', async () => {
  assert.equal(msciEntry(' 703755 ').sources[0].index_code, '703755');
  for (const bad of ['', 'abc', '892400&variant=X', '../1', '12']) assert.throws(() => msciEntry(bad), /invalide/, bad);
  await assert.rejects(
    fetchHoldings([{ type: 'msci', index_code: '1&x=2' }]),
    /Code MSCI invalide/,
  );
});
