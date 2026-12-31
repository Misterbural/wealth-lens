/* global Chart */
// Core mobile module for Wealth Lens (/app): state, API, formatting, bottom sheets, and chart touch.
import { addMonths, buildCurve, currentMonth, isMonth, monthIndex, parisDate, settingsPatch } from '/patrimoine-model.js';
import {
  adoptServerLang, applyStaticI18n, getLang, labelAccountKind, labelBondSleeve, labelBudgetCategory, labelClass, labelCountry, labelMovement, labelMovementHelp, labelMovementType, labelRepartition, labelScope, labelSector, locale, setLang, swapHelp, t, tr,
} from '/i18n-client.js';
import { copyForgotten, forgetLocalCopy } from '/local-copy.js';

// Textes fixes de mobile.html (aria-label, chargement) dans la langue choisie.
if (typeof document !== 'undefined') applyStaticI18n();

export {
  getLang, labelAccountKind, labelBondSleeve, labelBudgetCategory, labelClass, labelCountry, labelMovement, labelMovementHelp, labelMovementType, labelRepartition, labelScope, labelSector, locale, setLang, swapHelp, t, tr,
};

export function clearPeopleCache() {
  try {
    localStorage.removeItem('patrimoine-app-people');
    sessionStorage.removeItem('patrimoine-app-person');
  } catch {}
}

