// Onglet Budget de l'appli mobile (/app) :
// 4 sous-onglets (Synthèse avec Flux en donut Entrées/Dépenses, Opérations filtrables par catégorie,
// Abos, Enveloppes), triage rapide au pouce et Word Picker en panneau du bas.

import { budgetCategoryLogoHtml } from '/brand-logos.js';
import {
  cadenceLabel, cadenceLabels, cycleRange, filterTransactions, formatDueBadge, groupConfirmedRecurring,
  nextCadenceDate, shiftAnchor, shiftYearMonth, transversalCategoryGroups,
} from '/budget-model.js';
import { tokenizeLabel } from '/budget-normalizer.js';
import { drawBudgetDonut, renderBudgetDonutHtml } from '/budget-sankey.js';
import { subscriptionCalendarHtml, subscriptionLogo } from '/subscription-calendar.js';
import { transactionLogoHtml } from '/merchant-logos.js';
import {
  $, api, base, chev, cls, confirmTap, dayShort, dayText, destroyCharts, esc, euro, hooks, labelBudgetCategory, monthName, openSheet, pct, plural, pref,
  refreshSheet, setPref, sheetOpen, signedEuro, srow, state, subtabs, toast, today, tr,
} from '/mobile-core.js';

const VALID_SUBS = new Set(['synthese', 'ops', 'abos', 'envelopes']);
const savedSub = pref('bg-sub', 'synthese');
const FLOW_MODE_KEY = 'bg-flow-mode';
const CACHE_TTL_MS = 60_000;
const OPS_PAGE_SIZE = 100;
const dateFr = (iso) => (iso ? iso.split('-').reverse().join('/') : '—');
const budgetMonthLabel = (iso) => (iso && iso.length >= 7 ? monthName(iso.slice(0, 7)) : '');
const readFlowMode = () => {
  try { return localStorage.getItem(FLOW_MODE_KEY) === 'gross' ? 'gross' : 'net'; } catch { return 'net'; }
};
const saveFlowMode = (mode) => {
  try { localStorage.setItem(FLOW_MODE_KEY, mode === 'gross' ? 'gross' : 'net'); } catch {}
};

const local = {
  sub: VALID_SUBS.has(savedSub) ? savedSub : 'synthese',
  flowTab: pref('bg-flow-tab', 'expense') === 'income' ? 'income' : 'expense',
  flowMode: readFlowMode(),
  mode: pref('bg-mode', 'cycle'),
  anchor: today(),
  loading: false,
  opsLoading: false,
  error: '',
  overview: null,
  categories: [],
  catById: new Map(),
  accounts: [],
  accByKey: new Map(),
  txData: { total: 0, items: [] },
  opsDisplayLimit: OPS_PAGE_SIZE,
  recurring: null,
  calMonth: null,
  calDay: null,
  recAllOpen: false,
  search: '',
  catFilter: '',
  uncatOnly: false,
  recurringOnly: false,
  selectedTx: null,
  selectedRecId: null,
  selectedRec: null,
  picker: null,
  pickerTimer: null,
  newTx: null,
  newEnv: null,
  newRec: null,
  serverCycleDay: null,
};

const cache = {
  gen: 0,
  metaLoaded: false,
  metaAt: 0,
  overviews: new Map(),
  periodTx: new Map(),
  uncatTx: null,
  queryTx: new Map(),
  inflight: new Map(),
  inflightOverview: new Map(),
  lastLoaded: null,
};
let leafOptCache = new Map();
let allCatFilterBaseHtml = null;
let reqSeq = 0;

const bBase = () => `${base()}/budget`;
const cycleDay = () => local.serverCycleDay || state.data?.settings?.budget?.cycleStartDay || 1;
const periodKeyOf = (mode = local.mode, anchor = local.anchor) => {
  const r = cycleRange(anchor, cycleDay(), mode, today());
  return `${r.mode}|${r.from}|${r.to}`;
};
const ovKeyOf = (mode = local.mode, anchor = local.anchor, flowMode = local.flowMode) => `${periodKeyOf(mode, anchor)}|${flowMode}`;

function setCategories(list) {
  local.categories = list || [];
  local.catById = new Map(local.categories.map((c) => [c.id, c]));
  leafOptCache = new Map();
  allCatFilterBaseHtml = null;
}

function setAccounts(list) {
  local.accounts = list || [];
  local.accByKey = new Map(local.accounts.map((a) => [a.accountKey, a]));
}

function invalidateCache({ keepMeta = false } = {}) {
  cache.gen++;
  cache.overviews.clear();
  cache.periodTx.clear();
  cache.uncatTx = null;
  cache.queryTx.clear();
  cache.inflight.clear();
  cache.inflightOverview.clear();
  cache.lastLoaded = null;
  if (!keepMeta) {
    cache.metaLoaded = false;
    cache.metaAt = 0;
  }
}

function leafCategories(kind = null) {
  const parents = new Set(local.categories.filter((c) => c.parentId).map((c) => c.parentId));
  return local.categories.filter((c) => !c.archived && !parents.has(c.id) && (!kind || c.kind === kind));
}

const catDisp = (c) => (c ? labelBudgetCategory(c) : '—');

function catName(id) {
  if (!id) return tr('Uncategorized', 'À trier');
  const c = local.catById.get(id);
  if (!c) return '—';
  const p = c.parentId ? local.catById.get(c.parentId) : null;
  return p ? `${catDisp(p)} › ${catDisp(c)}` : catDisp(c);
}

function catLeafName(id) {
  if (!id) return tr('Uncategorized', 'À trier');
  const c = local.catById.get(id);
  return c ? catDisp(c) : '—';
}

function catLogo(catId, opts = {}) {
  const cat = catId ? local.catById.get(catId) || null : null;
  const parent = cat?.parentId ? local.catById.get(cat.parentId) || null : null;
  return budgetCategoryLogoHtml(cat, { ...opts, parent });
}

function leafOptions(selectedId, { includeEmpty = true, emptyLabel = tr('Uncategorized', 'À trier') } = {}) {
  const cacheKey = `${includeEmpty ? 1 : 0}|${emptyLabel}`;
  let baseHtml = leafOptCache.get(cacheKey);
  if (baseHtml === undefined) {
    const leaves = leafCategories();
    const groups = { expense: [], income: [], transfer: [] };
    for (const c of leaves) {
      const p = c.parentId ? local.catById.get(c.parentId) : null;
      (groups[c.kind] ||= []).push({ id: c.id, lbl: p ? `${catDisp(p)} › ${catDisp(c)}` : catDisp(c) });
    }
    const labels = { expense: tr('Expenses', 'Dépenses'), income: tr('Income', 'Revenus'), transfer: tr('Transfers', 'Transferts') };
    baseHtml = includeEmpty ? `<option value="">${esc(emptyLabel)}</option>` : '';
    for (const k of ['expense', 'income', 'transfer']) {
      if (!groups[k].length) continue;
      baseHtml += `<optgroup label="${esc(labels[k])}">${groups[k].map((x) => `<option value="${x.id}">${esc(x.lbl)}</option>`).join('')}</optgroup>`;
    }
    leafOptCache.set(cacheKey, baseHtml);
  }
  const selNum = selectedId !== '' && selectedId !== null && selectedId !== undefined ? Number(selectedId) : NaN;
  if (!Number.isFinite(selNum)) return baseHtml;
  return baseHtml.replace(`value="${selNum}"`, `value="${selNum}" selected`);
}

function allCategoryFilterOptions(selected) {
  if (allCatFilterBaseHtml === null) {
    const active = local.categories.filter((c) => !c.archived);
    const trans = transversalCategoryGroups(active);
    const kinds = [['expense', tr('Expenses', 'Dépenses')], ['income', tr('Income', 'Revenus')], ['transfer', tr('Transfers', 'Transferts')]];
    let out = `<option value="">${esc(tr('All categories', 'Toutes catégories'))}</option><option value="__uncat__">${esc(tr('Uncategorized', 'À trier (non catégorisé)'))}</option>`;
    if (trans.length) {
      out += `<optgroup label="${esc(tr('Cross-category', 'Transversal'))}">${trans.map((g) => {
        const val = `ids:${g.categoryIds.join(',')}`;
        const lbl = `${tr('All', 'Toutes les')} "${g.label}" (${g.parentNames.join(', ')})`;
        return `<option value="${esc(val)}">${esc(lbl)}</option>`;
      }).join('')}</optgroup>`;
    }
    for (const [kind, title] of kinds) {
      const parents = active.filter((c) => c.kind === kind && !c.parentId);
      if (!parents.length) continue;
      let body = '';
      for (const p of parents) {
        body += `<option value="${p.id}">${esc(catDisp(p))}</option>`;
        for (const ch of active.filter((c) => c.parentId === p.id)) {
          body += `<option value="${ch.id}">  ↳ ${esc(catDisp(ch))}</option>`;
        }
      }
      out += `<optgroup label="${esc(title)}">${body}</optgroup>`;
    }
    allCatFilterBaseHtml = out;
  }
  const sel = String(selected ?? '');
  if (!sel) return allCatFilterBaseHtml;
  const token = `value="${esc(sel)}"`;
  return allCatFilterBaseHtml.replace(token, `${token} selected`);
}

