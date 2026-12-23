// Notifications push (Web Push) des alertes du suivi de patrimoine.
//
// Chaque appareil (navigateur, ou site ajouté à l'écran d'accueil sur iPhone)
// s'abonne depuis /patrimoine et choisit les patrimoines suivis.
// Les clés VAPID du serveur sont créées au premier lancement et gardées dans la
// base ; le contenu des notifications est chiffré de bout en bout jusqu'à l'appareil.

import webpush from 'web-push';

import { isPrivateHost } from './net-guard.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS push_config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY, keys TEXT NOT NULL, people TEXT NOT NULL, label TEXT, created_at TEXT NOT NULL, last_ok_at TEXT, last_error TEXT, session_id TEXT);
`;

// Contact exigé par les services push (Apple refuse « localhost ») : PUSH_CONTACT,
// sinon l'adresse publique du site (premier nom de PUBLIC_HOSTS).
const publicHost = (process.env.PUBLIC_HOSTS || '').split(',')[0].trim();
const CONTACT = process.env.PUSH_CONTACT || (publicHost ? `https://${publicHost}` : 'https://example.com');

function cleanSubscription(sub) {
  const endpoint = String(sub?.endpoint || '');
  if (!/^https:\/\/[^\s]+$/.test(endpoint) || endpoint.length > 2000) throw new Error('Abonnement push invalide (endpoint).');
  if (!URL.canParse(endpoint) || isPrivateHost(new URL(endpoint).hostname)) throw new Error('Abonnement push invalide (endpoint).');
  const { p256dh, auth } = sub.keys || {};
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || p256dh.length > 200 || auth.length > 100) throw new Error('Abonnement push invalide (clés).');
  return { endpoint, keys: { p256dh, auth } };
}

/** Texte de la notification pour une liste d'alertes d'un patrimoine. */
export function pushPayload(personName, personId, alerts, isDefault = false) {
  const one = alerts.length === 1;
  return {
    title: one ? `${personName} · ${alerts[0].title}` : `${personName} · ${alerts.length} nouvelles alertes`,
    body: one ? alerts[0].text || '' : alerts.map((a) => `• ${a.title}`).join('\n'),
    url: `/patrimoine?p=${encodeURIComponent(personId)}#alertes`,
    // Dans l'appli : patrimoine par défaut sans paramètre, un autre via ?p=.
    appUrl: isDefault ? '/app#conseils' : `/app?p=${encodeURIComponent(personId)}#conseils`,
    tag: `patrimoine-${personId}`,
  };
}

/**
 * Abonnements et envoi. send : fonction d'envoi (web-push par défaut, remplaçable
 * dans les tests) appelée avec (subscription, payload JSON, options).
 */
