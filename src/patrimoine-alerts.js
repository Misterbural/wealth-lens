// Alertes du suivi de patrimoine, évaluées par le serveur après la mise à jour
// des cours de clôture (et à la demande) :
// - règle d'allocation non respectée (part hors des seuils bas / haut d'une cible) ;
// - écart à la cible au-delà d'un seuil (en points), pour les cibles sans seuils ;
// - forte baisse du portefeuille sur une séance ;
// - baisse depuis le plus haut des N derniers jours ;
// - forte baisse d'une ligne sur une séance ;
// - cours non mis à jour depuis plusieurs jours ;
// - changement de cible programmé entré en vigueur (avec les achats et ventes pour s'y conformer).
//
// La baisse est mesurée sur les cours seulement (quantités du jour valorisées aux
// cours de la veille et du jour) : un apport, une vente ou une quantité corrigée
// ne déclenche pas d'alerte. Chaque patrimoine a ses propres
// réglages et son propre historique d'alertes.
//
// Une alerte « état » (règle, écart, baisse depuis le plus haut, cours périmés)
// reste ouverte tant que la condition dure et n'est notifiée qu'à son ouverture ;
// une alerte « évènement » (baisse d'une séance) est notifiée une fois.

import { dueReminders, REMINDER_DAYS } from './patrimoine-todos.js';
import { ALLOC_KINDS, allocation, isLongTerm, kindBase, positionValue, rebalanceHow, ruleAlerts, totals } from './patrimoine-model.js';

export const DEFAULT_ALERT_SETTINGS = {
  enabled: true,
  rules: true, // seuils bas / haut des cibles
  emailRules: true, // email (adresse du bilan mensuel) quand une cible sort de sa fourchette
  drift: 5, // écart à la cible en points (cibles sans seuils), null = désactivé
  dayDrop: 3, // baisse du portefeuille sur une séance (%), null = désactivé
  drawdown: 10, // baisse depuis le plus haut (%), null = désactivé
  drawdownDays: 30, // fenêtre du plus haut (jours)
  lineDrop: 8, // baisse d'une ligne sur une séance (%), null = désactivé
  staleDays: 5, // cours non mis à jour depuis (jours), null = désactivé
  tasks: true, // rappel des tâches datées (onglet Conseils), une semaine avant l'échéance
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS alert_marks (
  person TEXT NOT NULL, date TEXT NOT NULL, idx REAL NOT NULL, total REAL, prices TEXT NOT NULL, PRIMARY KEY (person, date));
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT NOT NULL, key TEXT NOT NULL, kind TEXT NOT NULL, level TEXT NOT NULL,
  title TEXT NOT NULL, text TEXT, opened_at TEXT NOT NULL, updated_at TEXT, closed_at TEXT, notified_at TEXT, seen_at TEXT);
CREATE INDEX IF NOT EXISTS alerts_person ON alerts (person, closed_at);
`;

const minus = (t) => t.replace(/^-/, '−');
// Textes des alertes dans la langue de l'instance (Réglages › Langue) : 'en' (défaut) ou 'fr'.
let LANG = 'en';
const L = (en, fr) => (LANG === 'fr' ? fr : en);
const fmtEur = (v) => (LANG === 'fr'
  ? minus(`${Math.round(v).toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g, ' ')} €`)
  : minus(`€${Math.round(v).toLocaleString('en-GB')}`).replace('€−', '−€'));
const fmtNum = (v, d = 1) => minus(LANG === 'fr' ? Number(v).toFixed(d).replace('.', ',').replace(/,0+$/, '') : Number(v).toFixed(d).replace(/\.0+$/, ''));
const fmtPct = (v, d = 1) => (LANG === 'fr' ? `${fmtNum(v, d)}\u00A0%` : `${fmtNum(v, d)}%`);
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const on = (v) => num(v) !== null && Number(v) > 0;
const priceKey = (p) => String(p.isin || p.quoteSymbol || p.label || '').trim().toUpperCase();
const quoted = (p) => Number(p.quantity) > 0 && Number(p.price) > 0;
/** Fonds à valeur liquidative (« 0P… » chez Yahoo, « amundi: » ou « QS… » : PEE, fonds actifs) : publiée avec plusieurs jours de retard. */
const lateNav = (p) => /^(0P|amundi:|QS[A-Z0-9]{10}$)/i.test(String(p.quoteSymbol || '').trim());
const NAV_DELAY_DAYS = 5;
const daysBetween = (a, b) => Math.round((new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`)) / 86_400_000);
const dateFr = (d) => d.split('-').reverse().join('/');