function dedupFetch(key, fetcher) {
  if (cache.inflight.has(key)) return cache.inflight.get(key);
  const prom = Promise.resolve().then(fetcher).finally(() => {
    if (cache.inflight.get(key) === prom) cache.inflight.delete(key);
  });
  cache.inflight.set(key, prom);
  return prom;
}

function ingestBundle(gen, mode, anchor, flowMode, raw) {
  if (gen !== cache.gen) return null;
  const now = Date.now();
  const { categories, accounts, recurringFull, rules: _rules, periodTransactions, ...ov } = raw;
  if (Number.isFinite(ov.cycleStartDay)) local.serverCycleDay = ov.cycleStartDay;
  const pKey = ov.range ? `${ov.range.mode}|${ov.range.from}|${ov.range.to}` : periodKeyOf(mode, anchor);
  const oKey = `${pKey}|${flowMode}`;
  const clientPKey = periodKeyOf(mode, anchor);
  const clientOKey = `${clientPKey}|${flowMode}`;
  cache.overviews.set(oKey, { data: ov, at: now });
  if (clientOKey !== oKey) cache.overviews.set(clientOKey, { data: ov, at: now });
  if (periodTransactions) {
    cache.periodTx.set(pKey, { ...periodTransactions, at: now });
    if (clientPKey !== pKey) cache.periodTx.set(clientPKey, { ...periodTransactions, at: now });
  }
  if (Array.isArray(categories)) setCategories(categories);
  if (Array.isArray(accounts)) setAccounts(accounts);
  if (recurringFull) local.recurring = recurringFull;
  if (Array.isArray(categories) && Array.isArray(accounts) && recurringFull) {
    cache.metaLoaded = true;
    cache.metaAt = now;
  }
  cache.lastLoaded = { key: `${gen}|${mode}|${anchor}|${flowMode}`, at: now };
  if (oKey === ovKeyOf() || clientOKey === ovKeyOf()) {
    local.overview = ov;
  }
  return ov;
}

const BUNDLE_RANK = { '': 0, period: 1, full: 2 };

function fetchOverviewBundle(mode, anchor, flowMode, bundle) {
  const gen = cache.gen;
  const ovFlightKey = `${gen}|${mode}|${anchor}|${flowMode}`;
  const wantRank = BUNDLE_RANK[bundle || ''] || 0;
  const existing = cache.inflightOverview.get(ovFlightKey);
  if (existing && existing.rank >= wantRank) return existing.prom;
  const qs = `mode=${mode}&anchor=${encodeURIComponent(anchor)}&flowMode=${flowMode}${bundle ? `&bundle=${bundle}` : ''}`;
  const prom = dedupFetch(`ov|${gen}|${qs}`, async () => {
    const raw = await api(`${bBase()}/overview?${qs}`);
    return ingestBundle(gen, mode, anchor, flowMode, raw);
  }).finally(() => {
    if (cache.inflightOverview.get(ovFlightKey)?.prom === prom) cache.inflightOverview.delete(ovFlightKey);
  });
  cache.inflightOverview.set(ovFlightKey, { rank: wantRank, prom });
  return prom;
}

function activeOpsFilters() {
  return {
    search: local.search,
    categoryId: local.uncatOnly ? '' : local.catFilter,
    uncategorized: local.uncatOnly,
    recurringOnly: local.recurringOnly,
    limit: 2000,
  };
}

function needsServerTxQuery() {
  if (local.uncatOnly) {
    if ((local.overview?.kpis?.uncategorizedTotal ?? -1) === 0) return false;
    return !(cache.uncatTx && cache.uncatTx.complete);
  }
  const ptx = cache.periodTx.get(periodKeyOf());
  return !(ptx && ptx.complete);
}

function computeLocalOps() {
  const f = activeOpsFilters();
  if (local.uncatOnly) {
    if ((local.overview?.kpis?.uncategorizedTotal ?? -1) === 0) return { total: 0, items: [] };
    return filterTransactions(cache.uncatTx?.items || [], f, local.categories);
  }
  const ptx = cache.periodTx.get(periodKeyOf());
  return filterTransactions(ptx?.items || [], f, local.categories);
}

function buildTxQueryString() {
  const q = new URLSearchParams();
  if (!local.uncatOnly && local.overview?.range) {
    q.set('from', local.overview.range.from);
    q.set('to', local.overview.range.to);
  }
  if (local.search) q.set('search', local.search);
  if (local.catFilter && !local.uncatOnly) {
    const rawCat = String(local.catFilter);
    if (rawCat.startsWith('ids:')) q.set('categoryIds', rawCat.slice(4));
    else q.set('categoryId', rawCat);
  }
  if (local.uncatOnly) q.set('uncategorized', '1');
  if (local.recurringOnly) q.set('recurringOnly', '1');
  q.set('limit', '150');
  return q.toString();
}

async function ensureOpsData() {
  if (!needsServerTxQuery()) {
    local.txData = computeLocalOps();
    return;
  }
  const gen = cache.gen;
  if (local.uncatOnly) {
    const res = await dedupFetch(`uncat|${gen}`, () => api(`${bBase()}/transactions?uncategorized=1&limit=2000`));
    if (gen !== cache.gen) return;
    cache.uncatTx = { items: res.items || [], total: res.total || 0, complete: (res.items?.length || 0) >= (res.total || 0), at: Date.now() };
    if (cache.uncatTx.complete) {
      local.txData = computeLocalOps();
      return;
    }
  }
  const qs = buildTxQueryString();
  const hit = cache.queryTx.get(qs);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    local.txData = hit.data;
    return;
  }
  const res = await dedupFetch(`tx|${gen}|${qs}`, () => api(`${bBase()}/transactions?${qs}`));
  if (gen !== cache.gen) return;
  cache.queryTx.set(qs, { data: res, at: Date.now() });
  local.txData = res;
}

function setScreenBusy(busy) {
  const screen = $('#main .screen');
  if (!screen) return;
  if (busy) screen.setAttribute('aria-busy', 'true');
  else screen.removeAttribute('aria-busy');
}

async function refreshOpsOnly() {
  local.opsDisplayLimit = OPS_PAGE_SIZE;
  if (!needsServerTxQuery()) {
    local.opsLoading = false;
    local.txData = computeLocalOps();
    if ($('#bg-ops-list')) updateOpsDom();
    else if (state.tab === 'budget') paint();
    return;
  }
  const seq = ++reqSeq;
  local.opsLoading = true;
  setScreenBusy(true);
  try {
    await ensureOpsData();
    if (seq !== reqSeq) return;
    local.error = '';
  } catch (e) {
    if (seq !== reqSeq) return;
    local.error = e.network ? 'Budget indisponible hors ligne.' : e.message;
  } finally {
    if (seq === reqSeq) {
      local.opsLoading = false;
      if (state.tab === 'budget') {
        if ($('#bg-ops-list')) updateOpsDom();
        else paint();
      }
      setScreenBusy(local.loading || local.opsLoading);
    }
  }
}

async function ensureBudget({ force = false, keepMeta = false, background = false } = {}) {
  const ovKey = ovKeyOf();
  const pKey = periodKeyOf();
  const cachedOv = !force ? cache.overviews.get(ovKey) : null;
  const cachedPeriodTx = !force ? cache.periodTx.get(pKey) : null;
  const needMeta = !cache.metaLoaded || (force && !keepMeta);
  const needPeriodTx = !cachedPeriodTx && (local.sub === 'ops' || needMeta || !cachedOv);

  const reqFlightKey = `${cache.gen}|${local.mode}|${local.anchor}|${local.flowMode}`;
  const recentlyLoaded = cache.lastLoaded?.key === reqFlightKey && Date.now() - cache.lastLoaded.at < 2000;

  if (!force && cache.metaLoaded && (cachedOv || (recentlyLoaded && local.overview))) {
    if (cachedOv) local.overview = cachedOv.data;
    const ovAt = cachedOv?.at ?? cache.lastLoaded.at;
    const isStale = Date.now() - ovAt > CACHE_TTL_MS || Date.now() - cache.metaAt > CACHE_TTL_MS;
    if (local.sub === 'ops') {
      if (!needsServerTxQuery()) {
        local.txData = computeLocalOps();
      } else {
        await refreshOpsOnly();
      }
    }
    if (isStale && !background) {
      ensureBudget({ force: true, background: true });
    }
    return;
  }

  const seq = ++reqSeq;
  if (!background) {
    local.loading = true;
    local.error = '';
    setScreenBusy(true);
  }
  try {
    const bundle = needMeta ? 'full' : needPeriodTx ? 'period' : null;
    await fetchOverviewBundle(local.mode, local.anchor, local.flowMode, bundle);
    if (seq !== reqSeq) return;
    if (background) {
      cache.uncatTx = null;
      cache.queryTx.clear();
    }
    if (local.sub === 'ops') {
      await ensureOpsData();
    }
  } catch (e) {
    if (seq !== reqSeq) return;
    if (!background) local.error = e.network ? 'Budget indisponible hors ligne.' : e.message;
  } finally {
    if (seq === reqSeq) {
      local.loading = false;
      if (state.tab === 'budget') {
        if (background && local.sub === 'ops' && $('#bg-ops-list')) updateOpsDom();
        else paint();
      }
    }
  }
}

