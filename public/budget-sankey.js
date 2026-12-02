// Diagramme de flux Cashflow partagé (/patrimoine desktop + /app mobile) :
// - Sankey SVG natif (zéro dépendance) sur écrans ≥ 640 px
// - Barres de flux proportionnelles sur mobile (< 640 px) ou en mode compact.
//
// Respecte les variables CSS de thème (--surface, --text, --border…) et le mode
// confidentialité (montants formatés via le callback euro() fourni par la page).

import { budgetCategoryLogoHtml } from '/brand-logos.js';
import { labelBudgetCategory, tr } from '/i18n-client.js';

const catLbl = (obj) => labelBudgetCategory(obj) || obj?.label || obj?.name || '';

export function renderCashflowHtml(flow, { euro, pct, esc, compact = false }) {
  if (!flow || !(flow.hubTotal > 0)) {
    return `<p class="muted small budget-empty">${esc(tr('No cashflow in this period. Sync your bank accounts or add a manual transaction.', 'Aucun flux sur cette période. Synchronisez vos comptes bancaires ou ajoutez une opération manuelle.'))}</p>`;
  }

  const total = flow.hubTotal;
  const sources = (flow.sources || []).filter((s) => s.value > 0);
  const sinks = (flow.sinks || []).filter((s) => s.value > 0);

  const barsHtml = renderFlowBars({ sources, sinks, total, euro, pct, esc });
  if (compact) return `<div class="cashflow-bars only-bars">${barsHtml}</div>`;

  const svgHtml = renderSankeySvg({ sources, sinks, total, euro, pct, esc });
  return `<div class="cashflow-wrap">
    <div class="cashflow-svg-box">${svgHtml}</div>
    <div class="cashflow-bars mobile-fallback">${barsHtml}</div>
  </div>`;
}

function layoutColumn(nodes, total, topPad, usableH, gap, minH) {
  if (!nodes.length) return [];
  const raw = nodes.map((n) => Math.max(minH, (n.value / total) * usableH));
  const rawSum = raw.reduce((s, h) => s + h, 0);
  const totalGaps = Math.max(0, nodes.length - 1) * gap;
  const avail = Math.max(40, usableH - totalGaps);
  const scale = rawSum > avail ? avail / rawSum : 1;
  const heights = raw.map((h) => h * scale);
  const used = heights.reduce((s, h) => s + h, 0) + totalGaps;
  let y = topPad + Math.max(0, (usableH - used) / 2);
  return nodes.map((n, i) => {
    const h = heights[i];
    const box = { ...n, y, h, cy: y + h / 2 };
    y += h + gap;
    return box;
  });
}

function ribbonPath(x1, y1Top, y1Bot, x2, y2Top, y2Bot) {
  const mx = (x1 + x2) / 2;
  return `M${x1.toFixed(1)},${y1Top.toFixed(1)} C${mx.toFixed(1)},${y1Top.toFixed(1)} ${mx.toFixed(1)},${y2Top.toFixed(1)} ${x2.toFixed(1)},${y2Top.toFixed(1)} L${x2.toFixed(1)},${y2Bot.toFixed(1)} C${mx.toFixed(1)},${y2Bot.toFixed(1)} ${mx.toFixed(1)},${y1Bot.toFixed(1)} ${x1.toFixed(1)},${y1Bot.toFixed(1)} Z`;
}

function placeLabels(boxes, minStep, minY, maxY) {
  const ys = boxes.map((b) => b.cy);
  for (let i = 1; i < ys.length; i += 1) {
    if (ys[i] - ys[i - 1] < minStep) ys[i] = ys[i - 1] + minStep;
  }
  if (ys.length && ys[ys.length - 1] > maxY) {
    ys[ys.length - 1] = maxY;
    for (let i = ys.length - 2; i >= 0; i -= 1) {
      if (ys[i + 1] - ys[i] < minStep) ys[i] = ys[i + 1] - minStep;
    }
  }
  if (ys.length && ys[0] < minY) {
    ys[0] = minY;
    for (let i = 1; i < ys.length; i += 1) {
      if (ys[i] - ys[i - 1] < minStep) ys[i] = ys[i - 1] + minStep;
    }
  }
  return ys;
}

