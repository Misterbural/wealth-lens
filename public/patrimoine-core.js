// Wealth Lens desktop UI — Shared state, formatting helpers and server I/O (load, debounced saves, conflict reload) for the desktop UI.
import { addMonths, buildCurve, currentMonth, isMonth, monthIndex, monthLabel, parisDate, settingsPatch } from '/patrimoine-model.js';
import { locale, t, tr } from '/i18n-client.js';
import { forgetLocalCopy } from '/local-copy.js';
import { renderAll } from '/patrimoine.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// Privacy toggle: masks euro amounts while keeping percentages visible.
let masked = false;
try {
  masked = localStorage.getItem('patrimoine-masked') === '1';
} catch {}
/** Only this module may reassign `masked`; the privacy toggle goes through this setter. */
const setMaskedValue = (on) => {
  masked = on;
};
const HIDDEN = '•••••';
/** Nombre à d décimales : signe moins typographique, jamais « −0 ». */
const nf = (v, d = 0) => (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d }).replace('-', '−');
/** Signe d'une valeur arrondie à d décimales : aucun pour une valeur affichée 0. */
const signOf = (v, d = 0) => (Math.abs(v) < 0.5 * 10 ** -d ? '' : v > 0 ? '+' : '−');
const euro = (v, d = 0) => (!Number.isFinite(v) ? '—' : masked ? `${HIDDEN} €` : `${nf(v, d)} €`);
/** Prix d'une part : 2 à 4 décimales (4,9685 €), pour que quantité × prix retombe sur le montant. */
const unitPrice = (v) => euro(v, Math.max(2, Math.min(4, String(Number(Number(v).toFixed(4))).split('.')[1]?.length || 0)));
/** Masks euro amounts inside already-formatted strings (e.g. advice messages). */
const maskText = (txt) => (masked ? String(txt).replace(/[+−-]?\d[\d\s\u202f\u00a0.,]*\s?(k€|M€|€)/g, `${HIDDEN} €`) : txt);
const signedEuro = (v) => `${signOf(v)}${euro(Math.abs(v))}`;
const pct = (v, d = 1) => (Number.isFinite(v) ? `${nf(v, d)}%` : '—');
const signedPct = (v, d = 1) => `${signOf(v, d)}${pct(Math.abs(v), d)}`;
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const compact = (v) => (masked ? `${HIDDEN} €` : Math.abs(v) >= 1e6 ? `${(v / 1e6).toLocaleString(locale(), { maximumFractionDigits: 2 }).replace('-', '−')} M€` : `${nf(v / 1000)} k€`);
const numOrNull = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const isoDay = () => parisDate();
const fmtMonth = (ym) => (isMonth(ym) ? new Date(`${ym}-01T00:00:00Z`).toLocaleDateString(locale(), { month: 'short', year: 'numeric', timeZone: 'UTC' }) : monthLabel(ym));

const TODAY = currentMonth();

function readSitePref(key, fallback) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

const state = {
  people: [],
  defaultPerson: null,
  androidPackage: '',
  person: null,
  data: null,
  today: null,
  safety: null,
  widget: null,
  widgetKey: null,
  widgetMsg: '',
  widgetBusy: false,
  catalog: [],
  tab: 'synthese',
  charts: {},
  lensOpen: {},
  lensFilter: {},
  lensSearchOpen: false,
  lensGeo: readSitePref('patrimoine-lens-geo', 'country') === 'zone' ? 'zone' : 'country',
  lens: null,
  filters: { search: '', scope: '', envelope: '', assetClass: '', pocket: '', goal: '' },
  mcSeed: 42,
  mcUnit: 'courants',
  evoZoom: null,
};

