// Browser i18n wrapper over /i18n.js (English / French) with DOM auto-translation.
// Language resolution, in order:
//   1. the choice remembered on this browser (localStorage['wealth-lens-lang'], cookie 'wl-lang'),
//   2. the language saved on the server for this instance (adoptServerLang, once the API answers),
//   3. on a first visit, the browser's preferred languages (navigator.languages), English otherwise.
// Changing the language (setLang) saves it on this browser and on the server, so every device
// opens in the same language next time.

import {
  accountKindLabel,
  assetClassLabel,
  bondSleeveLabel,
  budgetCategoryLabel,
  countryLabel,
  crisisLabel,
  DEFAULT_LANG,
  HOUSEHOLD_I18N,
  localeOf,
  movementTypeHelp,
  movementTypeLabel,
  SWAP_HELP,
  SWAP_LABEL,
  normalizeLang,
  SUPPORTED_LANGS,
  repartitionLabelI18n,
  RISK_PROFILE_I18N,
  scopeLabel,
  sectorLabel,
  t as translate,
} from '/i18n.js';

const STORAGE_KEY = 'wealth-lens-lang';
const COOKIE = 'wl-lang';
const SUPPORTED = new Set(SUPPORTED_LANGS);

function readStoredLang() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (SUPPORTED.has(v)) return v;
  } catch {}
  try {
    const m = document.cookie.match(/(?:^|;\s*)wl-lang=(en|fr)\b/);
    if (m) return m[1];
  } catch {}
  return null;
}

/** First supported language in the browser's preference list (navigator.languages). */
export function browserLang(nav = globalThis.navigator) {
  const list = nav?.languages?.length ? nav.languages : [nav?.language];
  for (const l of list) {
    const code = String(l || '').toLowerCase().split(/[-_]/)[0];
    if (SUPPORTED.has(code)) return code;
  }
  return DEFAULT_LANG;
}

function remember(lang) {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {}
  try {
    document.cookie = `${COOKIE}=${lang}; Path=/; Max-Age=${400 * 86400}; SameSite=Lax`;
  } catch {}
}

/** Saves the language on the server (instance preference); silent when offline or signed out. */
function saveOnServer(lang) {
  try {
    fetch('/api/patrimoine/preferences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lang }),
      keepalive: true,
    }).catch(() => {});
  } catch {}
}

let storedLang = readStoredLang();
let currentLang = storedLang || browserLang();
document.documentElement.lang = currentLang;

export function getLang() {
  return currentLang;
}

export function setLang(lang, { reload = true, persist = true } = {}) {
  const next = normalizeLang(lang);
  currentLang = next;
  storedLang = next;
  document.documentElement.lang = next;
  remember(next);
  if (persist) saveOnServer(next);
  if (reload) location.reload();
}

/**
 * Reconciles this browser with the language saved on the server (GET /api/patrimoine → lang).
 * The server value wins, so a language chosen on one device follows on the others; when the
 * server has none yet, the language in use here is saved there. Returns true when the page
 * reloads to switch language.
 */
export function adoptServerLang(serverLang) {
  const s = SUPPORTED.has(serverLang) ? serverLang : null;
  if (!s) {
    saveOnServer(currentLang);
    return false;
  }
  if (s === currentLang) {
    if (storedLang !== s) {
      storedLang = s;
      remember(s);
    }
    return false;
  }
  // Guard against a reload loop when this browser cannot store anything.
  try {
    if (sessionStorage.getItem('wl-lang-adopted') === s) return false;
    sessionStorage.setItem('wl-lang-adopted', s);
  } catch {
    return false;
  }
  setLang(s, { persist: false });
  return true;
}

export const isFr = () => currentLang === 'fr';
export const locale = () => localeOf(currentLang);
export const t = (key, params = null) => translate(key, params, currentLang);
export const tr = (en, fr) => (currentLang === 'fr' ? fr : en);

if (typeof globalThis !== 'undefined') {
  globalThis.WL_I18N = { getLang, setLang, isFr, locale, t, tr };
}

export const labelClass = (cls) => assetClassLabel(cls, currentLang);
export const labelScope = (sc) => scopeLabel(sc, currentLang);
export const labelRepartition = (lbl) => repartitionLabelI18n(lbl, currentLang);
export const labelBondSleeve = (sl) => bondSleeveLabel(sl, currentLang);
export const labelMovementType = (tp) => movementTypeLabel(tp, currentLang);
export const swapHelp = () => SWAP_HELP[currentLang];
/** Nom d'un mouvement du journal : son type, ou « Échange crypto » pour une vente sans retour en euros. */
export const labelMovement = (m) => (m.type === 'vente' && m.swap ? SWAP_LABEL[currentLang] : labelMovementType(m.type));
export const labelMovementHelp = (tp, frHelp) => movementTypeHelp(tp, currentLang, frHelp);
export const labelAccountKind = (k) => accountKindLabel(k, currentLang);
export const labelBudgetCategory = (cat) => budgetCategoryLabel(cat, currentLang);
/** Appareil d'une session (le serveur écrit « Chrome on Windows »). */
export const labelDevice = (d) => tr(d, String(d || '').replace(' on ', ' sur ').replace('Unknown device', 'Appareil inconnu'));
export const labelSector = (s) => sectorLabel(s, currentLang);
export const labelCountry = (c) => countryLabel(c, currentLang);
export const labelCrisis = (name) => crisisLabel(name, currentLang);
export const labelRiskProfile = (k) => RISK_PROFILE_I18N[k]?.[currentLang] || k || '';
export const labelHousehold = (k) => HOUSEHOLD_I18N[k]?.[currentLang] || k || '';
const MCP_SCOPE_FR = {
  'budget:write': 'Budget (catégories, règles, opérations manuelles, enveloppes, abonnements)',
  'suivi:write': 'Suivi (tâches et notes)',
  'portefeuille:write': 'Portefeuille (ajout de mouvements, positions manuelles, profil, relevé mensuel — aucune suppression)',
  'sync:trigger': 'Synchronisations (banques DSP2 et cours)',
};
/** Description d'un scope d'écriture MCP (en : libellé envoyé par le serveur). */
export const labelMcpScope = (sc, en) => (currentLang === 'fr' && MCP_SCOPE_FR[sc]) || en || sc;

/** Applies data-i18n, data-i18n-placeholder, data-i18n-title, data-i18n-aria inside root. */
export function applyStaticI18n(root = document) {
  document.documentElement.lang = currentLang;
  for (const el of root.querySelectorAll('[data-i18n]')) {
    const val = t(el.dataset.i18n);
    if (val) el.textContent = val;
  }
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) {
    const val = t(el.dataset.i18nPlaceholder);
    if (val) el.setAttribute('placeholder', val);
  }
  for (const el of root.querySelectorAll('[data-i18n-title]')) {
    const val = t(el.dataset.i18nTitle);
    if (val) el.setAttribute('title', val);
  }
  for (const el of root.querySelectorAll('[data-i18n-aria]')) {
    const val = t(el.dataset.i18nAria);
    if (val) el.setAttribute('aria-label', val);
  }
}

export { localeOf };