/**
 * Email des alertes de fourchette (« rule: ») ouvertes par un passage : une cible
 * sortie de ses seuils bas / haut, donc un rééquilibrage à faire. null s'il n'y en a pas.
 */
export function ruleAlertEmail(personName, alerts, { siteUrl = '', personId = '', lang = null } = {}) {
  const rules = alerts.filter((a) => String(a.key || '').startsWith('rule:'));
  if (!rules.length) return null;
  if (lang === 'en') return ruleAlertEmailEn(personName, rules, siteUrl, personId);
  const e = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const subject = `${personName} : rééquilibrage à faire (${rules.map((a) => a.title).join(', ')})`;
  const link = siteUrl ? `${siteUrl.replace(/\/$/, '')}/patrimoine${personId ? `?p=${encodeURIComponent(personId)}` : ''}` : '';
  const text = [`${personName} : ${rules.length > 1 ? 'des cibles sont sorties' : 'une cible est sortie'} de leur fourchette.`, '',
    ...rules.flatMap((a) => [`- ${a.title}`, `  ${a.text}`]), ...(link ? ['', `Ouvrir le suivi : ${link}`] : [])].join('\n');
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;color:#1f2937">
<h2 style="font-size:18px;margin:0 0 12px">${e(personName)} : rééquilibrage à faire</h2>
${rules.map((a) => `<div style="border-left:3px solid #dc2626;padding:4px 0 4px 12px;margin:0 0 12px"><div style="font-weight:600">${e(a.title)}</div><div style="font-size:14px;color:#4b5563;margin-top:2px">${e(a.text)}</div></div>`).join('\n')}
${link ? `<p style="font-size:14px"><a href="${e(link)}">Ouvrir le suivi</a></p>` : ''}
<p style="font-size:12px;color:#6b7280">Un seul email à l’ouverture de l’alerte, tant que la cible reste hors de sa fourchette. Réglable dans Réglages › Alertes.</p></div>`;
  return { subject, text, html };
}

function ruleAlertEmailEn(personName, rules, siteUrl, personId) {
  const e = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const subject = `${personName}: rebalancing needed (${rules.map((a) => a.title).join(', ')})`;
  const link = siteUrl ? `${siteUrl.replace(/\/$/, '')}/patrimoine${personId ? `?p=${encodeURIComponent(personId)}` : ''}` : '';
  const text = [`${personName}: ${rules.length > 1 ? 'some targets are' : 'a target is'} out of band.`, '',
    ...rules.flatMap((a) => [`- ${a.title}`, `  ${a.text}`]), ...(link ? ['', `Open tracking: ${link}`] : [])].join('\n');
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;color:#1f2937">
<h2 style="font-size:18px;margin:0 0 12px">${e(personName)}: rebalancing needed</h2>
${rules.map((a) => `<div style="border-left:3px solid #dc2626;padding:4px 0 4px 12px;margin:0 0 12px"><div style="font-weight:600">${e(a.title)}</div><div style="font-size:14px;color:#4b5563;margin-top:2px">${e(a.text)}</div></div>`).join('\n')}
${link ? `<p style="font-size:14px"><a href="${e(link)}">Open tracking</a></p>` : ''}
<p style="font-size:12px;color:#6b7280">A single email when the alert opens, as long as the target stays out of band. Adjustable in Settings › Alerts.</p></div>`;
  return { subject, text, html };
}

/** Réglages d'alerte d'un patrimoine (valeurs par défaut complétées). */
export function alertSettings(settings) {
  return { ...DEFAULT_ALERT_SETTINGS, ...(settings?.alerts || {}) };
}

/** Cours du jour des lignes cotées : { clé: prix }. */
export function priceMap(positions) {
  const out = {};
  for (const p of positions) if (quoted(p) && isLongTerm(p)) out[priceKey(p)] = Number(p.price);
  return out;
}

