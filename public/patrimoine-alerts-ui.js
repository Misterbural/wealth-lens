// Alertes de la page /patrimoine : bandeau des alertes non vues, carte « Alertes »
// de l'onglet Conseils (historique), carte « Alertes et notifications » de l'onglet Réglages
// (seuils, notifications push de cet appareil, bilan mensuel).
// Les alertes sont calculées par le serveur après la clôture (voir src/patrimoine-alerts.js).

import { locale, tr } from '/i18n-client.js';

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${tr('Error', 'Erreur')} ${res.status}`);
  return data;
}

const RECENT_DAYS = 7;
const dateTime = (iso) => new Date(iso).toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;

function urlBase64ToUint8Array(base64) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/**
 * ctx : { person(), people(), settings(), saveSettings(), mask(text), showTab(tab) }.
 * Renvoie { load(), renderCard() } : load() à chaque changement de patrimoine,
 * renderCard() quand l'onglet Conseils ou Réglages s'affiche.
 */
export function initAlerts(ctx) {
  let alerts = [];
  let push = { subscribed: false, people: [], endpoint: null, error: null, busy: false };

  // ---------------------------------------------------------------- bandeau

  function bannerItems() {
    const since = Date.now() - RECENT_DAYS * 86_400_000;
    // Les règles d'allocation ont déjà leur propre bandeau, calculé en direct.
    return alerts.filter((a) => !a.seenAt && !a.key.startsWith('rule:') && (!a.closedAt || (a.kind === 'event' && new Date(a.openedAt) >= since)));
  }

  function renderBanner() {
    // Les plus graves d'abord, trois au plus : le reste est dans l'onglet Conseils.
    const all = bannerItems().sort((a, b) => (a.level === b.level ? 0 : a.level === 'alert' ? -1 : 1));
    const items = all.slice(0, 3);
    const more = all.length - items.length;
    $('#site-alerts').innerHTML = items
      .map(
        (a) => `<div class="note-alert ${a.level === 'warn' ? 'warn' : 'red'}" role="button" tabindex="0" data-alert-open="${a.id}"><span class="ico" aria-hidden="true">!</span>
          <span class="txt"><b>${esc(ctx.mask(a.title))}</b><small>${esc(ctx.mask(a.text || ''))}</small></span>
          <button type="button" class="icon-btn" data-alert-seen="${a.id}" aria-label="${esc(tr('Mark as seen', 'Marquer comme vue'))}" title="${esc(tr('Mark as seen', 'Marquer comme vue'))}">✕</button></div>`,
      )
      .join('') + (more > 0 ? `<button type="button" class="more-btn" data-alert-open="all">+ ${more} ${more > 1 ? tr('more alerts', 'autres alertes') : tr('more alert', 'autre alerte')}</button>` : '');
  }

  // ---------------------------------------------------------------- carte

  function renderHistory() {
    const box = $('#alerts-history');
    if (!box) return;
    if (!alerts.length) {
      box.innerHTML = `<p class="muted">${esc(tr('No alerts in the last 30 days.', 'Aucune alerte ces 30 derniers jours.'))}</p>`;
      return;
    }
    box.innerHTML = `<ul class="alert-list">${alerts
      .map((a) => {
        const st = a.kind === 'event' ? '' : a.closedAt ? `${tr('ended', 'terminée le')} ${dateTime(a.closedAt)}` : tr('ongoing', 'en cours');
        return `<li class="${a.level} ${a.closedAt && a.kind !== 'event' ? 'closed' : ''} ${a.seenAt ? '' : 'unseen'}">
          <div class="alert-line"><strong>${esc(ctx.mask(a.title))}</strong><span class="muted small">${dateTime(a.openedAt)}${st ? ` · ${st}` : ''}${a.notifiedAt ? ` · ${tr('notified', 'notifiée')}` : ''}</span></div>
          <div class="small">${esc(ctx.mask(a.text || ''))}</div></li>`;
      })
      .join('')}</ul>`;
    $('#alerts-seen-all').hidden = !alerts.some((a) => !a.seenAt);
  }

  function renderSettings() {
    const box = $('#alerts-settings');
    if (!box) return;
    const s = ctx.settings().alerts || {};
    const L = tr;
    const items = [
      ['dayDrop', L('Portfolio single-session drop', 'Baisse du portefeuille sur une séance'), '%', 0.5],
      ['drawdown', L('Drawdown from peak', 'Baisse depuis le plus haut'), '%', 1],
      ['drawdownDays', L('over the last', 'sur les derniers'), L('days', 'jours'), 1],
      ['lineDrop', L('Single-asset session drop', 'Baisse d’une ligne sur une séance'), '%', 1],
      ['drift', L('Target allocation drift (no bands)', 'Écart à la cible (cibles sans seuils)'), L('pts', 'points'), 0.5],
      ['staleDays', L('Stale quote older than', 'Cours non mis à jour depuis'), L('trading days', 'jours de bourse'), 1],
    ];
    box.innerHTML = `<label class="check"><input type="checkbox" data-alert-setting="enabled" ${s.enabled !== false ? 'checked' : ''}> ${L('Alerts enabled for this profile', 'Alertes actives pour ce profil')}</label>
      <label class="check"><input type="checkbox" data-alert-setting="rules" ${s.rules !== false ? 'checked' : ''}> ${L('Allocation band rules (min/max thresholds)', 'Règles d’allocation (seuils bas et haut)')}</label>
      <label class="check"><input type="checkbox" data-alert-setting="emailRules" ${s.emailRules !== false ? 'checked' : ''}> ${L('Email alert when a target breaches its band', 'Email quand une cible sort de sa fourchette')}</label>
      <label class="check"><input type="checkbox" data-alert-setting="tasks" ${s.tasks !== false ? 'checked' : ''}> ${L('Remind dated tasks a week before they are due', 'Rappeler les tâches datées une semaine avant l’échéance')}</label>
      <label class="check"><input type="checkbox" data-alert-setting="closeSummary" ${s.closeSummary ? 'checked' : ''}> ${L('End-of-session summary push (~17:55 Paris)', 'Notification récapitulatif de séance (~17 h 55 Paris)')}</label>
      <div class="alert-thresholds">${items.map(
        ([k, label, unit, step]) => `<label><span>${label}</span><span class="with-unit"><input type="number" min="0" step="${step}" value="${s[k] ?? ''}" placeholder="${esc(tr('off', 'désactivée'))}" data-alert-setting="${k}"> ${unit}</span></label>`,
      ).join('')}</div>
      <p class="muted small">${L('Leave empty to disable an alert. Drops are measured on closing prices only (excluding deposits/withdrawals).', 'Champ vide : alerte désactivée. Les baisses sont mesurées sur les cours de clôture (apports et ventes exclus).')}</p>`;
  }

  function renderPush() {
    const box = $('#alerts-push');
    if (!box) return;
    if (!pushSupported()) {
      box.innerHTML = isIos() && !standalone()
        ? `<p class="small">${esc(tr('On iPhone, first add the site to your Home Screen (Share → “Add to Home Screen”), then open it from the icon to enable notifications.', 'Sur iPhone, ajoutez d’abord le site à l’écran d’accueil (Partager → « Sur l’écran d’accueil »), puis ouvrez-le depuis l’icône pour activer les notifications.'))}</p>`
        : `<p class="small muted">${esc(tr('This browser does not support push notifications.', 'Ce navigateur ne gère pas les notifications push.'))}</p>`;
      return;
    }
    const denied = Notification.permission === 'denied';
    const people = ctx.people();
    const chosen = push.subscribed ? push.people : [ctx.person()];
    box.innerHTML = `<div class="push-row">
        <span class="push-state ${push.subscribed ? 'on' : ''}">${push.subscribed ? tr('Enabled on this device', 'Activées sur cet appareil') : tr('Disabled on this device', 'Désactivées sur cet appareil')}</span>
        <button type="button" class="${push.subscribed ? 'btn-secondary' : 'btn-primary'}" id="push-toggle" ${push.busy || denied ? 'disabled' : ''}>${push.subscribed ? tr('Disable', 'Désactiver') : tr('Enable notifications', 'Activer les notifications')}</button>
        ${push.subscribed ? `<button type="button" class="btn-secondary" id="push-test" ${push.busy ? 'disabled' : ''}>${tr('Send a test', 'Envoyer un essai')}</button>` : ''}
      </div>
      <div class="push-people"><span class="muted small">${tr('Profiles followed:', 'Patrimoines suivis :')}</span>${people
        .map((p) => `<label class="check"><input type="checkbox" data-push-person="${esc(p.id)}" ${chosen.includes(p.id) ? 'checked' : ''}> ${esc(p.name)}</label>`)
        .join('')}</div>
      ${denied ? `<p class="small alert-text">${esc(tr('Notifications are blocked for this site: allow them in your browser settings.', 'Notifications bloquées pour ce site : autorisez-les dans les réglages du navigateur.'))}</p>` : ''}
      ${push.error ? `<p class="small alert-text">${esc(push.error)}</p>` : ''}`;
  }

  // ---------------------------------------------------------------- bilan mensuel par email

  let report = { status: null, busy: false, message: '', error: '' };
  const monthFr = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString(locale(), { month: 'long', year: 'numeric' });
  const previousMonth = () => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };

  function renderReport() {
    const box = $('#report-email');
    if (!box) return;
    const s = report.status;
    const id = encodeURIComponent(ctx.person());
    const month = previousMonth();
    if (!s) {
      box.innerHTML = report.error ? `<p class="small alert-text">${esc(report.error)}</p>` : `<p class="small muted">${tr('Loading…', 'Chargement…')}</p>`;
      return;
    }
    const last = s.sends[0];
    const state = !s.configured
      ? esc(tr('Sending is not configured on the server (address and SMTP account).', 'Envoi non configuré sur le serveur (adresse et compte SMTP).'))
      : s.enabled
        ? tr(
          `Sent on the 1<sup>st</sup> of each month around 8 AM to ${esc(s.to)}.${last ? ` Last one: ${esc(monthFr(last.month))}, on ${dateTime(last.sentAt)}.` : ''}`,
          `Envoyé le 1<sup>er</sup> de chaque mois vers 8 h à ${esc(s.to)}.${last ? ` Dernier : ${esc(monthFr(last.month))}, le ${dateTime(last.sentAt)}.` : ''}`,
        )
        : esc(tr('No automatic report for this profile.', 'Pas de bilan automatique pour ce patrimoine.'));
    box.innerHTML = `<p class="small">${state}</p>
      <div class="push-row">
        <a class="btn-secondary" href="/patrimoine/bilan?p=${id}&month=${month}" target="_blank" rel="noopener">${tr('Preview', 'Aperçu')} ${esc(monthFr(month))}</a>
        ${s.configured ? `<button type="button" class="btn-secondary" id="report-send" ${report.busy ? 'disabled' : ''}>${tr('Send now', 'Envoyer maintenant')}</button>` : ''}
      </div>
      ${report.message ? `<p class="small">${esc(report.message)}</p>` : ''}
      ${report.error ? `<p class="small alert-text">${esc(report.error)}</p>` : ''}`;
    $('#report-send')?.addEventListener('click', async () => {
      report = { ...report, busy: true, message: '', error: '' };
      renderReport();
      try {
        const r = await api(`/api/patrimoine/${id}/report`, { month });
        report.message = `${tr('Sent to', 'Envoyé à')} ${r.to}.`;
      } catch (e) {
        report.error = e.message;
      }
      report.busy = false;
      renderReport();
    });
  }

  async function loadReport() {
    try {
      report.status = await api(`/api/patrimoine/${encodeURIComponent(ctx.person())}/report`);
    } catch (e) {
      report.status = null;
      report.error = e.message;
    }
    renderReport();
  }

  function renderCard() {
    renderPush();
    loadReport();
    renderSettings();
    renderHistory();
  }

  // ---------------------------------------------------------------- données

  async function load() {
    try {
      // Réévalue les alertes d'état (règles, écarts, cours) sans notifier : la page est ouverte.
      const r = await api(`/api/patrimoine/${encodeURIComponent(ctx.person())}/alerts`, { check: true });
      alerts = r.alerts;
    } catch {
      alerts = [];
    }
    renderBanner();
    renderHistory();
    if (wantCard) {
      wantCard = false;
      openCard();
    }
  }

  async function markSeen(ids) {
    const r = await api(`/api/patrimoine/${encodeURIComponent(ctx.person())}/alerts`, { seen: ids || true });
    alerts = r.alerts;
    renderBanner();
    renderHistory();
  }

  async function registration() {
    return navigator.serviceWorker.register('/sw.js', { scope: '/' });
  }

  async function loadPush() {
    if (!pushSupported()) return renderPush();
    try {
      const reg = await navigator.serviceWorker.getRegistration('/');
      const sub = reg && (await reg.pushManager.getSubscription());
      if (sub) {
        const st = await api('/api/push/status', { endpoint: sub.endpoint });
        push = { ...push, ...st, endpoint: sub.endpoint };
        // Abonnement oublié par le serveur (expiré) : on le renvoie.
        if (!st.subscribed && localStorage.getItem('patrimoine-push-people')) {
          const people = JSON.parse(localStorage.getItem('patrimoine-push-people'));
          push = { ...push, ...(await api('/api/push/subscribe', { subscription: sub.toJSON(), people })) };
        }
      }
    } catch (e) {
      push.error = e.message;
    }
    renderPush();
  }

  const checkedPeople = () => [...document.querySelectorAll('[data-push-person]')].filter((x) => x.checked).map((x) => x.dataset.pushPerson);

  async function subscribe(people) {
    const reg = await registration();
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') throw new Error(tr('Permission denied: notifications stay disabled.', 'Autorisation refusée : les notifications restent désactivées.'));
      const { publicKey } = await api('/api/push');
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
    }
    const st = await api('/api/push/subscribe', { subscription: sub.toJSON(), people, label: navigator.userAgent.slice(0, 100) });
    try {
      localStorage.setItem('patrimoine-push-people', JSON.stringify(people));
    } catch {}
    push = { ...push, ...st, endpoint: sub.endpoint };
  }

  async function unsubscribe() {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = reg && (await reg.pushManager.getSubscription());
    if (sub) {
      await api('/api/push/unsubscribe', { endpoint: sub.endpoint });
      await sub.unsubscribe();
    }
    try {
      localStorage.removeItem('patrimoine-push-people');
    } catch {}
    push = { ...push, subscribed: false, people: [], endpoint: null };
  }

  async function busy(fn) {
    push.busy = true;
    push.error = null;
    renderPush();
    try {
      await fn();
    } catch (e) {
      push.error = e.message;
    } finally {
      push.busy = false;
      renderPush();
    }
  }

  // ---------------------------------------------------------------- évènements

  function openCard() {
    ctx.showTab('conseils');
    requestAnimationFrame(() => $('#alertes')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  document.addEventListener('click', (e) => {
    const seen = e.target.closest('[data-alert-seen]');
    if (seen) {
      e.stopPropagation();
      return markSeen([Number(seen.dataset.alertSeen)]).catch(() => {});
    }
    if (e.target.closest('[data-alert-open]')) return openCard();
    if (e.target.closest('#alerts-seen-all')) return markSeen(null).catch(() => {});
    if (e.target.closest('#push-toggle')) {
      return busy(async () => {
        if (push.subscribed) return unsubscribe();
        const people = checkedPeople();
        if (!people.length) throw new Error(tr('Tick at least one profile.', 'Cochez au moins un patrimoine.'));
        return subscribe(people);
      });
    }
    if (e.target.closest('#push-test')) return busy(() => api('/api/push/test', { endpoint: push.endpoint }));
    return undefined;
  });
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-alert-open]')) {
      e.preventDefault();
      openCard();
    }
  });
  document.addEventListener('change', (e) => {
    const el = e.target;
    if (el.matches('[data-push-person]') && push.subscribed) {
      const people = checkedPeople();
      if (people.length) busy(() => subscribe(people));
      else busy(unsubscribe);
    }
    if (el.matches('[data-alert-setting]')) {
      const s = ctx.settings();
      s.alerts = { ...(s.alerts || {}) };
      const k = el.dataset.alertSetting;
      if (el.type === 'checkbox') s.alerts[k] = el.checked;
      else s.alerts[k] = el.value === '' ? null : Math.max(0, Number(el.value));
      ctx.saveSettings();
    }
  });

  let wantCard = location.hash === '#alertes';
  loadPush();
  return {
    load,
    renderCard,
    /** Nouveau rendu (montants masqués ou non). */
    render() {
      renderBanner();
      renderHistory();
    },
  };
}
