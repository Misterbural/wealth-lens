/* global Chart */
// Wealth Lens desktop UI — Chart helpers, net-worth evolution chart (hover readout, zoom) and asset-class donut.
import { monthEnd, monthIndex, positionValue, realSeries, rebasedCurve, repartitionLabel, status, thinSeries, totals } from '/patrimoine-model.js';
import { labelRepartition, locale, tr } from '/i18n-client.js';
import { $, compact, css, curve, esc, euro, fmtMonth, goalMonth, isoDay, pct, signedEuro, signedPct, state } from '/patrimoine-core.js';

// ------------------------------------------------------------------ graphiques

Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
Chart.defaults.font.size = 12;

function chartTheme() {
  Chart.defaults.color = css('--text-3');
  Chart.defaults.borderColor = css('--grid');
}
function destroy(id) {
  state.charts[id]?.destroy();
  delete state.charts[id];
}
const tooltipEuro = { callbacks: { label: (ctx) => `${ctx.dataset.label} : ${euro(ctx.parsed.y)}` } };

// Axe du temps linéaire (millisecondes) : points datés et relevés mensuels sur la même échelle.
const DAY = 86400000;
const ts = (date) => Date.parse(`${date}T00:00:00Z`);
const monthTs = (m) => ts(monthEnd(m)); // fin du mois, comme les relevés et l'appli mobile
const dateLabel = (t, withDay = false) => new Date(t).toLocaleDateString(locale(), withDay ? { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' } : { month: 'short', year: 'numeric', timeZone: 'UTC' });

// Valeur d'une courbe (points triés par x) à la date x, par interpolation linéaire ; null hors de la courbe.
function valueAt(pts, x) {
  if (!pts.length || x < pts[0].x || x > pts.at(-1).x) return null;
  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].x <= x) lo = mid;
    else hi = mid;
  }
  const a = pts[lo];
  const b = pts[hi];
  return b.x === a.x ? a.y : a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
}
// Rééchantillonne une courbe sur une grille de dates commune (les points hors de la courbe sont omis).
const onGrid = (pts, grid) => grid.map((x) => ({ x, y: valueAt(pts, x) })).filter((p) => p.y !== null);