/**
 * Variation de séance due aux cours : quantités actuelles valorisées aux cours
 * précédents puis actuels. Renvoie { change (€), pct (du portefeuille investi
 * de la veille), lines: [{ label, envelope, pct, change }] }.
 */
export function marketMove(positions, prevPrices) {
  let change = 0;
  const lines = [];
  for (const p of positions) {
    if (!quoted(p) || !isLongTerm(p)) continue;
    const before = prevPrices[priceKey(p)];
    if (!(before > 0)) continue;
    const c = Number(p.quantity) * (Number(p.price) - before);
    change += c;
    lines.push({ label: p.label, envelope: p.envelope, pct: (Number(p.price) / before - 1) * 100, change: c });
  }
  const investedBefore = totals(positions).invested - change;
  return { change, pct: investedBefore > 0 ? (change / investedBefore) * 100 : 0, lines };
}

/**
 * Conditions en cours pour un patrimoine. today : « AAAA-MM-JJ ». marks : repères
 * des séances précédentes [{ date, idx, prices }] triés par date ; move : variation
 * de la séance (marketMove) ou null s'il n'y a pas de séance de référence.
 * Renvoie [{ key, kind: 'state'|'event', level: 'alert'|'warn', title, text }].
 */
export function evaluateAlerts({ positions, targets, settings, today, todos = [], marks = [], move = null, idx = null, lang = 'en', targetPlan = [] }) {
  LANG = lang === 'fr' ? 'fr' : 'en';
  const s = alertSettings(settings);
  if (!s.enabled) return [];
  const out = [];
  if (s.rules) {
    for (const a of ruleAlerts(positions, targets)) {
      out.push({
        key: `rule:${a.kind}:${a.name}`,
        kind: 'state',
        level: 'alert',
        title: `${a.name} ${a.side === 'max' ? `${L('above', 'au-dessus de')} ${fmtPct(a.max)}` : `${L('below', 'sous')} ${fmtPct(a.min)}`}`,
        text: L(
          `${fmtPct(a.pct)} (target ${fmtPct(a.targetPct)}, band ${a.min === null ? '–' : fmtPct(a.min)} to ${a.max === null ? '–' : fmtPct(a.max)}). Rebalance to target now: ${rebalanceHow(a, 'en')}.`,
          `${fmtPct(a.pct)} (cible ${fmtPct(a.targetPct)}, fourchette ${a.min === null ? '–' : fmtPct(a.min)} à ${a.max === null ? '–' : fmtPct(a.max)}). Revenir à la cible maintenant : ${rebalanceHow(a, 'fr')}.`),
      });
    }
  }
  // Changement de cible programmé appliqué ces 7 derniers jours : un évènement qui dit quoi faire.
  for (const e of targetPlan || []) {
    if (!e?.appliedAt || daysBetween(e.appliedAt, today) > 7 || daysBetween(e.appliedAt, today) < 0) continue;
    const lines = (e.changes || []).map((c) => {
      const r = allocation(positions, targets, c.kind).rows.find((x) => x.name === c.name);
      const band = c.min !== null || c.max !== null ? ` (${c.min ?? 0}–${c.max ?? 100} %)` : '';
      const how = !r || r.gap === null || Math.abs(r.gap) < 1 ? '' : r.gap > 0 ? L(`, buy ~${fmtEur(r.gap)}`, `, acheter environ ${fmtEur(r.gap)}`) : L(`, sell ~${fmtEur(-r.gap)}`, `, vendre environ ${fmtEur(-r.gap)}`);
      return `${c.name} ${fmtPct(c.pct)}${band}${r ? L(` — now ${fmtPct(r.pct)}`, ` — actuellement ${fmtPct(r.pct)}`) : ''}${how}`;
    });
    out.push({
      key: `plan:${e.appliedAt}:${(e.changes || []).map((c) => c.name).join(',').slice(0, 100)}`,
      kind: 'event',
      level: 'warn',
      title: L(`Planned target change in force${e.age ? ` (age ${e.age})` : ''}`, `Changement de cible en vigueur${e.age ? ` (${e.age} ans)` : ''}`),
      text: `${lines.join(' ; ')}.${e.note ? ` ${e.note}` : ''} ${L('See Allocation.', 'Voir Allocation.')}`,
    });
  }
  if (on(s.drift)) {
    for (const kind of ALLOC_KINDS) {
      const alloc = allocation(positions, targets, kind);
      if (!(alloc.base > 0)) continue;
      for (const r of alloc.rows) {
        if (r.targetPct === null || r.cash || r.min !== null || r.max !== null || Math.abs(r.gapPts) < Number(s.drift)) continue;
        const over = r.gapPts < 0;
        out.push({
          key: `drift:${kind}:${r.name}`,
          kind: 'state',
          level: 'warn',
          title: L(`${r.name} ${over ? 'above' : 'below'} target`, `${r.name} ${over ? 'au-dessus de' : 'sous'} la cible`),
          text: L(
            `${fmtPct(r.pct)} vs ${fmtPct(r.targetPct)} target (${fmtNum(Math.abs(r.gapPts))} pt drift, ${fmtNum(s.drift)} pt threshold). ${over ? `Trim by ~${fmtEur(-r.gap)} or direct new contributions elsewhere.` : `Top up by ~${fmtEur(r.gap)}.`}`,
            `${fmtPct(r.pct)} pour une cible de ${fmtPct(r.targetPct)} (écart de ${fmtNum(Math.abs(r.gapPts))} pt, seuil ${fmtNum(s.drift)} pt). ${over ? `Alléger d’environ ${fmtEur(-r.gap)} ou orienter les prochains apports ailleurs.` : `Renforcer d’environ ${fmtEur(r.gap)}.`}`),
        });
      }
    }
  }
  if (move && on(s.dayDrop) && move.pct <= -Number(s.dayDrop)) {
    const worst = [...move.lines].sort((a, b) => a.change - b.change).slice(0, 3).filter((l) => l.change < 0);
    out.push({
      key: `day:${today}`,
      kind: 'event',
      level: 'alert',
      title: L(`Session ${dateFr(today)}: ${fmtPct(move.pct)}`, `Séance du ${dateFr(today)} : ${fmtPct(move.pct)}`),
      text: L(
        `Portfolio lost ${fmtEur(-move.change)} in the session.${worst.length ? ` Largest contributors: ${worst.map((l) => `${l.label} (${fmtPct(l.pct)})`).join(', ')}.` : ''}`,
        `Le portefeuille a perdu ${fmtEur(-move.change)} sur la séance.${worst.length ? ` Principales baisses : ${worst.map((l) => `${l.label} (${fmtPct(l.pct)})`).join(', ')}.` : ''}`),
    });
  }
  if (move && on(s.lineDrop)) {
    for (const l of move.lines) {
      if (l.pct > -Number(s.lineDrop)) continue;
      out.push({
        key: `line:${l.label}:${today}`,
        kind: 'event',
        level: 'warn',
        title: L(`${l.label}: ${fmtPct(l.pct)} today`, `${l.label} : ${fmtPct(l.pct)} aujourd’hui`),
        text: `${l.envelope ? `${l.envelope} · ` : ''}${fmtEur(l.change)} ${L('on', 'le')} ${dateFr(today)}.`,
      });
    }
  }
  if (idx !== null && on(s.drawdown)) {
    const window = Number(s.drawdownDays) > 0 ? Number(s.drawdownDays) : 30;
    const recent = marks.filter((m) => daysBetween(m.date, today) <= window);
    const peak = recent.reduce((best, m) => (m.idx > best.idx ? m : best), { idx, date: today });
    const dd = (idx / peak.idx - 1) * 100;
    if (dd <= -Number(s.drawdown)) {
      out.push({
        key: 'drawdown',
        kind: 'state',
        level: 'alert',
        title: L(`${fmtPct(dd)} from peak`, `${fmtPct(dd)} depuis le plus haut`),
        text: L(
          `Market drawdown of ${fmtPct(-dd)} since the peak on ${dateFr(peak.date)} (${window}-day window, excluding cashflows).`,
          `Baisse des marchés de ${fmtPct(-dd)} depuis le plus haut du ${dateFr(peak.date)} (fenêtre de ${window} jours, hors apports et retraits).`),
      });
    }
  }
  if (on(s.staleDays)) {
    const old = positions.filter((p) => quoted(p) && p.priceDate && String(p.quoteSymbol || '').toLowerCase() !== 'manuel' && daysBetween(p.priceDate, today) > Number(s.staleDays) + (lateNav(p) ? NAV_DELAY_DAYS : 0));
    if (old.length) {
      out.push({
        key: 'stale',
        kind: 'state',
        level: 'warn',
        title: L(`Stale quotes (${old.length} holding${old.length > 1 ? 's' : ''})`, `Cours périmés (${old.length} ligne${old.length > 1 ? 's' : ''})`),
        text: L(
          `No update for more than ${s.staleDays} days: ${old.map((p) => `${p.label} (${dateFr(p.priceDate)})`).join(', ')}. Check ticker in Portfolio.`,
          `Pas de mise à jour depuis plus de ${s.staleDays} jours : ${old.map((p) => `${p.label} (${dateFr(p.priceDate)})`).join(', ')}. Vérifier le code de cotation dans Portefeuille.`),
      });
    }
  }
  if (s.tasks !== false) {
    for (const t of dueReminders(todos, today, REMINDER_DAYS)) {
      const due = String(t.due).slice(0, 10);
      const late = due < today;
      out.push({
        // Une clé par tâche et par échéance : l'occurrence de l'an prochain rouvre une alerte.
        key: `todo:${due}:${t.text.slice(0, 120)}`,
        kind: 'state',
        level: late ? 'alert' : 'warn',
        title: t.repeat === 'yearly' ? L(`Yearly reminder: ${t.text}`, `Rappel annuel : ${t.text}`) : L(`Task due: ${t.text}`, `Tâche à faire : ${t.text}`),
        text: late
          ? L(`Was due on ${dateFr(due)}. Tick it in Advice › Tasks once done.`, `Échéance dépassée (${dateFr(due)}). À cocher dans Conseils › Tâches une fois faite.`)
          : due === today
            ? L('Due today. Tick it in Advice › Tasks once done.', 'Pour aujourd’hui. À cocher dans Conseils › Tâches une fois faite.')
            : L(`Due on ${dateFr(due)}. Tick it in Advice › Tasks once done.`, `Pour le ${dateFr(due)}. À cocher dans Conseils › Tâches une fois faite.`),
      });
    }
  }
  return out;
}

