/* global Chart */
// Sous-onglet « Composition » de l'Allocation (appli mobile) : ce que la partie actions détient
// vraiment, à travers les fonds (look-through). Version simplifiée de l'onglet Analyse du site :
// sociétés, pays et secteurs en donuts (public/lens-donut.js, partagé avec le site), avec le
// montant en euros et, au survol, la part à la cible. Mêmes calculs que le site (/api/compute puis src/target.js) ; les lignes à
// levier comptent pour leur exposition.

import { equityLines, targetEquityLines } from '/patrimoine-model.js';
import { buildModel, exposure } from '/target.js';
import { drawLensDonuts, lensDonutsHtml, revealLensCard, updateLensCompanyCard } from '/lens-donut.js';
import { $, api, base, esc, euro, hooks, labelCountry, nf, pct, pref, sessionPref, setPref, setSessionPref, state, tr } from '/mobile-core.js';

const UNKNOWN = 'Non renseigné';
// Result cached while held and target indices stay unchanged; today's amounts are applied on each render.
const local = { sig: null, result: null, error: null, loading: false, logos: null, all: sessionPref('lens-all', { company: false, country: false, sector: false }), filter: sessionPref('lens-filter', {}), searchOpen: false, geo: pref('lens-geo', 'country') };

function signature(lines, target) {
  const held = lines.map((l) => l.key).sort();
  return JSON.stringify([held, target.lines.map((l) => l.key).filter((k) => !held.includes(k)).sort()]);
}

async function fetchComposition(lines, target, sig) {
  try {
    const cached = await api(`${base()}/lens`);
    if (cached.result && cached.sig === sig) return cached.result;
  } catch (e) {
    if (e.network) throw e;
  }
  const held = new Set(lines.map((l) => l.key));
  return api('/api/compute', {
    mode: 'amount',
    positions: lines.map((l) => ({ kind: 'catalog', key: l.key, value: l.value })),
    candidates: target.lines.filter((l) => !held.has(l.key)).map((l) => ({ kind: 'catalog', key: l.key })),
  });
}

async function load(lines, target, sig) {
  local.loading = true;
  local.sig = sig;
  local.error = null;
  try {
    const [result, logos] = await Promise.all([
      fetchComposition(lines, target, sig),
      local.logos || import('/company-logos.js').catch(() => null),
    ]);
    local.result = result;
    local.logos = logos;
  } catch (e) {
    local.result = null;
    local.error = e.message;
  }
  local.loading = false;
  if (state.tab === 'allocation' && $('#lens')) hooks.render();
}

export function prefetchLens() {
  if (!state.data?.positions) return;
  const { lines } = equityLines(state.data.positions);
  if (!lines.length) return;
  const target = targetEquityLines(state.data.positions, state.data.targets);
  const sig = signature(lines, target);
  if (local.sig !== sig && !local.loading) load(lines, target, sig);
}

function lensExposure() {
  if (!local.result || !state.data?.positions) return null;
  const { lines, unmapped } = equityLines(state.data.positions);
  if (!lines.length) return null;
  const target = targetEquityLines(state.data.positions, state.data.targets);
  const model = buildModel(local.result);
  const byKey = new Map(model.lines.map((l) => [l.key, l.label]));
  const amounts = (ls) => Object.fromEntries(ls.filter((l) => byKey.has(l.key)).map((l) => [byKey.get(l.key), l.value]));
  const withTarget = target.lines.some((l) => byKey.has(l.key));
  const cur = exposure(model, amounts(lines));
  const tgt = exposure(model, amounts(target.lines));
  const capital = target.capital || cur.total;
  const lev = capital > 0 && cur.total / capital > 1.005;
  return { cur, tgt, withTarget, capital, lev, unmapped };
}

function refreshCompanyCard() {
  const ctx = lensExposure();
  if (!ctx) return;
  const chart = updateLensCompanyCard({
    cur: ctx.cur, tgt: ctx.tgt, withTarget: ctx.withTarget,
    expanded: local.all, filter: local.filter, fmt: { euro, pct }, logos: local.logos,
  });
  state.charts = state.charts.filter((c) => c?.canvas?.isConnected);
  if (chart) state.charts.push(chart);
}

