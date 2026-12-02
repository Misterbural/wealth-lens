/* global Chart */
// Composition de la partie actions en donuts (sociétés, pays, secteurs), partagée par l'appli
// (/app, Allocation › Composition) et le site (/patrimoine, onglet Analyse).
// - Chaque donut : les premières lignes en couleur, le reste regroupé en gris.
// - Centre : la première tranche par défaut ; la tranche survolée (souris) ou touchée (doigt) s'y affiche avec sa
//   part, son montant et sa part à la cible. Survoler une ligne de la liste fait de même.
// - Sous le donut, la liste (logo, montant, part), dépliable : 30 sociétés, tous les pays et
//   tous les secteurs.

import { logoHtml } from '/brand-logos.js';
import { countryCode, economicZoneOfCountry } from '/countries.js';
import { labelCountry, labelSector, tr } from '/i18n-client.js';

const UNKNOWN = 'Non renseigné';
export const LENS_DIMS = [
  { dim: 'company', title: () => tr('Companies', 'Sociétés'), rest: () => tr('Other companies', 'Autres sociétés'), steps: [10, 30, 100], donutMax: 30 },
  { dim: 'country', title: () => tr('Countries', 'Pays'), rest: () => tr('Other countries', 'Autres pays'), steps: [8, Infinity] },
  { dim: 'sector', title: () => tr('Sectors', 'Secteurs'), rest: () => tr('Other sectors', 'Autres secteurs'), steps: [Infinity] },
];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const pastille = (body) => `<span class="logo" aria-hidden="true"><span class="lc">${body}</span></span>`;
const SEARCH_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
const CLEAR_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