function renderSankeySvg({ sources, sinks, total, euro, pct, esc }) {
  const W = 840;
  const rowsMax = Math.max(sources.length, sinks.length, 3);
  const H = Math.max(260, Math.min(540, rowsMax * 44 + 48));
  const topPad = 24;
  const usableH = H - topPad * 2;
  const nodeW = 12;
  const xLeft = 205;
  const xMid = Math.round(W / 2 - nodeW / 2);
  const xRight = W - 205 - nodeW;

  const leftBoxes = layoutColumn(sources, total, topPad, usableH, 10, 18);
  const rightBoxes = layoutColumn(sinks, total, topPad, usableH, 10, 18);
  const leftYs = placeLabels(leftBoxes, 29, topPad + 8, H - topPad - 8);
  const rightYs = placeLabels(rightBoxes, 29, topPad + 8, H - topPad - 8);

  const hubH = Math.max(
    leftBoxes.reduce((s, b) => s + b.h, 0),
    rightBoxes.reduce((s, b) => s + b.h, 0),
    80,
  );
  const hubY = topPad + (usableH - hubH) / 2;

  const linksSvg = [];
  let midLeftY = hubY;
  for (const b of leftBoxes) {
    const segH = (b.value / total) * hubH;
    const path = ribbonPath(xLeft + nodeW, b.y, b.y + b.h, xMid, midLeftY, midLeftY + segH);
    const catAttr = b.categoryId ? ` data-flow-cat="${b.categoryId}" class="sankey-link clickable"` : ' class="sankey-link"';
    const netHint = b.netBalance !== undefined ? ` · ${formatNetBalance(b.netBalance, euro)}` : '';
    const lbl = catLbl(b);
    linksSvg.push(`<path d="${path}" fill="${esc(b.color || '#64748b')}"${catAttr}><title>${esc(lbl)}: ${esc(euro(b.value))} (${esc(pct((b.value / total) * 100, 1))}${esc(netHint)})</title></path>`);
    midLeftY += segH;
  }

  let midRightY = hubY;
  for (const b of rightBoxes) {
    const segH = (b.value / total) * hubH;
    const path = ribbonPath(xMid + nodeW, midRightY, midRightY + segH, xRight, b.y, b.y + b.h);
    const catAttr = b.categoryId ? ` data-flow-cat="${b.categoryId}" class="sankey-link clickable"` : ' class="sankey-link"';
    const netHint = b.netBalance !== undefined ? ` · ${formatNetBalance(b.netBalance, euro)}` : '';
    const lbl = catLbl(b);
    linksSvg.push(`<path d="${path}" fill="${esc(b.color || '#64748b')}"${catAttr}><title>${esc(lbl)}: ${esc(euro(b.value))} (${esc(pct((b.value / total) * 100, 1))}${esc(netHint)})</title></path>`);
    midRightY += segH;
  }

  const leftNodesSvg = leftBoxes.map((b, i) => {
    const click = b.categoryId ? ` data-flow-cat="${b.categoryId}" role="button" tabindex="0" class="sankey-node clickable"` : ' class="sankey-node"';
    const share = pct((b.value / total) * 100, 0);
    const ly = leftYs[i];
    return `<g${click}>
      <rect x="${xLeft}" y="${b.y.toFixed(1)}" width="${nodeW}" height="${b.h.toFixed(1)}" rx="3" fill="${esc(b.color || '#64748b')}"/>
      <text x="${xLeft - 8}" y="${(ly - 2).toFixed(1)}" text-anchor="end" class="sankey-lbl">${esc(truncate(catLbl(b), 24))}</text>
      <text x="${xLeft - 8}" y="${(ly + 11).toFixed(1)}" text-anchor="end" class="sankey-val">${esc(euro(b.value))} · ${esc(share)}</text>
    </g>`;
  }).join('');

  const rightNodesSvg = rightBoxes.map((b, i) => {
    const click = b.categoryId ? ` data-flow-cat="${b.categoryId}" role="button" tabindex="0" class="sankey-node clickable"` : ' class="sankey-node"';
    const share = pct((b.value / total) * 100, 0);
    const ly = rightYs[i];
    return `<g${click}>
      <rect x="${xRight}" y="${b.y.toFixed(1)}" width="${nodeW}" height="${b.h.toFixed(1)}" rx="3" fill="${esc(b.color || '#64748b')}"/>
      <text x="${xRight + nodeW + 8}" y="${(ly - 2).toFixed(1)}" text-anchor="start" class="sankey-lbl">${esc(truncate(catLbl(b), 24))}</text>
      <text x="${xRight + nodeW + 8}" y="${(ly + 11).toFixed(1)}" text-anchor="start" class="sankey-val">${esc(euro(b.value))} · ${esc(share)}</text>
    </g>`;
  }).join('');

  const hubSvg = `<g class="sankey-hub">
    <rect x="${xMid}" y="${hubY.toFixed(1)}" width="${nodeW}" height="${hubH.toFixed(1)}" rx="4" fill="var(--accent)"/>
    <text x="${(xMid + nodeW / 2).toFixed(1)}" y="${Math.max(13, hubY - 7).toFixed(1)}" text-anchor="middle" class="sankey-hub-lbl">${esc(tr('Cashflow', 'Flux'))} ${esc(euro(total))}</text>
  </g>`;

  return `<svg class="sankey-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(tr('Income, expenses, and savings cashflow diagram', 'Diagramme de flux des revenus, dépenses et épargne'))}">
    <g class="sankey-links">${linksSvg.join('')}</g>
    ${hubSvg}
    ${leftNodesSvg}
    ${rightNodesSvg}
  </svg>`;
}