export function lensHtml() {
  const { lines } = equityLines(state.data.positions);
  if (!lines.length) return `<div class="card empty" id="lens">${esc(tr('No equity positions linked to an index. Assign an index to each holding in Portfolio.', 'Aucune ligne actions reliée à un indice. Choisissez l’indice de chaque ligne dans Portefeuille (détail de la ligne).'))}</div>`;
  const target = targetEquityLines(state.data.positions, state.data.targets);
  const sig = signature(lines, target);
  if (local.sig !== sig && !local.loading) load(lines, target, sig);
  if (local.loading || local.sig !== sig) return `<div class="loading" id="lens">${esc(tr('Loading fund composition…', 'Lecture de la composition des fonds…'))}</div>`;
  if (local.error || !local.result) return `<div class="card soon" id="lens"><b>${esc(tr('Composition unavailable', 'Composition indisponible'))}</b><p>${esc(local.error || '')}</p><button type="button" class="btn" data-lens-retry>${esc(tr('Retry', 'Réessayer'))}</button></div>`;

  const { cur, tgt, withTarget, lev, unmapped } = lensExposure();
  const top10 = (e) => e.by.company.slice(0, 10).reduce((s, x) => s + x.pct, 0);
  const fc = cur.by.country.find((g) => g.label !== UNKNOWN);
  const sub = (v) => (withTarget ? `${tr('target', 'cible')} ${v}` : '');
  const tc = tgt.by.country.find((g) => g.label === fc?.label);
  return `<div id="lens">
    <div class="sum"><span>${esc(tr('Equity sleeve', 'Partie actions'))} · ${euro(cur.total)}${lev ? ` ${esc(tr('exposed', 'exposés'))}` : ''}</span><span>${nf(cur.companies.length, 0)} ${esc(tr('companies', 'sociétés'))}</span></div>
    <div class="kgrid">
      <div class="k"><div class="l">${esc(tr('Top 10 companies', '10 premières sociétés'))}</div><div class="v">${pct(top10(cur))}</div><div class="s">${sub(pct(top10(tgt)))}</div></div>
      <div class="k"><div class="l">${esc(tr('Top country', '1er pays'))} · ${esc(fc ? labelCountry(fc.label) : '—')}</div><div class="v">${fc ? pct(fc.pct) : '—'}</div><div class="s">${tc ? sub(pct(tc.pct)) : ''}</div></div>
    </div>
    ${lensDonutsHtml({ cur, tgt, withTarget, expanded: local.all, filter: local.filter, searchOpen: local.searchOpen, geoMode: local.geo, fmt: { euro, pct }, logos: local.logos })}
    <p class="note">${esc(tr(
      `Look-through weight and amount of each company, country, and sector across your equity funds${lev ? ' (leveraged holdings counted by exposure)' : ''}.${withTarget ? ' Tap any slice or row to compare with your target allocation.' : ''}${unmapped > 0 ? ` ${euro(unmapped)} in unmapped equities are excluded.` : ''}`,
      `Part et montant de chaque société, pays et secteur dans l’exposition actions, à travers les fonds${lev ? ' (les lignes à levier comptent pour leur exposition)' : ''}.${withTarget ? ' Touchez une tranche ou une ligne : sa part s’affiche au centre, avec la part qu’elle aurait si les poches étaient exactement à leur cible.' : ''}${unmapped > 0 ? ` ${euro(unmapped)} d’actions sans indice ne sont pas comptés.` : ''}`,
    ))}${local.result.warning ? ` ${esc(local.result.warning)}` : ''}</p>
  </div>`;
}

/** Donuts de l'écran affiché (après lensHtml, une fois le HTML en place). */
export function drawLens() {
  if ($('#lens')) state.charts.push(...drawLensDonuts());
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('button');
  if (!el || !el.closest('#lens')) return;
  if (el.hasAttribute('data-lens-search-toggle')) {
    const wrap = $('#lens-search-wrap');
    const input = $('#lens-filter-query');
    const wasOpen = local.searchOpen || !!(local.filter.query || '');
    local.searchOpen = !wasOpen;
    if (wrap) wrap.hidden = !local.searchOpen;
    el.setAttribute('aria-expanded', String(local.searchOpen));
    if (local.searchOpen) {
      input?.focus();
    } else if (local.filter.query) {
      local.filter.query = '';
      if (input) input.value = '';
      setSessionPref('lens-filter', local.filter);
      refreshCompanyCard();
    }
    return;
  }
  if (el.hasAttribute('data-lens-search-clear')) {
    const input = $('#lens-filter-query');
    local.filter.query = '';
    if (input) input.value = '';
    setSessionPref('lens-filter', local.filter);
    refreshCompanyCard();
    input?.focus();
    return;
  }
  if (el.dataset.lensGeo) {
    const next = el.dataset.lensGeo === 'zone' ? 'zone' : 'country';
    if (local.geo === next) return;
    local.geo = next;
    setPref('lens-geo', local.geo);
    return hooks.render();
  }
  if (el.dataset.lensMore) {
    const dim = el.dataset.lensMore;
    const level = Number(el.dataset.lensLevel) || 0;
    const fewer = level < (Number(local.all[dim]) || 0);
    local.all[dim] = level;
    setSessionPref('lens-all', local.all);
    hooks.render();
    if (fewer) revealLensCard(dim);
    return;
  }
  if (el.hasAttribute('data-lens-retry')) {
    local.sig = null;
    return hooks.render();
  }
});

// Filtre par nom (début d'un mot) : mise à jour de la carte Sociétés sans perdre le focus.
document.addEventListener('input', (e) => {
  if (e.target.dataset?.lensFilter !== 'query' || !e.target.closest?.('#lens')) return;
  local.filter.query = e.target.value;
  local.searchOpen = true;
  setSessionPref('lens-filter', local.filter);
  refreshCompanyCard();
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.target.dataset?.lensFilter !== 'query' || !e.target.closest?.('#lens')) return;
  if (local.filter.query) {
    local.filter.query = '';
    e.target.value = '';
    setSessionPref('lens-filter', local.filter);
    refreshCompanyCard();
  } else {
    local.searchOpen = false;
    const wrap = $('#lens-search-wrap');
    const btn = $('#lens [data-lens-search-toggle]');
    if (wrap) wrap.hidden = true;
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
      btn.focus();
    }
  }
});

// Filtre pays / secteur de la carte « Sociétés ».
document.addEventListener('change', (e) => {
  const dim = e.target.dataset?.lensFilter;
  if (!dim || dim === 'query' || !e.target.closest?.('#lens')) return;
  local.filter[dim] = e.target.value;
  setSessionPref('lens-filter', local.filter);
  hooks.render();
});
