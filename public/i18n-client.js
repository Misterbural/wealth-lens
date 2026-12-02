// Browser i18n wrapper over /i18n.js (English default, French toggle).
// Persists selection in localStorage['wealth-lens-lang'] and provides DOM auto-translation.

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
  movementTypeLabel,
  normalizeLang,
  repartitionLabelI18n,
  RISK_PROFILE_I18N,
  scopeLabel,
  sectorLabel,
  t as translate,
} from '/i18n.js';

const STORAGE_KEY = 'wealth-lens-lang';

function readStoredLang() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === 'en' || v === 'fr') return v;
  } catch {}
  return DEFAULT_LANG;
}

let currentLang = readStoredLang();
document.documentElement.lang = currentLang;

export function getLang() {
  return currentLang;
}

export function setLang(lang, { reload = true } = {}) {
  const next = normalizeLang(lang);
  currentLang = next;
  document.documentElement.lang = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {}
  if (reload) location.reload();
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
export const labelAccountKind = (k) => accountKindLabel(k, currentLang);
export const labelBudgetCategory = (cat) => budgetCategoryLabel(cat, currentLang);
export const labelSector = (s) => sectorLabel(s, currentLang);
export const labelCountry = (c) => countryLabel(c, currentLang);
export const labelCrisis = (name) => crisisLabel(name, currentLang);
export const labelRiskProfile = (k) => RISK_PROFILE_I18N[k]?.[currentLang] || k || '';
export const labelHousehold = (k) => HOUSEHOLD_I18N[k]?.[currentLang] || k || '';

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