const WORD_SEP = /[\s\-/'’.,(&]/;
const foldText = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function matchWordStartRange(label, rawQuery) {
  const q = foldText(rawQuery).trim();
  if (!q) return null;
  let folded = '';
  const map = [];
  let i = 0;
  for (const ch of String(label ?? '')) {
    const f = foldText(ch);
    for (let k = 0; k < f.length; k++) map.push([i, i + ch.length]);
    folded += f;
    i += ch.length;
  }
  let pos = folded.indexOf(q);
  while (pos !== -1) {
    if (pos === 0 || WORD_SEP.test(folded[pos - 1])) {
      return [map[pos][0], map[pos + q.length - 1][1]];
    }
    pos = folded.indexOf(q, pos + 1);
  }
  return null;
}

export function matchesCompanyQuery(label, query) {
  return !foldText(query).trim() || matchWordStartRange(label, query) !== null;
}

function highlightLabel(label, query) {
  const range = matchWordStartRange(label, query);
  if (!range) return esc(label);
  return `${esc(label.slice(0, range[0]))}<mark class="lens-hl">${esc(label.slice(range[0], range[1]))}</mark>${esc(label.slice(range[1]))}`;
}

const TOP_ZONE_COUNTRIES = 3;

export function groupByEconomicZone(rows) {
  const map = new Map();
  for (const g of rows || []) {
    const label = g.label === UNKNOWN ? UNKNOWN : economicZoneOfCountry(g.label) || UNKNOWN;
    const entry = map.get(label) || { label, pct: 0, amount: 0, countries: [] };
    entry.pct += g.pct;
    entry.amount += g.amount;
    if (g.label !== UNKNOWN && label !== UNKNOWN) entry.countries.push({ label: g.label, amount: g.amount, pct: g.pct });
    map.set(label, entry);
  }
  return [...map.values()]
    .map((entry) => {
      entry.countries.sort((a, b) => b.amount - a.amount || b.pct - a.pct);
      const top = entry.countries.slice(0, TOP_ZONE_COUNTRIES).map((c) => labelCountry(c.label));
      const sub = top.length ? `${top.join(', ')}${entry.countries.length > TOP_ZONE_COUNTRIES ? '…' : ''}` : '';
      return { label: entry.label, pct: entry.pct, amount: entry.amount, sub };
    })
    .sort((a, b) => b.amount - a.amount || b.pct - a.pct);
}

function badge(dim, label, logos) {
  if (dim === 'company') {
    const l = logos?.companyLogo(label);
    if (l?.img) return pastille(`<img src="/logos/${l.img}.png" alt="" loading="lazy" decoding="async">`);
    if (l) return pastille(`<svg viewBox="0 0 24 24" width="100%" height="100%"><rect width="24" height="24" fill="${l.bg}"/>${l.svg}</svg>`);
    return logoHtml(null, label);
  }
  if (dim === 'country') {
    const code = countryCode(label);
    return code ? pastille(`<img src="/flags/${code.toLowerCase()}.svg" alt="" loading="lazy" decoding="async">`) : logoHtml(null, label);
  }
  return '';
}

const donuts = new Map();
const isLiveChart = (d) => !!(d?.chart && d.chart.canvas?.isConnected && d.chart.ctx);

function cardBodyHtml({ id, group = 'lens', more, title, restLabel, steps, donutMax = Infinity, level, known, unknown, target, badgeOf, labelOf = (s) => s, withTarget, fmt, p2, empty = '', subHtml = '', highlightQuery = '' }) {
  level = Math.min(steps.length - 1, Number(level) || 0);
  const total = known.length + unknown.length;
  const open = level > 0 && total > steps[0];
  const n = steps[level];
  const inlineUnknown = open || n === Infinity;
  const tail = [...known.slice(n), ...(inlineUnknown ? [] : unknown)];
  const color = (i) => `--series-${(i % 12) + 1}`;
  const slices = [
    ...known.slice(0, n).map((g, i) => ({ label: labelOf(g.label), sub: g.sub || '', pct: g.pct, amount: g.amount, color: color(i), badge: badgeOf(g.label), target: target ? target.get(g.label) || 0 : null })),
    ...(inlineUnknown ? unknown.map((g) => ({ label: tr('Unclassified', 'Non renseigné'), sub: g.sub || '', pct: g.pct, amount: g.amount, color: '--series-other', badge: '', target: target ? target.get(g.label) || 0 : null })) : []),
  ];
  if (tail.length) slices.push({ label: `${restLabel} (${tail.length})`, sub: '', n: tail.length, pct: tail.reduce((s, g) => s + g.pct, 0), amount: tail.reduce((s, g) => s + (g.amount || 0), 0), color: '--series-other', badge: '', target: null, rest: true });
  if (!slices.length) {
    donuts.delete(id);
    return `${subHtml}<p class="lens-empty">${empty}</p>`;
  }
  let agg = null;
  if (slices.length > donutMax) {
    const moreRows = slices.slice(donutMax);
    const count = moreRows.reduce((s, r) => s + (r.n || 1), 0);
    agg = { label: `${restLabel} (${count})`, sub: '', pct: moreRows.reduce((s, r) => s + r.pct, 0), amount: moreRows.reduce((s, r) => s + (r.amount || 0), 0), color: '--series-other', badge: '', target: null, rest: true };
  }
  if (agg) for (const r of slices.slice(donutMax)) r.color = '--series-other';
  donuts.set(id, { group, rows: slices, slices: agg ? [...slices.slice(0, donutMax), agg] : slices, max: agg ? donutMax : Infinity, withTarget, fmt, p2 });
  const next = level < steps.length - 1 && total > n ? steps[level + 1] : null;
  const btn = (lvl, text) => `<button type="button" class="link more" data-lens-more="${more}" data-lens-level="${lvl}">${text}</button>`;
  const buttons = [
    next === null ? '' : btn(level + 1, next === Infinity ? tr(`Show all (${total})`, `Tout voir (${total})`) : tr(`Show top ${next}`, `Voir les ${next} premières`)),
    open ? btn(0, tr('Show less', 'Réduire')) : '',
  ].filter(Boolean);
  const renderName = (r) => (highlightQuery && !r.rest ? highlightLabel(r.label, highlightQuery) : esc(r.label));
  return `${subHtml}
      <div class="dn"><canvas id="${id}" role="img" aria-label="${esc(title)}"></canvas><div class="c" id="${id}-c" aria-live="polite"></div></div>
      <div class="lg-list">${slices
        .map((r, i) => `<div class="lg${r.rest ? ' rest' : ''}" data-slice="${id}:${i}"><span class="dot" style="background:var(${r.color})" aria-hidden="true"></span>${r.badge}<span class="n">${renderName(r)}${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</span>${fmt.euro ? `<span class="e">${fmt.euro(r.amount)}</span>` : ''}<b>${p2(r.pct)}</b></div>`)
        .join('')}</div>
      ${buttons.length ? `<div class="more-row">${buttons.join('')}</div>` : ''}`;
}

function cardHtml({ id, group = 'lens', dim, more = dim, title, titleRight = '', head = '', restLabel, steps, donutMax = Infinity, level, known, unknown, target, badgeOf, labelOf, withTarget, fmt, p2, empty = '', subHtml = '', highlightQuery = '' }) {
  const heading = titleRight ? `<div class="lens-head"><h3>${title}</h3>${titleRight}</div>` : `<h3>${title}</h3>`;
  const body = cardBodyHtml({ id, group, more, title, restLabel, steps, donutMax, level, known, unknown, target, badgeOf, labelOf, withTarget, fmt, p2, empty, subHtml, highlightQuery });
  return `<section class="card lens-donut" data-dim="${dim}">
      ${heading}${head}
      <div class="lens-card-body">${body}</div>
    </section>`;
}

function companyBodyHtml({ cur, tgt, withTarget, expanded = {}, filter = {}, fmt, logos = null, prefix = 'lens', group = 'lens', shareLabel = null }) {
  const p2 = (v) => fmt.pct(v, v < 10 ? 2 : 1);
  const country = filter.country || '';
  const sector = filter.sector || '';
  const query = (filter.query || '').trim();
  const filtered = !!(country || sector || query);
  const picked = filtered
    ? cur.companies.filter((c) => (!country || (c.country || UNKNOWN) === country) && (!sector || (c.sector || UNKNOWN) === sector) && matchesCompanyQuery(c.company, query))
    : [];
  const sum = picked.reduce((s, c) => s + (c.amount || 0), 0);
  const share = fmt.euro
    ? (cur.total > 0 ? (sum / cur.total) * 100 : 0)
    : picked.reduce((s, c) => s + (c.pct || 0), 0);
  const ofText = shareLabel || tr('of equities', 'de la partie actions');
  const subHtml = filtered && picked.length
    ? `<p class="lens-sub">${fmt.euro ? `${fmt.euro(sum)} · ` : ''}${p2(share)} ${esc(ofText)} · ${picked.length} ${esc(tr(picked.length > 1 ? 'companies' : 'company', picked.length > 1 ? 'sociétés' : 'société'))}</p>`
    : '';
  const rows = filtered ? picked.map((c) => ({ label: c.company, pct: c.pct, amount: c.amount })) : cur.by.company;
  const target = new Map((tgt?.by.company || []).map((g) => [g.label, g.pct]));
  const d0 = LENS_DIMS[0];
  return cardBodyHtml({
    id: `${prefix}-company`, group, more: 'company', title: d0.title(), restLabel: d0.rest(), steps: d0.steps, donutMax: d0.donutMax,
    level: expanded.company,
    known: rows.filter((g) => g.label !== UNKNOWN),
    unknown: rows.filter((g) => g.label === UNKNOWN),
    target, badgeOf: (label) => badge('company', label, logos),
    withTarget, fmt, p2, subHtml, highlightQuery: query,
    empty: query ? tr(`No companies matching "${esc(query)}".`, `Aucune société pour « ${esc(query)} ».`) : tr('No companies for this selection.', 'Aucune société pour ce choix.'),
  });
}

export function lensDonutsHtml({ cur, tgt, withTarget, expanded = {}, filter = {}, searchOpen = false, geoMode = 'country', fmt, logos = null, prefix = 'lens', group = 'lens', shareLabel = null }) {
  for (const [id, d] of donuts) if (d.group === group) donuts.delete(id);
  const p2 = (v) => fmt.pct(v, v < 10 ? 2 : 1);
  const options = (dim) => cur.by[dim].filter((g) => g.label !== UNKNOWN).map((g) => g.label);
  const country = filter.country || '';
  const sector = filter.sector || '';
  const query = filter.query || '';
  const isSearchOpen = !!(searchOpen || query);
  const pick = (dim, value, all) => `<label class="lens-filter"><span>${esc(dim === 'country' ? tr('Country', 'Pays') : tr('Sector', 'Secteur'))}</span><select id="${prefix}-filter-${dim}" name="${prefix}-filter-${dim}" data-lens-filter="${dim}"><option value="">${esc(all)}</option>${options(dim)
    .map((o) => `<option value="${esc(o)}"${o === value ? ' selected' : ''}>${esc(dim === 'country' ? labelCountry(o) : labelSector(o))}</option>`)
    .join('')}</select></label>`;
  const searchToggle = `<button type="button" class="lens-search-toggle" data-lens-search-toggle aria-expanded="${isSearchOpen}" aria-controls="${prefix}-search-wrap">${SEARCH_ICON}<span>${esc(tr('Search', 'Rechercher'))}</span></button>`;
  const searchBar = `<div class="lens-search" id="${prefix}-search-wrap"${isSearchOpen ? '' : ' hidden'}>
      <span class="lens-search-ico" aria-hidden="true">${SEARCH_ICON}</span>
      <input type="search" id="${prefix}-filter-query" name="${prefix}-filter-query" data-lens-filter="query" value="${esc(query)}" placeholder="${esc(tr('Filter by name (e.g. App…)', 'Filtrer par nom (ex. App…)'))}" autocomplete="off" spellcheck="false" aria-label="${esc(tr('Filter companies by name', 'Filtrer les sociétés par nom'))}">
      <button type="button" class="lens-search-clear" data-lens-search-clear aria-label="${esc(tr('Clear search', 'Effacer la recherche'))}"${query ? '' : ' hidden'}>${CLEAR_ICON}</button>
    </div>`;
  const companyHead = `${searchBar}<div class="lens-filters">${pick('country', country, tr('All countries', 'Tous les pays'))}${pick('sector', sector, tr('All sectors', 'Tous les secteurs'))}</div>`;
  const isZone = geoMode === 'zone';
  const geoSwitch = `<div class="view-switch" role="group" aria-label="${esc(tr('Geographic grouping', 'Regroupement géographique'))}">
    <button type="button" data-lens-geo="country" aria-pressed="${!isZone}">${esc(tr('Countries', 'Pays'))}</button>
    <button type="button" data-lens-geo="zone" aria-pressed="${isZone}">${esc(tr('Zones', 'Zones'))}</button>
  </div>`;
  return LENS_DIMS.map(({ dim, title, rest, steps, donutMax }) => {
    if (dim === 'company') {
      const body = companyBodyHtml({ cur, tgt, withTarget, expanded, filter, fmt, logos, prefix, group, shareLabel });
      return `<section class="card lens-donut" data-dim="company">
      <div class="lens-head"><h3>${esc(title())}</h3>${searchToggle}</div>${companyHead}
      <div class="lens-card-body">${body}</div>
    </section>`;
    }
    const asZone = dim === 'country' && isZone;
    const targetSrc = asZone ? groupByEconomicZone(tgt?.by.country || []) : tgt?.by[dim] || [];
    const target = new Map(targetSrc.map((g) => [g.label, g.pct]));
    const rows = asZone ? groupByEconomicZone(cur.by.country) : cur.by[dim];
    const labelOf = dim === 'country' ? labelCountry : dim === 'sector' ? labelSector : (s) => s;
    return cardHtml({
      id: `${prefix}-${dim}`, group, dim,
      title: asZone ? tr('Economic zones', 'Zones économiques') : title(),
      titleRight: dim === 'country' ? geoSwitch : '',
      restLabel: asZone ? tr('Other zones', 'Autres zones') : rest(),
      steps: asZone ? [Infinity] : steps,
      donutMax, level: asZone ? 0 : expanded[dim],
      empty: tr('No holdings for this selection.', 'Aucune société pour ce choix.'),
      known: rows.filter((g) => g.label !== UNKNOWN), unknown: rows.filter((g) => g.label === UNKNOWN),
      target, badgeOf: (label) => (asZone ? '' : badge(dim, label, logos)), labelOf, withTarget, fmt, p2,
    });
  }).join('');
}

export function updateLensCompanyCard({ cur, tgt, withTarget, expanded = {}, filter = {}, fmt, logos = null, prefix = 'lens', group = 'lens', shareLabel = null }) {
  const id = `${prefix}-company`;
  const card = document.getElementById(id)?.closest('.lens-donut') || document.querySelector(`.lens-donut[data-dim="company"]`);
  const body = card?.querySelector('.lens-card-body');
  if (!body) return null;
  const prev = donuts.get(id);
  if (prev?.chart) {
    try { prev.chart.destroy(); } catch {}
  }
  donuts.delete(id);
  body.innerHTML = companyBodyHtml({ cur, tgt, withTarget, expanded, filter, fmt, logos, prefix, group, shareLabel });
  const clearBtn = card.querySelector('[data-lens-search-clear]');
  if (clearBtn) clearBtn.hidden = !(filter.query || '');
  const d = donuts.get(id);
  return d ? drawEntry(id, d) : null;
}

export function allocDonutHtml({ id, ariaLabel, rows, fmt, layout = 'stack', headHtml = '', listClass = 'lg-list', empty }) {
  donuts.delete(id);
  const emptyText = empty || tr('No entries.', 'Aucune ligne.');
  const p1 = (v) => fmt.pct(v, 1);
  const slices = [];
  const items = rows.map((r) => {
    const inChart = r.amount > 0;
    const sliceIndex = inChart ? slices.length : null;
    if (inChart) {
      slices.push({
        label: r.label, pct: r.pct, amount: r.amount, color: r.color, badge: r.badge || '',
        target: null, targetLabel: r.targetText || '',
      });
    }
    return { ...r, sliceIndex };
  });
  if (!items.length) return `<p class="lens-empty">${esc(emptyText)}</p>`;
  if (slices.length) donuts.set(id, { group: 'alloc', rows: slices, slices, max: Infinity, withTarget: false, fmt, p2: p1 });
  const listHtml = headHtml + items.map((r) => {
    const dot = r.sliceIndex === null ? 'var(--series-other)' : r.color.startsWith('--') ? `var(${r.color})` : r.color;
    const sliceAttr = r.sliceIndex === null ? '' : ` data-slice="${id}:${r.sliceIndex}"`;
    return r.renderRow({ sliceAttr, dot, rest: r.sliceIndex === null });
  }).join('');
  const donutHtml = slices.length
    ? `<div class="dn"><canvas id="${id}" role="img" aria-label="${esc(ariaLabel)}"></canvas><div class="c" id="${id}-c" aria-live="polite"></div></div>`
    : '';
  return `<div class="alloc-donut-body ${layout === 'split' ? 'split' : ''}">
    ${donutHtml}
    <div class="${listClass}">${listHtml}</div>
  </div>`;
}

function showCenter(id, index) {
  const d = donuts.get(id);
  const box = document.getElementById(`${id}-c`);
  if (!d || !box) return;
  index = index ?? 0;
  let s;
  let on = (i) => i === index;
  if (typeof index === 'string') {
    const ci = Number(index.slice(6));
    s = d.slices[ci] || null;
    on = ci < d.max ? (i) => i === ci : (i) => i >= d.max;
  } else s = d.rows[index] || null;
  const tgtLine = s?.targetLabel
    ? `<span class="ct">${esc(s.targetLabel)}</span>`
    : d.withTarget && s && s.target !== null
      ? `<span class="ct">${esc(tr('target', 'cible'))} ${d.p2(s.target)}</span>`
      : '';
  box.innerHTML = s
    ? `${s.badge}<span class="cn">${esc(s.label)}</span><b>${d.p2(s.pct)}</b>${d.fmt.euro ? `<span class="ce">${d.fmt.euro(s.amount)}</span>` : ''}${tgtLine}`
    : '';
  for (const el of document.querySelectorAll(`[data-slice^="${id}:"]`)) el.classList.toggle('on', s !== null && on(Number(el.dataset.slice.split(':')[1])));
}

/** Après « Réduire » : défilement doux jusqu'au haut de la carte qu'on vient de replier. */
export function revealLensCard(dim) {
  requestAnimationFrame(() => {
    const el = document.querySelector(`.lens-donut[data-dim="${dim}"]`);
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
    if (top < margin || top > innerHeight * 0.5) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

function drawEntry(id, d) {
  const canvas = document.getElementById(id);
  if (!canvas) return null;
  if (d.chart) {
    try { d.chart.destroy(); } catch {}
  }
  // Séparation des tranches : fond de la carte (qui n'est pas toujours --surface).
  const surface = getComputedStyle(canvas.closest('.card') || document.body).backgroundColor || cssVar('--surface');
  const resolveColor = (c) => {
    if (!c) return '';
    if (c.startsWith('--')) return cssVar(c);
    if (!c.includes('var(') && !c.includes('color-mix(')) return c;
    const probe = document.createElement('span');
    probe.style.color = c;
    (canvas.parentElement || document.body).append(probe);
    const out = getComputedStyle(probe).color;
    probe.remove();
    // Chart.js (@kurkle/color) ne sait pas parser color(srgb ...) renvoyé par color-mix() : conversion en rgb().
    const srgb = out.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/);
    if (srgb) {
      const [r, g, b] = srgb.slice(1, 4).map((n) => Math.round(Math.max(0, Math.min(1, Number(n))) * 255));
      return srgb[4] !== undefined ? `rgba(${r}, ${g}, ${b}, ${srgb[4]})` : `rgb(${r}, ${g}, ${b})`;
    }
    return out;
  };
  const bgColors = d.slices.map((s) => resolveColor(s.color));
  const chart = new Chart(canvas, {
    type: 'doughnut',
    data: {
      labels: d.slices.map((s) => s.label),
      datasets: [{
        data: d.slices.map((s) => s.pct),
        backgroundColor: bgColors,
        hoverBackgroundColor: bgColors,
        borderColor: surface,
        hoverBorderColor: surface,
        borderWidth: d.slices.length > 1 ? 2 : 0,
        hoverOffset: 8,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '68%',
      layout: { padding: 8 },
      animation: false,
      events: ['mousemove', 'mouseout', 'touchstart', 'touchmove', 'click'],
      interaction: { mode: 'nearest', intersect: true },
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
      // Survol (souris) ou appui (doigt) : la tranche s'affiche au centre ; ailleurs, la première.
      onHover: (e, els) => showCenter(id, els.length ? `chart:${els[0].index}` : e.type === 'mouseout' ? null : d.touched ?? null),
      onClick: (e, els) => {
        d.touched = els.length ? `chart:${els[0].index}` : null;
        showCenter(id, d.touched);
      },
    },
  });
  d.chart = chart;
  canvas.addEventListener('mouseleave', () => showCenter(id, d.touched ?? null));
  showCenter(id, 0);
  return chart;
}

/** Dessine les donuts de lensDonutsHtml (après sa mise en page) ; renvoie les graphiques créés. */
export function drawLensDonuts(group = 'lens') {
  const charts = [];
  for (const [id, d] of donuts) {
    if (d.group !== group) continue;
    const chart = drawEntry(id, d);
    if (chart) charts.push(chart);
  }
  return charts;
}

/** Dessine un donut d'allocation créé par allocDonutHtml ; renvoie le graphique (ou null). */
export function drawAllocDonut(id) {
  const d = donuts.get(id);
  return d ? drawEntry(id, d) : null;
}

// Ligne de la liste survolée ou touchée : même effet que la tranche du donut.
function fromList(e, leave) {
  if (e.target.closest?.('.donut-go')) return;
  const el = e.target.closest?.('[data-slice]');
  if (!el) return;
  const [id, i] = el.dataset.slice.split(':');
  const d = donuts.get(id);
  if (!isLiveChart(d)) return;
  const index = leave ? null : Number(i);
  d.chart.setActiveElements(index === null ? [] : [{ datasetIndex: 0, index: Math.min(index, d.max) }]);
  d.chart.update('none');
  showCenter(id, index ?? d.touched);
}
document.addEventListener('mouseover', (e) => fromList(e, false));
document.addEventListener('mouseout', (e) => fromList(e, true));
document.addEventListener('click', (e) => {
  if (e.target.closest?.('.donut-go')) return;
  const el = e.target.closest?.('[data-slice]');
  if (el) {
    const [id, i] = el.dataset.slice.split(':');
    const d = donuts.get(id);
    if (isLiveChart(d)) {
      const index = Number(i);
      d.touched = index;
      d.chart.setActiveElements([{ datasetIndex: 0, index: Math.min(index, d.max) }]);
      d.chart.update('none');
      showCenter(id, index);
    }
    return;
  }
  // Appui à côté (ni tranche ni ligne) : retour à la première tranche.
  if (e.target.closest?.('.lens-donut canvas, .alloc-donut canvas')) return;
  for (const [id, d] of donuts) {
    if (!isLiveChart(d)) {
      donuts.delete(id);
      continue;
    }
    if (d.touched == null) continue;
    d.touched = null;
    d.chart.setActiveElements([]);
    d.chart.update('none');
    showCenter(id, null);
  }
});