async function loadPeople() {
  let kept = null;
  try {
    kept = JSON.parse(localStorage.getItem('patrimoine-app-people') || 'null');
  } catch {}
  try {
    const res = await fetch('/api/patrimoine', { headers: { Accept: 'application/json' }, cache: 'no-store' });
    if (res.status === 401) {
      forgetLocalCopy();
      location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`);
      return { people: [], defaultPerson: null, androidPackage: null };
    }
    if (res.ok) {
      const d = await res.json();
      adoptServerLang(d?.lang);
      const list = Array.isArray(d?.people) ? d.people : [];
      const v = { people: list, defaultPerson: d.defaultPerson || list[0]?.id || null, androidPackage: d.androidPackage || null };
      try {
        if (list.length) localStorage.setItem('patrimoine-app-people', JSON.stringify(v));
        else localStorage.removeItem('patrimoine-app-people');
      } catch {}
      return v;
    }
  } catch {}
  if (kept?.people?.length) return kept;
  return { people: [], defaultPerson: null, androidPackage: null };
}
const PEOPLE_INFO = await loadPeople();
export const PEOPLE = PEOPLE_INFO.people;
export const DEFAULT_PERSON = PEOPLE.some((p) => p.id === PEOPLE_INFO.defaultPerson) ? PEOPLE_INFO.defaultPerson : (PEOPLE[0]?.id || null);
export const ANDROID_PACKAGE = PEOPLE_INFO.androidPackage;
function pickPerson() {
  if (!PEOPLE.length) return null;
  const known = (id) => PEOPLE.some((p) => p.id === id);
  const asked = new URLSearchParams(location.search).get('p');
  try {
    if (known(asked)) sessionStorage.setItem('patrimoine-app-person', asked);
    const kept = sessionStorage.getItem('patrimoine-app-person');
    return known(kept) ? kept : DEFAULT_PERSON;
  } catch {
    return known(asked) ? asked : DEFAULT_PERSON;
  }
}
export const PERSON = pickPerson();
export const PERSON_NAME = PEOPLE.find((p) => p.id === PERSON)?.name || '';
export function switchPerson(id) {
  try {
    if (id === DEFAULT_PERSON) sessionStorage.removeItem('patrimoine-app-person');
    else sessionStorage.setItem('patrimoine-app-person', id);
  } catch {}
  history.replaceState(null, '', id === DEFAULT_PERSON ? '/app#synthese' : `/app?p=${encodeURIComponent(id)}#synthese`);
  location.reload();
}
export const TODAY = currentMonth();
export const DAY = 86_400_000;
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const num = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
export const today = () => parisDate();

export function pref(key, fallback) {
  try {
    const v = localStorage.getItem(`patrimoine-app-${key}`);
    return v === null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}
export function setPref(key, value) {
  try {
    localStorage.setItem(`patrimoine-app-${key}`, JSON.stringify(value));
  } catch {}
}
export function sessionPref(key, fallback) {
  try {
    const v = sessionStorage.getItem(`patrimoine-app-${key}`);
    return v === null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}
export function setSessionPref(key, value) {
  try {
    sessionStorage.setItem(`patrimoine-app-${key}`, JSON.stringify(value));
  } catch {}
}

// ------------------------------------------------------------------ formatting

export const ui = { masked: false };
try {
  ui.masked = localStorage.getItem('patrimoine-masked') === '1';
} catch {}
const HIDDEN = '•••••';
/** Nombre à d décimales : signe moins typographique, jamais « −0 ». */
export const nf = (v, d = 0) => (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d }).replace('-', '−');
/** Signe d'une valeur arrondie à d décimales : aucun pour une valeur affichée 0. */
const signOf = (v, d = 0) => (Math.abs(v) < 0.5 * 10 ** -d ? '' : v > 0 ? '+' : '−');
export const euro = (v, d = 0) => (!Number.isFinite(v) ? '—' : ui.masked ? `${HIDDEN} €` : `${nf(v, d)} €`);
/** Prix d'une part : 2 à 4 décimales (4,9685 €), pour que quantité × prix retombe sur le montant. */
export const unitPrice = (v) => euro(v, Math.max(2, Math.min(4, String(Number(Number(v).toFixed(4))).split('.')[1]?.length || 0)));
export const signedEuro = (v, d = 0) => (!Number.isFinite(v) ? '—' : `${signOf(v, d)}${euro(Math.abs(v), d)}`);
export const pct = (v, d = 1) => (Number.isFinite(v) ? `${nf(v, d)}%` : '—');
export const signedPct = (v, d = 1) => (!Number.isFinite(v) ? '—' : `${signOf(v, d)}${pct(Math.abs(v), d)}`);
export const compact = (v) => (ui.masked ? `${HIDDEN} €` : !Number.isFinite(v) ? '—' : Math.abs(v) >= 1e6 ? `${nf(v / 1e6, 2)} M€` : `${nf(v / 1000, Math.abs(v) < 1e5 ? 1 : 0)} k€`);
export const maskText = (txt) => (ui.masked ? String(txt).replace(/[+−-]?\d[\d\s  .,]*\s?(k€|M€|€)/g, `${HIDDEN} €`) : String(txt));
export const qty = (v) => (num(v) === null ? '—' : Number(v).toLocaleString(locale(), { maximumFractionDigits: 6 }));
export const cls = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
export const monthName = (m) => {
  if (!isMonth(m)) return '—';
  return new Date(`${m}-01T00:00:00Z`).toLocaleDateString(locale(), { month: 'short', year: 'numeric', timeZone: 'UTC' });
};
export const dayLabel = (tsVal) => new Date(tsVal).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const dateTime = (iso) => new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const dayText = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—');
export const dayShort = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '—');
/** French elision "de / d'" before vowel or silent h (e.g. "d'Alex", "de Sam"). */
export const deName = (name) => (/^[aeiouyàâäéèêëîïôöùûüh]/i.test(String(name || '').trim()) ? `d’${name}` : `de ${name}`);
export const adaptAlertText = (txt) => String(txt ?? '')
  .replace(/Vérifier la colonne Cotation\./g, tr('Check ticker in Portfolio.', 'Vérifier la cotation dans Portefeuille.'))
  .replace(/(\d)\s+%/g, '$1%');
export const plural = (n, word, many = `${word}s`) => `${n} ${n > 1 ? many : word}`;
export const months = (n) => (n >= 24 ? `${Math.floor(n / 12)} ${tr('yrs', 'ans')}${n % 12 ? ` ${n % 12} ${tr('mo', 'mois')}` : ''}` : `${n} ${tr('mo', 'mois')}`);

// ------------------------------------------------------------------ state & server

export const state = {
  data: null,
  alerts: [],
  tab: 'synthese',
  loadedAt: 0,
  charts: [],
  live: false,
  offline: false,
  cachedAt: null,
  catalog: null,
};
export const hooks = { render: () => {}, reload: async () => {} };

const CACHE_KEY = `patrimoine-app-data-${PERSON || 'none'}`;
export function readCache() {
  if (!PERSON) return null;
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    return c?.data?.positions && c.at ? c : null;
  } catch {
    return null;
  }
}
export function writeCache() {
  if (!PERSON || !state.live || !state.data || pending.size || copyForgotten()) return;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ at: new Date(state.loadedAt).toISOString(), data: state.data, alerts: state.alerts, today: state.today || null, safety: state.safety || null }));
  } catch {}
}

