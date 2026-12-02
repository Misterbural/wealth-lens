import './people.js';
import assert from 'node:assert/strict';
import test from 'node:test';

import { createAppServer } from '../src/server.js';

test('langue de l’instance : enregistrée par POST /api/patrimoine/preferences et renvoyée avec les profils', async () => {
  const server = createAppServer({ patrimoineDb: ':memory:', lensFile: null, computeLens: async () => ({ positions: [], rows: [] }), access: null });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body) => fetch(`${base}/api/patrimoine/preferences`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await (await fetch(`${base}/api/patrimoine`)).json()).lang, null);
    assert.equal((await post({ lang: 'de' })).status >= 400, true);
    const r = await post({ lang: 'fr' });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { lang: 'fr' });
    assert.equal((await (await fetch(`${base}/api/patrimoine`)).json()).lang, 'fr');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