export function openPush(store, { send = webpush.sendNotification.bind(webpush) } = {}) {
  const { db } = store;
  db.exec(SCHEMA);
  if (!db.prepare('PRAGMA table_info(push_subscriptions)').all().some((c) => c.name === 'session_id')) db.exec('ALTER TABLE push_subscriptions ADD COLUMN session_id TEXT');
  const getConf = (k) => db.prepare('SELECT value FROM push_config WHERE key = ?').get(k)?.value;
  let publicKey = getConf('vapid_public');
  let privateKey = getConf('vapid_private');
  if (!publicKey || !privateKey) {
    ({ publicKey, privateKey } = webpush.generateVAPIDKeys());
    const put = db.prepare('INSERT OR REPLACE INTO push_config (key, value) VALUES (?, ?)');
    put.run('vapid_public', publicKey);
    put.run('vapid_private', privateKey);
  }
  const vapidDetails = { subject: CONTACT, publicKey, privateKey };
  const validPeople = (people) => {
    const known = new Set(store.people().map((p) => p.id));
    const list = [...new Set((Array.isArray(people) ? people : []).map(String))].filter((p) => known.has(p));
    return list;
  };
  const rows = () => db.prepare('SELECT * FROM push_subscriptions').all().map((r) => ({ ...r, keys: JSON.parse(r.keys), people: JSON.parse(r.people) }));

  async function deliver(row, payload) {
    try {
      await send({ endpoint: row.endpoint, keys: row.keys }, JSON.stringify(payload), { vapidDetails, TTL: 24 * 3600, urgency: 'normal' });
      db.prepare('UPDATE push_subscriptions SET last_ok_at = ?, last_error = NULL WHERE endpoint = ?').run(new Date().toISOString(), row.endpoint);
      return true;
    } catch (e) {
      // Abonnement expiré ou retiré par l'appareil : on l'oublie.
      if (e.statusCode === 404 || e.statusCode === 410) db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(row.endpoint);
      else db.prepare('UPDATE push_subscriptions SET last_error = ? WHERE endpoint = ?').run(String(e.message || e).slice(0, 300), row.endpoint);
      return false;
    }
  }

  return {
    publicKey,
    /**
     * Ajoute ou met à jour l'abonnement d'un appareil et les patrimoines qu'il suit.
     * session : session de connexion de l'appareil ; la fermer supprime l'abonnement.
     */
    subscribe(subscription, people, label = null, session = null) {
      const sub = cleanSubscription(subscription);
      const list = validPeople(people);
      if (!list.length) throw new Error('Choisissez au moins un patrimoine à suivre.');
      db.prepare(`INSERT INTO push_subscriptions (endpoint, keys, people, label, created_at, session_id) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET keys = excluded.keys, people = excluded.people, label = excluded.label, session_id = excluded.session_id`)
        .run(sub.endpoint, JSON.stringify(sub.keys), JSON.stringify(list), label ? String(label).slice(0, 100) : null, new Date().toISOString(), session);
      return this.status(sub.endpoint);
    },
    unsubscribe(endpoint) {
      db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(String(endpoint || ''));
      return { subscribed: false, people: [] };
    },
    /** État de l'abonnement ; avec session, le rattache à la session en cours de l'appareil (reconnexion). */
    status(endpoint, session = null) {
      if (session) db.prepare('UPDATE push_subscriptions SET session_id = ? WHERE endpoint = ?').run(session, String(endpoint || ''));
      const r = rows().find((x) => x.endpoint === endpoint);
      return r ? { subscribed: true, people: r.people, lastOkAt: r.last_ok_at, lastError: r.last_error } : { subscribed: false, people: [] };
    },
    /** Session fermée (déconnexion, appareil révoqué) : cet appareil ne reçoit plus rien. */
    closeSession(session) {
      if (session) db.prepare('DELETE FROM push_subscriptions WHERE session_id = ?').run(session);
    },
    /**
     * Toutes les sessions fermées sauf `keep`, dont l'abonnement passe à la session `as` si elle a
     * changé. Un abonnement sans session connue est supprimé : son appareil le renvoie une fois reconnecté.
     */
    closeSessions({ keep = null, as = keep } = {}) {
      db.prepare('DELETE FROM push_subscriptions WHERE session_id IS NOT ? OR session_id IS NULL').run(keep);
      if (keep && as !== keep) db.prepare('UPDATE push_subscriptions SET session_id = ? WHERE session_id = ?').run(as, keep);
    },
    /** Nombre d'appareils abonnés par patrimoine. */
    devices() {
      const out = {};
      for (const r of rows()) for (const p of r.people) out[p] = (out[p] || 0) + 1;
      return out;
    },
    /** Notification d'essai vers un appareil. */
    async test(endpoint) {
      const r = rows().find((x) => x.endpoint === endpoint);
      if (!r) throw new Error('Cet appareil n’est pas abonné.');
      const ok = await deliver(r, { title: 'Patrimoine · notification d’essai', body: 'Les alertes arriveront ici.', url: '/patrimoine#alertes', tag: 'patrimoine-test' });
      if (!ok) throw new Error(`Envoi impossible : ${this.status(endpoint).lastError || 'abonnement expiré, réactivez les notifications'}.`);
      return { sent: true };
    },
    /** Envoie une notification toute faite ({ title, body, url, appUrl, tag }) aux appareils qui suivent ce patrimoine. */
    async send(personId, payload) {
      const targets = rows().filter((r) => r.people.includes(personId));
      if (!targets.length) return false;
      const results = await Promise.all(targets.map((r) => deliver(r, payload)));
      return results.some(Boolean);
    },
    /**
     * Notifie les appareils qui suivent ce patrimoine. Renvoie false si aucun
     * appareil n'a reçu la notification (les alertes restent « non notifiées »).
     */
    async notify(personId, alerts, data) {
      const targets = rows().filter((r) => r.people.includes(personId));
      if (!targets.length || !alerts.length) return false;
      const payload = pushPayload(data?.person?.name || personId, personId, alerts, personId === store.defaultPerson?.());
      const results = await Promise.all(targets.map((r) => deliver(r, payload)));
      return results.some(Boolean);
    },
  };
}