export async function api(path, body, { fresh = false } = {}) {
  let res;
  try {
    res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw Object.assign(new Error(navigator.onLine === false ? tr('No connection.', 'Pas de connexion.') : tr('Server unreachable.', 'Serveur injoignable.')), { network: true });
  }
  if (fresh && res.headers.get('X-Patrimoine-Copie')) throw Object.assign(new Error(tr('No connection.', 'Pas de connexion.')), { network: true });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.authRequired) {
    forgetLocalCopy();
    location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`);
    throw Object.assign(new Error(data.error || tr('Authentication required.', 'Authentification requise.')), { status: 401, authRequired: true });
  }
  if (!res.ok) throw Object.assign(new Error(data.error || `${tr('Error', 'Erreur')} ${res.status}`), { status: res.status });
  if (data?.settings && typeof data.settings === 'object') settingsBase.set(data.settings, structuredClone(data.settings));
  return data;
}
const settingsBase = new WeakMap();
async function send(collection) {
  if (collection !== 'settings') {
    const r = await api(`${base()}/${collection}`, { value: payload(collection), rev: state.data.revisions?.[collection] });
    if (r?.revisions && state.data.revisions) state.data.revisions[collection] = r.revisions[collection];
    return r;
  }
  const current = state.data.settings;
  const prev = settingsBase.get(current);
  if (!prev) return api(`${base()}/settings`, { value: current });
  const patch = settingsPatch(prev, current);
  if (!patch) return null;
  const sent = structuredClone(current);
  await api(`${base()}/settings-patch`, { value: patch });
  settingsBase.set(current, sent);
  return null;
}
export const base = () => `/api/patrimoine/${encodeURIComponent(PERSON || '')}`;
const JOURNAL_PAIR = { movements: 'positions', positions: 'movements' };
async function sendJournal() {
  const revs = state.data.revisions || {};
  const r = await api(`${base()}/journal`, { movements: payload('movements'), positions: payload('positions'), revs: { movements: revs.movements, positions: revs.positions } });
  if (r?.revisions && state.data.revisions) Object.assign(state.data.revisions, { movements: r.revisions.movements, positions: r.revisions.positions });
  return r;
}

function payload(collection) {
  const v = state.data[collection];
  if (collection === 'notes') return v.filter((n) => n.title?.trim() || n.body?.trim());
  if (collection === 'todos') return v.filter((x) => x.text?.trim());
  if (collection === 'positions') return v.map((p) => ({ ...p, label: p.label?.trim() || t('unnamed') }));
  if (collection === 'goals') return v.map((g) => ({ ...g, name: g.name?.trim() || t('unnamed') }));
  return v;
}

export const pending = new Map();
// Génération des saisies locales et enregistrements en cours : une réponse de cours partie avant
// une saisie (ou pendant un enregistrement) ne doit pas remplacer les données de l'écran.
export const edits = { seq: 0, inFlight: 0 };
/** Enregistre une collection entière après une courte pause (les appuis successifs sont regroupés). */
export function save(collection, delay = 600) {
  // Copie de l'appareil à l'écran (hors ligne, ou serveur pas encore joint) : rien ne part,
  // la modification est annulée plutôt que de laisser croire qu'elle est enregistrée.
  if (!state.live) {
    const c = readCache();
    if (c) state.data = c.data;
    // Après le geste en cours : l'écran revient à la copie, et ce message remplace celui du geste.
    setTimeout(() => {
      hooks.render();
      refreshSheet();
      toast(state.offline ? tr('Offline: change not saved.', 'Hors ligne : modification non enregistrée.') : tr('Syncing data: try again in a moment.', 'Mise à jour des données en cours : réessayez dans un instant.'));
    }, 0);
    return;
  }
  edits.seq++;
  clearTimeout(pending.get(collection));
  pending.set(collection, setTimeout(async () => {
    pending.delete(collection);
    const pair = JOURNAL_PAIR[collection];
    const both = pair && pending.has(pair);
    if (both) {
      clearTimeout(pending.get(pair));
      pending.delete(pair);
    }
    edits.inFlight++;
    try {
      await (both ? sendJournal() : send(collection));
    } catch (e) {
      if (e.status === 409) {
        // Changée ailleurs entre-temps (synchro, frais, site) : rechargée plutôt qu'écrasée.
        for (const t of pending.values()) clearTimeout(t);
        pending.clear();
        await hooks.reload().catch(() => {});
      }
      toast(e.status === 409 ? e.message : `Échec de l'enregistrement : ${e.message}`);
    } finally {
      edits.inFlight--;
    }
  }, delay));
}