function renderEvolution() {
  chartTheme();
  const c = curve();
  const range = document.querySelector('input[name="range"]:checked').value;
  let real = realSeries(state.data.history, state.data.points).map((p) => ({ x: ts(p.date), y: p.total }));
  if (!real.length) real.push({ x: ts(isoDay()), y: totals(state.data.positions).total });
  const lastReal = real.at(-1).x;
  const lastRealMonth = new Date(lastReal).toISOString().slice(0, 7);
  const theoreticalMonthly = c.rows.map((r) => ({ x: monthTs(r.month), y: r.theoretical }));
  const projectionMonthly = c.rows.filter((r) => r.projection !== null && monthIndex(r.month) >= monthIndex(lastRealMonth)).map((r) => ({ x: monthTs(r.month), y: r.projection }));
  let min = Math.min(real[0].x, theoreticalMonthly[0]?.x ?? Infinity);
  let max = lastReal;
  if (range === 'goal') max = monthTs(goalMonth());
  else if (range === 'ytd') min = ts(`${new Date(lastReal).getUTCFullYear() - 1}-12-31`);
  else if (range !== 'all') min = lastReal - Number(range) * 30.44 * DAY;
  if (state.evoZoom) ({ min, max } = state.evoZoom);
  // Un point par jour de bourse : sur une longue période, un point par semaine (ou par mois)
  // suffit à l'œil ; le zoom recalcule la courbe et retrouve les points quotidiens.
  real = thinSeries(real, { min, max });
  // Grille commune : les dates du patrimoine réel, puis un point par mois après le dernier relevé.
  // Toutes les courbes ont ainsi leurs points aux mêmes dates, et le survol lit la même date partout.
  const grid = [...new Set([...theoreticalMonthly.filter((p) => p.x < real[0].x).map((p) => p.x), ...real.map((p) => p.x), ...[...theoreticalMonthly, ...projectionMonthly].map((p) => p.x).filter((x) => x > lastReal)])].sort((a, b) => a - b);
  const theoretical = onGrid(theoreticalMonthly, grid);
  const projection = onGrid(projectionMonthly, grid);
  // Sur une période qui commence après le premier relevé, la courbe attendue repart du patrimoine
  // réel au début de la période : l'écart lu est celui de la période, sans le retard ou l'avance d'avant.
  const from = min > real[0].x + DAY ? real.find((p) => p.x >= min) : null;
  const rebased = from && from.x < lastReal;
  const expected = rebased ? onGrid(rebasedCurve(state.data.settings, c.annualReturn, from.x, from.y, max, monthTs), grid.filter((x) => x >= from.x)) : theoretical;
  state.evoTheoretical = rebased ? theoretical : null;
  const inRange = (pts) => pts.filter((p) => p.x >= min - 31 * DAY && p.x <= max + 31 * DAY);
  const accent = css('--accent');
  const dark = getComputedStyle(document.documentElement).colorScheme === 'dark';
  const evoStroke = ({ chart }) => {
    const a = chart?.chartArea;
    if (!dark || !a || !Number.isFinite(a.left) || !Number.isFinite(a.right)) return accent;
    const g = chart.ctx.createLinearGradient(a.left, 0, a.right, 0);
    g.addColorStop(0, '#6584f5');
    g.addColorStop(0.48, '#c3a7bf');
    g.addColorStop(1, accent);
    return g;
  };
  const evoFill = ({ chart }) => {
    const a = chart?.chartArea;
    if (!a || !Number.isFinite(a.top) || !Number.isFinite(a.bottom)) return `${accent}22`;
    const g = chart.ctx.createLinearGradient(0, a.top, 0, a.bottom);
    g.addColorStop(0, dark ? 'rgba(125, 142, 244, 0.26)' : `${accent}28`);
    g.addColorStop(1, dark ? 'rgba(241, 192, 134, 0.01)' : `${accent}03`);
    return g;
  };
  const zoomBtn = $('#evo-zoom-reset');
  zoomBtn.hidden = !state.evoZoom;
  zoomBtn.title = state.evoZoom ? `${tr('Displayed range', 'Période affichée')}: ${dateLabel(min, true)} – ${dateLabel(max, true)}` : '';
  destroy('evo');
  state.charts.evo = new Chart($('#chart-evolution'), {
    type: 'line',
    data: {
      datasets: [
        { label: tr('Actual net worth', 'Patrimoine réel'), short: tr('Actual', 'Réel'), data: inRange(real), borderColor: evoStroke, backgroundColor: evoFill, swatch: accent, fill: 'origin', borderWidth: 2, pointRadius: 0, ...hoverPoint(accent), tension: 0.15 },
        { label: rebased ? tr('Expected over range', 'Attendue sur la période') : tr('Expected curve', 'Courbe attendue'), short: tr('Expected', 'Attendue'), data: inRange(expected), borderColor: css('--text-3'), borderWidth: 1.5, borderDash: [2, 3], pointRadius: 0, ...hoverPoint(css('--text-3')), tension: 0 },
        { label: tr('Projection from actual', 'Projection depuis le réel'), short: tr('Projection', 'Projection'), data: range === 'goal' ? inRange(projection) : [], borderColor: css('--series-3'), borderWidth: 2, borderDash: [6, 4], pointRadius: 0, ...hoverPoint(css('--series-3')), tension: 0 },
      ],
    },
    plugins: [zoomSelectPlugin, evoReadoutPlugin],
    options: {
      maintainAspectRatio: false,
      parsing: false,
      layout: { padding: { top: evoNarrow() ? EVO_STRIP : 0 } },
      interaction: { mode: 'sameX', intersect: false },
      plugins: {
        legend: {
          position: 'bottom',
          labels: {
            boxWidth: 12,
            boxHeight: 2,
            usePointStyle: false,
            filter: (item, data) => data.datasets[item.datasetIndex].data.length > 0,
            generateLabels: (chart) => Chart.defaults.plugins.legend.labels.generateLabels(chart).map((item) => {
              const sw = chart.data.datasets[item.datasetIndex]?.swatch;
              return sw ? { ...item, strokeStyle: sw, fillStyle: sw } : item;
            }),
          },
        },
        tooltip: { enabled: false },
      },
      scales: {
        x: { type: 'linear', min, max, grid: { display: false }, ticks: { maxTicksLimit: 8, maxRotation: 0, callback: (v) => dateLabel(v) } },
        y: { ticks: { callback: (v) => compact(v) }, beginAtZero: false },
      },
    },
  });
  state.evoLastReal = lastReal;
  const st = status(c, goalMonth());
  const nbPoints = state.data.points?.length || 0;
  $('#evo-caption').textContent = st
    ? tr(
        `Target expected return: ${pct(c.annualReturn, 2)}/yr. Latest snapshot (${fmtMonth(st.lastMonth)}): ${euro(st.lastReal)}, ${st.gap >= 0 ? 'ahead by' : 'behind by'} ${euro(Math.abs(st.gap))}.${nbPoints ? ` ${nbPoints.toLocaleString(locale())} dated points.` : ''}`,
        `Rendement attendu de la cible : ${pct(c.annualReturn, 2)} par an. Dernier relevé (${fmtMonth(st.lastMonth)}) : ${euro(st.lastReal)}, ${st.gap >= 0 ? 'en avance' : 'en retard'} de ${euro(Math.abs(st.gap))}.${nbPoints ? ` ${nbPoints.toLocaleString(locale())} points datés.` : ''}`,
      )
    : tr(
        'Add a monthly snapshot or import history and configure your projection settings to compare against your target curve.',
        'Ajoutez un relevé et les paramètres de la courbe (onglet Projection) pour comparer le réel à la trajectoire attendue.',
      );
  if (st && rebased) $('#evo-caption').textContent += tr(` Over this range, the expected curve starts from actual net worth on ${dateLabel(from.x, true)}.`, ` Sur la période affichée, la courbe attendue part du patrimoine réel du ${dateLabel(from.x, true)}.`);
  if (st) $('#evo-caption').textContent += state.evoZoom
    ? tr(' Click "Reset zoom" (or double-click) to restore.', ' « Réinitialiser le zoom » (ou double-clic) ramène à la période.')
    : tr(' Drag on the chart to zoom.', ' Cliquez-glissez sur le graphique pour zoomer.');
}

