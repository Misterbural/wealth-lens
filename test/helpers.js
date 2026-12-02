import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { cleanHoldings } from '../src/normalize.js';
import { parsePayload } from '../src/parsing.js';

export const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

export const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name));

export const parseFixture = (name) => parsePayload(fixture(name), { filename: name });

export async function holdings(name) {
  return cleanHoldings(await parseFixture(name)).holdings;
}

/**
 * Remplace fetch par un serveur factice : `routes` associe un morceau d'URL à un
 * fichier de test (ou à une fonction (url, init) => { status, body, type }).
 */
export function mockFetch(t, routes) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const match = Object.entries(routes).find(([part]) => String(url).includes(part));
    if (!match) return new Response('not found', { status: 404 });
    const target = match[1];
    const res = typeof target === 'function' ? target(String(url), init) : { body: fixture(target) };
    return new Response(res.body, { status: res.status || 200, headers: { 'content-type': res.type || '' } });
  });
  return calls;
}
