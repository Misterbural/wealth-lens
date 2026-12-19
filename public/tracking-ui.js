/* global Chart */
// Écart de suivi réel des ETF d'un indice (frais compris) : carte commune au site et à l'appli
// mobile, affichée sur la fiche de l'indice (Paramètres → Données d'indices). Calcul côté
// serveur : src/tracking-difference.js (GET /api/indices/:key/tracking).
import { locale, tr } from '/i18n-client.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (v, d = 2) => (Number.isFinite(v) ? v.toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
const signed = (v, d = 2, unit = ' %') => (Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), d)}${unit}` : '—');
const day = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }) : '—');
const years = (y) => (Number.isFinite(y) ? (y >= 1 ? tr(`${num(y, 1)} yrs`, `${num(y, 1)} ans`) : tr(`${Math.round(y * 12)} mo`, `${Math.round(y * 12)} mois`)) : '');
const cls = (v) => (!Number.isFinite(v) ? '' : v >= 0 ? 'td-pos' : 'td-neg');

/** Écart de suivi à reporter dans le backtest (coût, %/an) : période commune d'au moins un an, sinon toute la vie de l'ETF. */
export function backtestTd(row) {
  const pick = row?.common?.years >= 1 ? row.common : row?.own?.years > (row?.common?.years || 0) ? row.own : row?.common;
  return Number.isFinite(pick?.drag) ? Math.round(pick.drag * 100) / 100 : null;
}
export const tdKey = (indexKey, leverage) => `${indexKey}|${Number(leverage) || 1}`;

export async function loadTracking(api, indexKey, person) {
  const qs = new URLSearchParams(person ? { person } : {});
  return api(`/api/indices/${encodeURIComponent(indexKey)}/tracking?${qs}`);
}

function intro(r) {
  if (!r.etfs.length) return tr('Add the ISIN of an ETF tracking this index to measure its real gap, fees included. Your own lines linked to this index appear here automatically.', 'Ajoutez l’ISIN d’un ETF qui réplique cet indice pour mesurer son écart réel, frais compris. Vos lignes reliées à cet indice apparaissent ici d’elles-mêmes.');
  const period = r.start ? tr(`Common period ${day(r.start)} → ${day(r.end)} (${years(r.years)})`, `Période commune du ${day(r.start)} au ${day(r.end)} (${years(r.years)})`) : tr('No common period yet', 'Pas encore de période commune');
  const vs = r.benchmark
    ? tr(`vs ${r.benchmark.label} net, in euros, dividends reinvested. Adjusted ETF prices: every cost of the fund is included.`, `face au ${r.benchmark.label} net, en euros, dividendes réinvestis. Cours ajustés des ETF : tous les frais du fonds sont inclus.`)
    : tr('ETFs compared with each other (no series for this index).', 'ETF comparés entre eux (pas de série pour cet indice).');
  return `${period} · ${vs}`;
}

function rowBadges(e) {
  const out = [];
  if (e.mine) out.push(`<span class="td-tag mine">${esc(tr('My line', 'Ma ligne'))}${e.envelopes?.length ? ` · ${esc(e.envelopes.join(', '))}` : ''}</span>`);
  if (e.leverage !== 1) out.push(`<span class="td-tag">×${e.leverage}</span>`);
  if (e.reference) out.push(`<span class="td-tag">${esc(tr('Reference', 'Référence'))}</span>`);
  return out.join(' ');
}

/** Contenu de la carte (sans le conteneur) : tableau, courbe, détail par année, ajout d'un ISIN. */
export function trackingHtml(r, { mobile = false, busy = false, error = '', loading = false, usedTd = {}, canUse = true, message = '' } = {}) {
  const titleText = esc(tr('ETFs tracking this index: real gap, fees included', 'ETF qui le répliquent : écart réel, frais compris'));
  const title = mobile ? `<h3 class="sub-h td-title">${titleText}</h3>` : `<h2 class="td-title">${titleText}</h2>`;
  if (loading && !r) return `${title}<p class="td-note">${esc(tr('Loading price histories…', 'Chargement des historiques de cours…'))}</p>`;
  if (!r) return `${title}${error ? `<div class="td-err">${esc(error)}</div>` : ''}`;
  const rows = r.etfs;
  const ok = rows.filter((e) => !e.error);
  const lev = (e) => (e.leverage !== 1 && r.benchmark ? tr(` (vs ${r.benchmark.label} ×${e.leverage} daily)`, ` (face au ${r.benchmark.label} ×${e.leverage} quotidien)`) : '');
  const useBtn = (e) => {
    if (!canUse || !r.benchmark || e.reference) return '';
    const td = backtestTd(e);
    if (td === null) return '';
    const used = usedTd[tdKey(r.indexKey, e.leverage)];
    return used !== undefined && used !== null && Math.abs(used - td) < 0.005
      ? `<span class="td-used">${esc(tr('Used in the backtest', 'Utilisé dans le backtest'))}</span>`
      : `<button type="button" class="td-link td-use" data-td-use="${esc(e.id)}" title="${esc(tr(`Backtest tracking difference for ${r.benchmark.label} ×${e.leverage}: ${num(td)} %/yr`, `Écart de suivi du backtest pour ${r.benchmark.label} ×${e.leverage} : ${num(td)} %/an`))}">${esc(tr('Use in the backtest', 'Utiliser dans le backtest'))}</button>`;
  };
  const removeBtn = (e) => (e.extra ? `<button type="button" class="td-link td-remove" data-td-remove="${esc(e.isin)}" ${busy ? 'disabled' : ''} aria-label="${esc(tr(`Remove ${e.label}`, `Retirer ${e.label}`))}">${esc(tr('Remove', 'Retirer'))}</button>` : '');
  const name = (e) => `<b>${esc(e.label)}</b>${e.isin ? ` <span class="td-note">${esc(e.isin)}</span>` : ''} ${rowBadges(e)}`;
  const diffLabel = r.benchmark ? tr('Gap / yr', 'Écart / an') : tr('Gap / yr vs ref.', 'Écart / an vs réf.');

  let body = '';
  if (mobile) {
    body = rows.map((e) => {
      if (e.error) return `<div class="bank td-etf"><div class="srow first"><span>${name(e)}</span></div><p class="errmsg">${esc(e.error)}</p>${removeBtn(e)}</div>`;
      const c = e.common;
      return `<div class="bank td-etf">
        <div class="td-etf-name">${name(e)}</div>
        ${c ? `<div class="srow first"><span>${esc(diffLabel)}${esc(lev(e))}</span><b class="${cls(c.diff)}">${e.reference ? '—' : esc(signed(c.diff))}</b></div>
        <div class="srow"><span>${esc(tr('Return / yr', 'Rendement / an'))}</span><b>${esc(signed(c.annual))}</b></div>
        <div class="srow"><span>${esc(tr('Cumulative gap', 'Écart cumulé'))}</span><b class="${cls(c.gap.at(-1))}">${e.reference ? '—' : esc(signed(c.gap.at(-1)))}</b></div>
        <div class="srow"><span>${esc(tr('Tracking error', 'Tracking error'))}</span><b>${c.trackingError === null ? '—' : esc(`${num(c.trackingError)} %`)}</b></div>` : ''}
        ${e.own ? `<div class="srow"><span>${esc(tr(`Since ${day(e.own.start)} (${years(e.own.years)})`, `Depuis le ${day(e.own.start)} (${years(e.own.years)})`))}</span><b class="${cls(e.own.diff)}">${esc(signed(e.own.diff))}/${esc(tr('yr', 'an'))}</b></div>` : ''}
        <div class="td-actions">${useBtn(e)} ${removeBtn(e)}</div>
      </div>`;
    }).join('');
  } else {
    body = rows.length
      ? `<div class="table-wrap"><table class="td-table">
        <thead><tr><th>${esc(tr('ETF', 'ETF'))}</th><th class="num">${esc(tr('Return / yr', 'Rendement / an'))}</th><th class="num">${esc(diffLabel)}</th><th class="num">${esc(tr('Cumulative gap', 'Écart cumulé'))}</th><th class="num">${esc(tr('Tracking error', 'Tracking error'))}</th><th class="num">${esc(tr('Since launch', 'Depuis le lancement'))}</th><th></th></tr></thead>
        <tbody>${rows.map((e) => {
          if (e.error) return `<tr><td>${name(e)}</td><td colspan="5" class="td-neg td-small">${esc(e.error)}</td><td class="num">${removeBtn(e)}</td></tr>`;
          const c = e.common;
          return `<tr>
            <td>${name(e)}${lev(e) ? `<div class="td-note">${esc(lev(e).trim())}</div>` : ''}</td>
            <td class="num">${c ? esc(signed(c.annual)) : '—'}</td>
            <td class="num ${c ? cls(c.diff) : ''}"><b>${c && !e.reference ? esc(signed(c.diff)) : '—'}</b></td>
            <td class="num ${c ? cls(c.gap.at(-1)) : ''}">${c && !e.reference ? esc(signed(c.gap.at(-1))) : '—'}</td>
            <td class="num">${c?.trackingError != null ? esc(`${num(c.trackingError)} %`) : '—'}</td>
            <td class="num">${e.own ? `<span class="${cls(e.own.diff)}">${esc(signed(e.own.diff))}/${esc(tr('yr', 'an'))}</span><div class="td-note">${esc(tr(`since ${day(e.own.start)}`, `depuis le ${day(e.own.start)}`))}</div>` : `<span class="td-note">${esc(tr(`since ${day(e.first)}`, `depuis le ${day(e.first)}`))}</span>`}</td>
            <td class="num td-actions">${useBtn(e)} ${removeBtn(e)}</td>
          </tr>`;
        }).join('')}</tbody></table></div>`
      : '';
  }

  const withYears = ok.filter((e) => e.common?.yearly?.length && !e.reference);
  const yearsList = [...new Set(withYears.flatMap((e) => e.common.yearly.map((y) => y.year)))].sort((a, b) => b - a);
  const yearly = yearsList.length
    ? `<details class="extra td-years"><summary>${esc(tr('Gap year by year', 'Écart année par année'))}</summary>
      <div class="table-wrap"><table class="td-table"><thead><tr><th>${esc(tr('Year', 'Année'))}</th>${r.benchmark ? `<th class="num">${esc(r.benchmark.label)}</th>` : ''}${withYears.map((e) => `<th class="num">${esc(e.label)}</th>`).join('')}</tr></thead>
      <tbody>${yearsList.map((y) => {
        const first = withYears.map((e) => e.common.yearly.find((x) => x.year === y)).find(Boolean);
        return `<tr><td>${y}${first?.partial ? ` <span class="td-note">${esc(tr('(partial)', '(partielle)'))}</span>` : ''}</td>${r.benchmark ? `<td class="num">${esc(signed(first?.index))}</td>` : ''}${withYears.map((e) => {
          const x = e.common.yearly.find((v) => v.year === y);
          return `<td class="num ${x ? cls(x.diff) : ''}">${x ? esc(signed(x.diff)) : '—'}</td>`;
        }).join('')}</tr>`;
      }).join('')}</tbody></table></div>
      <p class="td-note">${esc(tr('Each cell: ETF return minus index return over the calendar year (within the common period).', 'Chaque case : rendement de l’ETF moins celui de l’indice sur l’année civile (dans la période commune).'))}</p></details>`
    : '';

  const chart = withYears.length ? `<div class="td-chart"><canvas id="${mobile ? 'm-td-chart' : 'td-chart'}" aria-label="${esc(tr('Cumulative gap vs the index', 'Écart cumulé face à l’indice'))}"></canvas></div>` : '';
  const add = `<form class="td-add" data-td-add>
      <input name="td-isin" placeholder="${esc(tr('ISIN, e.g. IE00B4L5Y983', 'ISIN, ex. IE00B4L5Y983'))}" maxlength="12" autocomplete="off" aria-label="ISIN" required>
      <select name="td-lev" aria-label="${esc(tr('Leverage', 'Levier'))}"><option value="1">×1</option><option value="2">×2</option><option value="3">×3</option></select>
      <button type="submit" class="${mobile ? 'btn' : 'btn-secondary'}" ${busy ? 'disabled' : ''}>${esc(busy ? tr('Adding…', 'Ajout…') : tr('+ Add an ETF', '+ Ajouter un ETF'))}</button>
    </form>`;
  return `${title}
    <p class="td-note">${esc(intro(r))}</p>
    ${r.warnings.map((w) => `<div class="td-warn">${esc(w)}</div>`).join('')}
    ${error ? `<div class="td-err">${esc(error)}</div>` : ''}
    ${message ? `<div class="td-info">${esc(message)}</div>` : ''}
    ${body}
    ${chart}
    ${yearly}
    ${add}
    ${r.benchmark && ok.some((e) => !e.reference) ? `<p class="td-note">${esc(tr('Negative gap: the ETF did worse than its index. The backtest uses the opposite, as a yearly cost.', 'Écart négatif : l’ETF a fait moins bien que son indice. Le backtest utilise l’opposé, comme un coût annuel.'))}</p>` : ''}`;
}

/** Courbe de l'écart cumulé de chaque ETF face à l'indice (ou à la référence). */
export function drawTrackingChart(canvas, r) {
  if (!canvas || typeof Chart === 'undefined') return null;
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const palette = ['--series-1', '--series-2', '--series-3', '--series-4', '--series-5'].map((v, i) => css(v) || ['#6885f6', '#e09145', '#3fb68b', '#c95ab4', '#d6b23c'][i]);
  const rows = r.etfs.filter((e) => e.common?.grid && !e.reference);
  const datasets = rows.map((e, i) => ({
    label: e.label,
    data: e.common.grid.map((d, j) => ({ x: Date.parse(`${d}T00:00:00Z`), y: e.common.gap[j] })),
    borderColor: palette[i % palette.length],
    backgroundColor: palette[i % palette.length],
    borderWidth: 2,
    pointRadius: 0,
    tension: 0.2,
  }));
  const xs = datasets.flatMap((d) => d.data.map((p) => p.x));
  const muted = css('--text-3') || '#888';
  const grid = css('--border') || 'rgba(128,128,128,.2)';
  return new Chart(canvas, {
    type: 'line',
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: rows.length > 1, labels: { color: muted, boxWidth: 12 } },
        tooltip: { callbacks: { title: (items) => day(new Date(items[0].parsed.x).toISOString().slice(0, 10)), label: (c) => `${c.dataset.label} : ${signed(c.parsed.y)}` } },
      },
      scales: {
        x: { type: 'linear', min: Math.min(...xs), max: Math.max(...xs), ticks: { color: muted, maxTicksLimit: 6, callback: (v) => new Date(v).getUTCFullYear() }, grid: { color: grid } },
        y: { ticks: { color: muted, callback: (v) => `${num(v, 1)} %` }, grid: { color: grid } },
      },
    },
  });
}
