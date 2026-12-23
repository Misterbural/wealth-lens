// Budget & Cashflow module for desktop Wealth Lens.
// 6 subtabs: Overview, Cashflow & Spending, Transactions, Subscriptions, Envelopes, Rules & Categories.

import { budgetCategoryLogoHtml } from '/brand-logos.js';
import {
  cadenceLabel, cadenceLabels, cycleRange, debitDate, filterTransactions, formatDueBadge, formatShortDate,
  nextCadenceDate, shiftAnchor, shiftYearMonth, transversalCategoryGroups,
} from '/budget-model.js';
import { subscriptionCalendarHtml, subscriptionLogo } from '/subscription-calendar.js';
import { transactionLogoHtml } from '/merchant-logos.js';
import { tokenizeLabel } from '/budget-normalizer.js';
import { drawBudgetDonut, renderBudgetDonutHtml, renderCashflowHtml, renderFlowModeToggleHtml } from '/budget-sankey.js';
import { askConfirm } from '/confirm-dialog.js';
import { parisDate } from '/patrimoine-model.js';
import { labelBudgetCategory, locale, tr } from '/i18n-client.js';

const $ = (sel, root = document) => root.querySelector(sel);
const dateFr = (iso) => (iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }) : '—');
const budgetMonthLabel = (iso) => {
  const m = /^(\d{4})-(\d{2})/.exec(String(iso || ''));
  return m ? new Date(`${m[1]}-${m[2]}-01T00:00:00Z`).toLocaleDateString(locale(), { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
};
const FLOW_MODE_KEY = 'bg-flow-mode';
const CACHE_TTL_MS = 60_000;
const OPS_PAGE_SIZE = 100;
const readFlowMode = () => {
  try { return localStorage.getItem(FLOW_MODE_KEY) === 'gross' ? 'gross' : 'net'; } catch { return 'net'; }
};
const saveFlowMode = (mode) => {
  try { localStorage.setItem(FLOW_MODE_KEY, mode === 'gross' ? 'gross' : 'net'); } catch {}
};
const STATUS_LABELS = { scheduled: tr('Scheduled', 'Prévu'), due_soon: tr('Due soon', 'Bientôt'), late: tr('Overdue', 'En retard'), stale: tr('Inactive', 'Inactif'), suggested: tr('Suggested', 'Suggestion'), ignored: tr('Ignored', 'Ignoré') };
const MATCH_LABELS = { counterparty: tr('Exact merchant', 'Contrepartie exacte'), keyword: tr('Keyword', 'Mot-clé'), keywords_all: tr('All words (AND)', 'Tous les mots (ET)'), keywords_any: tr('Any word (OR)', 'Un des mots (OU)') };
const ACC_KINDS = { CACC: tr('Checking', 'Compte courant'), SVGS: tr('Savings', 'Épargne'), CARD: tr('Card', 'Carte'), CASH: tr('Cash', 'Espèces') };

async function reqJson(path, body, { signal } = {}) {
  const opts = body === undefined
    ? (signal ? { signal } : {})
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...(signal && { signal }) };
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
  return data;
}

/**
 * ctx : { person(), settings(), saveSettings(), euro(v, d), signedEuro(v), pct(v, d), esc, showTab(tab) }
 */
export function initBudget(ctx) {
  const { esc } = ctx;
  const st = {
    person: null,
    sub: 'budget-overview',
    calMonth: null,
    calDay: null,
    recAllOpen: false,
    flowTab: 'expense',
    flowMode: readFlowMode(),
    donutChart: null,
    mode: 'cycle',
    anchor: parisDate(),
    loading: false,
    error: '',
    notice: '',
    overview: null,
    categories: [],
    catById: new Map(),
    accounts: [],
    accByKey: new Map(),
    rules: [],
    recurring: null,
    txData: { total: 0, items: [] },
    txFilters: { search: '', accountKey: '', categoryId: '', uncategorized: false, recurringOnly: false, status: '', includeExcluded: false },
    opsDisplayLimit: OPS_PAGE_SIZE,
    selectedIds: new Set(),
    showNewTx: false,
    showNewRec: false,
    picker: null, // { tx, tokens, selectedKeys: Set, matchType, direction, categoryId, isRecurring, minAmount, maxAmount, preview, checkedIds: Set, busy }
    pickerTimer: null,
  };

  // Cache mémoire par personne/période : évite les allers-retours réseau redondants entre sous-onglets
  // et permet le filtrage instantané des opérations en mémoire (avec invalidation stricte après mutation).
  const cache = {
    person: null,
    gen: 0,
    metaLoaded: false,
    metaAt: 0,
    overviews: new Map(), // `${mode}|${anchor}|${flowMode}` -> { data, at }
    periodTx: new Map(),  // `${mode}|${anchor}` -> { items, complete, at }
    uncatTx: null,        // { items, total, complete, at }
    queryTx: new Map(),   // queryString -> { data, at }
    inflight: new Map(),  // key -> Promise
  };
  let leafOptCache = new Map();
  let allCatFilterBaseHtml = null;
  let reqSeq = 0;
  let txAbort = null;

  const base = () => `/api/patrimoine/${encodeURIComponent(ctx.person())}/budget`;
  const cycleDay = () => ctx.settings()?.budget?.cycleStartDay || 1;
  const periodKeyOf = (mode = st.mode, anchor = st.anchor) => {
    const r = cycleRange(anchor, cycleDay(), mode, parisDate());
    return `${r.mode}|${r.from}|${r.to}`;
  };
  const ovKeyOf = (mode = st.mode, anchor = st.anchor, flowMode = st.flowMode) => `${periodKeyOf(mode, anchor)}|${flowMode}`;

  function setCategories(list) {
    st.categories = list || [];
    st.catById = new Map(st.categories.map((c) => [c.id, c]));
    leafOptCache = new Map();
    allCatFilterBaseHtml = null;
  }

  function setAccounts(list) {
    st.accounts = list || [];
    st.accByKey = new Map(st.accounts.map((a) => [a.accountKey, a]));
  }

  function clearCache(nextPerson = null) {
    cache.gen++;
    cache.person = nextPerson;
    cache.metaLoaded = false;
    cache.metaAt = 0;
    cache.overviews.clear();
    cache.periodTx.clear();
    cache.uncatTx = null;
    cache.queryTx.clear();
    cache.inflight.clear();
    if (txAbort) {
      try { txAbort.abort(); } catch {}
      txAbort = null;
    }
  }

  function invalidateCache({ keepMeta = false } = {}) {
    cache.gen++;
    cache.overviews.clear();
    cache.periodTx.clear();
    cache.uncatTx = null;
    cache.queryTx.clear();
    cache.inflight.clear();
    if (!keepMeta) {
      cache.metaLoaded = false;
      cache.metaAt = 0;
    }
    if (txAbort) {
      try { txAbort.abort(); } catch {}
      txAbort = null;
    }
  }

  function syncPerson() {
    const p = ctx.person();
    if (p && cache.person !== p) {
      clearCache(p);
      st.person = p;
      st.overview = null;
      st.recurring = null;
      st.rules = [];
      st.txData = { total: 0, items: [] };
      setCategories([]);
      setAccounts([]);
    }
    return p;
  }

  function leafCategories(kind = null) {
    const parentIds = new Set(st.categories.filter((c) => c.parentId).map((c) => c.parentId));
    return st.categories.filter((c) => !c.archived && !parentIds.has(c.id) && (!kind || c.kind === kind));
  }

  const catDisp = (c) => (c ? labelBudgetCategory(c) : '—');

  function catLabel(catId) {
    if (!catId) return tr('Uncategorized', 'À trier');
    const c = st.catById.get(catId);
    if (!c) return '—';
    const p = c.parentId ? st.catById.get(c.parentId) : null;
    return p ? `${catDisp(p)} › ${catDisp(c)}` : catDisp(c);
  }

  function catLogo(catId, opts = {}) {
    const cat = catId ? st.catById.get(catId) || null : null;
    const parent = cat?.parentId ? st.catById.get(cat.parentId) || null : null;
    return budgetCategoryLogoHtml(cat, { ...opts, parent });
  }

  function leafCategoryOptions(selectedId, { includeEmpty = true, emptyLabel = tr('— Uncategorized —', '— À trier —'), kind = null } = {}) {
    const cacheKey = `${includeEmpty ? 1 : 0}|${emptyLabel}|${kind || ''}`;
    let baseHtml = leafOptCache.get(cacheKey);
    if (baseHtml === undefined) {
      const leaves = leafCategories(kind);
      const groups = { expense: [], income: [], transfer: [] };
      for (const c of leaves) {
        const p = c.parentId ? st.catById.get(c.parentId) : null;
        const lbl = p ? `${catDisp(p)} › ${catDisp(c)}` : catDisp(c);
        (groups[c.kind] ||= []).push({ id: c.id, lbl });
      }
      const titles = { expense: tr('Expenses', 'Dépenses'), income: tr('Income', 'Revenus'), transfer: tr('Transfers', 'Transferts') };
      baseHtml = includeEmpty ? `<option value="">${esc(emptyLabel)}</option>` : '';
      for (const k of ['expense', 'income', 'transfer']) {
        if (!groups[k].length) continue;
        baseHtml += `<optgroup label="${esc(titles[k])}">${groups[k].map((x) => `<option value="${x.id}">${esc(x.lbl)}</option>`).join('')}</optgroup>`;
      }
      leafOptCache.set(cacheKey, baseHtml);
    }
    const selNum = selectedId !== '' && selectedId !== null && selectedId !== undefined ? Number(selectedId) : NaN;
    if (!Number.isFinite(selNum)) return baseHtml;
    return baseHtml.replace(`value="${selNum}"`, `value="${selNum}" selected`);
  }

  function allCategoryFilterOptions(selectedId) {
    if (allCatFilterBaseHtml === null) {
      const parents = st.categories.filter((c) => !c.parentId);
      const trans = transversalCategoryGroups(st.categories);
      let html = `<option value="">${esc(tr('All categories', 'Toutes les catégories'))}</option>`;
      if (trans.length) {
        html += `<optgroup label="${esc(tr('Cross-category', 'Transversal'))}">${trans.map((g) => {
          const val = `ids:${g.categoryIds.join(',')}`;
          const transLbl = labelBudgetCategory(g.label);
          const parentLbls = g.parentNames.map((pn) => labelBudgetCategory(pn)).join(', ');
          const lbl = tr(`All "${transLbl}" (${parentLbls})`, `Toutes les « ${transLbl} » (${parentLbls})`);
          return `<option value="${esc(val)}">${esc(lbl)}</option>`;
        }).join('')}</optgroup>`;
      }
      for (const p of parents) {
        html += `<option value="${p.id}">${esc(catDisp(p))}</option>`;
        for (const ch of st.categories.filter((c) => c.parentId === p.id)) {
          html += `<option value="${ch.id}">  ↳ ${esc(catDisp(ch))}</option>`;
        }
      }
      allCatFilterBaseHtml = html;
    }
    const sel = String(selectedId ?? '');
    if (!sel) return allCatFilterBaseHtml;
    const token = `value="${esc(sel)}"`;
    return allCatFilterBaseHtml.replace(token, `${token} selected`);
  }

  function updateUncatBadge(ov = st.overview) {
    const el = $('#budget-uncat-count');
    if (!el) return;
    const n = ov?.kpis?.uncategorizedTotal || 0;
    el.textContent = n > 0 ? String(n) : '';
  }

  function dedupFetch(key, fetcher) {
    if (cache.inflight.has(key)) return cache.inflight.get(key);
    const prom = Promise.resolve().then(fetcher).finally(() => {
      if (cache.inflight.get(key) === prom) cache.inflight.delete(key);
    });
    cache.inflight.set(key, prom);
    return prom;
  }

  function ingestBundle(p, gen, mode, anchor, flowMode, raw) {
    if (p !== ctx.person() || gen !== cache.gen) return null;
    const now = Date.now();
    const { categories, accounts, recurringFull, rules, periodTransactions, ...ov } = raw;
    const pKey = ov.range ? `${ov.range.mode}|${ov.range.from}|${ov.range.to}` : periodKeyOf(mode, anchor);
    const oKey = `${pKey}|${flowMode}`;
    cache.overviews.set(oKey, { data: ov, at: now });
    if (periodTransactions) {
      cache.periodTx.set(pKey, { ...periodTransactions, at: now });
    }
    if (Array.isArray(categories)) setCategories(categories);
    if (Array.isArray(accounts)) setAccounts(accounts);
    if (recurringFull) st.recurring = recurringFull;
    if (Array.isArray(rules)) st.rules = rules;
    if (Array.isArray(categories) && Array.isArray(accounts) && recurringFull && Array.isArray(rules)) {
      cache.metaLoaded = true;
      cache.metaAt = now;
    }
    st.person = p;
    if (oKey === ovKeyOf()) {
      st.overview = ov;
    }
    updateUncatBadge(ov);
    return ov;
  }

  function fetchOverviewBundle(mode, anchor, flowMode, bundle) {
    const p = syncPerson();
    if (!p) return Promise.resolve(null);
    const gen = cache.gen;
    const qs = `mode=${mode}&anchor=${encodeURIComponent(anchor)}&flowMode=${flowMode}${bundle ? `&bundle=${bundle}` : ''}`;
    return dedupFetch(`ov|${gen}|${qs}`, async () => {
      const raw = await reqJson(`${base()}/overview?${qs}`);
      return ingestBundle(p, gen, mode, anchor, flowMode, raw);
    });
  }

  function needsServerTxQuery(f = st.txFilters) {
    if (f.includeExcluded) return true;
    const selAcc = f.accountKey ? st.accByKey.get(f.accountKey) : null;
    if (f.accountKey && (!selAcc || !selAcc.inBudget)) return true;
    if (f.uncategorized) {
      if ((st.overview?.kpis?.uncategorizedTotal ?? -1) === 0) return false;
      return !(cache.uncatTx && cache.uncatTx.complete);
    }
    const ptx = cache.periodTx.get(periodKeyOf());
    return !(ptx && ptx.complete);
  }

  function computeLocalOps(f = st.txFilters) {
    if (f.uncategorized) {
      if ((st.overview?.kpis?.uncategorizedTotal ?? -1) === 0) return { total: 0, items: [] };
      return filterTransactions(cache.uncatTx?.items || [], { ...f, limit: 2000 }, st.categories);
    }
    const ptx = cache.periodTx.get(periodKeyOf());
    return filterTransactions(ptx?.items || [], { ...f, limit: 2000 }, st.categories);
  }

  function buildTxQueryParams(f = st.txFilters) {
    const q = new URLSearchParams();
    if (!f.uncategorized && st.overview?.range) {
      q.set('from', st.overview.range.from);
      q.set('to', st.overview.range.to);
    }
    if (f.search) q.set('search', f.search);
    if (f.accountKey) q.set('accountKey', f.accountKey);
    if (f.categoryId) {
      const rawCat = String(f.categoryId);
      if (rawCat.startsWith('ids:')) q.set('categoryIds', rawCat.slice(4));
      else q.set('categoryId', rawCat);
    }
    if (f.uncategorized) q.set('uncategorized', '1');
    if (f.recurringOnly) q.set('recurringOnly', '1');
    if (f.status) q.set('status', f.status);
    if (f.includeExcluded) q.set('includeExcluded', '1');
    q.set('limit', '300');
    return q.toString();
  }

  async function ensureOpsData({ force = false } = {}) {
    const p = syncPerson();
    if (!p) return;
    const f = st.txFilters;
    const selAcc = f.accountKey ? st.accByKey.get(f.accountKey) : null;
    const nonBudgetAcc = !!(f.accountKey && (!selAcc || !selAcc.inBudget));

    if (!force && !needsServerTxQuery(f)) {
      st.txData = computeLocalOps(f);
      return;
    }

    const gen = cache.gen;
    // Cas « À trier seulement » (toutes dates, hors compte exclu) : charge une fois tout le lot non trié et filtre en mémoire.
    if (f.uncategorized && !nonBudgetAcc && !f.includeExcluded) {
      if (!force && cache.uncatTx && cache.uncatTx.complete) {
        st.txData = computeLocalOps(f);
        return;
      }
      const res = await dedupFetch(`uncat|${gen}`, () => reqJson(`${base()}/transactions?uncategorized=1&limit=2000`));
      if (p !== ctx.person() || gen !== cache.gen) return;
      cache.uncatTx = { items: res.items || [], total: res.total || 0, complete: (res.items?.length || 0) >= (res.total || 0), at: Date.now() };
      if (cache.uncatTx.complete) {
        st.txData = computeLocalOps(f);
        return;
      }
    }

    // Repli serveur (opérations exclues, compte hors budget ou période > 2000 lignes) : cache par chaîne de requête + annulation.
    const qs = buildTxQueryParams(f);
    const hit = !force ? cache.queryTx.get(qs) : null;
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      st.txData = hit.data;
      return;
    }
    if (txAbort) {
      try { txAbort.abort(); } catch {}
    }
    txAbort = new AbortController();
    const res = await reqJson(`${base()}/transactions?${qs}`, undefined, { signal: txAbort.signal });
    if (p !== ctx.person() || gen !== cache.gen) return;
    cache.queryTx.set(qs, { data: res, at: Date.now() });
    st.txData = res;
  }

  function hasActiveTxFilters(f = st.txFilters) {
    return !!(f.search || f.accountKey || f.categoryId || f.uncategorized || f.recurringOnly || f.status || f.includeExcluded);
  }

  async function ensureView({ force = false, keepNotice = false, keepMeta = false, background = false } = {}) {
    const p = syncPerson();
    if (!p) return;
    if (!keepNotice && !background) st.notice = '';
    if (!background) st.error = '';

    const ovKey = ovKeyOf();
    const pKey = periodKeyOf();
    const cachedOv = !force ? cache.overviews.get(ovKey) : null;
    const cachedPeriodTx = !force ? cache.periodTx.get(pKey) : null;
    const needMeta = !cache.metaLoaded || (force && !keepMeta);
    const needPeriodTx = !cachedPeriodTx && (st.sub === 'budget-ops' || needMeta || !cachedOv);

    // 1. Chemin rapide : tout est déjà en cache → rendu synchrone instantané (0 requête).
    if (!force && cachedOv && cache.metaLoaded) {
      st.overview = cachedOv.data;
      updateUncatBadge();
      const isStale = Date.now() - cachedOv.at > CACHE_TTL_MS || Date.now() - cache.metaAt > CACHE_TTL_MS;
      if (st.sub === 'budget-ops') {
        if (!needsServerTxQuery()) {
          st.txData = computeLocalOps();
          draw();
        } else {
          draw();
          await refreshOpsOnly();
        }
      } else {
        draw();
      }
      if (isStale && !background) {
        ensureView({ force: true, keepNotice: true, background: true });
      }
      return;
    }

    // 2. Chargement réseau unique (bundle=full au premier accès ou après mutation structurelle,
    //    bundle=period lors d'un changement de période, sans bundle lors d'un basculement Net/Brut).
    const seq = ++reqSeq;
    const hadView = !!st.overview;
    if (!hadView && !background) {
      st.loading = true;
      draw();
    }
    try {
      const bundle = needMeta ? 'full' : needPeriodTx ? 'period' : null;
      await fetchOverviewBundle(st.mode, st.anchor, st.flowMode, bundle);
      if (seq !== reqSeq || p !== ctx.person()) return;
      if (background) {
        cache.uncatTx = null;
        cache.queryTx.clear();
      }
      if (st.sub === 'budget-ops') {
        await ensureOpsData();
      }
    } catch (e) {
      if (e?.name === 'AbortError' || seq !== reqSeq) return;
      if (!background) st.error = e.message;
    } finally {
      if (seq === reqSeq) {
        st.loading = false;
        const root = $('#tab-budget');
        if (root && !root.hidden) {
          if (background && (st.picker || st.showNewTx || st.showNewRec)) return;
          if (background && st.sub === 'budget-ops' && $('#b-ops-body')) updateOpsListDom();
          else draw();
        }
      }
    }
  }

  async function refreshOpsOnly({ force = false } = {}) {
    const p = syncPerson();
    if (!p) return;
    st.opsDisplayLimit = OPS_PAGE_SIZE;
    if (!force && !needsServerTxQuery()) {
      st.txData = computeLocalOps();
      if ($('#b-ops-body')) updateOpsListDom();
      else draw();
      return;
    }
    const seq = ++reqSeq;
    try {
      await ensureOpsData({ force });
      if (seq !== reqSeq || p !== ctx.person()) return;
      if ($('#b-ops-body')) updateOpsListDom();
      else draw();
    } catch (e) {
      if (e?.name === 'AbortError' || seq !== reqSeq) return;
      st.error = e.message;
      draw();
    }
  }

  async function refresh({ keepNotice = false, keepMeta = false } = {}) {
    invalidateCache({ keepMeta });
    return ensureView({ force: true, keepNotice, keepMeta });
  }

  // ------------------------------------------------------------------ rendu

  function periodNavHtml() {
    const r = st.overview?.range;
    const today = parisDate();
    const isLatest = r && r.to >= today;
    const uncat = st.overview?.kpis?.uncategorizedTotal || 0;
    const pend = st.overview?.kpis?.pendingCount || 0;
    const pendExp = st.overview?.kpis?.pendingExpense || 0;
    return `<div class="budget-head-bar">
      <div class="budget-nav">
        <div class="segmented" role="radiogroup" aria-label="${esc(tr('Budget period', 'Période budget'))}">
          <label><input type="radio" name="b-mode" value="cycle" ${st.mode === 'cycle' ? 'checked' : ''}> ${esc(tr('Month', 'Mois'))}</label>
          <label><input type="radio" name="b-mode" value="year" ${st.mode === 'year' ? 'checked' : ''}> ${esc(tr('Year', 'Année'))}</label>
        </div>
        <div class="budget-period-ctl">
          <button type="button" class="btn-secondary" data-b-shift="-1" aria-label="${esc(tr('Previous period', 'Période précédente'))}">‹</button>
          <div class="budget-period-lbl">
            <strong>${esc(r?.label || '…')}</strong>
            <span class="muted small">${r ? `${dateFr(r.from)} → ${dateFr(r.to)}` : ''}</span>
          </div>
          <button type="button" class="btn-secondary" data-b-shift="1" ${isLatest ? 'disabled' : ''} aria-label="${esc(tr('Next period', 'Période suivante'))}">›</button>
          ${isLatest ? '' : `<button type="button" class="link-btn" data-b-today>${esc(tr('Today', 'Aujourd’hui'))}</button>`}
        </div>
      </div>
      <div class="budget-head-chips">
        ${pend > 0 ? `<span class="chip chip-pending" title="${esc(tr('Pending transactions are included in the current period and merged automatically once booked', 'Les opérations en attente sont incluses dans la période en cours'))}">${pend} ${esc(tr('pending', 'en attente'))} (${esc(ctx.euro(pendExp, 2))})</span>` : ''}
        ${uncat > 0 && st.sub !== 'budget-ops' ? `<button type="button" class="chip budget-triage-chip" data-b-triage>${uncat} ${esc(tr('to categorize', 'à trier'))} ›</button>` : ''}
      </div>
    </div>`;
  }

  function overviewHtml() {
    const ov = st.overview;
    if (!ov) return `<div class="card"><p class="muted small">${esc(tr('Loading budget…', 'Chargement du budget…'))}</p></div>`;
    const k = ov.kpis;
    const rate = k.savingsRatePct !== null ? ctx.pct(k.savingsRatePct, 1) : '—';
    const envCards = ov.envelopes.length
      ? ov.envelopes.slice(0, 6).map((e) => envelopeBarHtml(e)).join('')
      : `<p class="muted small">${esc(tr('No envelopes configured yet.', 'Aucune enveloppe définie.'))} <button type="button" class="link-btn" data-b-sub="budget-envelopes">${esc(tr('Create envelopes ›', 'Créer des enveloppes ›'))}</button></p>`;
    const fluxDonut = renderBudgetDonutHtml({
      id: 'b-flow-donut',
      tab: st.flowTab,
      flowMode: st.flowMode,
      incomeGroups: ov.income || [],
      expenseGroups: ov.spending || [],
      euro: ctx.euro,
      pct: ctx.pct,
      esc,
      tabAttr: 'data-b-flow-tab',
      modeAttr: 'data-b-flow-mode',
    });
    const upcoming = ov.recurring.upcoming.length
      ? ov.recurring.upcoming.map((u) => `<div class="b-rec-row">
          <span class="b-with-logo">${catLogo(u.categoryId, { recurring: true })}<span><strong>${esc(u.label)}</strong> <span class="muted small">${dateFr(u.date)}</span></span></span>
          <span class="${u.direction === 'income' ? 'pos' : ''}">${esc(ctx.euro(u.amount, 2))}</span>
        </div>`).join('')
      : `<p class="muted small">${esc(tr('No upcoming recurring bills in the next 30 days.', 'Aucune échéance récurrente détectée dans les 30 prochains jours.'))}</p>`;
    const act = ov.recurring.activity.length
      ? `<div class="card">
          <div class="card-head"><h2>${esc(tr('Subscription events (60d)', 'Événements abonnements (60 j)'))}</h2><button type="button" class="link-btn" data-b-sub="budget-abos">${esc(tr('See all ›', 'Voir tout ›'))}</button></div>
          <div class="b-activity-list">${ov.recurring.activity.map((a) => activityRowHtml(a)).join('')}</div>
        </div>`
      : '';

    return `${periodNavHtml()}
      <div class="kgrid budget-kgrid">
        <div class="k"><div class="l">${esc(tr('Income', 'Revenus'))}</div><div class="v pos">${esc(ctx.euro(k.income, 2))}</div><div class="s">${esc(ov.range.label)}</div></div>
        <div class="k"><div class="l">${esc(tr('Expenses', 'Dépenses'))}</div><div class="v">${esc(ctx.euro(k.expense, 2))}</div><div class="s">${k.pendingCount ? `${esc(tr('incl.', 'dont'))} ${k.pendingCount} ${esc(tr('pending', 'en attente'))} (${esc(ctx.euro(k.pendingExpense, 2))})` : esc(tr('All booked', 'Toutes comptabilisées'))}</div></div>
        <div class="k"><div class="l">${esc(tr('Net savings', 'Épargne nette'))}</div><div class="v ${k.net >= 0 ? 'pos' : 'neg'}">${esc(ctx.signedEuro(k.net))}</div><div class="s">${esc(tr('Savings rate:', 'Taux d’épargne :'))} ${esc(rate)}</div></div>
        <div class="k k-savings"><div class="l"><i class="flow-dot" style="background:#0284c7"></i>${esc(tr('Savings', 'Épargne'))}</div><div class="v ${(k.savedCash ?? 0) < 0 ? 'neg' : ''}">${esc(ctx.euro(k.savedCash ?? 0, 2))}</div><div class="s">${esc((k.savedCash ?? 0) < 0 ? tr('Net withdrawn from savings accounts', 'Retiré net des livrets et comptes épargne') : tr('Net paid into savings accounts (deposits − withdrawals)', 'Versé net sur livrets et comptes épargne (versements − retraits)'))}</div></div>
        <div class="k k-invest"><div class="l"><i class="flow-dot" style="background:#6885f6"></i>${esc(tr('Investments', 'Investissement'))}</div><div class="v ${(k.invested ?? 0) < 0 ? 'neg' : ''}">${esc(ctx.euro(k.invested ?? 0, 2))}</div><div class="s">${esc((k.invested ?? 0) < 0 ? tr('Net divested from PEA, life insurance, brokerage…', 'Désinvesti net de PEA, assurance-vie, CTO…') : tr('Net paid into PEA, life insurance, brokerage… (net of sales brought back)', 'Versé net sur PEA, assurance-vie, CTO… (ventes rapatriées déduites)'))}</div></div>
        <div class="k"><div class="l">${esc(ov.flow.shortfall > 0 ? tr('Drawn from cash', 'Puisé sur comptes') : tr('Unspent cash', 'Reste sur comptes'))}</div><div class="v ${ov.flow.shortfall > 0 ? 'neg' : ''}">${esc(ctx.euro(ov.flow.shortfall > 0 ? ov.flow.shortfall : k.unspent, 2))}</div><div class="s">${esc(ov.flow.shortfall > 0 ? tr('More went out than came in', 'Plus de sorties que d’entrées') : tr('Left on current accounts', 'Resté sur les comptes courants'))}</div></div>
      </div>
      <div class="grid-2 budget-grid">
        <section class="card lens-donut bd-card">
          <div class="card-head"><h2>${esc(tr('Cashflow', 'Flux'))}</h2><button type="button" class="link-btn" data-b-sub="budget-flux">Sankey ›</button></div>
          ${fluxDonut}
        </section>
        <div class="b-side">
          <div class="card">
            <div class="card-head"><h2>${esc(st.mode === 'year' ? tr('Envelopes', 'Enveloppes') : tr('Monthly envelopes', 'Enveloppes du mois'))}</h2><button type="button" class="link-btn" data-b-sub="budget-envelopes">${esc(tr('Manage ›', 'Gérer ›'))}</button></div>
            <div class="b-env-list">${envCards}</div>
          </div>
          ${ov.range.from <= parisDate() && ov.range.to >= parisDate() ? `<div class="card">
            <div class="card-head"><h2>${esc(tr('Upcoming bills (30d)', 'Prochaines échéances (30 j)'))}</h2><button type="button" class="link-btn" data-b-sub="budget-abos">${esc(tr('Subscriptions', 'Abonnements'))} (${esc(ctx.euro(ov.recurring.monthlyExpense, 0))}/${esc(tr('mo', 'mois'))}) ›</button></div>
            <div class="b-rec-list">${upcoming}</div>
          </div>` : ''}
        </div>
      </div>
      ${act}`;
  }

  function fluxHtml() {
    const ov = st.overview;
    if (!ov) return `<div class="card"><p class="muted small">${esc(tr('Loading…', 'Chargement…'))}</p></div>`;
    const groups = ov.spending.map((g) => {
      const kids = (g.children || []).map((ch) => `<tr class="b-child-row" data-flow-cat="${ch.id}">
        <td class="b-indent"><i class="flow-dot" style="background:${esc(ch.color)}"></i>${esc(labelBudgetCategory(ch))}</td>
        <td class="num">${esc(ctx.euro(ch.total, 2))}</td>
        <td class="num muted">${ov.kpis.expense > 0 ? esc(ctx.pct((ch.total / ov.kpis.expense) * 100, 1)) : '—'}</td>
        <td class="num muted">${ch.count}</td>
      </tr>`).join('');
      const netNote = g.netBalance !== undefined
        ? ` <span class="b-net-note ${g.netBalance > 0 ? 'pos' : g.netBalance < 0 ? 'neg' : 'muted'}">(net ${esc(`${g.netBalance > 0 ? '+' : g.netBalance < 0 ? '−' : ''}${ctx.euro(Math.abs(g.netBalance), 2)}`)})</span>`
        : '';
      return `<tr class="b-parent-row" ${g.id ? `data-flow-cat="${g.id}"` : ''}>
        <td><i class="flow-dot" style="background:${esc(g.color)}"></i><strong>${esc(labelBudgetCategory(g))}</strong>${g.essential ? ` <span class="b-tag">${esc(tr('essential', 'essentielle'))}</span>` : ''}${netNote}</td>
        <td class="num"><strong>${esc(ctx.euro(g.total, 2))}</strong></td>
        <td class="num muted">${esc(ctx.pct(g.pct, 1))}</td>
        <td class="num muted">${g.count}</td>
      </tr>${kids}`;
    }).join('');

    return `${periodNavHtml()}
      <div class="card">
        <div class="card-head">
          <h2>${esc(tr('Cashflow', 'Flux d’argent'))} · ${esc(ov.range.label)}</h2>
          <div class="b-flux-head-ctl">
            <span class="muted small">${esc(tr('Click a category to view its transactions', 'Cliquez sur une catégorie pour voir ses opérations'))}</span>
            ${renderFlowModeToggleHtml({ flowMode: st.flowMode, modeAttr: 'data-b-flow-mode' })}
          </div>
        </div>
        ${renderCashflowHtml(ov.flow, { euro: ctx.euro, pct: ctx.pct, esc })}
      </div>
      <div class="card">
        <h2>${esc(tr('Spending by category', 'Dépenses par catégorie'))}</h2>
        ${groups ? `<div class="table-wrap"><table class="b-table b-cat-table"><thead><tr><th>${esc(tr('Category', 'Catégorie'))}</th><th class="num">${esc(tr('Amount', 'Montant'))}</th><th class="num">${esc(tr('Share', 'Part'))}</th><th class="num">${esc(tr('Transactions', 'Opérations'))}</th></tr></thead><tbody>${groups}</tbody></table></div>` : `<p class="muted small">${esc(tr('No expenses in this period.', 'Aucune dépense sur cette période.'))}</p>`}
      </div>`;
  }

  function batchBarHtml() {
    const selCount = st.selectedIds.size;
    return selCount > 0 ? `<div class="b-batch-bar">
      <strong>${esc(tr(`${selCount} selected`, `${selCount} sélectionnée${selCount > 1 ? 's' : ''}`))}</strong>
      <select id="b-batch-cat">${leafCategoryOptions('', { emptyLabel: tr('Choose a category…', 'Choisir une catégorie…') })}</select>
      <button type="button" class="btn-primary" data-b-batch-apply>${esc(tr('Apply', 'Appliquer'))}</button>
      <button type="button" class="link-btn" data-b-batch-clear>${esc(tr('Clear', 'Effacer'))}</button>
    </div>` : '';
  }

  function opsTableHtml() {
    const allItems = st.txData.items || [];
    const items = allItems.slice(0, st.opsDisplayLimit);
    const remaining = allItems.length - items.length;
    const rows = items.map((t) => {
      const acc = t.accountKey ? st.accByKey.get(t.accountKey) : null;
      const checked = st.selectedIds.has(t.id);
      const isRec = !!(t.recurringConfirmed || t.isRecurring);
      const carryLbl = t.budgetDate && t.budgetDate !== t.date ? budgetMonthLabel(t.budgetDate) : '';
      const carryBadge = carryLbl
        ? ` <span class="b-badge carryover" title="${esc(tr(`Counted in ${carryLbl} budget (bank date: ${dateFr(t.date)})`, `Compté dans le budget de ${carryLbl} (date bancaire : ${dateFr(t.date)})`))}">→ ${esc(carryLbl)}</span>`
        : '';
      const badges = [
        t.status === 'PDNG' ? `<span class="b-badge pdng">${esc(tr('Pending', 'En attente'))}</span>` : '',
        t.transferPairId ? `<span class="b-badge tr">${esc(tr('Paired transfer', 'Transfert appairé'))}</span>` : '',
        t.excluded ? `<span class="b-badge excl">${esc(tr('Excluded', 'Exclue'))}</span>` : '',
        t.source === 'manual' ? `<span class="b-badge">${esc(tr('Manual', 'Manuel'))}</span>` : '',
      ].filter(Boolean).join(' ');
      const subTxt = [acc?.name, t.description && t.description !== t.merchantLabel ? t.description : '', t.note].filter(Boolean).join(' · ');
      return `<tr class="${t.excluded ? 'b-row-excluded' : ''}">
        <td class="b-chk-col"><input type="checkbox" data-b-sel="${t.id}" ${checked ? 'checked' : ''} aria-label="${esc(tr('Select', 'Sélectionner'))}"></td>
        <td class="b-date-col">${dateFr(t.date)}${carryBadge}</td>
        <td>
          <div class="b-with-logo">
            ${transactionLogoHtml(t, { recurring: isRec, fallback: catLogo(t.categoryId, { recurring: isRec }) })}
            <div class="b-with-logo-txt">
              <div class="b-merchant">${esc(t.merchantLabel || t.counterparty || t.description || '—')}${badges ? ` ${badges}` : ''}</div>
              ${subTxt ? `<div class="muted small b-sub">${esc(subTxt)}</div>` : ''}
            </div>
          </div>
        </td>
        <td class="b-cat-col">
          <select data-b-txcat="${t.id}" aria-label="${esc(tr('Category', 'Catégorie'))}">${leafCategoryOptions(t.categoryId)}</select>
        </td>
        <td class="num b-amt-col ${t.amount > 0 ? 'pos' : ''}">${esc(ctx.signedEuro(t.amount))}</td>
        <td class="b-act-col">
          <button type="button" class="link-btn" data-b-picker="${t.id}" title="${esc(tr('Create an automatic rule from this label', 'Créer une règle automatique à partir de ce libellé'))}">${esc(tr('Rule', 'Règle'))}</button>
          ${!isRec && !t.excluded ? `<button type="button" class="link-btn" data-b-mark-abo="${t.id}" title="${esc(tr('Mark this merchant as a recurring subscription', 'Marquer ce marchand comme abonnement récurrent'))}">↻ ${esc(tr('Sub', 'Abo'))}</button>` : ''}
          <button type="button" class="link-btn" data-b-excl="${t.id}" data-val="${t.excluded ? '0' : '1'}">${esc(t.excluded ? tr('Include', 'Inclure') : tr('Exclude', 'Exclure'))}</button>
          ${t.source === 'manual' ? `<button type="button" class="link-btn neg" data-b-deltx="${t.id}">${esc(tr('Del.', 'Suppr.'))}</button>` : ''}
        </td>
      </tr>`;
    }).join('');
    if (!rows) return `<p class="muted small">${esc(tr('No transactions match the current filters.', 'Aucune opération ne correspond aux filtres.'))}</p>`;
    const moreBtn = remaining > 0
      ? `<div class="row" style="justify-content:center;margin-top:10px"><button type="button" class="btn-secondary" data-b-more-ops>${esc(tr(`Show more (${remaining} remaining)`, `Afficher plus (${remaining} restante${remaining > 1 ? 's' : ''})`))}</button></div>`
      : '';
    return `<div class="table-wrap"><table class="b-table b-tx-table"><thead><tr><th class="b-chk-col"></th><th>${esc(tr('Date', 'Date'))}</th><th>${esc(tr('Merchant & label', 'Marchand & libellé'))}</th><th>${esc(tr('Category', 'Catégorie'))}</th><th class="num">${esc(tr('Amount', 'Montant'))}</th><th>${esc(tr('Actions', 'Actions'))}</th></tr></thead><tbody>${rows}</tbody></table></div>${moreBtn}`;
  }

  function updateBatchBarDom() {
    const wrap = $('#b-batch-wrap');
    if (wrap) wrap.innerHTML = batchBarHtml();
  }

  function updateOpsListDom() {
    const f = st.txFilters;
    const countEl = $('#b-ops-count');
    if (countEl) countEl.textContent = `(${st.txData.total}${f.uncategorized ? tr(' to triage, all dates', ' à trier, toutes dates') : ''})`;
    const resetWrap = $('#b-freset-wrap');
    if (resetWrap) {
      const active = hasActiveTxFilters(f);
      resetWrap.hidden = !active;
      resetWrap.innerHTML = active ? `<button type="button" class="link-btn" data-b-freset>${esc(tr('Reset', 'Réinitialiser'))}</button>` : '';
    }
    updateBatchBarDom();
    const body = $('#b-ops-body');
    if (body) body.innerHTML = opsTableHtml();
  }

  function opsHtml() {
    const f = st.txFilters;
    const manualAccs = st.accounts.filter((a) => a.source === 'manual');
    const accOpts = st.accounts.map((a) => `<option value="${esc(a.accountKey)}" ${f.accountKey === a.accountKey ? 'selected' : ''}>${esc(a.name)}${a.bank ? ` (${esc(a.bank)})` : ''}</option>`).join('');

    const newTxForm = st.showNewTx ? `<form class="inline-form b-new-form" id="b-new-tx-form">
      <label>${esc(tr('Date', 'Date'))} <input type="date" name="date" value="${parisDate()}" required></label>
      <label>${esc(tr('Amount (€, negative = expense)', 'Montant (€, négatif = dépense)'))} <input type="number" step="0.01" name="amount" class="money" placeholder="-24.50" required></label>
      <label class="grow">${esc(tr('Merchant / Label', 'Marchand / Libellé'))} <input name="merchantLabel" placeholder="${esc(tr('Bakery, Salary…', 'Boulangerie, Salaire…'))}" required></label>
      <label>${esc(tr('Manual account', 'Compte manuel'))} <select name="manualAccountId"><option value="">${esc(tr('None', 'Aucun'))}</option>${manualAccs.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select></label>
      <label>${esc(tr('Category', 'Catégorie'))} <select name="categoryId">${leafCategoryOptions('', { emptyLabel: tr('Auto (rules / brands)', 'Auto (règles / enseignes)') })}</select></label>
      <label class="grow">${esc(tr('Note', 'Note'))} <input name="note" placeholder="${esc(tr('Optional', 'Facultatif'))}"></label>
      <button type="submit" class="btn-primary">${esc(tr('Save', 'Enregistrer'))}</button>
      <button type="button" class="btn-secondary" data-b-toggle-newtx>${esc(tr('Cancel', 'Annuler'))}</button>
    </form>` : '';

    return `${periodNavHtml()}
      <div class="card">
        <div class="card-head">
          <h2>${esc(tr('Transactions', 'Opérations'))} <span class="muted" id="b-ops-count">(${st.txData.total}${f.uncategorized ? tr(' to triage, all dates', ' à trier, toutes dates') : ''})</span></h2>
          <div class="row">
            <button type="button" class="btn-secondary" data-b-recat>${esc(tr('Recategorize', 'Recatégoriser'))}</button>
            <button type="button" class="btn-primary" data-b-toggle-newtx>${esc(tr('+ Manual transaction', '+ Opération manuelle'))}</button>
          </div>
        </div>
        ${newTxForm}
        <div class="filters b-filters">
          <label class="filter-search"><span class="sr-only">${esc(tr('Search', 'Rechercher'))}</span><input type="search" id="b-f-search" value="${esc(f.search)}" placeholder="${esc(tr('Search merchant, label…', 'Rechercher un marchand, libellé…'))}"></label>
          <label>${esc(tr('Account', 'Compte'))} <select id="b-f-acc"><option value="">${esc(tr('All', 'Tous'))}</option>${accOpts}</select></label>
          <label>${esc(tr('Category', 'Catégorie'))} <select id="b-f-cat">${allCategoryFilterOptions(f.categoryId)}</select></label>
          <label>${esc(tr('Status', 'Statut'))} <select id="b-f-status"><option value="">${esc(tr('All', 'Tous'))}</option><option value="BOOK" ${f.status === 'BOOK' ? 'selected' : ''}>${esc(tr('Booked', 'Comptabilisées'))}</option><option value="PDNG" ${f.status === 'PDNG' ? 'selected' : ''}>${esc(tr('Pending', 'En attente'))}</option></select></label>
          <label class="chk-inline"><input type="checkbox" id="b-f-rec" ${f.recurringOnly ? 'checked' : ''}> ${esc(tr('Subscriptions only', 'Abonnements uniquement'))}</label>
          <label class="chk-inline"><input type="checkbox" id="b-f-uncat" ${f.uncategorized ? 'checked' : ''}> ${esc(tr('Uncategorized only', 'À trier seulement'))}</label>
          <label class="chk-inline"><input type="checkbox" id="b-f-excl" ${f.includeExcluded ? 'checked' : ''}> ${esc(tr('Excluded', 'Exclues'))}</label>
          <span id="b-freset-wrap" ${hasActiveTxFilters(f) ? '' : 'hidden'}>${hasActiveTxFilters(f) ? `<button type="button" class="link-btn" data-b-freset>${esc(tr('Reset', 'Réinitialiser'))}</button>` : ''}</span>
        </div>
        <div id="b-batch-wrap">${batchBarHtml()}</div>
        <div id="b-ops-body">${opsTableHtml()}</div>
      </div>
      ${pickerModalHtml()}`;
  }

  function pickerModalHtml() {
    const pk = st.picker;
    if (!pk) return '';
    const chips = pk.tokens.map((tok) => {
      const active = pk.selectedKeys.has(tok.key);
      return `<button type="button" class="b-word-chip ${active ? 'active' : ''} ${tok.noise ? 'noise' : ''}" data-pk-tok="${esc(tok.key)}">${esc(tok.text)}</button>`;
    }).join('');
    const prevRows = (pk.preview?.sample || []).map((t) => `<label class="b-prev-row">
      <input type="checkbox" data-pk-apply="${t.id}" ${pk.checkedIds.has(t.id) ? 'checked' : ''}>
      <span>${dateFr(t.date)} · <strong>${esc(t.merchantLabel)}</strong></span>
      <span class="num">${esc(ctx.signedEuro(t.amount))}</span>
    </label>`).join('');

    return `<div class="b-modal-bg" data-pk-close></div>
      <div class="b-modal" role="dialog" aria-modal="true" aria-label="${esc(tr('Create an automatic rule', 'Créer une règle automatique'))}">
        <div class="card-head">
          <h2>${esc(tr('Create an automatic rule', 'Créer une règle automatique'))}</h2>
          <button type="button" class="icon-btn" data-pk-close aria-label="${esc(tr('Close', 'Fermer'))}">✕</button>
        </div>
        <p class="small muted">${esc(tr(`Click the keywords to keep from "${pk.tx.merchantLabel || pk.tx.counterparty || pk.tx.description}":`, `Cliquez sur les mots clés à retenir depuis « ${pk.tx.merchantLabel || pk.tx.counterparty || pk.tx.description} » :`))}</p>
        <div class="b-word-chips">${chips || `<span class="muted small">${esc(tr('No usable words', 'Aucun mot exploitable'))}</span>`}</div>
        <div class="inline-form">
          <label>${esc(tr('Mode', 'Mode'))} <select id="pk-match-type">
            <option value="keywords_all" ${pk.matchType === 'keywords_all' ? 'selected' : ''}>${esc(tr('All words (AND)', 'Tous les mots (ET)'))}</option>
            <option value="keywords_any" ${pk.matchType === 'keywords_any' ? 'selected' : ''}>${esc(tr('Any word (OR)', 'Un des mots (OU)'))}</option>
            <option value="keyword" ${pk.matchType === 'keyword' ? 'selected' : ''}>${esc(tr('Exact phrase', 'Expression exacte'))}</option>
            <option value="counterparty" ${pk.matchType === 'counterparty' ? 'selected' : ''}>${esc(tr('Exact merchant', 'Contrepartie exacte'))}</option>
          </select></label>
          <label>${esc(tr('Direction', 'Sens'))} <select id="pk-dir">
            <option value="debit" ${pk.direction === 'debit' ? 'selected' : ''}>${esc(tr('Expense (debit)', 'Dépense (débit)'))}</option>
            <option value="credit" ${pk.direction === 'credit' ? 'selected' : ''}>${esc(tr('Income (credit)', 'Revenu (crédit)'))}</option>
            <option value="" ${!pk.direction ? 'selected' : ''}>${esc(tr('All', 'Tous'))}</option>
          </select></label>
          <label class="grow">${esc(tr('Target category', 'Catégorie cible'))} <select id="pk-cat">${leafCategoryOptions(pk.categoryId, { includeEmpty: false })}</select></label>
        </div>
        <label class="chk-inline" style="margin-top:8px"><input type="checkbox" id="pk-rec" ${pk.isRecurring ? 'checked' : ''}> ${esc(tr('Mark as recurring subscription', 'Marquer comme abonnement récurrent'))}</label>
        <div class="b-prev-box">
          <div class="small"><strong>${esc(tr('Preview:', 'Aperçu :'))}</strong> ${pk.preview ? esc(tr(`${pk.preview.count} eligible transaction${pk.preview.count > 1 ? 's' : ''} (excluding manually locked ones)`, `${pk.preview.count} opération${pk.preview.count > 1 ? 's' : ''} éligible${pk.preview.count > 1 ? 's' : ''} (hors opérations verrouillées manuellement)`)) : esc(tr('Computing…', 'Calcul en cours…'))}</div>
          ${prevRows ? `<div class="b-prev-list">${prevRows}</div>` : ''}
        </div>
        <div class="row" style="justify-content:flex-end;margin-top:12px">
          <button type="button" class="btn-secondary" data-pk-close>${esc(tr('Cancel', 'Annuler'))}</button>
          <button type="button" class="btn-primary" data-pk-save ${pk.busy || !pk.selectedKeys.size ? 'disabled' : ''}>${esc(tr(`Save rule (${pk.checkedIds.size} applied)`, `Enregistrer la règle (${pk.checkedIds.size} appliquée${pk.checkedIds.size > 1 ? 's' : ''})`))}</button>
        </div>
      </div>`;
  }

  function abosHtml() {
    const r = st.recurring;
    if (!r) return `<div class="card"><p class="muted small">${esc(tr('Loading…', 'Chargement…'))}</p></div>`;
    const now = parisDate();
    const suggested = r.items.filter((x) => x.status === 'suggested');
    const confirmed = r.items.filter((x) => x.status === 'confirmed').sort((a, b) => {
      const aStale = a.runtimeStatus === 'stale' ? 1 : 0;
      const bStale = b.runtimeStatus === 'stale' ? 1 : 0;
      if (aStale !== bStale) return aStale - bStale;
      const da = a.nextDueDate || '9999-99-99';
      const db = b.nextDueDate || '9999-99-99';
      if (da !== db) return da.localeCompare(db);
      return (Number(b.amount) || 0) - (Number(a.amount) || 0);
    });
    const ignored = r.items.filter((x) => x.status === 'ignored');

    const newForm = st.showNewRec ? `<form class="inline-form b-new-form" id="b-new-rec-form">
      <label class="grow">${esc(tr('Label', 'Libellé'))} <input name="label" placeholder="${esc(tr('Rent, Netflix, Gym…', 'Loyer, Netflix, Salle de sport…'))}" required></label>
      <label>${esc(tr('Amount (€)', 'Montant (€)'))} <input type="number" step="0.01" min="0.01" name="amount" class="money" required></label>
      <label>${esc(tr('Cadence', 'Cadence'))} <select name="cadence">${Object.entries(cadenceLabels()).map(([k, v]) => `<option value="${k}" ${k === 'monthly' ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
      <label>${esc(tr('Type', 'Type'))} <select name="direction"><option value="expense">${esc(tr('Expense', 'Dépense'))}</option><option value="income">${esc(tr('Income', 'Revenu'))}</option></select></label>
      <label>${esc(tr('Next due date', 'Prochaine échéance'))} <input type="date" name="nextDueDate" value="${now}" required></label>
      <label>${esc(tr('Category', 'Catégorie'))} <select name="categoryId">${leafCategoryOptions('', { emptyLabel: tr('Optional', 'Facultatif') })}</select></label>
      <button type="submit" class="btn-primary">${esc(tr('Add', 'Ajouter'))}</button>
      <button type="button" class="btn-secondary" data-b-toggle-newrec>${esc(tr('Cancel', 'Annuler'))}</button>
    </form>` : '';

    const recRow = (x, actions) => {
      const due = formatDueBadge(debitDate(x), x.runtimeStatus, now);
      const lastShort = x.lastDate ? formatShortDate(x.lastDate, now) : '';
      return `<tr>
      <td>
        <div class="b-with-logo">
          ${subscriptionLogo(x, catLogo, 'logo', { recurring: true })}
          <div class="b-with-logo-txt">
            <strong>${esc(x.label)}</strong>
            <div class="small muted">${esc(catLabel(x.categoryId))} · ${esc(cadenceLabel(x.cadence))}</div>
          </div>
        </div>
      </td>
      <td><span class="b-badge st-${esc(x.runtimeStatus)}">${esc(STATUS_LABELS[x.runtimeStatus] || x.runtimeStatus)}</span></td>
      <td class="num"><strong>${esc(ctx.euro(x.amount, 2))}</strong>${x.previousAmount !== null ? `<br><span class="small neg">${esc(tr('prev:', 'avant :'))} ${esc(ctx.euro(x.previousAmount, 2))}</span>` : ''}</td>
      <td class="num muted">${esc(ctx.euro(x.monthlyEquivalent, 2))}/${esc(tr('mo', 'm'))}</td>
      <td class="b-due-col">
        <div class="b-due-main">
          <strong>${esc(due.fullDate)}</strong>
          ${due.desktopCountdown ? `<span class="b-due-pill tone-${esc(due.tone)}">${esc(due.desktopCountdown)}</span>` : ''}
        </div>
        ${lastShort ? `<div class="small muted">${esc(tr('last:', 'dernier :'))} ${esc(lastShort)}</div>` : ''}
      </td>
      <td class="b-act-col">${actions}</td>
    </tr>`;
    };


    // Aucun revenu récurrent suivi : un « net » négatif et « 0 € » de revenus induiraient en erreur,
    // seules les échéances à payer sont montrées (comme sur mobile).
    const billsCount = tr(`${r.upcoming.length} bill${r.upcoming.length > 1 ? 's' : ''}`, `${r.upcoming.length} échéance${r.upcoming.length > 1 ? 's' : ''}`);
    return `<div class="kgrid budget-kgrid">
        <div class="k"><div class="l">${esc(tr('Monthly bills', 'Charges mensuelles'))}</div><div class="v">${esc(ctx.euro(r.monthlyExpense, 2))}</div><div class="s">${confirmed.filter((x) => x.direction === 'expense' && x.runtimeStatus !== 'stale').length} ${esc(tr('active', 'actives'))}</div></div>
        ${r.monthlyIncome > 0
          ? `<div class="k"><div class="l">${esc(tr('Recurring income', 'Revenus récurrents'))}</div><div class="v pos">${esc(ctx.euro(r.monthlyIncome, 2))}</div><div class="s">${esc(tr('Monthly equivalent', 'Équivalent mensuel'))}</div></div>
        <div class="k"><div class="l">${esc(tr('Next 30 days net', 'Net 30 prochains jours'))}</div><div class="v ${r.next30Net >= 0 ? 'pos' : ''}">${esc(ctx.signedEuro(r.next30Net))}</div><div class="s">${esc(billsCount)}</div></div>`
          : `<div class="k" data-b-upcoming30><div class="l">${esc(tr('Upcoming (30 days)', 'À venir (30 jours)'))}</div><div class="v">${esc(ctx.euro(r.next30Net ? -r.next30Net : 0, 2))}</div><div class="s">${esc(billsCount)}</div></div>`}
        ${r.untilSalary ? `<div class="k" data-b-until-salary><div class="l">${esc(tr('Left to pay before payday', 'Reste à payer avant le salaire'))}</div><div class="v">${esc(ctx.euro(r.untilSalary.expense, 2))}</div><div class="s">${esc(tr(`${r.untilSalary.count} bill${r.untilSalary.count > 1 ? 's' : ''} · ${r.untilSalary.source === 'recurring' ? 'payday' : 'expected payday'} ${formatShortDate(r.untilSalary.date, now)}`, `${r.untilSalary.count} échéance${r.untilSalary.count > 1 ? 's' : ''} · ${r.untilSalary.source === 'recurring' ? 'salaire le' : 'salaire attendu le'} ${formatShortDate(r.untilSalary.date, now)}`))}</div></div>` : ''}
        <div class="k"><div class="l">${esc(tr('Suggestions', 'Suggestions'))}</div><div class="v">${suggested.length}</div><div class="s">${esc(tr('To confirm or ignore', 'À confirmer ou ignorer'))}</div></div>
      </div>
      <div class="card b-subcal-card">
        <div class="card-head"><h2>${esc(tr('Billing calendar', 'Calendrier des prélèvements'))}</h2></div>
        <div class="b-subcal-wrap">${subscriptionCalendarHtml({
          recurring: r, yearMonth: st.calMonth || now.slice(0, 7), selectedDay: st.calDay, today: now,
          euro: ctx.euro, catLogo, maxLogos: 3, showAmounts: true, cadenceLabel,
        })}</div>
      </div>
      ${r.activity.length ? `<div class="card"><h2>${esc(tr('Activity feed (60 days)', 'Fil d’activité (60 jours)'))}</h2><div class="b-activity-list">${r.activity.map((a) => activityRowHtml(a)).join('')}</div></div>` : ''}
      <div class="card">
        <div class="card-head">
          <h2>${esc(tr('Subscriptions & recurring', 'Abonnements & récurrents'))}</h2>
          <div class="row">
            <button type="button" class="btn-secondary" data-b-rec-detect>${esc(tr('Re-run detection', 'Relancer la détection'))}</button>
            <button type="button" class="btn-primary" data-b-toggle-newrec>${esc(tr('+ Add manually', '+ Ajouter manuellement'))}</button>
          </div>
        </div>
        ${newForm}
        ${suggested.length ? `<h3>${esc(tr('Suggestions to review', 'Suggestions à valider'))} (${suggested.length})</h3>
          <div class="table-wrap"><table class="b-table"><thead><tr><th>${esc(tr('Label', 'Libellé'))}</th><th>${esc(tr('Status', 'Statut'))}</th><th class="num">${esc(tr('Amount', 'Montant'))}</th><th class="num">${esc(tr('Monthly', 'Mensuel'))}</th><th>${esc(tr('Next due', 'Prochaine'))}</th><th>${esc(tr('Actions', 'Actions'))}</th></tr></thead><tbody>
          ${suggested.map((x) => recRow(x, `<button type="button" class="btn-secondary" data-b-rec-op="confirm" data-id="${x.id}">${esc(tr('Confirm', 'Confirmer'))}</button> <button type="button" class="link-btn" data-b-rec-op="ignore" data-id="${x.id}">${esc(tr('Ignore', 'Ignorer'))}</button>`)).join('')}
          </tbody></table></div>` : ''}
        <details class="b-rec-all" data-b-rec-all${st.recAllOpen || !confirmed.length ? ' open' : ''}><summary><h3>${esc(tr('Confirmed', 'Confirmés'))} (${confirmed.length})</h3></summary>
        ${confirmed.length ? `<div class="table-wrap"><table class="b-table"><thead><tr><th>${esc(tr('Label', 'Libellé'))}</th><th>${esc(tr('Status', 'Statut'))}</th><th class="num">${esc(tr('Amount', 'Montant'))}</th><th class="num">${esc(tr('Monthly', 'Mensuel'))}</th><th>${esc(tr('Next due', 'Prochaine'))}</th><th>${esc(tr('Actions', 'Actions'))}</th></tr></thead><tbody>
          ${confirmed.map((x) => recRow(x, `${x.priceChangedAt ? `<button type="button" class="link-btn" data-b-rec-op="ack-price" data-id="${x.id}">${esc(tr('Acknowledge', 'Acquitter'))}</button> ` : ''}<button type="button" class="link-btn" data-b-rec-op="ignore" data-id="${x.id}">${esc(tr('Ignore', 'Ignorer'))}</button> <button type="button" class="link-btn neg" data-b-rec-op="delete" data-id="${x.id}">${esc(tr('Del.', 'Suppr.'))}</button>`)).join('')}
        </tbody></table></div>` : `<p class="muted small">${esc(tr('No confirmed subscriptions yet. Run detection or add one manually.', 'Aucun abonnement confirmé. Lancez la détection ou ajoutez-en un manuellement.'))}</p>`}
        </details>
        ${ignored.length ? `<details class="pos-help" style="margin-top:14px"><summary>${esc(tr('Ignored series', 'Séries ignorées'))} (${ignored.length})</summary>
          <div class="table-wrap" style="margin-top:8px"><table class="b-table"><tbody>
            ${ignored.map((x) => recRow(x, `<button type="button" class="link-btn" data-b-rec-op="confirm" data-id="${x.id}">${esc(tr('Re-enable', 'Réactiver'))}</button> <button type="button" class="link-btn neg" data-b-rec-op="delete" data-id="${x.id}">${esc(tr('Del.', 'Suppr.'))}</button>`)).join('')}
          </tbody></table></div></details>` : ''}
      </div>`;
  }

  function envelopesHtml() {
    const ov = st.overview;
    const envs = ov?.envelopes || [];
    const expCats = st.categories.filter((c) => !c.archived && c.kind === 'expense');
    const catOpts = expCats.map((c) => {
      const p = c.parentId ? st.catById.get(c.parentId) : null;
      return `<option value="${c.id}">${esc(p ? `${catDisp(p)} › ${catDisp(c)}` : catDisp(c))}</option>`;
    }).join('');
    return `${periodNavHtml()}
      <div class="card">
        <h2>${esc(tr('Budget envelopes', 'Enveloppes budgétaires'))} · ${esc(ov?.range?.label || '')}</h2>
        <p class="muted small">${esc(tr('An envelope on a parent category automatically rolls up all of its subcategories without double-counting. Pending transactions are included.', 'Une enveloppe sur une catégorie parente cumule automatiquement toutes ses sous-catégories (sans chevauchement possible). Les opérations en attente sont incluses.'))}</p>
        <form class="inline-form" id="b-env-form">
          <label class="grow">${esc(tr('Category', 'Catégorie'))} <select name="categoryId" required>${catOpts}</select></label>
          <label>${esc(tr('Monthly cap (€)', 'Plafond par mois (€)'))} <input type="number" step="1" min="1" name="amount" class="money" placeholder="450" required></label>
          <button type="submit" class="btn-primary">${esc(tr('Save', 'Enregistrer'))}</button>
        </form>
        <div class="b-env-grid">${envs.length ? envs.map((e) => `<div class="b-env-card">${envelopeBarHtml(e, true)}</div>`).join('') : `<p class="muted small">${esc(tr('No envelopes configured yet.', 'Aucune enveloppe configurée.'))}</p>`}</div>
      </div>`;
  }

  function rulesAndCatsHtml() {
    const bSettings = ctx.settings()?.budget || {};
    const curDay = bSettings.cycleStartDay || 1;
    const rawCarry = Math.round(Number(bSettings.salaryCarryoverDay) || 0);
    const carryEnabled = rawCarry >= 20 && rawCarry <= 28;
    const carryDay = carryEnabled ? rawCarry : 25;
    const alertPrice = bSettings.alertPriceChange !== false;
    const alertNewRec = bSettings.alertNewRecurring !== false;
    const manualAccs = st.accounts.filter((a) => a.source === 'manual');
    const parentCats = st.categories.filter((c) => !c.parentId);

    const catSections = ['expense', 'income', 'transfer'].map((kind) => {
      const titles = { expense: tr('Expenses', 'Dépenses'), income: tr('Income', 'Revenus'), transfer: tr('Transfers', 'Transferts') };
      const roots = parentCats.filter((c) => c.kind === kind);
      const rows = roots.map((p) => {
        const kids = st.categories.filter((c) => c.parentId === p.id);
        const renderRow = (c, isChild) => `<tr>
          <td class="${isChild ? 'b-indent' : ''}"><i class="flow-dot" style="background:${esc(c.color)}"></i>${isChild ? esc(catDisp(c)) : `<strong>${esc(catDisp(c))}</strong>`}</td>
          <td>${kind === 'expense' ? `<label class="chk-inline"><input type="checkbox" data-b-cat-ess="${c.id}" ${c.essential ? 'checked' : ''}> ${esc(tr('Essential', 'Essentielle'))}</label>` : '<span class="muted small">—</span>'}</td>
          <td class="b-act-col">${['virement-interne', 'epargne', 'investissement'].includes(c.slug) ? `<span class="muted small">${esc(tr('System', 'Système'))}</span>` : `<button type="button" class="link-btn neg" data-b-delcat="${c.id}">${esc(tr('Del.', 'Suppr.'))}</button>`}</td>
        </tr>`;
        return renderRow(p, false) + kids.map((ch) => renderRow(ch, true)).join('');
      }).join('');
      return `<h3>${esc(titles[kind])}</h3><div class="table-wrap"><table class="b-table"><thead><tr><th>${esc(tr('Name', 'Nom'))}</th><th>${esc(tr('Emergency fund', 'Matelas de sécurité'))}</th><th>${esc(tr('Actions', 'Actions'))}</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    }).join('');

    return `<div class="card">
        <h2>${esc(tr('Budget cycle & alerts', 'Mois budgétaire & alertes'))}</h2>
        <div class="inline-form">
          <label>${esc(tr('Budget month start day (1–28)', 'Jour de début du mois budgétaire (1–28)'))}
            <input type="number" id="b-cycle-day" min="1" max="28" value="${curDay}" style="width:90px">
          </label>
          <label class="chk-inline" style="margin-bottom:8px">
            <input type="checkbox" id="b-alert-price" ${alertPrice ? 'checked' : ''}> ${esc(tr('Alert when a confirmed subscription changes price (> 5%)', 'Alerter quand un abonnement confirmé change de prix (> 5 %)'))}
          </label>
          <label class="chk-inline" style="margin-bottom:8px">
            <input type="checkbox" id="b-alert-new-rec" ${alertNewRec ? 'checked' : ''}> ${esc(tr('Alert on a new recurring payment', 'Alerter lors d’un nouveau prélèvement récurrent'))}
          </label>
        </div>
        <div class="inline-form b-carryover-row">
          <label class="chk-inline">
            <input type="checkbox" id="b-salary-carryover" ${carryEnabled ? 'checked' : ''}> ${esc(tr('Carry over end-of-month salary to next month', 'Reporter le salaire de fin de mois sur le mois suivant'))}
          </label>
          <label id="b-salary-carryover-day-wrap" ${carryEnabled ? '' : 'hidden'}>${esc(tr('From day', 'À partir du jour'))}
            <input type="number" id="b-salary-carryover-day" min="20" max="28" value="${carryDay}" ${carryEnabled ? '' : 'disabled'} style="width:80px">
          </label>
          <button type="button" class="btn-secondary" data-b-save-cfg>${esc(tr('Save', 'Enregistrer'))}</button>
        </div>
        <p class="small muted b-carryover-warn" id="b-carryover-warn" ${carryEnabled && curDay !== 1 ? '' : 'hidden'}>${tr('Tip: keep the budget month start day at <strong>1</strong> when salary carryover is enabled to avoid double shifting.', 'Conseil : laissez le jour de début de mois à <strong>1</strong> lorsque le report du salaire est activé pour éviter un double décalage.')}</p>
      </div>
      <div class="card">
        <div class="card-head"><h2>${esc(tr('Categorization rules', 'Règles de catégorisation'))} (${st.rules.length})</h2><button type="button" class="btn-secondary" data-b-recat>${esc(tr('Apply to uncategorized', 'Appliquer aux non triées'))}</button></div>
        <p class="muted small">${esc(tr('Rules run in priority order before the offline brand matcher and never override manually set categories. Click "Rule" on any transaction to build one in seconds.', 'Les règles s’appliquent par ordre de priorité avant la base d’enseignes offline, et ne remplacent jamais une catégorie posée manuellement. Pour créer une règle facilement, cliquez sur « Règle » sur n’importe quelle opération.'))}</p>
        ${st.rules.length ? `<div class="table-wrap"><table class="b-table"><thead><tr><th>${esc(tr('Pattern', 'Motif'))}</th><th>${esc(tr('Mode', 'Mode'))}</th><th>${esc(tr('Direction', 'Sens'))}</th><th>${esc(tr('Category & label', 'Catégorie & libellé'))}</th><th>${esc(tr('Actions', 'Actions'))}</th></tr></thead><tbody>
          ${st.rules.map((r) => `<tr>
            <td><code>${esc(r.pattern)}</code>${r.minAmount !== null || r.maxAmount !== null ? ` <span class="muted small">(${r.minAmount !== null ? `≥ ${r.minAmount} €` : ''}${r.minAmount !== null && r.maxAmount !== null ? ' · ' : ''}${r.maxAmount !== null ? `≤ ${r.maxAmount} €` : ''})</span>` : ''}</td>
            <td>${esc(MATCH_LABELS[r.matchType] || r.matchType)}</td>
            <td>${esc(r.direction === 'debit' ? tr('Debit', 'Débit') : r.direction === 'credit' ? tr('Credit', 'Crédit') : tr('All', 'Tous'))}</td>
            <td>${esc(catLabel(r.categoryId))}${r.renameTo ? ` <span class="muted small">→ <strong>${esc(r.renameTo)}</strong></span>` : ''}${r.isRecurring ? ` <span class="b-badge abo">↻ ${esc(tr('Sub', 'Abo'))}</span>` : ''}</td>
            <td><button type="button" class="link-btn neg" data-b-delrule="${r.id}">${esc(tr('Del.', 'Suppr.'))}</button></td>
          </tr>`).join('')}
        </tbody></table></div>` : `<p class="muted small">${esc(tr('No custom rules yet.', 'Aucune règle personnalisée pour le moment.'))}</p>`}
      </div>
      <div class="card">
        <h2>${esc(tr('Manual accounts (cash, cards, non-PSD2)', 'Comptes manuels (espèces, cartes, comptes hors DSP2)'))}</h2>
        <form class="inline-form" id="b-acc-form">
          <label class="grow">${esc(tr('Name', 'Nom'))} <input name="name" placeholder="${esc(tr('Cash wallet, Meal card…', 'Portefeuille espèces, Carte restau…'))}" required></label>
          <label>${esc(tr('Type', 'Type'))} <select name="kind">${Object.entries(ACC_KINDS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
          <button type="submit" class="btn-secondary">${esc(tr('+ Add', '+ Ajouter'))}</button>
        </form>
        ${manualAccs.length ? `<div class="table-wrap"><table class="b-table"><thead><tr><th>${esc(tr('Name', 'Nom'))}</th><th>${esc(tr('Type', 'Type'))}</th><th>${esc(tr('Budget', 'Budget'))}</th><th>${esc(tr('Actions', 'Actions'))}</th></tr></thead><tbody>
          ${manualAccs.map((a) => `<tr><td><strong>${esc(a.name)}</strong></td><td>${esc(ACC_KINDS[a.kind] || a.kind)}</td><td>${esc(a.inBudget ? tr('Included', 'Inclus') : tr('Excluded', 'Exclu'))}</td><td><button type="button" class="link-btn neg" data-b-delacc="${a.id}">${esc(tr('Del.', 'Suppr.'))}</button></td></tr>`).join('')}
        </tbody></table></div>` : `<p class="muted small">${esc(tr('No manual accounts.', 'Aucun compte manuel.'))}</p>`}
        <p class="small muted" style="margin-top:8px">${esc(tr('PSD2 synced bank accounts are configured in', 'Les comptes bancaires synchronisés DSP2 se configurent dans'))} <button type="button" class="link-btn" data-goto="reglages">${esc(tr('Settings › Bank accounts', 'Réglages › Comptes bancaires'))}</button>.</p>
      </div>
      <div class="card">
        <h2>${esc(tr('Categories (2 levels)', 'Catégories (2 niveaux)'))}</h2>
        <form class="inline-form" id="b-cat-form">
          <label class="grow">${esc(tr('Name', 'Nom'))} <input name="name" placeholder="${esc(tr('e.g. Sports, Childcare…', 'Ex. Sport, Garde d’enfants…'))}" required></label>
          <label>${esc(tr('Type', 'Nature'))} <select name="kind" id="b-cat-kind"><option value="expense">${esc(tr('Expense', 'Dépense'))}</option><option value="income">${esc(tr('Income', 'Revenu'))}</option><option value="transfer">${esc(tr('Transfer', 'Transfert'))}</option></select></label>
          <label>${esc(tr('Parent (optional)', 'Parent (facultatif)'))} <select name="parentId"><option value="">${esc(tr('Top-level category', 'Catégorie principale'))}</option>${parentCats.map((p) => `<option value="${p.id}">${esc(catDisp(p))} (${esc({ expense: tr('expense', 'dépense'), income: tr('income', 'revenu'), transfer: tr('transfer', 'virement') }[p.kind] || p.kind)})</option>`).join('')}</select></label>
          <label>${esc(tr('Color', 'Couleur'))} <input type="color" name="color" value="#3d3aa0" style="width:46px;height:34px;padding:2px"></label>
          <label class="chk-inline"><input type="checkbox" name="essential"> ${esc(tr('Essential', 'Essentielle'))}</label>
          <button type="submit" class="btn-secondary">${esc(tr('+ Create', '+ Créer'))}</button>
        </form>
        ${catSections}
      </div>`;
  }

  function envelopeBarHtml(e, withActions = false) {
    const w = Math.min(100, Math.max(0, e.pct || 0));
    const marker = e.cyclePct !== null && e.cyclePct >= 0 && e.cyclePct <= 100
      ? `<i class="b-env-marker" style="left:${e.cyclePct}%" title="${esc(tr(`${st.mode === 'year' ? 'Year' : 'Month'} progress: ${e.cyclePct}%`, `Avancement ${st.mode === 'year' ? 'de l’année' : 'du mois'} : ${e.cyclePct} %`))}"></i>` : '';
    return `<div class="b-env-item">
      <div class="b-env-head">
        <span><i class="flow-dot" style="background:${esc(e.color)}"></i><strong>${esc(labelBudgetCategory(e))}</strong>${e.rollup ? ` <span class="muted small">(${esc(tr('rollup', 'cumul'))})</span>` : ''}</span>
        <span><strong>${esc(ctx.euro(e.spent, 0))}</strong> <span class="muted small">/ ${esc(ctx.euro(e.limit, 0))} (${esc(ctx.pct(e.pct, 0))})</span></span>
      </div>
      <div class="b-env-track"><span class="b-env-fill st-${esc(e.state)}" style="width:${w}%"></span>${marker}</div>
      <div class="b-env-foot small muted">
        <span>${e.months > 1 ? `${esc(tr(`${e.months} months × ${ctx.euro(e.monthlyLimit, 0)}`, `${e.months} mois × ${ctx.euro(e.monthlyLimit, 0)}`))} · ` : ''}${e.remaining >= 0 ? `${esc(tr('Remaining', 'Reste'))} ${esc(ctx.euro(e.remaining, 0))}` : `<span class="neg">${esc(tr('Over by', 'Dépassée de'))} ${esc(ctx.euro(-e.remaining, 0))}</span>`}</span>
        ${withActions ? `<button type="button" class="link-btn neg" data-b-delenv="${e.categoryId}">${esc(tr('Remove', 'Retirer'))}</button>` : ''}
      </div>
    </div>`;
  }

  function activityRowHtml(a) {
    if (a.type === 'price_change') {
      const up = a.diff > 0;
      return `<div class="b-act-row ${up ? 'warn' : ''}">
        <div><strong>${esc(a.label)}</strong> · ${esc(up ? tr('Price hike on', 'Hausse le') : tr('Price drop on', 'Baisse le'))} ${dateFr(a.date)}: ${esc(ctx.euro(a.previousAmount, 2))} → <strong>${esc(ctx.euro(a.amount, 2))}</strong> (${a.diffPct > 0 ? '+' : ''}${a.diffPct}%)</div>
        <button type="button" class="link-btn" data-b-rec-op="ack-price" data-id="${a.id}">${esc(tr('Acknowledge', 'Acquitter'))}</button>
      </div>`;
    }
    return `<div class="b-act-row">
      <div><strong>${esc(a.label)}</strong> · ${esc(tr('Auto-confirmed', 'Confirmé automatiquement'))} (${esc(ctx.euro(a.amount, 2))}) ${esc(tr('on', 'le'))} ${dateFr(a.date)}</div>
      <button type="button" class="link-btn" data-b-rec-op="undo" data-id="${a.id}">${esc(tr('Undo', 'Annuler'))}</button>
    </div>`;
  }

  function draw() {
    const root = $('#tab-budget');
    if (!root) return;
    if (st.donutChart) {
      try { st.donutChart.destroy(); } catch {}
      st.donutChart = null;
    }
    let content = '';
    if (st.sub === 'budget-overview') content = overviewHtml();
    else if (st.sub === 'budget-flux') content = fluxHtml();
    else if (st.sub === 'budget-ops') content = opsHtml();
    else if (st.sub === 'budget-abos') content = abosHtml();
    else if (st.sub === 'budget-envelopes') content = envelopesHtml();
    else if (st.sub === 'budget-rules') content = rulesAndCatsHtml();

    root.innerHTML = `${st.error ? `<div class="alert">${esc(st.error)}</div>` : ''}${st.notice ? `<div class="b-notice">${esc(st.notice)}</div>` : ''}${content}`;
    if (st.sub === 'budget-overview' && st.overview) {
      const groups = st.flowTab === 'income' ? (st.overview.income || []) : (st.overview.spending || []);
      st.donutChart = drawBudgetDonut('b-flow-donut', groups, { euro: ctx.euro, pct: ctx.pct, esc });
    }
  }

  // ------------------------------------------------------------------ Word Picker

  function openPicker(txId) {
    const tx = (st.txData.items || []).find((x) => x.id === txId);
    if (!tx) return;
    const raw = tx.merchantLabel || tx.counterparty || tx.description || '';
    const tokens = tokenizeLabel(raw);
    const nonNoise = tokens.filter((t) => !t.noise).slice(0, 2);
    const selectedKeys = new Set((nonNoise.length ? nonNoise : tokens.slice(0, 1)).map((t) => t.key));
    const defaultCat = tx.categoryId || leafCategories(tx.amount < 0 ? 'expense' : 'income')[0]?.id || '';
    st.picker = {
      tx,
      tokens,
      selectedKeys,
      matchType: selectedKeys.size > 1 ? 'keywords_all' : 'keyword',
      direction: tx.amount < 0 ? 'debit' : 'credit',
      categoryId: defaultCat,
      isRecurring: !!tx.recurringConfirmed,
      preview: null,
      checkedIds: new Set(),
      busy: false,
    };
    draw();
    runPickerPreview();
  }

  function schedulePickerPreview() {
    clearTimeout(st.pickerTimer);
    st.pickerTimer = setTimeout(runPickerPreview, 180);
  }

  async function runPickerPreview() {
    const pk = st.picker;
    if (!pk) return;
    const pattern = [...pk.selectedKeys].join(' ');
    if (!pattern) {
      pk.preview = { count: 0, sample: [] };
      pk.checkedIds = new Set();
      return draw();
    }
    try {
      const res = await reqJson(`${base()}/rules`, { op: 'preview', matchType: pk.matchType, pattern, direction: pk.direction || null });
      if (st.picker !== pk) return;
      pk.preview = res;
      pk.checkedIds = new Set((res.sample || []).map((x) => x.id));
      draw();
    } catch (e) {
      st.error = e.message;
      draw();
    }
  }

  // ------------------------------------------------------------------ événements

  // Liste complète des abonnements : reste dépliée d'un rendu à l'autre.
  document.addEventListener('toggle', (e) => {
    if (e.target?.matches?.('[data-b-rec-all]')) st.recAllOpen = e.target.open;
  }, true);

  document.addEventListener('click', async (e) => {
    const root = $('#tab-budget');
    if (!root || root.hidden || !root.contains(e.target)) return;

    const flowTabBtn = e.target.closest('[data-b-flow-tab]');
    if (flowTabBtn) {
      st.flowTab = flowTabBtn.dataset.bFlowTab === 'income' ? 'income' : 'expense';
      return draw();
    }

    const flowModeBtn = e.target.closest('[data-b-flow-mode]');
    if (flowModeBtn) {
      const next = flowModeBtn.dataset.bFlowMode === 'gross' ? 'gross' : 'net';
      if (next !== st.flowMode) {
        st.flowMode = next;
        saveFlowMode(next);
        return ensureView();
      }
      return;
    }

    const flowEl = e.target.closest('[data-flow-cat]');
    if (flowEl && flowEl.dataset.flowCat) {
      const isUncat = flowEl.dataset.flowCat === '__uncat__';
      st.txFilters = { search: '', accountKey: '', categoryId: isUncat ? '' : flowEl.dataset.flowCat, uncategorized: isUncat, recurringOnly: false, status: '', includeExcluded: false };
      ctx.showTab('budget-ops');
      return;
    }

    const btn = e.target.closest('button');
    if (!btn) {
      if (e.target.hasAttribute('data-pk-close')) { st.picker = null; draw(); }
      return;
    }

    if (btn.dataset.bShift) {
      st.anchor = shiftAnchor(st.anchor, Number(btn.dataset.bShift), cycleDay(), st.mode, parisDate());
      st.opsDisplayLimit = OPS_PAGE_SIZE;
      return ensureView();
    }
    if (btn.hasAttribute('data-b-today')) {
      st.anchor = parisDate();
      st.opsDisplayLimit = OPS_PAGE_SIZE;
      return ensureView();
    }
    if (btn.hasAttribute('data-b-triage')) {
      st.txFilters = { search: '', accountKey: '', categoryId: '', uncategorized: true, recurringOnly: false, status: '', includeExcluded: false };
      return ctx.showTab('budget-ops');
    }
    if (btn.dataset.bSub) return ctx.showTab(btn.dataset.bSub);
    if (btn.hasAttribute('data-b-toggle-newtx')) { st.showNewTx = !st.showNewTx; return draw(); }
    if (btn.hasAttribute('data-b-toggle-newrec')) { st.showNewRec = !st.showNewRec; return draw(); }
    if (btn.hasAttribute('data-b-more-ops')) {
      st.opsDisplayLimit += OPS_PAGE_SIZE;
      return updateOpsListDom();
    }
    if (btn.hasAttribute('data-b-freset')) {
      st.txFilters = { search: '', accountKey: '', categoryId: '', uncategorized: false, recurringOnly: false, status: '', includeExcluded: false };
      const s = $('#b-f-search'); if (s) s.value = '';
      const a = $('#b-f-acc'); if (a) a.value = '';
      const c = $('#b-f-cat'); if (c) c.value = '';
      const stEl = $('#b-f-status'); if (stEl) stEl.value = '';
      const r = $('#b-f-rec'); if (r) r.checked = false;
      const u = $('#b-f-uncat'); if (u) u.checked = false;
      const ex = $('#b-f-excl'); if (ex) ex.checked = false;
      return refreshOpsOnly();
    }
    if (btn.hasAttribute('data-b-recat')) {
      try {
        const r = await reqJson(`${base()}/rules`, { op: 'recategorize' });
        st.notice = tr(`Recategorization complete: ${r.paired} paired transfer(s), ${r.byRule} by rule, ${r.byBrand} by brand.`, `Recatégorisation terminée : ${r.paired} transfert(s) appairé(s), ${r.byRule} par règle, ${r.byBrand} par enseigne.`);
        return refresh({ keepNotice: true });
      } catch (err) { st.error = err.message; return draw(); }
    }
    if (btn.hasAttribute('data-b-batch-clear')) {
      st.selectedIds.clear();
      for (const cb of root.querySelectorAll('input[data-b-sel]:checked')) cb.checked = false;
      return updateBatchBarDom();
    }
    if (btn.hasAttribute('data-b-batch-apply')) {
      const cid = $('#b-batch-cat')?.value;
      if (!cid) return;
      try {
        const r = await reqJson(`${base()}/transactions`, { op: 'categorize-batch', ids: [...st.selectedIds], categoryId: Number(cid) });
        st.selectedIds.clear();
        st.notice = tr(`${r.updated} transaction(s) categorized.`, `${r.updated} opération(s) catégorisée(s).`);
        return refresh({ keepNotice: true, keepMeta: true });
      } catch (err) { st.error = err.message; return draw(); }
    }
    if (btn.dataset.bPicker) return openPicker(Number(btn.dataset.bPicker));
    if (btn.dataset.bMarkAbo) {
      const t = (st.txData.items || []).find((x) => x.id === Number(btn.dataset.bMarkAbo));
      if (!t) return;
      const label = t.merchantLabel || t.counterparty || t.description || tr('Subscription', 'Abonnement');
      try {
        await reqJson(`${base()}/recurring`, {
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
        st.notice = tr(`Subscription "${label}" saved.`, `Abonnement « ${label} » enregistré.`);
        return refresh({ keepNotice: true });
      } catch (err) { st.error = err.message; return draw(); }
    }
    if (btn.hasAttribute('data-pk-close')) { st.picker = null; return draw(); }
    if (btn.dataset.pkTok && st.picker) {
      const k = btn.dataset.pkTok;
      if (st.picker.selectedKeys.has(k)) st.picker.selectedKeys.delete(k);
      else st.picker.selectedKeys.add(k);
      st.picker.matchType = st.picker.selectedKeys.size > 1 ? 'keywords_all' : 'keyword';
      draw();
      return schedulePickerPreview();
    }
    if (btn.hasAttribute('data-pk-save') && st.picker) {
      const pk = st.picker;
      pk.busy = true;
      draw();
      try {
        const r = await reqJson(`${base()}/rules`, {
          op: 'create',
          matchType: pk.matchType,
          pattern: [...pk.selectedKeys].join(' '),
          direction: pk.direction || null,
          categoryId: Number(pk.categoryId),
          isRecurring: !!pk.isRecurring,
          recurringCadence: pk.isRecurring ? 'monthly' : null,
          applyIds: [...pk.checkedIds],
          applyAll: false,
        });
        st.picker = null;
        st.notice = tr(`Rule saved (${r.applied} transaction(s) updated).`, `Règle enregistrée (${r.applied} opération(s) mise(s) à jour).`);
        return refresh({ keepNotice: true });
      } catch (err) { pk.busy = false; st.error = err.message; return draw(); }
    }
    if (btn.dataset.bExcl) {
      try {
        await reqJson(`${base()}/transactions`, { op: 'update', id: Number(btn.dataset.bExcl), excluded: btn.dataset.val === '1' });
        return refresh({ keepMeta: true });
      } catch (err) { st.error = err.message; return draw(); }
    }
    if (btn.dataset.bDeltx) {
      if (!(await askConfirm({ title: tr('Delete this manual transaction?', 'Supprimer cette opération manuelle ?'), ok: tr('Delete', 'Supprimer'), danger: true }))) return;
      try {
        await reqJson(`${base()}/transactions`, { op: 'delete', id: Number(btn.dataset.bDeltx) });
        return refresh({ keepMeta: true });
      } catch (err) { st.error = err.message; return draw(); }
    }
    if (btn.hasAttribute('data-b-rec-detect')) {
      try {
        const r = await reqJson(`${base()}/recurring`, { op: 'detect' });
        st.notice = tr(`Detection complete: ${r.detected} new series, ${r.priceChanges} price change(s).`, `Détection terminée : ${r.detected} nouvelle(s) série(s), ${r.priceChanges} changement(s) de prix.`);
        return refresh({ keepNotice: true });
      } catch (err) { st.error = err.message; return draw(); }
    }
    if (btn.dataset.subcalNav !== undefined) {
      const delta = Number(btn.dataset.subcalNav);
      st.calMonth = delta === 0 ? null : shiftYearMonth(st.calMonth || parisDate().slice(0, 7), delta);
      st.calDay = null;
      return draw();
    }
    if (btn.dataset.subcalDay) {
      st.calDay = btn.dataset.subcalDay;
      return draw();
    }
    if (btn.dataset.bRecOp) {
      const op = btn.dataset.bRecOp;
      if (op === 'delete' && !(await askConfirm({ title: tr('Delete this subscription?', 'Supprimer cet abonnement ?'), ok: tr('Delete', 'Supprimer'), danger: true }))) return;
      try {
        await reqJson(`${base()}/recurring`, { op, id: Number(btn.dataset.id) });
        return refresh();
      } catch (err) { st.error = err.message; return draw(); }
    }
    if (btn.dataset.bDelenv) {
      if (!(await askConfirm({ title: tr('Remove this envelope?', 'Retirer cette enveloppe ?'), ok: tr('Remove', 'Retirer'), danger: true }))) return;
      try {
        await reqJson(`${base()}/envelopes`, { op: 'delete', categoryId: Number(btn.dataset.bDelenv) });
        return refresh({ keepMeta: true });
      } catch (err) { st.error = err.message; return draw(); }
    }
    if (btn.dataset.bDelrule) {
      if (!(await askConfirm({ title: tr('Delete this rule?', 'Supprimer cette règle ?'), ok: tr('Delete', 'Supprimer'), danger: true }))) return;
      try {
        await reqJson(`${base()}/rules`, { op: 'delete', id: Number(btn.dataset.bDelrule) });
        return refresh();
      } catch (err) { st.error = err.message; return draw(); }
    }
    if (btn.dataset.bDelacc) {
      if (!(await askConfirm({ title: tr('Delete this manual account?', 'Supprimer ce compte manuel ?'), ok: tr('Delete', 'Supprimer'), danger: true }))) return;
      try {
        await reqJson(`${base()}/accounts`, { op: 'delete', id: Number(btn.dataset.bDelacc) });
        return refresh();
      } catch (err) { st.error = err.message; return draw(); }
    }
    if (btn.dataset.bDelcat) {
      if (!(await askConfirm({ title: tr('Delete this category? Linked transactions will become uncategorized.', 'Supprimer cette catégorie ? Les opérations associées repasseront « À trier ».'), ok: tr('Delete', 'Supprimer'), danger: true }))) return;
      try {
        await reqJson(`${base()}/categories`, { op: 'delete', id: Number(btn.dataset.bDelcat) });
        return refresh();
      } catch (err) { st.error = err.message; return draw(); }
    }
    if (btn.hasAttribute('data-b-save-cfg')) {
      const day = Math.max(1, Math.min(28, Math.round(Number($('#b-cycle-day')?.value) || 1)));
      const alertPriceChange = !!$('#b-alert-price')?.checked;
      const alertNewRecurring = !!$('#b-alert-new-rec')?.checked;
      const carryEnabled = !!$('#b-salary-carryover')?.checked;
      const carryDay = Math.max(20, Math.min(28, Math.round(Number($('#b-salary-carryover-day')?.value) || 25)));
      const salaryCarryoverDay = carryEnabled ? carryDay : 0;
      ctx.settings().budget = { ...(ctx.settings().budget || {}), cycleStartDay: day, salaryCarryoverDay, alertPriceChange, alertNewRecurring };
      try {
        await ctx.saveSettings();
      } catch (err) {
        st.error = err.message;
        return draw();
      }
      st.notice = carryEnabled
        ? tr(`Budget settings saved (month starts on day ${day}, salary carryover from day ${carryDay}).`, `Réglages budget enregistrés (début du mois le ${day}, report du salaire dès le ${carryDay}).`)
        : tr(`Budget settings saved (month starts on day ${day}).`, `Réglages budget enregistrés (début du mois le ${day}).`);
      return refresh({ keepNotice: true, keepMeta: true });
    }
  });

  function syncCarryoverUi() {
    const enabled = !!$('#b-salary-carryover')?.checked;
    const wrap = $('#b-salary-carryover-day-wrap');
    const dayInput = $('#b-salary-carryover-day');
    if (wrap) wrap.hidden = !enabled;
    if (dayInput) dayInput.disabled = !enabled;
    const cycleVal = Math.round(Number($('#b-cycle-day')?.value) || 1);
    const warn = $('#b-carryover-warn');
    if (warn) warn.hidden = !(enabled && cycleVal !== 1);
  }

  let searchTimer = null;
  document.addEventListener('input', (e) => {
    const root = $('#tab-budget');
    if (!root || root.hidden || !root.contains(e.target)) return;
    if (e.target.id === 'b-cycle-day') syncCarryoverUi();
    if (e.target.id === 'b-f-search') {
      st.txFilters.search = e.target.value;
      clearTimeout(searchTimer);
      const delay = needsServerTxQuery() ? 180 : 40;
      searchTimer = setTimeout(() => refreshOpsOnly(), delay);
    }
  });

  document.addEventListener('change', async (e) => {
    const root = $('#tab-budget');
    if (!root || root.hidden || !root.contains(e.target)) return;
    const el = e.target;
    if (el.id === 'b-salary-carryover' || el.id === 'b-cycle-day') { syncCarryoverUi(); return; }
    if (el.name === 'b-mode') { st.mode = el.value; st.opsDisplayLimit = OPS_PAGE_SIZE; return ensureView(); }
    if (el.id === 'b-f-acc') { st.txFilters.accountKey = el.value; return refreshOpsOnly(); }
    if (el.id === 'b-f-cat') { st.txFilters.categoryId = el.value; return refreshOpsOnly(); }
    if (el.id === 'b-f-status') { st.txFilters.status = el.value; return refreshOpsOnly(); }
    if (el.id === 'b-f-rec') { st.txFilters.recurringOnly = el.checked; return refreshOpsOnly(); }
    if (el.id === 'b-f-uncat') { st.txFilters.uncategorized = el.checked; return refreshOpsOnly(); }
    if (el.id === 'b-f-excl') { st.txFilters.includeExcluded = el.checked; return refreshOpsOnly(); }
    if (el.dataset.bSel) {
      const id = Number(el.dataset.bSel);
      if (el.checked) st.selectedIds.add(id);
      else st.selectedIds.delete(id);
      return updateBatchBarDom();
    }
    if (el.dataset.bTxcat) {
      try {
        await reqJson(`${base()}/transactions`, { op: 'update', id: Number(el.dataset.bTxcat), categoryId: el.value ? Number(el.value) : null });
        return refresh({ keepMeta: true });
      } catch (err) { st.error = err.message; return draw(); }
    }
    if (el.id === 'pk-match-type' && st.picker) { st.picker.matchType = el.value; return runPickerPreview(); }
    if (el.id === 'pk-dir' && st.picker) { st.picker.direction = el.value; return runPickerPreview(); }
    if (el.id === 'pk-cat' && st.picker) { st.picker.categoryId = Number(el.value); return; }
    if (el.id === 'pk-rec' && st.picker) { st.picker.isRecurring = el.checked; return; }
    if (el.dataset.pkApply && st.picker) {
      const id = Number(el.dataset.pkApply);
      if (el.checked) st.picker.checkedIds.add(id);
      else st.picker.checkedIds.delete(id);
      return draw();
    }
    if (el.dataset.bCatEss) {
      const cat = st.catById.get(Number(el.dataset.bCatEss));
      if (!cat) return;
      try {
        await reqJson(`${base()}/categories`, { op: 'save', ...cat, essential: el.checked });
        return refresh();
      } catch (err) { st.error = err.message; return draw(); }
    }
  });

  document.addEventListener('submit', async (e) => {
    const root = $('#tab-budget');
    if (!root || root.hidden || !root.contains(e.target)) return;
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      if (e.target.id === 'b-new-tx-form') {
        await reqJson(`${base()}/transactions`, {
          op: 'create',
          date: fd.get('date'),
          amount: Number(fd.get('amount')),
          merchantLabel: fd.get('merchantLabel'),
          manualAccountId: fd.get('manualAccountId') ? Number(fd.get('manualAccountId')) : null,
          categoryId: fd.get('categoryId') ? Number(fd.get('categoryId')) : null,
          note: fd.get('note') || null,
        });
        st.showNewTx = false;
        st.notice = tr('Transaction added.', 'Opération ajoutée.');
        return refresh({ keepNotice: true });
      }
      if (e.target.id === 'b-new-rec-form') {
        await reqJson(`${base()}/recurring`, {
          op: 'create',
          label: fd.get('label'),
          amount: Number(fd.get('amount')),
          cadence: fd.get('cadence'),
          direction: fd.get('direction'),
          nextDueDate: fd.get('nextDueDate'),
          categoryId: fd.get('categoryId') ? Number(fd.get('categoryId')) : null,
          status: 'confirmed',
        });
        st.showNewRec = false;
        st.notice = tr('Subscription added.', 'Abonnement ajouté.');
        return refresh({ keepNotice: true });
      }
      if (e.target.id === 'b-env-form') {
        await reqJson(`${base()}/envelopes`, { op: 'save', categoryId: Number(fd.get('categoryId')), amount: Number(fd.get('amount')) });
        st.notice = tr('Envelope saved.', 'Enveloppe enregistrée.');
        return refresh({ keepNotice: true, keepMeta: true });
      }
      if (e.target.id === 'b-acc-form') {
        await reqJson(`${base()}/accounts`, { op: 'save', name: fd.get('name'), kind: fd.get('kind') });
        st.notice = tr('Manual account added.', 'Compte manuel ajouté.');
        return refresh({ keepNotice: true });
      }
      if (e.target.id === 'b-cat-form') {
        await reqJson(`${base()}/categories`, {
          op: 'save',
          name: fd.get('name'),
          kind: fd.get('kind'),
          parentId: fd.get('parentId') ? Number(fd.get('parentId')) : null,
          color: fd.get('color'),
          essential: fd.get('essential') === 'on',
        });
        st.notice = tr('Category created.', 'Catégorie créée.');
        return refresh({ keepNotice: true });
      }
    } catch (err) {
      st.error = err.message;
      draw();
    }
  });

  return {
    render(sub = 'budget-overview') {
      st.sub = sub;
      st.selectedIds.clear();
      st.opsDisplayLimit = OPS_PAGE_SIZE;
      ensureView();
    },
    reset() {
      clearCache(null);
      st.person = null;
      st.overview = null;
      st.recurring = null;
      st.rules = [];
      st.txData = { total: 0, items: [] };
      setCategories([]);
      setAccounts([]);
      st.picker = null;
      st.selectedIds.clear();
    },
    preloadBadge() {
      const p = syncPerson();
      if (!p) return;
      const today = parisDate();
      if (cache.metaLoaded && cache.overviews.has(ovKeyOf('cycle', today, st.flowMode))) {
        updateUncatBadge(cache.overviews.get(ovKeyOf('cycle', today, st.flowMode)).data);
        return;
      }
      fetchOverviewBundle('cycle', today, st.flowMode, 'full').catch(() => {});
    },
  };
}