function fetchBudget(force = false, { keepMeta = false } = {}) {
  if (force) invalidateCache({ keepMeta });
  return ensureBudget({ force, keepMeta });
}

function periodBarHtml() {
  const r = local.overview?.range;
  const now = today();
  const isLatest = r && r.to >= now;
  return `<div class="bg-period">
    <button type="button" class="bg-nav-btn" data-bg-shift="-1" aria-label="${esc(tr('Previous period', 'Période précédente'))}">‹</button>
    <button type="button" class="bg-period-lbl" data-bg-mode-toggle title="${esc(tr('Toggle Month / Year', 'Basculer Mois / Année'))}">
      <b>${esc(r?.label || '…')}</b>
      <small>${esc(local.mode === 'year' ? tr('Year', 'Année') : tr('Month', 'Mois'))}${r ? ` · ${dayText(r.from)} – ${dayText(r.to)}` : ''}</small>
    </button>
    <button type="button" class="bg-nav-btn" data-bg-shift="1" ${isLatest ? 'disabled' : ''} aria-label="${esc(tr('Next period', 'Période suivante'))}">›</button>
  </div>`;
}

function envBarHtml(e, { withChevron = false } = {}) {
  const w = Math.min(100, Math.max(0, e.pct || 0));
  const marker = e.cyclePct !== null && e.cyclePct >= 0 && e.cyclePct <= 100
    ? `<i class="bg-env-mark" style="left:${e.cyclePct}%"></i>` : '';
  const dispName = labelBudgetCategory(e);
  return `<button type="button" class="bg-env-row" data-bg-env-ops="${e.categoryId}">
    <div class="bg-env-top"><span><i class="flow-dot" style="background:${esc(e.color)}"></i><b>${esc(dispName)}</b></span><span class="bg-env-amt">${euro(e.spent, 0)} <small class="muted">/ ${euro(e.limit, 0)}</small>${withChevron ? chev : ''}</span></div>
    <div class="bg-env-bar"><span class="st-${esc(e.state)}" style="width:${w}%"></span>${marker}</div>
    <div class="bg-env-bot"><span>${pct(e.pct, 0)}${e.months > 1 ? ` · ${esc(tr(`${e.months} months × ${euro(e.monthlyLimit, 0)}`, `${e.months} mois × ${euro(e.monthlyLimit, 0)}`))}` : ''}</span><span>${e.remaining >= 0 ? `${esc(tr('Remaining', 'Reste'))} ${euro(e.remaining, 0)}` : `<b class="neg">${esc(tr('Over by', 'Dépassée de'))} ${euro(-e.remaining, 0)}</b>`}</span></div>
  </button>`;
}

function syntheseHtml() {
  const ov = local.overview;
  if (!ov) return `<div class="card empty" style="margin-top:10px">${local.error ? esc(local.error) : esc(tr('Loading budget…', 'Chargement du budget…'))}</div>`;
  const k = ov.kpis;
  const rate = k.savingsRatePct !== null ? pct(k.savingsRatePct, 1) : '—';
  return `${periodBarHtml()}
    <div class="card hero slim">
      <div class="lbl">${esc(tr('Net savings', 'Épargne nette'))} · ${esc(ov.range.label)}</div>
      <div class="big ${cls(k.net)}">${signedEuro(k.net)}</div>
      <div class="chips">
        <span class="chip pos">${esc(tr('Income', 'Revenus'))} ${euro(k.income, 0)}</span>
        <span class="chip">${esc(tr('Expenses', 'Dépenses'))} ${euro(k.expense, 0)}</span>
        <span class="chip">${esc(tr('Savings', 'Épargne'))} ${rate}</span>
        ${k.pendingCount > 0 ? `<span class="chip pending">${k.pendingCount} ${esc(tr('pending', 'en attente'))} (${euro(k.pendingExpense, 0)})</span>` : ''}
      </div>
    </div>
    ${k.uncategorizedTotal > 0 ? `<button type="button" class="alert" style="margin-top:8px" data-bg-triage><span class="ico">!</span><div><b>${k.uncategorizedTotal} ${esc(tr(k.uncategorizedTotal > 1 ? 'transactions to categorize' : 'transaction to categorize', k.uncategorizedTotal > 1 ? 'opérations à trier' : 'opération à trier'))}</b><small>${esc(tr('Tap for quick triage', 'Toucher pour catégoriser rapidement'))}</small></div>${chev}</button>` : ''}
    <div class="kgrid">
      <div class="k"><div class="l"><i class="flow-dot" style="background:#0284c7"></i>${esc(tr('Savings', 'Épargne'))}</div><div class="v ${(k.savedCash ?? 0) < 0 ? 'neg' : ''}">${euro(k.savedCash ?? 0, 0)}</div><div class="s">${esc((k.savedCash ?? 0) < 0 ? tr('Net withdrawn from savings', 'Retiré net des livrets') : tr('Net to savings accounts', 'Net vers livrets'))}</div></div>
      <div class="k"><div class="l"><i class="flow-dot" style="background:#6885f6"></i>${esc(tr('Investments', 'Investissement'))}</div><div class="v ${(k.invested ?? 0) < 0 ? 'neg' : ''}">${euro(k.invested ?? 0, 0)}</div><div class="s">${esc((k.invested ?? 0) < 0 ? tr('Net divested · PEA, AV, CTO…', 'Désinvesti net · PEA, AV, CTO…') : tr('Net · PEA, life insurance, brokerage', 'Net · PEA, AV, CTO…'))}</div></div>
      <div class="k bg-k-wide"><div class="l">${esc(ov.flow.shortfall > 0 ? tr('Drawn from accounts', 'Puisé sur comptes') : tr('Remaining in cash', 'Reste sur comptes'))}</div><div class="v ${ov.flow.shortfall > 0 ? 'neg' : ''}">${euro(ov.flow.shortfall > 0 ? ov.flow.shortfall : k.unspent, 0)}</div><div class="s">${esc(local.mode === 'year' ? tr('Over the year', 'Sur l’année') : tr('This period', 'Sur le mois'))}</div></div>
    </div>
    <h2>${esc(tr('Cashflow', 'Flux'))} <button type="button" class="link" data-bg-sub="ops">${esc(tr('Transactions', 'Opérations'))} ›</button></h2>
    <section class="card lens-donut bd-card">
      ${renderBudgetDonutHtml({
        id: 'bg-flow-donut',
        tab: local.flowTab,
        flowMode: local.flowMode,
        incomeGroups: ov.income || [],
        expenseGroups: ov.spending || [],
        euro,
        pct,
        esc,
        tabAttr: 'data-bg-flow-tab',
        modeAttr: 'data-bg-flow-mode',
      })}
    </section>
    ${ov.envelopes.length ? `<h2>${esc(tr('Envelopes', 'Enveloppes'))} <button type="button" class="link" data-bg-sub="envelopes">${esc(tr('Manage', 'Gérer'))} ›</button></h2>
      <div class="card">${ov.envelopes.slice(0, 4).map((e) => envBarHtml(e, { withChevron: true })).join('')}</div>` : ''}
    ${ov.recurring.upcoming.length ? (() => {
      const now = today();
      return `<h2>${esc(tr('Upcoming bills (30d)', 'Prochaines échéances (30 j)'))} <button type="button" class="link" data-bg-sub="abos">${esc(tr('Recurring', 'Abos'))} ›</button></h2>
      <div class="card flush">${ov.recurring.upcoming.slice(0, 5).map((u) => {
        const due = formatDueBadge(u.date, null, now);
        return `<div class="bg-list-row static">
        ${catLogo(u.categoryId, { recurring: true })}
        <span class="bg-row-l"><b>${esc(u.label)}</b><small>${esc(catLeafName(u.categoryId))}</small></span>
        <span class="bg-row-r"><b class="${u.direction === 'income' ? 'pos' : ''}">${u.direction === 'income' ? '+' : ''}${euro(u.amount, 2)}</b><small class="bg-due tone-${esc(due.tone)}">${esc(due.text)}</small></span>
      </div>`;
      }).join('')}</div>`;
    })() : ''}`;
}