function renderFlowBars({ sources, sinks, total, euro, pct, esc }) {
  const renderList = (title, items) => {
    if (!items.length) return '';
    const rows = items.map((n) => {
      const share = total > 0 ? Math.min(100, (n.value / total) * 100) : 0;
      const tag = n.categoryId ? 'button type="button"' : 'div';
      const closeTag = n.categoryId ? 'button' : 'div';
      const attrs = n.categoryId ? ` data-flow-cat="${n.categoryId}" class="flow-row clickable"` : ' class="flow-row"';
      return `<${tag}${attrs}>
        <div class="flow-row-head">
          <span class="flow-name"><i class="flow-dot" style="background:${esc(n.color || '#64748b')}"></i>${esc(catLbl(n))}</span>
          <span class="flow-amt"><strong>${esc(euro(n.value))}</strong> <small class="muted">${esc(pct(share, 1))}</small></span>
        </div>
        <div class="flow-track"><span class="flow-fill" style="width:${share.toFixed(1)}%;background:${esc(n.color || '#64748b')}"></span></div>
      </${closeTag}>`;
    }).join('');
    return `<div class="flow-section"><div class="flow-section-title">${esc(title)}</div>${rows}</div>`;
  };
  return `${renderList(tr('Inflows', 'Entrées'), sources)}${renderList(tr('Outflows & Savings', 'Sorties & Épargne'), sinks)}`;
}

function truncate(s, max) {
  const str = String(s || '');
  return str.length > max ? `${str.slice(0, max - 1)}…` : str;
}

function formatNetBalance(v, euro) {
  const n = Number(v);
  const sign = n > 0 ? '+' : n < 0 ? '−' : '';
  return `net ${sign}${euro(Math.abs(n), 2)}`;
}