// ------------------------------------------------------------------ serveur

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.authRequired) {
    forgetLocalCopy();
    location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`);
    throw Object.assign(new Error(data.error || tr('Authentication required.', 'Authentification requise.')), { status: 401, authRequired: true });
  }
  if (!res.ok) throw Object.assign(new Error(data.error || `${tr('Error', 'Erreur')} ${res.status}`), { status: res.status });
  rememberSettings(data);
  return data;
}

// Réglages tels que reçus du serveur : seuls les réglages changés depuis repartent
// (une page restée ouverte n'écrase plus ceux modifiés ailleurs).
const settingsBase = new WeakMap();
function rememberSettings(data) {
  if (data?.settings && typeof data.settings === 'object') settingsBase.set(data.settings, structuredClone(data.settings));
}
/** Envoie une collection ; pour les réglages, seulement ce qui a changé. */
async function send(person, collection) {
  if (collection !== 'settings') {
    // rev : version des données chargées ; refusé (409) si le serveur a changé la collection entre-temps.
    const r = await api(`/api/patrimoine/${encodeURIComponent(person)}/${collection}`, { value: payload(collection), rev: state.data.revisions?.[collection] });
    if (person === state.person && r?.revisions && state.data.revisions) state.data.revisions[collection] = r.revisions[collection];
    return r;
  }
  const current = state.data.settings;
  const base = settingsBase.get(current);
  if (!base) return api(`/api/patrimoine/${encodeURIComponent(person)}/settings`, { value: current });
  const patch = settingsPatch(base, current);
  if (!patch) return null;
  const sent = structuredClone(current);
  await api(`/api/patrimoine/${encodeURIComponent(person)}/settings-patch`, { value: patch });
  settingsBase.set(current, sent);
  return null;
}

// Un mouvement et les quantités qui en découlent partent ensemble (une seule écriture côté serveur).
const JOURNAL_PAIR = { movements: 'positions', positions: 'movements' };
async function sendJournal(person) {
  const revs = state.data.revisions || {};
  const r = await api(`/api/patrimoine/${encodeURIComponent(person)}/journal`, { movements: payload('movements'), positions: payload('positions'), revs: { movements: revs.movements, positions: revs.positions } });
  if (person === state.person && r?.revisions && state.data.revisions) Object.assign(state.data.revisions, { movements: r.revisions.movements, positions: r.revisions.positions });
  return r;
}
/** Envoie une collection, avec sa paire mouvements/positions si celle-ci attend aussi. */
async function sendWithPair(person, collection) {
  const pair = JOURNAL_PAIR[collection];
  if (pair && pending.has(pair)) {
    clearTimeout(pending.get(pair).timer);
    pending.delete(pair);
    return sendJournal(person);
  }
  return send(person, collection);
}

const pending = new Map();
function setSaveState(text, cls = '') {
  const el = $('#save-state');
  el.textContent = text;
  el.className = `save-state ${cls}`;
}
/** Saves a collection after a short debounce so rapid keystrokes are coalesced. */
function save(collection, delay = 500) {
  const person = state.person;
  clearTimeout(pending.get(collection)?.timer);
  setSaveState(t('pendingChanges'));
  const timer = setTimeout(async () => {
    pending.delete(collection);
    setSaveState(t('saving'));
    try {
      await sendWithPair(person, collection);
      if (!pending.size) setSaveState(t('saved'), 'ok');
      document.dispatchEvent(new CustomEvent('wl:saved', { detail: { collection } }));
    } catch (e) {
      if (e.status === 409) return reloadAfterConflict(e);
      setSaveState(`${t('saveFailed')}: ${e.message}`, 'err');
    }
  }, delay);
  pending.set(collection, { timer });
}
/** Collection changed elsewhere: reload instead of overwriting newer state. */
async function reloadAfterConflict(e) {
  for (const p of pending.values()) clearTimeout(p.timer);
  pending.clear();
  try {
    state.data = { bankSynced: state.data.bankSynced, ...(await api(`/api/patrimoine/${encodeURIComponent(state.person)}`)) };
    renderAll();
  } finally {
    setSaveState(e.message, 'err');
  }
}
async function flushSaves() {
  for (const [collection, p] of pending) {
    clearTimeout(p.timer);
    pending.delete(collection);
    await sendWithPair(state.person, collection);
  }
}
function payload(collection) {
  const v = state.data[collection];
  if (collection === 'notes') return v.filter((n) => n.title?.trim() || n.body?.trim());
  if (collection === 'todos') return v.filter((x) => x.text?.trim());
  if (collection === 'positions') return v.map((p) => ({ ...p, label: p.label?.trim() || t('unnamed') }));
  if (collection === 'goals') return v.map((g) => ({ ...g, name: g.name?.trim() || t('unnamed') }));
  return v;
}

// ------------------------------------------------------------------ derived

function goalMonth() {
  const g = state.data.settings.projection.goalMonth;
  return isMonth(g) ? g : addMonths(TODAY, 15 * 12);
}
function curve() {
  const d = state.data;
  const until = [goalMonth(), TODAY].sort((a, b) => monthIndex(b) - monthIndex(a))[0];
  return buildCurve(d.settings, d.targets, d.history, until, d.targetPlan);
}
function sortedHistory() {
  return [...state.data.history].sort((a, b) => monthIndex(a.month) - monthIndex(b.month));
}

export {
  $, $$, TODAY, api, compact, css, curve, esc, euro, flushSaves, fmtMonth, goalMonth, isoDay, maskText, masked, numOrNull, pct, pending, save, sendWithPair, setMaskedValue, setSaveState, signedEuro, signedPct, sortedHistory, state, unitPrice,
};