function opsListHtml() {
  const allItems = local.txData.items || [];
  const items = allItems.slice(0, local.opsDisplayLimit);
  const remaining = allItems.length - items.length;
  if (!items.length) return `<p class="empty" style="padding:14px">${esc(tr('No transactions.', 'Aucune opération.'))}</p>`;
  const distinctAccounts = new Set(allItems.map((t) => t.accountKey).filter(Boolean));
  const showAccount = distinctAccounts.size > 1;
  const fmtDate = local.mode === 'cycle' ? dayShort : dayText;
  const rows = items.map((t) => {
    const acc = t.accountKey ? local.accByKey.get(t.accountKey) : null;
    const isRec = !!(t.recurringConfirmed || t.isRecurring);
    const carryLbl = t.budgetDate && t.budgetDate !== t.date ? budgetMonthLabel(t.budgetDate) : '';
    const carryTag = carryLbl
      ? ` <span class="carry-tag" title="${esc(tr(`Counted in ${carryLbl} budget (bank date: ${dateFr(t.date)})`, `Compté dans le budget de ${carryLbl} (date bancaire : ${dateFr(t.date)})`))}">→ ${esc(carryLbl)}</span>`
      : '';
    return `<button type="button" class="bg-list-row" data-bg-tx="${t.id}">
      ${transactionLogoHtml(t, { recurring: isRec, fallback: catLogo(t.categoryId, { recurring: isRec }) })}
      <span class="bg-row-l">
        <b>${esc(t.merchantLabel || t.counterparty || t.description || '—')}${t.status === 'PDNG' ? ` <span class="pending-tag">${esc(tr('pending', 'en attente'))}</span>` : ''}</b>
        <small>${fmtDate(t.date)}${carryTag} · ${esc(catName(t.categoryId))}${showAccount && acc ? ` · ${esc(acc.name)}` : ''}</small>
      </span>
      <span class="bg-row-r"><b class="${cls(t.amount)}">${signedEuro(t.amount, 2)}</b></span>
    </button>`;
  }).join('');
  const moreBtn = remaining > 0
    ? `<div style="padding:10px;text-align:center"><button type="button" class="btn" data-bg-more-ops>${esc(tr('Show more', 'Afficher plus'))} (${remaining})</button></div>`
    : '';
  return `${rows}${moreBtn}`;
}

function updateOpsDom() {
  const recBtn = $('[data-bg-toggle-rec]');
  if (recBtn) recBtn.classList.toggle('primary', !!local.recurringOnly);
  const uncatBtn = $('[data-bg-toggle-uncat]');
  if (uncatBtn) {
    uncatBtn.classList.toggle('primary', !!local.uncatOnly);
    const n = local.overview?.kpis?.uncategorizedTotal || 0;
    uncatBtn.textContent = `${tr('To triage', 'À trier')}${n ? ` (${n})` : ''}`;
  }
  const catSel = $('#bg-cat-filter');
  const activeCat = local.uncatOnly ? '__uncat__' : local.catFilter;
  if (catSel && catSel.value !== String(activeCat)) catSel.value = String(activeCat);
  const list = $('#bg-ops-list');
  if (list) list.innerHTML = opsListHtml();
}

function opsHtml() {
  const activeCat = local.uncatOnly ? '__uncat__' : local.catFilter;
  return `${periodBarHtml()}
    <div class="btn-row" style="margin-top:8px">
      <button type="button" class="btn primary" data-bg-newtx>${esc(tr('+ Transaction', '+ Opération'))}</button>
      <button type="button" class="btn ${local.recurringOnly ? 'primary' : ''}" data-bg-toggle-rec>↻ ${esc(tr('Recurring', 'Abos'))}</button>
      <button type="button" class="btn ${local.uncatOnly ? 'primary' : ''}" data-bg-toggle-uncat>${esc(tr('To triage', 'À trier'))}${local.overview?.kpis?.uncategorizedTotal ? ` (${local.overview.kpis.uncategorizedTotal})` : ''}</button>
    </div>
    <div class="bg-search-row">
      <input type="search" id="bg-search" name="bg-search" value="${esc(local.search)}" placeholder="${esc(tr('Search…', 'Rechercher…'))}" aria-label="${esc(tr('Search transactions', 'Rechercher une opération'))}">
      <select id="bg-cat-filter" name="bg-cat-filter" class="bg-cat-select" aria-label="${esc(tr('Filter by category', 'Filtrer par catégorie'))}">${allCategoryFilterOptions(activeCat)}</select>
    </div>
    <div class="card flush" id="bg-ops-list" style="margin-top:8px">${opsListHtml()}</div>`;
}

function abosHtml() {
  const r = local.recurring;
  if (!r) return `<div class="card empty" style="margin-top:10px">${local.error ? esc(local.error) : esc(tr('Loading…', 'Chargement…'))}</div>`;
  const now = today();
  const suggested = r.items.filter((x) => x.status === 'suggested');
  const confirmed = r.items.filter((x) => x.status === 'confirmed');
  const groups = groupConfirmedRecurring(confirmed, now);

  const fmtGroupTotal = (g) => {
    if (g.expenseTotal > 0 && g.incomeTotal > 0) {
      return `${euro(g.expenseTotal, 0)} · <span class="pos">+${euro(g.incomeTotal, 0)}</span>`;
    }
    if (g.incomeTotal > 0) return `<span class="pos">+${euro(g.incomeTotal, 0)}</span>`;
    return euro(g.expenseTotal, 0);
  };

  const confirmedHtml = groups.length
    ? groups.map((g) => `<h2 class="bg-grp-h${g.tone === 'neg' ? ' tone-neg' : ''}" data-bg-rec-group="${esc(g.key)}">
        <span>${esc(g.label)}</span>
        <span class="bg-grp-sum muted">${fmtGroupTotal(g)}</span>
      </h2>
      <div class="card flush">${g.items.map((x) => {
        const due = formatDueBadge(x.nextDueDate, x.runtimeStatus, now);
        const cadenceSuffix = x.cadence && x.cadence !== 'monthly' ? ` · ${cadenceLabel(x.cadence)}` : '';
        const metaTxt = `${catLeafName(x.categoryId)}${cadenceSuffix}`;
        return `<button type="button" class="bg-list-row bg-rec-item" data-bg-rec-open="${x.id}">
          ${subscriptionLogo(x, catLogo, 'logo', { recurring: true })}
          <span class="bg-row-l">
            <b>${esc(x.label)}</b>
            <small class="bg-sub-meta"><span class="bg-sub-txt">${esc(metaTxt)}</span>${x.priceChangedAt ? `<span class="bg-price-tag">${esc(x.previousAmount !== null && x.amount < x.previousAmount ? tr('Price down', 'Baisse') : tr('Price up', 'Hausse'))}</span>` : ''}</small>
          </span>
          <span class="bg-row-r">
            <b class="${x.direction === 'income' ? 'pos' : ''}">${x.direction === 'income' ? '+' : ''}${euro(x.amount, 2)}</b>
            <small class="bg-due tone-${esc(due.tone)}">${esc(due.text)}</small>
          </span>
          ${chev}
        </button>`;
      }).join('')}</div>`).join('')
    : `<h2>${esc(tr('Confirmed (0)', 'Confirmés (0)'))}</h2><div class="card flush"><p class="empty" style="padding:14px">${esc(tr('No confirmed recurring bills.', 'Aucun abonnement confirmé.'))}</p></div>`;

  const hasIncome = (r.monthlyIncome || 0) > 0 || r.salary?.amount > 0;
  const upcomingTotal = (r.upcoming || []).reduce((s, u) => s + (u.direction === 'income' ? 0 : Number(u.amount) || 0), 0);
  const secondKpi = hasIncome
    ? `<div class="k"><div class="l">${esc(tr('Net 30d', 'Net 30 j'))}</div><div class="v ${cls(r.next30Net)}">${signedEuro(r.next30Net, 0)}</div><div class="s">${plural(r.upcoming.length, tr('bill', 'échéance'), tr('bills', 'échéances'))}${r.salary?.amount ? esc(tr(' and salary', ' et salaire')) : ''}</div></div>`
    : `<div class="k"><div class="l">${esc(tr('Upcoming (30d)', 'À venir (30 j)'))}</div><div class="v">${euro(upcomingTotal, 0)}</div><div class="s">${plural(r.upcoming.length, tr('bill', 'échéance'), tr('bills', 'échéances'))}</div></div>`;

  const us = r.untilSalary;
  const salaryKpi = us
    ? `<div class="k" style="grid-column:1 / -1" data-bg-until-salary><div class="l">${esc(tr('Left to pay before payday', 'Reste à payer avant le salaire'))}</div><div class="v">${euro(us.expense, 0)}</div><div class="s">${esc(`${plural(us.count, tr('bill', 'échéance'), tr('bills', 'échéances'))} · ${tr(us.source === 'recurring' ? 'payday' : 'expected payday', us.source === 'recurring' ? 'salaire le' : 'salaire attendu le')} ${dayShort(us.date)}`)}</div></div>`
    : '';

  return `<div class="kgrid">
      <div class="k"><div class="l">${esc(tr('Monthly bills', 'Charges mensuelles'))}</div><div class="v">${euro(r.monthlyExpense, 0)}</div><div class="s">${esc(tr('Active confirmed', 'Confirmées actives'))}</div></div>
      ${secondKpi}
      ${salaryKpi}
    </div>
    <div class="btn-row" style="margin-top:8px">
      <button type="button" class="btn primary" data-bg-newrec>${esc(tr('+ Recurring', '+ Abonnement'))}</button>
      <button type="button" class="btn" data-bg-rec-detect>${esc(tr('Detect', 'Détecter'))}</button>
    </div>
    ${suggested.length ? `<h2>${esc(tr('Suggestions', 'Suggestions'))} (${suggested.length})</h2>
      <div class="card flush">${suggested.map((x) => `<div class="bg-list-row static">
        ${subscriptionLogo(x, catLogo, 'logo', { recurring: true })}
        <span class="bg-row-l"><b>${esc(x.label)}</b><small>${esc(cadenceLabel(x.cadence))} · ${euro(x.amount, 2)}</small></span>
        <span class="bg-mini-acts">
          <button type="button" class="chip pos" data-bg-rec-op="confirm" data-id="${x.id}">${esc(tr('Confirm', 'Valider'))}</button>
          <button type="button" class="chip" data-bg-rec-op="ignore" data-id="${x.id}">${esc(tr('Ignore', 'Ignorer'))}</button>
        </span>
      </div>`).join('')}</div>` : ''}
    <div class="card subcal-card" style="margin-top:10px">${subscriptionCalendarHtml({
      recurring: r, yearMonth: local.calMonth || now.slice(0, 7), selectedDay: local.calDay, today: now,
      euro, catLogo, maxLogos: 2, openAttr: 'data-bg-rec-open', cadenceLabel,
    })}</div>
    <details class="bg-rec-all" data-bg-rec-all${local.recAllOpen || !confirmed.length ? ' open' : ''}>
      <summary>${esc(tr(`All subscriptions (${confirmed.length})`, `Tous les abonnements (${confirmed.length})`))}</summary>
      ${confirmedHtml}
    </details>`;
}