let toastTimer = null;
export function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

// ------------------------------------------------------------------ dérivés communs

export function goalMonth() {
  const g = state.data.settings.projection.goalMonth;
  return isMonth(g) ? g : addMonths(TODAY, 15 * 12);
}
export function curve() {
  const d = state.data;
  const until = [goalMonth(), TODAY].sort((a, b) => monthIndex(b) - monthIndex(a))[0];
  return buildCurve(d.settings, d.targets, d.history, until, d.targetPlan);
}
export function getSetting(path) {
  return path.split('.').reduce((o, k) => o?.[k], state.data.settings);
}
export function setSetting(path, value) {
  const keys = path.split('.');
  let o = state.data.settings;
  for (const k of keys.slice(0, -1)) o = o[k] ||= {};
  o[keys.at(-1)] = value;
}

// ------------------------------------------------------------------ petits composants

export const segBtn = (attr, v, label, cur) => `<button type="button" ${attr}="${esc(v)}" aria-pressed="${cur === v}">${label}</button>`;
export const seg = (attr, options, cur, extra = '') => `<div class="seg" ${extra}>${options.map(([v, l]) => segBtn(attr, v, l, cur)).join('')}</div>`;
/** Onglets d'un écran (deux ou trois sous-écrans). */
export const subtabs = (attr, options, cur) => `<div class="tabs2" role="tablist">${options
  .map(([v, l]) => `<button type="button" role="tab" ${attr}="${esc(v)}" aria-selected="${cur === v}">${l}</button>`)
  .join('')}</div>`;