// Survol : la date de grille la plus proche de la souris, puis le point de chaque courbe à cette même date.
Chart.Interaction.modes.sameX = (chart, e) => {
  const a = chart.chartArea;
  if (!chart.scales.x || e.x < a.left || e.x > a.right) return [];
  const metas = chart.getSortedVisibleDatasetMetas();
  let best = null;
  for (const meta of metas) {
    meta.data.forEach((el, index) => {
      if (el.skip || el.x < a.left - 1 || el.x > a.right + 1) return;
      const d = Math.abs(el.x - e.x);
      if (!best || d < best.d) best = { d, x: chart.data.datasets[meta.index].data[index].x };
    });
  }
  if (!best) return [];
  const items = [];
  for (const meta of metas) {
    const data = chart.data.datasets[meta.index].data;
    const index = data.findIndex((p) => p.x === best.x);
    if (index >= 0 && meta.data[index]) items.push({ element: meta.data[index], datasetIndex: meta.index, index });
  }
  return items;
};
const hoverPoint = (color) => ({ pointHoverRadius: 3.5, pointHoverBorderWidth: 2, pointHoverBorderColor: color, pointHoverBackgroundColor: css('--surface') });

const EVO_STRIP = 52;
const evoNarrow = () => matchMedia('(max-width: 760px)').matches;
const touchFirst = () => matchMedia('(pointer: coarse)').matches;