function envelopesHtml() {
  const envs = local.overview?.envelopes || [];
  return `${periodBarHtml()}
    <div class="btn-row" style="margin-top:8px"><button type="button" class="btn primary" data-bg-newenv>${esc(tr('+ Envelope', '+ Enveloppe'))}</button></div>
    <div class="card" style="margin-top:8px">${envs.length ? envs.map((e) => `<div class="bg-env-wrap">
      ${envBarHtml(e)}
      <div class="bg-env-act">
        <button type="button" class="link small" data-bg-editenv="${e.categoryId}" data-limit="${e.monthlyLimit}">${esc(tr('Edit', 'Modifier'))}</button>
        <button type="button" class="link small neg" data-bg-delenv="${e.categoryId}">${esc(tr('Remove', 'Retirer'))}</button>
      </div>
    </div>`).join('') : `<p class="empty">${esc(tr('No envelopes configured yet.', 'Aucune enveloppe configurée.'))}</p>`}</div>`;
}

export function invalidate() {
  invalidateCache({ keepMeta: false });
  local.overview = null;
  local.serverCycleDay = null;
  local.txData = { total: 0, items: [] };
  local.recurring = null;
  local.selectedRecId = null;
  local.selectedRec = null;
  setCategories([]);
  setAccounts([]);
}

export const getSub = () => local.sub;
export function setSub(sub) {
  if (!VALID_SUBS.has(sub)) return;
  local.sub = sub;
  local.opsDisplayLimit = OPS_PAGE_SIZE;
  setPref('bg-sub', sub);
}

function paint() {
  if (!VALID_SUBS.has(local.sub)) local.sub = 'synthese';
  destroyCharts();
  const busy = local.loading || local.opsLoading || (!local.overview && !local.error);
  $('#main').innerHTML = `<section class="screen"${busy ? ' aria-busy="true"' : ''}>
    ${subtabs('data-bg-sub', [['synthese', tr('Overview', 'Synthèse')], ['ops', tr('Transactions', 'Opérations')], ['abos', tr('Recurring', 'Abos')], ['envelopes', tr('Envelopes', 'Enveloppes')]], local.sub)}
    ${local.sub === 'synthese' ? syntheseHtml()
      : local.sub === 'ops' ? opsHtml()
      : local.sub === 'abos' ? abosHtml()
      : envelopesHtml()}
  </section>`;
  if (local.sub === 'synthese' && local.overview) {
    const groups = local.flowTab === 'income' ? (local.overview.income || []) : (local.overview.spending || []);
    const chart = drawBudgetDonut('bg-flow-donut', groups, { euro, pct, esc });
    if (chart) state.charts.push(chart);
  }
}

export function render() {
  if (!VALID_SUBS.has(local.sub)) local.sub = 'synthese';
  const cachedOv = cache.overviews.get(ovKeyOf());
  if (cachedOv && cache.metaLoaded) {
    local.overview = cachedOv.data;
    if (local.sub === 'ops' && !needsServerTxQuery()) {
      local.txData = computeLocalOps();
    }
  }
  const willFetchOps = !!(cachedOv && cache.metaLoaded && local.sub === 'ops' && needsServerTxQuery());
  if (willFetchOps) local.opsLoading = true;
  paint();
  ensureBudget({ force: false });
}

// ------------------------------------------------------------------ panneaux du bas

function txSheet() {
  const t = local.selectedTx;
  if (!t) return `<p class="empty">${esc(tr('Transaction not found.', 'Opération introuvable.'))}</p>`;
  const acc = t.accountKey ? local.accByKey.get(t.accountKey) : null;
  const isRec = !!(t.recurringConfirmed || t.isRecurring);
  const carryLbl = t.budgetDate && t.budgetDate !== t.date ? budgetMonthLabel(t.budgetDate) : '';
  return `<div class="sheet-head"><h3 class="with-logo">${transactionLogoHtml(t, { recurring: isRec, cls: 'logo lg', fallback: catLogo(t.categoryId, { recurring: isRec, cls: 'logo lg' }) })}<span>${esc(t.merchantLabel || t.counterparty || t.description)}</span></h3><button type="button" class="sheet-close" data-sheet-close aria-label="${esc(tr('Close', 'Fermer'))}">✕</button></div>
    ${srow(tr('Amount', 'Montant'), signedEuro(t.amount, 2), cls(t.amount))}
    ${srow('Date', dayText(t.date))}
    ${acc ? srow(tr('Account', 'Compte'), esc(acc.name)) : ''}
    ${carryLbl ? srow('Budget', `→ ${carryLbl}`) : ''}
    ${isRec ? srow(tr('Subscription', 'Abonnement'), tr('Confirmed (↻)', 'Confirmé (↻)')) : ''}
    ${t.status === 'PDNG' ? srow(tr('Status', 'Statut'), tr('Pending (counted in the month)', 'En attente (incluse au mois)')) : ''}
    ${t.description && t.description !== t.merchantLabel ? `<p class="note">${esc(t.description)}</p>` : ''}
    <div class="field"><label for="bg-sh-cat">${esc(tr('Category', 'Catégorie'))}</label><select id="bg-sh-cat" name="bg-sh-cat" data-bg-sh-cat>${leafOptions(t.categoryId)}</select></div>
    <div class="btn-row" style="margin-top:12px">
      <button type="button" class="btn" data-bg-open-picker>${esc(tr('Create a rule', 'Créer une règle'))}</button>
      <button type="button" class="btn" data-bg-sh-excl>${t.excluded ? esc(tr('Include', 'Inclure')) : esc(tr('Exclude', 'Exclure'))}</button>
    </div>
    ${!isRec && !t.excluded ? `<button type="button" class="btn block" style="margin-top:10px" data-bg-sh-abo>↻ ${esc(tr('Mark as subscription', 'Marquer comme abonnement'))}</button>` : ''}
    ${t.source === 'manual' ? `<button type="button" class="btn block" style="margin-top:10px" data-bg-sh-del>${esc(tr('Delete the transaction', 'Supprimer l’opération'))}</button>` : ''}`;
}