/**
 * Historique des alertes et repères de cours, dans la base du suivi de patrimoine.
 * notify(personId, [alertes nouvelles]) : canal de notification (facultatif).
 * extra(personId, today) : conditions d'autres modules (accès bancaires…), même forme que evaluateAlerts.
 */
export function openAlerts(store, { extra = null } = {}) {
  const { db } = store;
  db.exec(SCHEMA);
  const rowOut = (r) => ({
    id: r.id, key: r.key, kind: r.kind, level: r.level, title: r.title, text: r.text,
    openedAt: r.opened_at, updatedAt: r.updated_at, closedAt: r.closed_at, notifiedAt: r.notified_at, seenAt: r.seen_at,
  });

  function marksBefore(id, date, days = 400) {
    return db.prepare('SELECT date, idx, total, prices FROM alert_marks WHERE person = ? AND date < ? ORDER BY date DESC LIMIT ?').all(id, date, days)
      .map((m) => ({ date: m.date, idx: m.idx, total: m.total, prices: JSON.parse(m.prices) }))
      .reverse();
  }

  /**
   * Évalue les alertes d'un patrimoine. withMark : enregistre le repère de la
   * séance du jour (après les cours de clôture). Renvoie les alertes ouvertes par ce passage.
   */
  async function check(id, { today, withMark = false, now = new Date(), notify = null } = {}) {
    const data = store.read(id);
    let marks = marksBefore(id, today);
    const prev = marks.at(-1);
    let move = null;
    let idx = null;
    if (!withMark) {
      // Hors clôture : dernier repère connu, pour garder ouverte une baisse depuis le plus haut.
      const own = db.prepare('SELECT idx FROM alert_marks WHERE person = ? AND date = ?').get(id, today);
      if (own) idx = own.idx;
      else if (prev) {
        idx = prev.idx;
        marks = marks.slice(0, -1);
      }
    } else if (data.positions.length) {
      const prices = priceMap(data.positions);
      if (prev) {
        move = marketMove(data.positions, prev.prices);
        idx = prev.idx * (1 + move.pct / 100);
      } else idx = 100;
      db.prepare('INSERT OR REPLACE INTO alert_marks (person, date, idx, total, prices) VALUES (?, ?, ?, ?, ?)')
        .run(id, today, idx, Math.round(totals(data.positions).invested * 100) / 100, JSON.stringify(prices));
    }
    // Langue de l'instance (null tant qu'aucun navigateur ne l'a enregistrée : alertes en anglais, comme avant).
    const lang = store.language?.() || null;
    const current = evaluateAlerts({ ...data, today, marks, move, idx, lang: lang || 'en' });
    if (extra && alertSettings(data.settings).enabled) current.push(...extra(id, today, lang));
    const iso = now.toISOString();
    const open = db.prepare('SELECT * FROM alerts WHERE person = ? AND closed_at IS NULL').all(id);
    const openKeys = new Map(open.map((r) => [r.key, r]));
    // Les clés d'évènement contiennent la date de la séance : une seule alerte par séance.
    const known = db.prepare("SELECT 1 FROM alerts WHERE person = ? AND kind = 'event' AND key = ?");
    const opened = [];
    const ins = db.prepare('INSERT INTO alerts (person, key, kind, level, title, text, opened_at, updated_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const a of current) {
      if (a.kind === 'event') {
        if (known.get(id, a.key)) continue;
        // Un évènement est clos dès sa création : il reste dans l'historique.
        const r = ins.run(id, a.key, a.kind, a.level, a.title, a.text, iso, iso, iso);
        opened.push({ ...a, id: Number(r.lastInsertRowid) });
      } else if (openKeys.has(a.key)) {
        db.prepare('UPDATE alerts SET title = ?, text = ?, level = ?, updated_at = ? WHERE id = ?').run(a.title, a.text, a.level, iso, openKeys.get(a.key).id);
      } else {
        const r = ins.run(id, a.key, a.kind, a.level, a.title, a.text, iso, iso, null);
        opened.push({ ...a, id: Number(r.lastInsertRowid) });
      }
    }
    const still = new Set(current.map((a) => a.key));
    for (const r of open) if (!still.has(r.key)) db.prepare('UPDATE alerts SET closed_at = ? WHERE id = ?').run(iso, r.id);
    if (opened.length && notify) {
      try {
        const sent = await notify(id, opened, data);
        if (sent !== false) {
          const mark = db.prepare('UPDATE alerts SET notified_at = ? WHERE id = ?');
          for (const a of opened) mark.run(iso, a.id);
        }
      } catch (e) {
        console.log(`patrimoine ${id} : notification impossible (${e.message})`);
      }
    }
    return opened;
  }

  return {
    check,
    /** Repère de séance déjà enregistré pour ce jour ? */
    hasMark: (id, date) => !!db.prepare('SELECT 1 FROM alert_marks WHERE person = ? AND date = ?').get(id, date),
    /** Alertes en cours et évènements des `days` derniers jours, les plus récents d'abord. */
    list(id, { days = 30, now = new Date() } = {}) {
      store.read(id);
      const since = new Date(now.getTime() - days * 86_400_000).toISOString();
      const rows = db.prepare('SELECT * FROM alerts WHERE person = ? AND (closed_at IS NULL OR opened_at >= ? OR closed_at >= ?) ORDER BY opened_at DESC, id DESC').all(id, since, since);
      return rows.map(rowOut);
    },
    /** Marque comme vues les alertes d'un patrimoine (toutes, ou celles des ids donnés). */
    markSeen(id, ids = null, now = new Date()) {
      store.read(id);
      const iso = now.toISOString();
      if (Array.isArray(ids)) {
        const up = db.prepare('UPDATE alerts SET seen_at = ? WHERE person = ? AND id = ? AND seen_at IS NULL');
        for (const x of ids) up.run(iso, id, Number(x));
      } else db.prepare('UPDATE alerts SET seen_at = ? WHERE person = ? AND seen_at IS NULL').run(iso, id);
    },
  };
}