// Encart fixe des valeurs : à la date survolée, sinon au dernier relevé. Il se place en haut à gauche
// et passe à droite quand on survole la moitié gauche, pour ne jamais cacher la zone regardée.
const evoReadoutPlugin = {
  id: 'evoReadout',
  afterDraw(chart) {
    const box = $('#evo-readout');
    if (!box) return;
    const a = chart.chartArea;
    const sets = chart.data.datasets;
    const active = chart.getActiveElements();
    let x = active.length ? sets[active[0].datasetIndex].data[active[0].index].x : null;
    const hovering = x !== null;
    if (!hovering) {
      const real = sets[0].data;
      const last = real.filter((p) => p.x <= chart.scales.x.max).at(-1) || real.at(-1);
      x = last?.x ?? null;
    }
    if (x === null) {
      box.hidden = true;
      return;
    }
    const values = sets.map((ds) => ds.data.find((p) => p.x === x)?.y ?? null);
    const narrow = evoNarrow();
    box.classList.toggle('strip', narrow);
    if (evoSelect.start !== null && Math.abs(evoSelect.end - evoSelect.start) >= 2) {
      // Pendant la sélection d'une période : l'encart annonce la période qui sera zoomée.
      const sx = chart.scales.x;
      const [p1, p2] = [evoSelect.start, evoSelect.end].sort((u, v) => u - v).map((px) => dateLabel(sx.getValueForPixel(px), true));
      box.innerHTML = `<div class="ro-date">${tr('Zoom to period', 'Zoom sur la période')}</div><div class="ro-label">${esc(p1)} → ${esc(p2)}</div>`;
      box.hidden = false;
      if (!narrow) Object.assign(box.style, { top: `${a.top + 6}px`, left: `${a.left + 8}px`, right: '' });
      return;
    }
    const gapTxt = values[0] !== null && values[1] !== null ? values[0] - values[1] : null;
    const gapPctTxt = gapTxt !== null && values[1] ? ` (${signedPct((gapTxt / values[1]) * 100)})` : '';
    // Période recalée : écart depuis le vrai début de la courbe, en plus de celui de la période.
    const fullTheo = values[0] !== null ? state.evoTheoretical?.find((p) => p.x === x)?.y ?? null : null;
    const fullGap = fullTheo ? values[0] - fullTheo : null;
    if (narrow) {
      const items = sets.map((ds, i) => (values[i] === null ? '' : `<span class="ro-item"><span class="ro-swatch${ds.borderDash ? ' dashed' : ''}" style="--c:${ds.swatch || ds.borderColor}"></span>${esc(ds.short)} <b>${esc(euro(values[i]))}</b></span>`)).join('');
      box.innerHTML = `<div class="ro-head"><span class="ro-date">${esc(!hovering && x === state.evoLastReal ? tr('Latest snapshot · ', 'Dernier relevé · ') : '')}${esc(dateLabel(x, x <= (state.evoLastReal ?? 0)))}</span>${gapTxt === null ? '' : `<span class="ro-gap ${gapTxt >= 0 ? 'pos' : 'neg'}">${esc(signedEuro(gapTxt) + gapPctTxt)} ${esc(tr('vs expected', 'vs attendu'))}</span>`}</div><div class="ro-items">${items}</div>`;
      box.hidden = false;
      box.style.top = '0px';
      box.style.left = '0px';
      box.style.right = '0px';
      return;
    }
    const rows = sets
      .map((ds, i) => (values[i] === null ? '' : `<div class="ro-row"><span class="ro-swatch${ds.borderDash ? ' dashed' : ''}" style="--c:${ds.swatch || ds.borderColor}"></span><span class="ro-label">${esc(ds.label)}</span><span class="ro-value">${esc(euro(values[i]))}</span></div>`))
      .join('');
    const isReal = x <= (state.evoLastReal ?? 0);
    const gapLine = gapTxt === null ? '' : `<div class="ro-gap ${gapTxt >= 0 ? 'pos' : 'neg'}">${esc(signedEuro(gapTxt) + gapPctTxt)} ${esc(state.evoTheoretical ? tr('vs expected over period', 'vs attendu sur la période') : tr('vs expected curve', 'sur la courbe attendue'))}</div>`;
    const fullLine = fullGap === null ? '' : `<div class="ro-gap ro-gap-sub ${fullGap >= 0 ? 'pos' : 'neg'}">${esc(`${signedEuro(fullGap)} (${signedPct((fullGap / fullTheo) * 100)})`)} ${esc(tr('since start', 'depuis le début'))}</div>`;
    box.innerHTML = `<div class="ro-date">${esc(!hovering && x === state.evoLastReal ? tr('Latest snapshot · ', 'Dernier relevé · ') : '')}${esc(dateLabel(x, isReal))}</div>${rows}${gapLine}${fullLine}`;
    box.hidden = false;
    placeReadout(chart, box, hovering ? chart.scales.x.getPixelForValue(x) : null);
  },
};

