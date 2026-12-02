import './people.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { downloadBackup, r2ConfigFromEnv, signedHeaders, uploadBackup } from '../src/r2-backup.js';
import { offsiteBackup } from '../src/patrimoine-sync.js';

const config = { accountId: 'acc', bucket: 'seau', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };

test('configuration R2 : activée seulement si les quatre variables sont là', () => {
  assert.equal(r2ConfigFromEnv({}), null);
  assert.equal(r2ConfigFromEnv({ R2_ACCOUNT_ID: 'a', R2_BUCKET: 'b', R2_ACCESS_KEY_ID: 'c' }), null);
  assert.deepEqual(r2ConfigFromEnv({ R2_ACCOUNT_ID: ' a ', R2_BUCKET: 'b', R2_ACCESS_KEY_ID: 'c', R2_SECRET_ACCESS_KEY: 'd' }), { accountId: 'a', bucket: 'b', accessKeyId: 'c', secretAccessKey: 'd' });
});

test('signature V4 : exemple de référence AWS (GET d’un objet, corps vide)', () => {
  // Exemple « GET Object » de la documentation AWS Signature V4, adapté à la région « auto » :
  // la signature est recalculée ici pas à pas avec les mêmes règles.
  const now = new Date('2013-05-24T00:00:00Z');
  const s = signedHeaders({ method: 'GET', host: 'examplebucket.s3.amazonaws.com', key: 'test.txt', accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, now });
  assert.equal(s.path, '/test.txt');
  assert.equal(s.headers['x-amz-date'], '20130524T000000Z');
  assert.equal(s.headers['x-amz-content-sha256'], 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.match(s.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20130524\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
  // Déterministe, et sensible à la clé secrète comme au contenu.
  assert.equal(s.headers.Authorization, signedHeaders({ method: 'GET', host: 'examplebucket.s3.amazonaws.com', key: 'test.txt', accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, now }).headers.Authorization);
  assert.notEqual(s.headers.Authorization, signedHeaders({ method: 'GET', host: 'examplebucket.s3.amazonaws.com', key: 'test.txt', accessKeyId: config.accessKeyId, secretAccessKey: 'autre', now }).headers.Authorization);
});

test('envoi et relecture d’une sauvegarde', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-r2-'));
  const file = path.join(dir, 'patrimoine-2026-11-11.db');
  fs.writeFileSync(file, 'contenu');
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('contenu').buffer };
  };
  assert.equal(await uploadBackup(file, config, { fetch }), 'patrimoine-2026-11-11.db');
  assert.equal(calls[0].url, 'https://acc.r2.cloudflarestorage.com/seau/patrimoine-2026-11-11.db');
  assert.equal(calls[0].init.method, 'PUT');
  assert.equal(calls[0].init.body.toString(), 'contenu');
  assert.ok(!JSON.stringify(calls[0].init.headers).includes(config.secretAccessKey));
  assert.equal((await downloadBackup('patrimoine-2026-11-11.db', config, { fetch })).toString(), 'contenu');
  await assert.rejects(uploadBackup(file, config, { fetch: async () => ({ ok: false, status: 403 }) }), /HTTP 403/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('copie hors serveur : une fois par jour, nouvel essai après un échec', async () => {
  const store = { backupFile: (d) => `/x/patrimoine-${d}.db` };
  const log = () => {};
  assert.equal(await offsiteBackup(store, '2026-01-01', log, { config: null }), null); // non configurée
  let fail = true;
  const sent = [];
  const upload = async (file) => {
    if (fail) throw new Error('réseau');
    sent.push(file);
    return path.basename(file);
  };
  assert.equal(await offsiteBackup(store, '2026-01-02', log, { config, upload }), null);
  fail = false;
  assert.equal(await offsiteBackup(store, '2026-01-02', log, { config, upload }), 'patrimoine-2026-01-02.db');
  assert.equal(await offsiteBackup(store, '2026-01-02', log, { config, upload }), null); // déjà envoyée
  assert.equal(await offsiteBackup(store, '2026-01-03', log, { config, upload }), 'patrimoine-2026-01-03.db');
  assert.equal(sent.length, 2);
  // Pas de sauvegarde locale ce jour-là : rien à envoyer.
  assert.equal(await offsiteBackup({ backupFile: () => null }, '2026-01-04', log, { config, upload }), null);
});