function pickerSheet() {
  const pk = local.picker;
  if (!pk) return '';
  return `<h3>${esc(tr('Create a rule', 'Créer une règle'))}</h3>
    <p class="note">${esc(tr('Tap the words to keep:', 'Touchez les mots à retenir :'))}</p>
    <div class="bg-word-chips">${pk.tokens.map((tok) => `<button type="button" class="bg-wchip ${pk.keys.has(tok.key) ? 'on' : ''} ${tok.noise ? 'noise' : ''}" data-bg-pk-tok="${esc(tok.key)}">${esc(tok.text)}</button>`).join('')}</div>
    <div class="field"><label for="bg-pk-cat">${esc(tr('Target category', 'Catégorie cible'))}</label><select id="bg-pk-cat" name="bg-pk-cat" data-bg-pk-cat>${leafOptions(pk.categoryId, { includeEmpty: false })}</select></div>
    <label class="field" style="display:flex;align-items:center;gap:8px;flex-direction:row"><input id="bg-pk-rec" name="bg-pk-rec" type="checkbox" data-bg-pk-rec ${pk.isRecurring ? 'checked' : ''} style="width:auto"> <span>${esc(tr('Mark as a recurring subscription', 'Marquer comme abonnement récurrent'))}</span></label>
    <p class="note">${pk.preview ? `${plural(pk.preview.count, tr('eligible transaction', 'opération éligible'), tr('eligible transactions', 'opérations éligibles'))} ${tr('(manual categories excluded).', '(hors catégories manuelles).')}` : tr('Computing preview…', 'Calcul de l’aperçu…')}</p>
    <button type="button" class="btn primary block" data-bg-pk-save ${!pk.keys.size ? 'disabled' : ''}>${esc(tr('Save and apply', 'Enregistrer et appliquer'))}</button>`;
}

function newTxSheet() {
  const f = local.newTx;
  return `<h3>${esc(tr('Manual transaction', 'Opération manuelle'))}</h3>
    <div class="field"><label for="bg-ntx-date">Date</label><input id="bg-ntx-date" name="bg-ntx-date" type="date" data-bg-ntx="date" value="${esc(f.date)}"></div>
    <div class="field"><label for="bg-ntx-amount">${esc(tr('Amount (€, negative = expense)', 'Montant (€, négatif = dépense)'))}</label><input id="bg-ntx-amount" name="bg-ntx-amount" type="number" step="0.01" data-bg-ntx="amount" value="${esc(f.amount)}" placeholder="-18.50"></div>
    <div class="field"><label for="bg-ntx-label">${esc(tr('Merchant / label', 'Marchand / libellé'))}</label><input id="bg-ntx-label" name="bg-ntx-label" data-bg-ntx="merchantLabel" value="${esc(f.merchantLabel)}" placeholder="${esc(tr('Bakery, Salary…', 'Boulangerie, Salaire…'))}"></div>
    <div class="field"><label for="bg-ntx-cat">${esc(tr('Category', 'Catégorie'))}</label><select id="bg-ntx-cat" name="bg-ntx-cat" data-bg-ntx="categoryId">${leafOptions(f.categoryId, { emptyLabel: tr('Auto (rules / merchants)', 'Auto (règles / enseignes)') })}</select></div>
    <button type="button" class="btn primary block" data-bg-ntx-save>${esc(tr('Save', 'Enregistrer'))}</button>`;
}

function newEnvSheet() {
  const f = local.newEnv;
  const expCats = local.categories.filter((c) => !c.archived && c.kind === 'expense');
  return `<h3>${f.editing ? esc(tr('Edit envelope', 'Modifier l’enveloppe')) : esc(tr('New envelope', 'Nouvelle enveloppe'))}</h3>
    <div class="field"><label for="bg-nenv-cat">${esc(tr('Category', 'Catégorie'))}</label><select id="bg-nenv-cat" name="bg-nenv-cat" data-bg-nenv="categoryId">${expCats.map((c) => {
      const p = c.parentId ? local.catById.get(c.parentId) : null;
      return `<option value="${c.id}" ${String(f.categoryId) === String(c.id) ? 'selected' : ''}>${esc(p ? `${p.name} › ${c.name}` : c.name)}</option>`;
    }).join('')}</select></div>
    <div class="field"><label for="bg-nenv-amount">${esc(tr('Monthly cap (€)', 'Plafond par mois (€)'))}</label><input id="bg-nenv-amount" name="bg-nenv-amount" type="number" step="1" min="1" data-bg-nenv="amount" value="${esc(f.amount)}" placeholder="450"></div>
    <button type="button" class="btn primary block" data-bg-nenv-save>${esc(tr('Save', 'Enregistrer'))}</button>`;
}