// Place un encart fixe en haut du graphique, du côté qui cache le moins de points de courbe,
// jamais du côté de la date survolée (hoverPx, ou null hors survol).
function placeReadout(chart, box, hoverPx) {
  const a = chart.chartArea;
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  const cost = (x0) => {
    if (hoverPx !== null && hoverPx >= x0 - 12 && hoverPx <= x0 + w + 12) return Infinity;
    let n = 0;
    for (const meta of chart.getSortedVisibleDatasetMetas()) for (const el of meta.data) if (el.x >= x0 && el.x <= x0 + w && el.y <= a.top + 6 + h + 4) n++;
    return n;
  };
  const right = cost(a.right - 8 - w) < cost(a.left + 8);
  box.style.top = `${a.top + 6}px`;
  box.style.left = right ? '' : `${a.left + 8}px`;
  box.style.right = right ? `${chart.width - a.right + 8}px` : '';
}

// Fine ligne verticale de repère sous les points survolés.
function drawHoverGuide(chart) {
  const active = chart.getActiveElements();
  if (!active.length) return;
  const { ctx, chartArea: a } = chart;
  const x = Math.round(active[0].element.x) + 0.5;
  ctx.save();
  ctx.strokeStyle = css('--border-strong') || css('--grid');
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(x, a.top);
  ctx.lineTo(x, a.bottom);
  ctx.stroke();
  ctx.restore();
}
const hoverGuidePlugin = { id: 'hoverGuide', beforeDatasetsDraw: drawHoverGuide };

// Zoom par cliquer-glisser (souris, stylet, doigt) : on trace une bande sur l'axe du temps, au relâchement l'axe se resserre dessus.
const evoSelect = { start: null, end: null, pointer: null };
const zoomSelectPlugin = {
  id: 'zoomSelect',
  beforeDatasetsDraw(chart) {
    if (evoSelect.start === null) drawHoverGuide(chart);
  },
  afterDatasetsDraw(chart) {
    if (evoSelect.start === null) return;
    const { ctx, chartArea: a } = chart;
    const x1 = Math.min(evoSelect.start, evoSelect.end);
    const w = Math.abs(evoSelect.end - evoSelect.start);
    const accent = css('--accent');
    ctx.save();
    ctx.fillStyle = `${accent}26`;
    ctx.fillRect(x1, a.top, w, a.bottom - a.top);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x1 + 0.5, a.top);
    ctx.lineTo(x1 + 0.5, a.bottom);
    ctx.moveTo(x1 + w - 0.5, a.top);
    ctx.lineTo(x1 + w - 0.5, a.bottom);
    ctx.stroke();
    ctx.restore();
  },
};

function resetEvoZoom() {
  if (!state.evoZoom) return;
  state.evoZoom = null;
  renderEvolution();
}