export function renderFlowModeToggleHtml({ flowMode = 'net', modeAttr = 'data-b-flow-mode' } = {}) {
  const isGross = flowMode === 'gross';
  return `<div class="bd-mode" role="group" aria-label="${tr('Cashflow calculation mode', 'Mode de calcul des flux')}" title="${tr('Net: offsets refunds against expenses in the same category · Gross: separates inflows and outflows', 'Net : compense débits et crédits d’une même catégorie · Brut : sépare débits et crédits')}">
    <button type="button" ${modeAttr}="net" aria-pressed="${!isGross ? 'true' : 'false'}">${tr('Net', 'Net')}</button>
    <button type="button" ${modeAttr}="gross" aria-pressed="${isGross ? 'true' : 'false'}">${tr('Gross', 'Brut')}</button>
  </div>`;
}

// ------------------------------------------------------------------ Donut Flux (Inflows / Expenses)

const donutRegistry = new Map();

function showBudgetCenter(id, index) {
  const d = donutRegistry.get(id);
  const box = typeof document !== 'undefined' ? document.getElementById(`${id}-c`) : null;
  if (!d || !box) return;
  const idx = index === null || index === undefined ? 0 : index;
  const s = d.rows[idx] || null;
  box.innerHTML = s
    ? `${budgetCategoryLogoHtml(s, { cls: 'logo bd-center-logo' })}<span class="cn">${d.esc(catLbl(s))}</span><b>${d.esc(d.pct(s.pct, 1))}</b><span class="ce">${d.esc(d.euro(s.total, 0))}</span>`
    : '';
  for (const el of document.querySelectorAll(`[data-bd-slice^="${id}:"]`)) {
    el.classList.toggle('on', s !== null && Number(el.dataset.bdSlice.split(':')[1]) === idx);
  }
}

export function renderBudgetDonutHtml({
  id,
  tab = 'expense',
  flowMode = 'net',
  incomeGroups = [],
  expenseGroups = [],
  euro,
  pct,
  esc,
  tabAttr = 'data-bg-flow-tab',
  modeAttr = null,
}) {
  const isIncome = tab === 'income';
  const rows = (isIncome ? incomeGroups : expenseGroups).filter((g) => g.total > 0);
  const tabsHtml = `<div class="tabs2 bd-tabs" role="tablist" aria-label="${esc(tr('Cashflow direction', 'Sens des flux'))}">
    <button type="button" role="tab" ${tabAttr}="income" aria-selected="${isIncome ? 'true' : 'false'}">${esc(tr('Income', 'Entrées'))}</button>
    <button type="button" role="tab" ${tabAttr}="expense" aria-selected="${!isIncome ? 'true' : 'false'}">${esc(tr('Expenses', 'Dépenses'))}</button>
  </div>`;
  const switcher = modeAttr
    ? `<div class="bd-bar">${tabsHtml}${renderFlowModeToggleHtml({ flowMode, modeAttr })}</div>`
    : tabsHtml;
  if (!rows.length) {
    return `${switcher}<p class="empty bd-empty">${esc(isIncome ? tr('No inflows in this period.', 'Aucune entrée sur cette période.') : tr('No expenses in this period.', 'Aucune dépense sur cette période.'))}</p>`;
  }
  const list = rows.map((g, i) => {
    const catTarget = g.id !== null && g.id !== undefined ? String(g.id) : '__uncat__';
    const netHtml = g.netBalance !== undefined
      ? `<small class="bd-net ${g.netBalance > 0 ? 'pos' : g.netBalance < 0 ? 'neg' : ''}">(${esc(formatNetBalance(g.netBalance, euro))})</small>`
      : '';
    const lbl = catLbl(g);
    return `<div class="lg" data-bd-slice="${id}:${i}">
      ${budgetCategoryLogoHtml(g)}
      <span class="n">${esc(lbl)}${netHtml}</span>
      <span class="e">${esc(euro(g.total, 0))}</span>
      <b>${esc(pct(g.pct, 1))}</b>
      <button type="button" class="bd-go" data-flow-cat="${esc(catTarget)}" aria-label="${esc(tr(`View transactions for ${lbl}`, `Voir les opérations de ${lbl}`))}">›</button>
    </div>`;
  }).join('');
  return `${switcher}
    <div class="dn"><canvas id="${esc(id)}" role="img" aria-label="${esc(isIncome ? tr('Income breakdown', 'Répartition des entrées') : tr('Expense breakdown', 'Répartition des dépenses'))}"></canvas><div class="c" id="${esc(id)}-c" aria-live="polite"></div></div>
    <div class="lg-list">${list}</div>`;
}