export const kpi = (label, value, sub = '', valueCls = '') => `<div class="k"><div class="l">${esc(label)}</div><div class="v ${valueCls}">${value}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;
export const srow = (label, value, valueCls = '') => `<div class="srow"><span>${label}</span><b class="${valueCls}">${value}</b></div>`;
export const chev = '<span class="chev" aria-hidden="true">›</span>';

/** Deux appuis pour une action qui efface : le premier change le libellé du bouton. */
export function confirmTap(el, text = 'Confirmer') {
  if (el.dataset.confirm) return true;
  el.dataset.confirm = '1';
  el.dataset.label = el.textContent;
  el.textContent = text;
  el.classList.add('danger');
  setTimeout(() => {
    if (!el.isConnected) return;
    delete el.dataset.confirm;
    el.textContent = el.dataset.label;
    el.classList.remove('danger');
  }, 4000);
  return false;
}

// ------------------------------------------------------------------ panneaux du bas

let sheetEl = null;
let sheetRender = null;
let sheetTrigger = null;
export const sheetOpen = () => !!sheetEl;
export const sheetNode = () => sheetEl;
/** Rendu du panneau ouvert (pour y revenir depuis un autre panneau). */
export const sheetRenderFn = () => sheetRender;

/**
 * Ouvre un panneau du bas (renderFn renvoie son HTML). Un panneau ouvert depuis un
 * autre le remplace, sans nouvelle entrée d'historique : le bouton retour ferme tout.
 */
export function openSheet(renderFn) {
  if (sheetEl) {
    sheetRender = renderFn;
    refreshSheet();
    sheetEl.scrollTop = 0;
    return;
  }
  sheetTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  const sheet = document.createElement('div');
  sheet.className = 'sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.tabIndex = -1;
  document.body.append(scrim, sheet);
  sheetEl = sheet;
  sheetRender = renderFn;
  refreshSheet();
  scrim.addEventListener('click', () => dismissSheet());
  bindSheetDrag(sheet, scrim);
  requestAnimationFrame(() => {
    scrim.classList.add('open');
    sheet.classList.add('open');
    sheet.focus({ preventScroll: true });
  });
  // Le bouton retour d'Android ferme le panneau.
  history.pushState({ sheet: true }, '');
}
/** Ferme le panneau ouvert depuis l'appli (comme le bouton retour). */
export function dismissSheet() {
  if (sheetEl) history.back();
}

// Fermeture unifiée par touche Escape et bouton ✕ [data-sheet-close] sur toutes les bottom-sheets.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && sheetOpen()) {
    e.preventDefault();
    dismissSheet();
  }
});
document.addEventListener('click', (e) => {
  if (e.target.closest?.('[data-sheet-close]') && sheetOpen()) {
    e.preventDefault();
    dismissSheet();
  }
});

// Glisser le panneau vers le bas le ferme (depuis la poignée, ou n'importe où quand il est en haut de son défilement).
function bindSheetDrag(sheet, scrim) {
  let startY = null;
  let lastY = 0;
  let lastT = 0;
  let speed = 0;
  let dragging = false;
  sheet.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || e.target.closest('input, select, textarea, .stepper, .chart-box, input[type="range"]')) return;
    startY = e.touches[0].clientY;
    lastY = startY;
    lastT = e.timeStamp;
    speed = 0;
    dragging = false;
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (startY === null) return;
    const y = e.touches[0].clientY;
    const dy = y - startY;
    if (!dragging) {
      // Le geste devient un glisser du panneau seulement vers le bas, et si le contenu est déjà tout en haut.
      if (dy < 6 || (sheet.scrollTop > 0 && !e.target.closest('.grab'))) {
        if (Math.abs(dy) > 6) startY = null;
        return;
      }
      dragging = true;
      sheet.style.transition = 'none';
    }
    e.preventDefault();
    speed = (y - lastY) / Math.max(1, e.timeStamp - lastT);
    lastY = y;
    lastT = e.timeStamp;
    const off = Math.max(0, dy - 6);
    sheet.style.transform = `translateY(${off}px)`;
    scrim.style.opacity = String(Math.max(0, 1 - off / sheet.offsetHeight));
  }, { passive: false });
  const end = () => {
    if (startY === null) return;
    const off = lastY - startY;
    startY = null;
    if (!dragging) return;
    dragging = false;
    sheet.style.transition = '';
    scrim.style.opacity = '';
    if (off > Math.min(140, sheet.offsetHeight * 0.3) || speed > 0.6) {
      sheet.style.transform = 'translateY(100%)';
      history.back();
    } else {
      sheet.style.transform = '';
    }
  };
  sheet.addEventListener('touchend', end);
  sheet.addEventListener('touchcancel', end);
}

export function refreshSheet() {
  if (!sheetEl) return;
  // Champ en cours de saisie : on ne redessine pas sous le doigt (le clavier se fermerait).
  const scroll = sheetEl.scrollTop;
  sheetEl.innerHTML = `<div class="grab"></div>${sheetRender()}`;
  sheetEl.scrollTop = scroll;
  for (const fn of afterSheet) fn(sheetEl);
}
const afterSheet = [];
/** Appelée après chaque rendu de panneau (courbes dans un panneau…). */
export const onSheetRender = (fn) => afterSheet.push(fn);

export function closeSheet(silent) {
  if (!sheetEl) return;
  const sheet = sheetEl;
  const scrim = sheet.previousElementSibling;
  const trigger = sheetTrigger;
  sheetEl = null;
  sheetRender = null;
  sheetTrigger = null;
  const restoreFocus = () => {
    if (trigger?.isConnected && typeof trigger.focus === 'function') trigger.focus({ preventScroll: true });
  };
  if (silent) {
    sheet.remove();
    scrim?.remove();
    restoreFocus();
    return;
  }
  sheet.classList.remove('open');
  scrim?.classList.remove('open');
  restoreFocus();
  setTimeout(() => {
    sheet.remove();
    scrim?.remove();
  }, 220);
}

// ------------------------------------------------------------------ courbes

export function destroyCharts() {
  for (const c of state.charts) c.destroy();
  state.charts = [];
}

export function chartDefaults() {
  Chart.defaults.font.family = 'Inter, system-ui, sans-serif';
  Chart.defaults.color = css('--text-3');
}

/** Valeur d'une série {x, y} à la date x (interpolation linéaire), null hors de la série. */
export function valueAt(points, x) {
  if (!points.length || x < points[0].x - DAY || x > points.at(-1).x + DAY) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].x <= x) lo = mid;
    else hi = mid;
  }
  const a = points[lo];
  const b = points[hi];
  if (a.y === null || b.y === null) return a.y ?? b.y ?? null;
  if (x <= a.x || a.x === b.x) return a.y;
  if (x >= b.x) return b.y;
  return a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
}

/** Trait vertical et points à la date lue au doigt (chart.$hoverX). Les séries sans trait (bandes) n'ont pas de point. */
export const hoverLine = {
  id: 'hoverLine',
  afterDatasetsDraw(chart) {
    const hx = chart.$hoverX;
    if (hx === null || hx === undefined) return;
    const x = chart.scales.x.getPixelForValue(hx);
    const { top, bottom } = chart.chartArea;
    const g = chart.ctx;
    g.save();
    g.strokeStyle = css('--text-3');
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x, top);
    g.lineTo(x, bottom);
    g.stroke();
    for (const ds of chart.data.datasets) {
      if (!ds.borderWidth || ds.noDot) continue;
      const v = valueAt(ds.data, hx);
      if (v === null) continue;
      g.fillStyle = ds.borderColor;
      g.beginPath();
      g.arc(x, chart.scales.y.getPixelForValue(v), 4, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  },
};

const touchBindings = new WeakMap();

/** Glisser le doigt sur la courbe lit les valeurs : onRead(x) pendant le geste, onRead(null) au lâcher. */
export function bindChartTouch(canvas, chart, { min, max, onRead }) {
  touchBindings.get(canvas)?.abort();
  const ac = new AbortController();
  touchBindings.set(canvas, ac);
  const read = (e) => {
    if (!chart.ctx || !canvas.isConnected) return;
    const r = canvas.getBoundingClientRect();
    const v = chart.scales.x.getValueForPixel(e.clientX - r.left);
    chart.$hoverX = Math.max(min, Math.min(max, v));
    chart.draw();
    onRead(chart.$hoverX);
  };
  const end = () => {
    if (!chart.ctx || !canvas.isConnected) return;
    chart.$hoverX = null;
    chart.draw();
    onRead(null);
  };
  const opt = { signal: ac.signal };
  canvas.addEventListener('pointerdown', read, opt);
  canvas.addEventListener('pointermove', (e) => (e.pointerType === 'mouse' || e.buttons || e.pressure > 0) && read(e), opt);
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) canvas.addEventListener(ev, end, opt);
}

/** Axe des dates (x en millisecondes) et axe des montants à droite, pour toutes les courbes de l'appli. */
export function timeScales({ min, max, yMin, yMax, yFormat = (v) => (ui.masked ? '' : compact(v)), beginAtZero = false }) {
  return {
    x: { type: 'linear', min, max, grid: { display: false }, border: { display: false }, ticks: { maxTicksLimit: 5, maxRotation: 0, font: { size: 10.5 }, callback: (v) => new Date(v).toLocaleDateString(locale(), { month: 'short', year: '2-digit', timeZone: 'UTC' }) } },
    y: {
      position: 'right', min: yMin, max: yMax, beginAtZero, grid: { color: css('--border') }, border: { display: false },
      ticks: { maxTicksLimit: 4, font: { size: 10.5 }, callback: yFormat },
      afterBuildTicks(scale) {
        const ticks = scale.ticks || [];
        if (ticks.length <= 2) return;
        const span = scale.max - scale.min;
        if (!(span > 0)) return;
        // Évite la collision verticale entre une borne (ex. 79,8 k€) et le tick rond le plus proche (100 k€).
        const minGap = span * 0.16;
        const kept = [...ticks];
        if (kept.length > 2 && kept[1].value - kept[0].value < minGap) kept.shift();
        if (kept.length > 2 && kept.at(-1).value - kept.at(-2).value < minGap) kept.pop();
        const filtered = [kept[0]];
        for (let i = 1; i < kept.length; i++) {
          if (kept[i].value - filtered.at(-1).value >= span * 0.13) filtered.push(kept[i]);
        }
        scale.ticks = filtered;
      },
    },
  };
}

/** Lignes d'encart sous une courbe : une puce par série, à la date lue (ou à la date par défaut). */
export function readoutHtml(date, items, extra = '') {
  return `<span class="date">${date}${extra}</span>${items
    .map(({ label, color, dash, value }) => `<span><i class="${dash ? 'dash' : ''}" style="--c:${color}"></i>${esc(label)} <b>${value}</b></span>`)
    .join('')}`;
}
