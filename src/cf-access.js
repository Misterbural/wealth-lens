// Vérification du jeton Cloudflare Access (défense en profondeur).
//
// Le site public passe par un tunnel Cloudflare protégé par Cloudflare Access : sans
// connexion, la requête n'arrive jamais au serveur. Mais le serveur écoute en local
// (127.0.0.1:3000) : n'importe quel autre programme du VPS, ou une règle Access mal
// réglée (contournement trop large), y accéderait sans aucun contrôle. Avec cette
// vérification, chaque requête doit porter un jeton signé par Cloudflare pour cette
// application (en-tête Cf-Access-Jwt-Assertion, sinon cookie CF_Authorization).
//
// Activée seulement si CF_ACCESS_TEAM_DOMAIN (ex. « monequipe.cloudflareaccess.com ») et
// CF_ACCESS_AUD (« Application Audience (AUD) Tag » de l'application Access, plusieurs
// séparés par des virgules) sont définies. CF_ACCESS_EMAILS (facultatif) : adresses
// autorisées, séparées par des virgules.
//
// Aucune dépendance : signature RS256 vérifiée avec node:crypto, clés publiques lues sur
// https://<équipe>/cdn-cgi/access/certs (gardées 6 h, relues si une clé inconnue apparaît).

import crypto from 'node:crypto';

const KEYS_TTL = 6 * 3600_000;
const REFETCH_MIN = 5 * 60_000;
const LEEWAY_S = 60;

const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);

/** Configuration lue dans l'environnement, ou null si la vérification n'est pas activée. */
export function accessConfigFromEnv(env = process.env) {
  const teamDomain = String(env.CF_ACCESS_TEAM_DOMAIN || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const audiences = list(env.CF_ACCESS_AUD);
  if (!teamDomain || !audiences.length) return null;
  return { teamDomain, audiences, mcpAudiences: list(env.CF_ACCESS_MCP_AUD), emails: list(env.CF_ACCESS_EMAILS).map((e) => e.toLowerCase()) };
}

/** Jeton de la requête : en-tête posé par Cloudflare, sinon cookie de session Access. */
export function accessToken(req) {
  const header = req.headers['cf-access-jwt-assertion'];
  if (header) return String(header);
  const m = /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(String(req.headers.cookie || ''));
  return m ? m[1] : null;
}

const b64json = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

/**
 * Vérificateur de jetons : verify(token) renvoie le contenu du jeton (email…) ou lève
 * une erreur avec status 403.
 */
export function createAccessVerifier({ teamDomain, audiences, mcpAudiences = [], emails = [], fetch = globalThis.fetch, now = () => Date.now() }) {
  const issuer = `https://${teamDomain}`;
  let keys = new Map();
  let fetchedAt = 0;
  let loading = null;

  async function loadKeys() {
    const res = await fetch(`${issuer}/cdn-cgi/access/certs`);
    if (!res.ok) throw new Error(`clés Cloudflare Access injoignables (HTTP ${res.status})`);
    const body = await res.json();
    const next = new Map();
    for (const jwk of body.keys || []) {
      if (jwk.kty !== 'RSA' || !jwk.kid) continue;
      next.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
    }
    if (!next.size) throw new Error('aucune clé Cloudflare Access');
    keys = next;
    fetchedAt = now();
  }

  async function keyFor(kid) {
    const stale = now() - fetchedAt > KEYS_TTL;
    const unknown = !keys.has(kid) && now() - fetchedAt > REFETCH_MIN;
    if (stale || unknown || !keys.size) {
      loading ||= loadKeys().finally(() => {
        loading = null;
      });
      await loading;
    }
    return keys.get(kid) || null;
  }

  const refuse = (why) => Object.assign(new Error(`Accès refusé : ${why}.`), { status: 403 });

  return {
    async verify(token) {
      if (!token) throw refuse('connexion Cloudflare Access absente');
      const parts = String(token).split('.');
      if (parts.length !== 3) throw refuse('jeton Cloudflare Access illisible');
      let header;
      let payload;
      try {
        header = b64json(parts[0]);
        payload = b64json(parts[1]);
      } catch {
        throw refuse('jeton Cloudflare Access illisible');
      }
      if (header.alg !== 'RS256') throw refuse('algorithme de signature inattendu');
      let key;
      try {
        key = await keyFor(header.kid);
      } catch (e) {
        throw refuse(e.message);
      }
      if (!key) throw refuse('clé de signature inconnue');
      const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
      if (!ok) throw refuse('signature du jeton invalide');
      const t = now() / 1000;
      if (payload.iss !== issuer) throw refuse('jeton émis pour une autre équipe');
      const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
      const site = aud.some((a) => audiences.includes(a));
      if (!site && !aud.some((a) => mcpAudiences.includes(a))) throw refuse('jeton émis pour une autre application');
      if (!(Number(payload.exp) > t - LEEWAY_S)) throw refuse('session Cloudflare Access expirée');
      if (payload.nbf !== undefined && Number(payload.nbf) > t + LEEWAY_S) throw refuse('jeton pas encore valable');
      if (emails.length && !emails.includes(String(payload.email || '').toLowerCase())) throw refuse('adresse non autorisée');
      // Jeton de l'application MCP seule : lecture seule par /mcp, rien d'autre (voir server.js).
      return { ...payload, mcpOnly: !site };
    },
  };
}