export function drawBudgetDonut(id, groups, { euro, pct, esc }) {
  if (typeof document === 'undefined' || typeof globalThis.Chart === 'undefined') return null;
  const prev = donutRegistry.get(id);
  if (prev?.chart) {
    try { prev.chart.destroy(); } catch {}
  }
  const rows = (groups || []).filter((g) => g.total > 0);
  const canvas = document.getElementById(id);
  if (!canvas || !rows.length) {
    donutRegistry.delete(id);
    return null;
  }
  const surface = getComputedStyle(canvas.closest('.card') || document.body).backgroundColor || '#151a24';
  const entry = { rows, euro, pct, esc, touched: null, chart: null };
  const chart = new globalThis.Chart(canvas, {
    type: 'doughnut',
    data: {
      labels: rows.map((g) => catLbl(g)),
      datasets: [{
        data: rows.map((g) => g.total),
        backgroundColor: rows.map((g) => g.color || '#64748b'),
        borderColor: surface,
        hoverBorderColor: surface,
        borderWidth: rows.length > 1 ? 2 : 0,
        hoverOffset: 7,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '66%',
      layout: { padding: 8 },
      animation: false,
      events: ['mousemove', 'mouseout', 'touchstart', 'touchmove', 'click'],
      interaction: { mode: 'nearest', intersect: true },
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
      onHover: (e, els) => showBudgetCenter(id, els.length ? els[0].index : e.type === 'mouseout' ? entry.touched : entry.touched),
      onClick: (e, els) => {
        entry.touched = els.length ? els[0].index : null;
        showBudgetCenter(id, entry.touched);
      },
    },
  });
  entry.chart = chart;
  donutRegistry.set(id, entry);
  canvas.addEventListener('mouseleave', () => showBudgetCenter(id, entry.touched));
  showBudgetCenter(id, 0);
  return chart;
}

if (typeof document !== 'undefined') {
  const isLiveChart = (d) => !!(d?.chart && d.chart.canvas?.isConnected && d.chart.ctx);
  const fromBudgetList = (e, leave) => {
    const el = e.target.closest?.('[data-bd-slice]');
    if (!el || e.target.closest?.('.bd-go')) return;
    const [id, rawIdx] = el.dataset.bdSlice.split(':');
    const d = donutRegistry.get(id);
    if (!isLiveChart(d)) return;
    const idx = leave ? null : Number(rawIdx);
    d.chart.setActiveElements(idx === null ? [] : [{ datasetIndex: 0, index: idx }]);
    d.chart.update('none');
    showBudgetCenter(id, idx ?? d.touched);
  };
  document.addEventListener('mouseover', (e) => fromBudgetList(e, false));
  document.addEventListener('mouseout', (e) => fromBudgetList(e, true));
  document.addEventListener('click', (e) => {
    if (e.target.closest?.('.bd-go')) return;
    const el = e.target.closest?.('[data-bd-slice]');
    if (el) {
      const [id, rawIdx] = el.dataset.bdSlice.split(':');
      const d = donutRegistry.get(id);
      if (isLiveChart(d)) {
        const idx = Number(rawIdx);
        d.touched = idx;
        d.chart.setActiveElements([{ datasetIndex: 0, index: idx }]);
        d.chart.update('none');
        showBudgetCenter(id, idx);
      }
      return;
    }
    if (e.target.closest?.('.bd-card canvas')) return;
    for (const [id, d] of donutRegistry) {
      if (!isLiveChart(d)) {
        donutRegistry.delete(id);
        continue;
      }
      if (d.touched == null) continue;
      d.touched = null;
      d.chart.setActiveElements([]);
      d.chart.update('none');
      showBudgetCenter(id, null);
    }
  });
}

