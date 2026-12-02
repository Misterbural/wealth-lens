// Copie des sauvegardes de la base hors du serveur, dans un bucket Cloudflare R2 (API
// compatible S3). Les sauvegardes quotidiennes restent à côté de la base : si le serveur
// est perdu, elles le sont aussi. Celle du jour est donc aussi envoyée dans le bucket.
//
// Activé seulement si R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID et R2_SECRET_ACCESS_KEY
// sont définies (clé d'accès limitée à ce bucket, « Object Read & Write »). La durée de
// conservation se règle sur le bucket (règle de cycle de vie), pas ici.
//
// Aucune dépendance : requête signée AWS Signature V4 avec node:crypto.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

/** Configuration lue dans l'environnement, ou null si l'envoi n'est pas activé. */
export function r2ConfigFromEnv(env = process.env) {
  const cfg = {
    accountId: String(env.R2_ACCOUNT_ID || '').trim(),
    bucket: String(env.R2_BUCKET || '').trim(),
    accessKeyId: String(env.R2_ACCESS_KEY_ID || '').trim(),
    secretAccessKey: String(env.R2_SECRET_ACCESS_KEY || '').trim(),
  };
  return Object.values(cfg).every(Boolean) ? cfg : null;
}

/** En-têtes signés (Signature V4, région « auto », service « s3 ») d'une requête sur un objet. */
export function signedHeaders({ method, host, key, body = Buffer.alloc(0), accessKeyId, secretAccessKey, now = new Date() }) {
  const amzDate = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const payloadHash = sha256(body);
  const canonicalUri = `/${key.split('/').map(encodeURIComponent).join('/')}`;
  const headers = { host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const names = Object.keys(headers).sort();
  const canonical = [method, canonicalUri, '', ...names.map((n) => `${n}:${headers[n]}`), '', names.join(';'), payloadHash].join('\n');
  const scope = `${day}/auto/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const signingKey = ['auto', 's3', 'aws4_request'].reduce((k, part) => hmac(k, part), hmac(`AWS4${secretAccessKey}`, day));
  const signature = hmac(signingKey, toSign).toString('hex');
  return {
    path: canonicalUri,
    headers: {
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`,
    },
  };
}

/** Envoie un fichier de sauvegarde dans le bucket (même nom). Renvoie le nom de l'objet. */
export async function uploadBackup(file, config, { fetch = globalThis.fetch, now = new Date() } = {}) {
  const body = fs.readFileSync(file);
  const key = path.basename(file);
  const host = `${config.accountId}.r2.cloudflarestorage.com`;
  const signed = signedHeaders({ method: 'PUT', host, key: `${config.bucket}/${key}`, body, accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, now });
  const res = await fetch(`https://${host}${signed.path}`, { method: 'PUT', headers: { ...signed.headers, 'Content-Type': 'application/octet-stream' }, body });
  if (!res.ok) throw new Error(`envoi R2 refusé (HTTP ${res.status})`);
  return key;
}

/** Télécharge une sauvegarde du bucket (restauration, vérification). Renvoie un Buffer. */
export async function downloadBackup(key, config, { fetch = globalThis.fetch, now = new Date() } = {}) {
  const host = `${config.accountId}.r2.cloudflarestorage.com`;
  const signed = signedHeaders({ method: 'GET', host, key: `${config.bucket}/${key}`, accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, now });
  const res = await fetch(`https://${host}${signed.path}`, { headers: signed.headers });
  if (!res.ok) throw new Error(`lecture R2 refusée (HTTP ${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}