// Souris : cliquer-glisser zoome, le survol lit les valeurs.
// Tactile : un doigt qui glisse lit les valeurs dans le temps ; deux doigts posés délimitent la période à zoomer.
function setupEvoZoom() {
  const canvas = $('#chart-evolution');
  const xOf = (e, a) => Math.min(a.right, Math.max(a.left, e.clientX - canvas.getBoundingClientRect().left));
  const touches = new Map(); // pointerId -> x
  const clear = () => {
    evoSelect.start = evoSelect.end = evoSelect.pointer = null;
    state.charts.evo?.draw();
  };
  const clearHover = (chart) => {
    chart.setActiveElements([]);
    chart.update('none');
  };
  const applySelection = (chart, minWidth) => {
    const width = Math.abs(evoSelect.end - evoSelect.start);
    if (width < minWidth) return clear();
    const x = chart.scales.x;
    let min = x.getValueForPixel(Math.min(evoSelect.start, evoSelect.end));
    let max = x.getValueForPixel(Math.max(evoSelect.start, evoSelect.end));
    if (max - min < 7 * DAY) {
      const mid = (min + max) / 2;
      min = mid - 3.5 * DAY;
      max = mid + 3.5 * DAY;
    }
    evoSelect.start = evoSelect.end = evoSelect.pointer = null;
    state.evoZoom = { min, max };
    renderEvolution();
  };
  const pinchSpan = () => {
    const [x1, x2] = [...touches.values()];
    evoSelect.start = x1;
    evoSelect.end = x2;
  };
  canvas.addEventListener('pointerdown', (e) => {
    const chart = state.charts.evo;
    if (!chart) return;
    const a = chart.chartArea;
    if (e.pointerType === 'touch') {
      touches.set(e.pointerId, xOf(e, a));
      if (touches.size === 2) {
        evoSelect.pointer = 'pinch';
        pinchSpan();
        clearHover(chart);
      }
      return;
    }
    if (e.button !== 0) return;
    const x = e.clientX - canvas.getBoundingClientRect().left;
    if (x < a.left || x > a.right) return;
    evoSelect.start = evoSelect.end = x;
    evoSelect.pointer = e.pointerId;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    const chart = state.charts.evo;
    if (!chart) return;
    if (e.pointerType === 'touch') {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, xOf(e, chart.chartArea));
      if (evoSelect.pointer === 'pinch' && touches.size === 2) {
        pinchSpan();
        chart.draw();
      }
      return;
    }
    if (e.pointerId !== evoSelect.pointer) return;
    evoSelect.end = xOf(e, chart.chartArea);
    chart.draw();
  });
  const touchEnd = (e, cancelled) => {
    const chart = state.charts.evo;
    if (!touches.delete(e.pointerId) || !chart) return;
    if (evoSelect.pointer === 'pinch') {
      if (cancelled) return clear();
      return applySelection(chart, 20);
    }
    // Doigt levé : l'encart revient au dernier relevé.
    if (!touches.size) clearHover(chart);
  };
  canvas.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'touch') return touchEnd(e, false);
    const chart = state.charts.evo;
    if (!chart || e.pointerId !== evoSelect.pointer) return;
    evoSelect.end = xOf(e, chart.chartArea);
    applySelection(chart, 8); // un simple clic ne zoome pas
  });
  canvas.addEventListener('pointercancel', (e) => {
    if (e.pointerType === 'touch') return touchEnd(e, true);
    clear();
  });
  canvas.addEventListener('dblclick', resetEvoZoom);
  $('#evo-zoom-reset').addEventListener('click', resetEvoZoom);
}
setupEvoZoom();

const CLASS_COLOR = { Actions: '--series-1', Obligations: '--series-5', SCPI: '--series-2', Immobilier: '--series-8', Crypto: '--series-6', 'Fonds euros': '--series-7', Liquidités: '--series-3', Autre: '--series-4' };
// Liquidités détaillées : même teinte, plus ou moins claire.
const CASH_SHADE = { Épargne: 100, 'Liquidités à investir': 70, 'Comptes courants': 45 };

function renderClassesDonut() {
  chartTheme();
  const map = new Map();
  for (const p of state.data.positions) {
    const k = repartitionLabel(p);
    map.set(k, (map.get(k) || 0) + positionValue(p));
  }
  const total = [...map.values()].reduce((s, v) => s + v, 0);
  const items = [...map].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const colors = items.map(([k]) => {
    const shade = CASH_SHADE[k];
    if (shade) return `color-mix(in srgb, ${css(CLASS_COLOR.Liquidités)} ${shade}%, ${css('--surface-3')})`;
    return css(CLASS_COLOR[k] || '--series-other');
  });
  const probe = document.createElement('span');
  document.body.append(probe);
  const resolved = colors.map((c) => {
    probe.style.color = c;
    return getComputedStyle(probe).color;
  });
  probe.remove();
  destroy('classes');
  state.charts.classes = new Chart($('#chart-classes'), {
    type: 'doughnut',
    data: { labels: items.map(([k]) => labelRepartition(k)), datasets: [{ data: items.map(([, v]) => v), backgroundColor: resolved, borderColor: css('--surface'), borderWidth: 2 }] },
    options: { cutout: '68%', plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => `${ctx.label}: ${euro(ctx.parsed)} (${pct((ctx.parsed / total) * 100)})` } } } },
  });
  $('#classes-center').textContent = compact(total);
  $('#classes-legend').innerHTML = items
    .map(([k, v], i) => `<li><span class="swatch" style="background:${resolved[i]}"></span><span class="name">${esc(labelRepartition(k))}</span><span class="val">${pct((v / total) * 100)} · ${euro(v)}</span></li>`)
    .join('');
}

export {
  CLASS_COLOR, DAY, chartTheme, dateLabel, destroy, evoNarrow, hoverGuidePlugin, hoverPoint, monthTs, placeReadout, renderClassesDonut, renderEvolution, tooltipEuro, ts,
};