function newRecSheet() {
  const f = local.newRec;
  return `<h3>${esc(tr('New subscription', 'Nouvel abonnement'))}</h3>
    <div class="field"><label for="bg-nrec-label">${esc(tr('Label', 'Libellé'))}</label><input id="bg-nrec-label" name="bg-nrec-label" data-bg-nrec="label" value="${esc(f.label)}" placeholder="${esc(tr('Netflix, Rent…', 'Netflix, Loyer…'))}"></div>
    <div class="field"><label for="bg-nrec-amount">${esc(tr('Amount (€)', 'Montant (€)'))}</label><input id="bg-nrec-amount" name="bg-nrec-amount" type="number" step="0.01" min="0.01" data-bg-nrec="amount" value="${esc(f.amount)}"></div>
    <div class="field"><label for="bg-nrec-cadence">${esc(tr('Cadence', 'Cadence'))}</label><select id="bg-nrec-cadence" name="bg-nrec-cadence" data-bg-nrec="cadence">${Object.entries(cadenceLabels()).map(([k, v]) => `<option value="${k}" ${f.cadence === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div>
    <div class="field"><label for="bg-nrec-cat">${esc(tr('Category', 'Catégorie'))}</label><select id="bg-nrec-cat" name="bg-nrec-cat" data-bg-nrec="categoryId">${leafOptions(f.categoryId, { emptyLabel: tr('Optional', 'Facultatif') })}</select></div>
    <div class="field"><label for="bg-nrec-due">${esc(tr('Next due date', 'Prochaine échéance'))}</label><input id="bg-nrec-due" name="bg-nrec-due" type="date" data-bg-nrec="nextDueDate" value="${esc(f.nextDueDate)}"></div>
    <button type="button" class="btn primary block" data-bg-nrec-save>${esc(tr('Save', 'Enregistrer'))}</button>`;
}

function recSheet() {
  const x = local.recurring?.items?.find((i) => i.id === local.selectedRecId) || local.selectedRec;
  if (!x) return `<p class="empty">${esc(tr('Subscription not found.', 'Abonnement introuvable.'))}</p>`;
  const now = today();
  const due = formatDueBadge(x.nextDueDate, x.runtimeStatus, now);
  const cadenceLbl = cadenceLabel(x.cadence) || tr('Monthly', 'Mensuel');
  const amtSub = x.cadence && x.cadence !== 'monthly' && Number.isFinite(x.monthlyEquivalent)
    ? `<small class="muted bg-srow-sub">${esc(tr(`i.e. ${euro(x.monthlyEquivalent, 2)} / mo`, `soit ${euro(x.monthlyEquivalent, 2)} / mois`))}</small>`
    : '';
  const amtHtml = `${x.direction === 'income' ? '+' : ''}${euro(x.amount, 2)} · ${esc(cadenceLbl)}${amtSub}`;
  const dueHtml = `${esc(due.fullDate)}${due.relativeLong ? ` · ${esc(due.relativeLong)}` : ''}`;
  const dueCls = due.tone === 'neg' ? 'neg' : due.tone === 'warn' ? 'warn-t' : '';
  const occTxt = x.occurrences > 0 ? `${x.occurrences} occurrence${x.occurrences > 1 ? 's' : ''}` : '';
  const lastHtml = x.lastDate
    ? `${esc(dayText(x.lastDate))}${occTxt ? ` · ${esc(occTxt)}` : ''}`
    : (occTxt ? esc(occTxt) : '—');
  const priceDown = x.previousAmount !== null && x.amount < x.previousAmount;
  const priceAlert = x.priceChangedAt
    ? `<div class="bg-rec-alert">
        <div class="bg-rec-alert-txt">
          <b>${esc(priceDown ? tr('Price drop detected', 'Baisse détectée') : tr('Price hike detected', 'Hausse détectée'))}</b>
          <small>${x.previousAmount !== null ? `${esc(tr('Previous:', 'Avant :'))} ${euro(x.previousAmount, 2)} → ${euro(x.amount, 2)}` : `${esc(tr('Changed on', 'Modifié le'))} ${esc(dayText(x.priceChangedAt))}`}</small>
        </div>
        <button type="button" class="btn" data-bg-rec-op="ack-price" data-id="${x.id}">${esc(priceDown ? tr('Acknowledge drop', 'Acquitter la baisse') : tr('Acknowledge hike', 'Acquitter la hausse'))}</button>
      </div>`
    : '';
  const isLate = x.runtimeStatus === 'late';
  const lateAlert = isLate
    ? `<div class="aitem warn" style="margin:10px 0 12px"><p>${x.lastDate
      ? esc(tr(`No charge detected since ${dayText(x.lastDate)} — paused or canceled?`, `Aucun prélèvement détecté depuis le ${dayText(x.lastDate)} — abonnement en pause ou résilié ?`))
      : esc(tr('Due date passed with no new charge — paused or canceled?', 'Échéance dépassée sans nouveau prélèvement — abonnement en pause ou résilié ?'))}</p></div>`
    : '';
  return `<div class="sheet-head"><h3 class="with-logo">${catLogo(x.categoryId, { recurring: true, cls: 'logo lg' })}<span>${esc(x.label)}</span></h3><button type="button" class="sheet-close" data-sheet-close aria-label="${esc(tr('Close', 'Fermer'))}">✕</button></div>
    <p class="sub">${esc(catName(x.categoryId))}</p>
    ${lateAlert}
    ${srow(tr('Amount', 'Montant'), amtHtml, x.direction === 'income' ? 'pos' : '')}
    ${srow(tr('Next due', 'Prochaine échéance'), dueHtml, dueCls)}
    ${srow(tr('Last charge', 'Dernier prélèvement'), lastHtml)}
    ${priceAlert}
    <button type="button" class="btn primary block" data-bg-rec-ops="${x.id}">${esc(tr('View transactions', 'Voir les opérations'))}</button>
    <div class="bg-rec-danger-zone">
      <div class="btn-row" style="margin-top:0">
        <button type="button" class="btn" data-bg-rec-op="ignore" data-id="${x.id}">${esc(isLate ? tr('Pause / Ignore', 'Mettre en pause / Ignorer') : tr('Ignore', 'Ignorer'))}</button>
        <button type="button" class="btn ghost" data-bg-rec-op="delete" data-id="${x.id}">${esc(tr('Delete', 'Supprimer'))}</button>
      </div>
    </div>`;
}

async function previewPicker() {
  const pk = local.picker;
  if (!pk) return;
  const pattern = [...pk.keys].join(' ');
  if (!pattern) { pk.preview = { count: 0, sample: [] }; return refreshSheet(); }
  try {
    pk.preview = await api(`${bBase()}/rules`, { op: 'preview', matchType: pk.keys.size > 1 ? 'keywords_all' : 'keyword', pattern, direction: pk.direction });
    refreshSheet();
  } catch (e) { toast(e.message); }
}

// ------------------------------------------------------------------ événements

function navigatePeriodOrFlow() {
  local.opsDisplayLimit = OPS_PAGE_SIZE;
  const cachedOv = cache.overviews.get(ovKeyOf());
  if (cachedOv && cache.metaLoaded) {
    local.overview = cachedOv.data;
    if (local.sub === 'ops' && !needsServerTxQuery()) {
      local.txData = computeLocalOps();
    }
    paint();
    if (local.sub === 'ops' && needsServerTxQuery()) return refreshOpsOnly();
    if (Date.now() - cachedOv.at > CACHE_TTL_MS || Date.now() - cache.metaAt > CACHE_TTL_MS) {
      ensureBudget({ force: true, background: true });
    }
    return;
  }
  return ensureBudget({ force: false });
}

// Liste complète des abonnements : reste dépliée d'un rendu à l'autre.
document.addEventListener('toggle', (e) => {
  if (e.target?.matches?.('[data-bg-rec-all]')) local.recAllOpen = e.target.open;
}, true);

document.addEventListener('click', async (e) => {
  const flowEl = e.target.closest('[data-flow-cat]');
  if (flowEl && state.tab === 'budget' && flowEl.dataset.flowCat) {
    if (flowEl.dataset.flowCat === '__uncat__') {
      local.catFilter = '';
      local.uncatOnly = true;
    } else {
      local.catFilter = flowEl.dataset.flowCat;
      local.uncatOnly = false;
    }
    local.recurringOnly = false;
    local.opsDisplayLimit = OPS_PAGE_SIZE;
    return hooks.goSub('ops');
  }
  const el = e.target.closest('button');
  if (!el) return;
  if (el.dataset.bgFlowTab) {
    local.flowTab = el.dataset.bgFlowTab === 'income' ? 'income' : 'expense';
    setPref('bg-flow-tab', local.flowTab);
    return paint();
  }
  if (el.dataset.bgFlowMode) {
    const next = el.dataset.bgFlowMode === 'gross' ? 'gross' : 'net';
    if (next !== local.flowMode) {
      local.flowMode = next;
      saveFlowMode(next);
      return navigatePeriodOrFlow();
    }
    return;
  }
  if (el.dataset.bgSub) {
    return hooks.goSub(el.dataset.bgSub);
  }
  if (el.dataset.bgEnvOps) {
    local.catFilter = String(el.dataset.bgEnvOps);
    local.search = '';
    local.uncatOnly = false;
    local.recurringOnly = false;
    local.opsDisplayLimit = OPS_PAGE_SIZE;
    return hooks.goSub('ops');
  }
  if (el.dataset.bgShift) {
    local.anchor = shiftAnchor(local.anchor, Number(el.dataset.bgShift), cycleDay(), local.mode, today());
    return navigatePeriodOrFlow();
  }
  if (el.hasAttribute('data-bg-mode-toggle')) {
    local.mode = local.mode === 'cycle' ? 'year' : 'cycle';
    setPref('bg-mode', local.mode);
    return navigatePeriodOrFlow();
  }
  if (el.hasAttribute('data-bg-triage')) {
    local.uncatOnly = true;
    local.catFilter = '';
    local.recurringOnly = false;
    local.opsDisplayLimit = OPS_PAGE_SIZE;
    return hooks.goSub('ops');
  }
  if (el.hasAttribute('data-bg-more-ops')) {
    local.opsDisplayLimit += OPS_PAGE_SIZE;
    return updateOpsDom();
  }
  if (el.hasAttribute('data-bg-toggle-uncat')) {
    local.uncatOnly = !local.uncatOnly;
    if (local.uncatOnly) local.catFilter = '';
    return refreshOpsOnly();
  }
  if (el.hasAttribute('data-bg-toggle-rec')) {
    local.recurringOnly = !local.recurringOnly;
    return refreshOpsOnly();
  }
  if (el.dataset.bgTx) {
    local.selectedTx = (local.txData.items || []).find((x) => x.id === Number(el.dataset.bgTx)) || null;
    if (local.selectedTx) openSheet(txSheet);
    return;
  }
  if (el.hasAttribute('data-bg-open-picker') && local.selectedTx) {
    const t = local.selectedTx;
    const tokens = tokenizeLabel(t.merchantLabel || t.counterparty || t.description || '');
    const init = tokens.filter((x) => !x.noise).slice(0, 2);
    local.picker = {
      tx: t,
      tokens,
      keys: new Set((init.length ? init : tokens.slice(0, 1)).map((x) => x.key)),
      direction: t.amount < 0 ? 'debit' : 'credit',
      categoryId: t.categoryId || leafCategories(t.amount < 0 ? 'expense' : 'income')[0]?.id || '',
      isRecurring: !!t.recurringConfirmed,
      preview: null,
    };
    openSheet(pickerSheet);
    return previewPicker();
  }
  if (el.dataset.bgPkTok && local.picker) {
    const k = el.dataset.bgPkTok;
    if (local.picker.keys.has(k)) local.picker.keys.delete(k);
    else local.picker.keys.add(k);
    refreshSheet();
    clearTimeout(local.pickerTimer);
    local.pickerTimer = setTimeout(previewPicker, 200);
    return;
  }
  if (el.hasAttribute('data-bg-pk-save') && local.picker) {
    if (state.offline) return toast('Hors ligne : impossible d’enregistrer.');
    try {
      const pk = local.picker;
      const r = await api(`${bBase()}/rules`, {
        op: 'create',
        matchType: pk.keys.size > 1 ? 'keywords_all' : 'keyword',
        pattern: [...pk.keys].join(' '),
        direction: pk.direction,
        categoryId: Number(pk.categoryId),
        isRecurring: !!pk.isRecurring,
        recurringCadence: pk.isRecurring ? 'monthly' : null,
        applyAll: true,
      });
      toast(`Règle enregistrée (${r.applied} appliquée(s))`);
      history.back();
      return fetchBudget(true);
    } catch (err) { return toast(err.message); }
  }
  if (el.hasAttribute('data-bg-sh-abo') && local.selectedTx) {
    if (state.offline) return toast('Hors ligne.');
    const t = local.selectedTx;
    const label = t.merchantLabel || t.counterparty || t.description || 'Abonnement';
    try {
      await api(`${bBase()}/recurring`, {
        op: 'create',
        label,
        merchantKey: t.merchantKey || undefined,
        amount: Math.abs(t.amount),
        cadence: 'monthly',
        direction: t.amount < 0 ? 'expense' : 'income',
        lastDate: t.date,
        nextDueDate: nextCadenceDate(t.date, 'monthly'),
        categoryId: t.categoryId || null,
        status: 'confirmed',
      });
      local.selectedTx = { ...t, recurringConfirmed: true };
      toast(`Abonnement « ${label} » enregistré`);
      refreshSheet();
      return fetchBudget(true);
    } catch (err) { return toast(err.message); }
  }
  if (el.hasAttribute('data-bg-sh-excl') && local.selectedTx) {
    if (state.offline) return toast('Hors ligne.');
    try {
      await api(`${bBase()}/transactions`, { op: 'update', id: local.selectedTx.id, excluded: !local.selectedTx.excluded });
      toast(local.selectedTx.excluded ? 'Opération incluse' : 'Opération exclue');
      history.back();
      return fetchBudget(true, { keepMeta: true });
    } catch (err) { return toast(err.message); }
  }
  if (el.hasAttribute('data-bg-sh-del') && local.selectedTx) {
    if (!confirmTap(el, 'Confirmer la suppression')) return;
    try {
      await api(`${bBase()}/transactions`, { op: 'delete', id: local.selectedTx.id });
      toast('Opération supprimée');
      history.back();
      return fetchBudget(true, { keepMeta: true });
    } catch (err) { return toast(err.message); }
  }
  if (el.hasAttribute('data-bg-newtx')) {
    local.newTx = { date: today(), amount: '', merchantLabel: '', categoryId: '' };
    return openSheet(newTxSheet);
  }
  if (el.hasAttribute('data-bg-ntx-save') && local.newTx) {
    if (state.offline) return toast('Hors ligne.');
    try {
      await api(`${bBase()}/transactions`, {
        op: 'create',
        date: local.newTx.date,
        amount: Number(local.newTx.amount),
        merchantLabel: local.newTx.merchantLabel,
        categoryId: local.newTx.categoryId ? Number(local.newTx.categoryId) : null,
      });
      toast('Opération enregistrée');
      history.back();
      return fetchBudget(true);
    } catch (err) { return toast(err.message); }
  }
  if (el.hasAttribute('data-bg-newenv')) {
    const first = local.categories.find((c) => !c.archived && c.kind === 'expense');
    local.newEnv = { categoryId: first?.id || '', amount: '', editing: false };
    return openSheet(newEnvSheet);
  }
  if (el.dataset.bgEditenv) {
    local.newEnv = { categoryId: String(el.dataset.bgEditenv), amount: String(el.dataset.limit || ''), editing: true };
    return openSheet(newEnvSheet);
  }
  if (el.hasAttribute('data-bg-nenv-save') && local.newEnv) {
    if (state.offline) return toast('Hors ligne.');
    try {
      await api(`${bBase()}/envelopes`, { op: 'save', categoryId: Number(local.newEnv.categoryId), amount: Number(local.newEnv.amount) });
      toast('Enveloppe enregistrée');
      history.back();
      return fetchBudget(true, { keepMeta: true });
    } catch (err) { return toast(err.message); }
  }
  if (el.dataset.bgDelenv) {
    if (!confirmTap(el, 'Confirmer')) return;
    try {
      await api(`${bBase()}/envelopes`, { op: 'delete', categoryId: Number(el.dataset.bgDelenv) });
      toast('Enveloppe retirée');
      return fetchBudget(true, { keepMeta: true });
    } catch (err) { return toast(err.message); }
  }
  if (el.hasAttribute('data-bg-newrec')) {
    local.newRec = { label: '', amount: '', cadence: 'monthly', categoryId: '', nextDueDate: today() };
    return openSheet(newRecSheet);
  }
  if (el.hasAttribute('data-bg-nrec-save') && local.newRec) {
    if (state.offline) return toast('Hors ligne.');
    try {
      await api(`${bBase()}/recurring`, {
        op: 'create',
        ...local.newRec,
        amount: Number(local.newRec.amount),
        categoryId: local.newRec.categoryId ? Number(local.newRec.categoryId) : null,
        direction: 'expense',
        status: 'confirmed',
      });
      toast('Abonnement ajouté');
      history.back();
      return fetchBudget(true);
    } catch (err) { return toast(err.message); }
  }
  if (el.hasAttribute('data-bg-rec-detect')) {
    if (state.offline) return toast('Hors ligne.');
    try {
      const r = await api(`${bBase()}/recurring`, { op: 'detect' });
      toast(`${r.detected} série(s) détectée(s)`);
      return fetchBudget(true);
    } catch (err) { return toast(err.message); }
  }
  if (el.dataset.subcalNav !== undefined) {
    const delta = Number(el.dataset.subcalNav);
    const cur = local.calMonth || today().slice(0, 7);
    local.calMonth = delta === 0 ? null : shiftYearMonth(cur, delta);
    local.calDay = null;
    return paint();
  }
  if (el.dataset.subcalDay) {
    local.calDay = el.dataset.subcalDay;
    return paint();
  }
  if (el.dataset.bgRecOpen) {
    const id = Number(el.dataset.bgRecOpen);
    const item = (local.recurring?.items || []).find((i) => i.id === id) || null;
    if (item) {
      local.selectedRecId = id;
      local.selectedRec = item;
      openSheet(recSheet);
    }
    return;
  }
  if (el.dataset.bgRecOps) {
    const id = Number(el.dataset.bgRecOps);
    const item = (local.recurring?.items || []).find((i) => i.id === id) || local.selectedRec;
    if (!item) return;
    local.search = item.label || '';
    local.catFilter = '';
    local.uncatOnly = false;
    local.recurringOnly = false;
    local.opsDisplayLimit = OPS_PAGE_SIZE;
    return hooks.goSub('ops', { fromSheet: sheetOpen() });
  }
  if (el.dataset.bgRecOp) {
    if (state.offline) return toast('Hors ligne.');
    const op = el.dataset.bgRecOp;
    const id = Number(el.dataset.id);
    const inSheet = !!el.closest('.sheet');
    if (op === 'delete' && !confirmTap(el, 'Confirmer')) return;
    try {
      await api(`${bBase()}/recurring`, { op, id });
      const msg = op === 'ack-price' ? 'Hausse acquittée'
        : op === 'ignore' ? 'Abonnement ignoré'
        : op === 'delete' ? 'Abonnement supprimé'
        : op === 'confirm' ? 'Abonnement validé'
        : 'Mis à jour';
      toast(msg);
      if (inSheet && (op === 'ignore' || op === 'delete')) {
        local.selectedRecId = null;
        local.selectedRec = null;
        history.back();
        return fetchBudget(true);
      }
      await fetchBudget(true);
      if (inSheet && sheetOpen()) {
        local.selectedRec = (local.recurring?.items || []).find((i) => i.id === local.selectedRecId) || null;
        refreshSheet();
      }
      return;
    } catch (err) { return toast(err.message); }
  }
});

let searchTimer = null;
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.id === 'bg-search') {
    local.search = el.value;
    clearTimeout(searchTimer);
    const delay = needsServerTxQuery() ? 200 : 40;
    searchTimer = setTimeout(() => refreshOpsOnly(), delay);
  }
  if (el.dataset.bgNtx && local.newTx) local.newTx[el.dataset.bgNtx] = el.value;
  if (el.dataset.bgNenv && local.newEnv) local.newEnv[el.dataset.bgNenv] = el.value;
  if (el.dataset.bgNrec && local.newRec) local.newRec[el.dataset.bgNrec] = el.value;
});

document.addEventListener('change', async (e) => {
  const el = e.target;
  if (el.id === 'bg-cat-filter') {
    if (el.value === '__uncat__') {
      local.uncatOnly = true;
      local.catFilter = '';
    } else {
      local.uncatOnly = false;
      local.catFilter = el.value;
    }
    return refreshOpsOnly();
  }
  if (el.hasAttribute('data-bg-sh-cat') && local.selectedTx) {
    if (state.offline) return toast('Hors ligne.');
    try {
      const r = await api(`${bBase()}/transactions`, { op: 'update', id: local.selectedTx.id, categoryId: el.value ? Number(el.value) : null });
      local.selectedTx = r.transaction;
      toast('Catégorie enregistrée');
      refreshSheet();
      fetchBudget(true, { keepMeta: true });
    } catch (err) { toast(err.message); }
  }
  if (el.hasAttribute('data-bg-pk-cat') && local.picker) local.picker.categoryId = Number(el.value);
  if (el.hasAttribute('data-bg-pk-rec') && local.picker) local.picker.isRecurring = el.checked;
  if (el.dataset.bgNtx && local.newTx) local.newTx[el.dataset.bgNtx] = el.value;
  if (el.dataset.bgNenv && local.newEnv) local.newEnv[el.dataset.bgNenv] = el.value;
  if (el.dataset.bgNrec && local.newRec) local.newRec[el.dataset.bgNrec] = el.value;
});
