// Logique pure de routage hiérarchique (#<tab>/<subtab>), dégradés Canvas sûrs
// et légende de la courbe d'évolution pour l'appli mobile (/app).

export const ROUTE_TABS = new Set(['synthese', 'allocation', 'portefeuille', 'budget', 'avenir']);
export const ROUTE_PAGES = new Set(['conseils', 'reglages']);

/** Sous-onglets valides par onglet (identifiants internes). */
export const ROUTE_SUBS = {
  allocation: new Set(['class', 'pocket', 'bond', 'lens']),
  portefeuille: new Set(['positions', 'mouvements', 'perf', 'tax']),
  budget: new Set(['synthese', 'ops', 'abos', 'envelopes']),
  avenir: new Set(['objectifs', 'projection', 'rente', 'backtest']),
};

// Alias lisibles dans le hash (#allocation/composition ↔ sous-onglet interne 'lens').
const SUB_TO_SLUG = { allocation: { lens: 'composition' } };
const SLUG_TO_SUB = { allocation: { composition: 'lens' } };

/**
 * Parse un hash d'URL (#<tab>, #<tab>/<subtab> ou legacy #performance).
 * Renvoie { tab, sub, explicitSub } où sub est null s'il est absent ou invalide pour cet onglet.
 */
export function parseRouteHash(rawHash) {
  const h = String(rawHash || '').replace(/^#/, '').trim();
  if (!h) return { tab: 'synthese', sub: null, explicitSub: false };
  if (h === 'performance') return { tab: 'portefeuille', sub: 'perf', explicitSub: true };
  const [tabPart, subPart] = h.split('/');
  const tab = ROUTE_TABS.has(tabPart) || ROUTE_PAGES.has(tabPart) ? tabPart : 'synthese';
  const allowed = ROUTE_SUBS[tab];
  if (!allowed || !subPart) return { tab, sub: null, explicitSub: false };
  const mapped = SLUG_TO_SUB[tab]?.[subPart] || subPart;
  if (!allowed.has(mapped)) return { tab, sub: null, explicitSub: false };
  return { tab, sub: mapped, explicitSub: true };
}

/** Formate un couple (tab, sub) en hash canonique (#<tab>/<slug> ou #<tab>). */
export function formatRouteHash(tab, sub = null) {
  const allowed = ROUTE_SUBS[tab];
  if (allowed && sub && allowed.has(sub)) {
    const slug = SUB_TO_SLUG[tab]?.[sub] || sub;
    return `#${tab}/${slug}`;
  }
  return `#${tab}`;
}

/**
 * Contrôleur d'historique hiérarchique testable sans DOM.
 * - Un changement de sous-onglet pousse #<tab>/<subtab> (sans doublon).
 * - Si l'entrée courante n'encodait pas encore le sous-onglet (ex. ouverture sur #budget),
 *   elle est d'abord normalisée via replaceState pour que Précédent revienne bien au sous-onglet initial.
 * - Sur popstate, une bottom-sheet ouverte se ferme en priorité sans dépiler la route.
 */
export function createRouteController({
  getHash,
  getHistoryState = () => null,
  pushState,
  replaceState,
  isSheetOpen,
  closeSheet,
  getTab,
  setTab,
  getSub,
  setSub,
  onScrollTop = () => {},
  render = () => {},
}) {
  let lastHash = null;

  function applyHash() {
    const h = getHash();
    lastHash = h;
    const { tab, sub } = parseRouteHash(h);
    setTab(tab);
    if (sub) setSub(tab, sub);
  }

  function onRoute() {
    applyHash();
    onScrollTop(false);
    render();
  }

  function normalizeCurrentHash() {
    const curTab = getTab();
    const curSub = getSub(curTab);
    const curCanonical = formatRouteHash(curTab, curSub);
    if (curSub && getHash() !== curCanonical) {
      replaceState(getHistoryState(), '', curCanonical);
    }
  }

  function goTab(tab) {
    closeSheet(true);
    if (getTab() === tab) return onScrollTop(true);
    normalizeCurrentHash();
    const target = formatRouteHash(tab, getSub(tab));
    pushState({ fromApp: true }, '', target);
    onRoute();
  }

  function goPage(route) {
    closeSheet(true);
    if (getTab() === route) return onScrollTop(true);
    normalizeCurrentHash();
    pushState({ fromApp: true }, '', formatRouteHash(route));
    onRoute();
  }

  function goRoute(tab, sub = null, { fromSheet = false } = {}) {
    const curTab = getTab();
    const curSub = getSub(curTab);
    const effectiveSub = sub ?? getSub(tab);
    if (!fromSheet && curTab === tab && (!effectiveSub || curSub === effectiveSub)) {
      return onScrollTop(true);
    }
    const target = formatRouteHash(tab, effectiveSub);
    if (fromSheet && isSheetOpen()) {
      closeSheet(true);
      replaceState({ fromApp: true }, '', target);
    } else {
      closeSheet(true);
      normalizeCurrentHash();
      pushState({ fromApp: true }, '', target);
    }
    lastHash = target;
    setTab(tab);
    if (effectiveSub) setSub(tab, effectiveSub);
    onScrollTop(false);
    render();
  }

  function goSub(sub, opts = {}) {
    return goRoute(getTab(), sub, opts);
  }

  function onPopState() {
    if (isSheetOpen()) {
      closeSheet();
      return render();
    }
    onRoute();
  }

  function onHashChange() {
    const h = getHash();
    if (h === lastHash) return;
    closeSheet(true);
    onRoute();
  }

  return { applyHash, onRoute, goTab, goPage, goRoute, goSub, onPopState, onHashChange };
}

/**
 * Construit un CanvasGradient linéaire seulement si les 4 coordonnées sont finies.
 * Pendant une frame intermédiaire de resize Chart.js, chartArea peut contenir NaN/undefined :
 * sans garde-fou, ctx.createLinearGradient lève TypeError.
 */
export function safeLinearGradient(chart, coords, stops, fallback) {
  const a = chart?.chartArea;
  const ctx = chart?.ctx;
  if (!a || !ctx || typeof ctx.createLinearGradient !== 'function') return fallback;
  const [x0, y0, x1, y1] = coords(a);
  if (![x0, y0, x1, y1].every(Number.isFinite)) return fallback;
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  for (const [offset, color] of stops) g.addColorStop(offset, color);
  return g;
}

const DAY_MS = 86_400_000;

/** Borne haute lisible sur l'axe Y du graphe Synthèse (évite 1,19 M€ juste au-dessus de 1,16 M€). */
export function niceEvolutionYMax(rawMax, isGoal = false) {
  if (!(rawMax > 0)) return rawMax;
  const padded = rawMax * 1.02;
  if (!isGoal && rawMax <= 100_000) return padded;
  const step = rawMax >= 500_000 ? 50_000 : rawMax > 100_000 ? 10_000 : 5_000;
  return Math.ceil(padded / step) * step;
}

/**
 * Items affichés dans la légende (#readout) de la courbe Synthèse.
 * En mode Objectif au repos (hx === null), la courbe Projection commence à la fin du mois courant
 * (après lastReal) : on l'ajoute quand même dans la légende avec sa valeur finale à l'objectif.
 */
export function evolutionReadoutItems({ series, x, hx, range, goalLabel, valueAt, compact, lastReal = null, lastRealVal = null }) {
  const vals = series.map((s) => ({ s, v: valueAt(s.data, x) })).filter((r) => r.v !== null);
  const items = vals.map(({ s, v }) => ({
    label: s.label,
    color: s.swatch || s.borderColor,
    dash: s.dash,
    value: compact(v),
  }));
  if (range === 'goal' && hx === null && !vals.some((r) => r.s.label === 'Projection')) {
    const proj = series.find((s) => s.label === 'Projection');
    const lastPt = proj?.data?.at(-1);
    if (proj && lastPt && Number.isFinite(lastPt.y)) {
      items.push({
        label: goalLabel ? `Projection (${goalLabel})` : 'Projection',
        color: proj.swatch || proj.borderColor,
        dash: proj.dash,
        value: compact(lastPt.y),
      });
    }
  }
  const realVal = vals.find((v) => v.s.label === 'Réel' || v.s.label === 'Actual')?.v;
  const expectedVal = vals.find((v) => v.s.label === 'Attendue' || v.s.label === 'Expected')?.v;
  const gap = realVal !== undefined && expectedVal ? realVal - expectedVal : null;
  const isPastDrag = hx !== null && hx !== undefined && lastReal !== null && Math.floor(x / DAY_MS) < Math.floor(lastReal / DAY_MS);
  const todayDiff = isPastDrag && realVal > 0 && Number.isFinite(lastRealVal)
    ? { delta: lastRealVal - realVal, pct: ((lastRealVal - realVal) / realVal) * 100 }
    : null;
  return { items, gap, expectedVal, todayDiff };
}
