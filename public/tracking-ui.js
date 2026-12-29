/* global Chart */
// Écart de suivi réel des ETF d'un indice (frais compris) : panneau commun au site (volet latéral)
// et à l'appli mobile (panneau du bas), ouvert depuis une ligne du portefeuille (« Écart à son
// indice ») ou depuis la fiche de l'indice (« ETF qui répliquent »). Il ne charge pas la composition
// de l'indice. Calcul côté serveur : src/tracking-difference.js (GET /api/indices/:key/tracking).
//
// Depuis une ligne : l'essentiel pour cet ETF (écart par an, frais, hors frais, courbe), le détail
// replié, et « Comparer à d'autres ETF » qui ouvre la comparaison.
// Comparaison : des mini fiches ETF (les 3 plus gros éligibles au PEA, les 3 plus gros autres, les
// ETF à levier, mes lignes et mes ajouts) qu'on coche pour les comparer. Dessous : l'écart sur la
// plus longue période commune des ETF sélectionnés (total, annualisé, face aux frais), la courbe, puis le
// détail par période et par année.
import { locale, tr } from '/i18n-client.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (v, d = 2) => (Number.isFinite(v) ? v.toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
// Espace insécable avant « % » : jamais seul en début de ligne.
const NB = '\u00a0';
const pct = (v, d = 2) => (Number.isFinite(v) ? `${num(v, d)}${NB}%` : '—');
const signed = (v, d = 2, unit = `${NB}%`) => (Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), d)}${unit}` : '—');
const monthYear = (iso) => `${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const day = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }) : '—');
const years = (y) => (Number.isFinite(y) ? (y >= 1 ? tr(`${num(y, 1)} yrs`, `${num(y, 1)} ans`) : tr(`${Math.max(1, Math.round(y * 12))} mo`, `${Math.max(1, Math.round(y * 12))} mois`)) : '');
const cls = (v) => (!Number.isFinite(v) ? '' : v >= 0 ? 'td-pos' : 'td-neg');
const SYMBOL = { EUR: '€', USD: '$', GBP: '£', CHF: 'CHF' };
const aumText = (m) => (!Number.isFinite(m) ? '—' : m >= 1000 ? tr(`€${num(m / 1000, 1)}bn`, `${num(m / 1000, 1)} Md€`) : tr(`€${num(m, 0)}m`, `${num(m, 0)} M€`));
const priceText = (v, cur) => (Number.isFinite(v) ? `${num(v, v >= 1000 ? 0 : 2)}${cur ? ` ${SYMBOL[cur] || cur}` : ''}` : '—');
const tickerOf = (e) => e.ticker || /\(([A-Z][A-Z0-9]{1,5})\)\s*$/.exec(e.label || '')?.[1] || (e.symbol && !/^justetf:/.test(e.symbol) ? e.symbol.replace(/\..*$/, '') : '') || e.isin || e.label;
/** Nom sans le ticker entre parenthèses (déjà affiché en tête de fiche). */
const nameOf = (e) => String(e.label || '').replace(/\s*\((?:[A-Z][A-Z0-9]{1,5})(?:\s*\/\s*[A-Z][A-Z0-9]{1,5})*\)\s*$/, '') || e.label;
const FALLBACK = ['#6885f6', '#e09145', '#3fb68b', '#c95ab4', '#d6b23c', '#4fb3c9', '#e0607e', '#8d7be0'];
const palette = () => {
  const css = (n) => (typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement).getPropertyValue(n).trim() : '');
  return FALLBACK.map((c, i) => css(`--series-${i + 1}`) || c);
};
/** Couleur de chaque ETF coché : la même sur sa fiche, dans le résumé et sur la courbe. */
const colors = (ids) => {
  const p = palette();
  return new Map((ids || []).map((id, i) => [id, p[i % p.length]]));
};

/**
 * Écart de suivi à reporter dans le backtest (coût, %/an) : sur 5 ans (frais récents), sinon 3 ans,
 * sinon depuis le lancement s'il a au moins un an, sinon ce qu'il y a.
 */
export function backtestTd(row) {
  const p = row?.periods || {};
  const pick = p[5] || p[3] || (row?.own?.years >= 1 ? row.own : null) || p[1] || row?.own;
  return Number.isFinite(pick?.drag) ? Math.round(pick.drag * 100) / 100 : null;
}
export const tdKey = (indexKey, leverage) => `${indexKey}|${Number(leverage) || 1}`;

export async function loadTracking(api, indexKey, person, selected = null) {
  const qs = new URLSearchParams(person ? { person } : {});
  if (selected?.length) qs.set('selected', selected.join(','));
  return api(`/api/indices/${encodeURIComponent(indexKey)}/tracking?${qs}`);
}

const periodLabel = (n) => (n === 1 ? tr('1 yr', '1 an') : tr(`${n} yrs`, `${n} ans`));
/** Nom de la référence d'un ETF, levier compris : « MSCI USA ×2 ». */
const benchName = (r, leverage = 1) => `${r.benchmark.label}${leverage !== 1 ? `${NB}×${leverage}` : ''}`;
const levNote = (r, e) => {
  if (e.leverage === 1 || !r.benchmark) return '';
  return e.leverageBase === 'USD'
    ? tr(`vs ${benchName(r, e.leverage)} daily, in dollars, converted to euros`, `face au ${benchName(r, e.leverage)} quotidien en dollars, converti en euros`)
    : tr(`vs ${benchName(r, e.leverage)} daily, in euros`, `face au ${benchName(r, e.leverage)} quotidien en euros`);
};

/** Sur quoi repose la mesure : valeurs liquidatives officielles, ou cours de bourse lissés (et leur précision). */
function basisNote(r, list) {
  const nav = list.filter((e) => e.basis === 'nav');
  const market = list.filter((e) => e.basis === 'market');
  const names = (xs) => xs.map(tickerOf).join(', ');
  const margin = r.benchmarkKey === 'msci_em' ? '0.4' : '0.15';
  const only = (xs) => (nav.length && market.length ? `${names(xs)}${tr(':', `${NB}:`)} ` : '');
  const out = [];
  if (nav.length) {
    const from = nav.length === 1 ? tr(` since ${day(nav[0].navFrom)}`, ` depuis le ${day(nav[0].navFrom)}`) : '';
    const issuers = [...new Set(nav.map((e) => e.navIssuer).filter(Boolean))].sort();
    const by = issuers.length ? tr(` published by ${issuers.join(' and ')}`, ` publiées par ${issuers.join(' et ')}`) : '';
    out.push(`${only(nav)}${tr(`measured on the official net asset values${by}${from}.`, `mesuré sur les valeurs liquidatives officielles${by}${from}.`)}`);
  }
  if (market.length) {
    out.push(`${only(market)}${tr(`measured on market prices, averaged over 20 trading days: right to about ±${margin} points over one year, better over several.`, `mesuré sur les cours de bourse, moyennés sur 20 séances${NB}: juste à ±${margin.replace('.', ',')} point environ sur un an, mieux sur plusieurs.`)}`);
  }
  // Saut d'une séance de la valeur liquidative : une marche sur la courbe, à dater pour qu'elle ne passe pas pour une erreur.
  for (const e of nav) {
    const steps = (r.selection?.rows || []).find((x) => x.id === e.id)?.steps || [];
    if (!steps.length) continue;
    const all = steps.map((s) => tr(`${signed(s.size)} on ${day(s.date)}`, `${signed(s.size)} le ${day(s.date)}`)).join(', ');
    out.push(tr(`${tickerOf(e)}: the official value itself jumped against the index in a single day (${all}).`, `${tickerOf(e)}${NB}: la valeur officielle elle-même a sauté face à l’indice en un seul jour (${all}).`));
  }
  return out.map((t) => t[0].toUpperCase() + t.slice(1)).join(' ');
}

function badges(e) {
  const out = [];
  if (e.pea === true) out.push(`<span class="td-tag pea">PEA</span>`);
  if (e.leverage !== 1) out.push(`<span class="td-tag lev">×${e.leverage}</span>`);
  if (e.mine) out.push(`<span class="td-tag mine" title="${esc(e.envelopes?.join(', ') || '')}">${esc(tr('Mine', 'Détenu'))}</span>`);
  else if (e.sold) out.push(`<span class="td-tag">${esc(tr('Sold', 'Vendu'))}</span>`);
  if (e.reference) out.push(`<span class="td-tag">${esc(tr('Reference', 'Référence'))}</span>`);
  return out.join('');
}

/** Mini fiche d'un ETF : un bouton qui le coche ou le décoche. */
function card(e, { selected, color, busy }) {
  const remove = e.extra && !e.mine
    ? `<button type="button" class="td-card-x" data-td-remove="${esc(e.isin)}" ${busy ? 'disabled' : ''} aria-label="${esc(tr(`Remove ${e.label}`, `Retirer ${e.label}`))}" title="${esc(tr('Remove from this list', 'Retirer de la liste'))}">×</button>`
    : '';
  const disabled = !!e.error;
  const ter = pct(e.ter);
  return `<div class="td-card-wrap${remove ? ' has-x' : ''}">
    <button type="button" class="td-card${selected ? ' is-sel' : ''}${disabled ? ' is-off' : ''}" data-td-toggle="${esc(e.id)}" aria-pressed="${selected}" ${disabled || busy ? 'disabled' : ''}${selected && color ? ` style="--td-c:${esc(color)}"` : ''}>
      <span class="td-c-id"><b class="td-tk">${esc(tickerOf(e))}</b><span class="td-badges">${badges(e)}</span></span>
      <span class="td-c-name"><span class="td-card-name" title="${esc(e.label)}">${esc(nameOf(e))}</span><span class="td-card-isin">${esc(e.isin || e.symbol || '')}</span>${e.first ? `<span class="td-card-since" title="${esc(tr('First price used for the analysis', 'Premier cours utilisé pour l’analyse'))}">${esc(tr(`since ${monthYear(e.first)}`, `depuis ${monthYear(e.first)}`))}</span>` : ''}</span>
      ${disabled
        ? `<span class="td-c-err">${esc(e.error)}</span>`
        : `<span class="td-c-v">${esc(aumText(e.aum))}</span><span class="td-c-v">${esc(priceText(e.price, e.currency))}</span><span class="td-c-v">${esc(ter)}</span>`}
    </button>${remove}
  </div>`;
}

/** Fenêtre d'ajout : les autres ETF de l'indice (liste et justETF), recherche, ou un ISIN au choix. */
function pickerHtml(r, picker, { busy, mobile }) {
  const q = (picker.query || '').trim().toLowerCase();
  const inList = new Set(r.etfs.map((e) => e.isin).filter(Boolean));
  const shownIds = new Set(r.etfs.filter((e) => e.featured).map((e) => e.isin));
  const listed = r.etfs.filter((e) => !e.featured && e.isin).map((e) => ({ isin: e.isin, name: nameOf(e), ticker: tickerOf(e), aum: e.aum, ter: e.ter, pea: e.pea, leverage: e.leverage }));
  const more = (picker.data?.etfs || []).filter((x) => !inList.has(x.isin)).map((x) => ({ isin: x.isin, name: x.name, aum: x.aum, ter: x.ter, distribution: x.distribution, leverage: /\b(2x|x2|leveraged|levier)\b/i.test(x.name) ? 2 : 1 }));
  const all = [...listed, ...more].filter((x) => !shownIds.has(x.isin));
  const hay = (x) => `${x.name} ${x.isin} ${x.ticker || ''}`.toLowerCase();
  const rows = all.slice(0, 150).map((x) => `<li class="td-pk-row" data-td-hay="${esc(hay(x))}"${q && !hay(x).includes(q) ? ' hidden' : ''}>
      <span class="td-pk-main"><b>${esc(x.name)}</b><span class="td-note">${esc([x.ticker, x.isin, Number.isFinite(x.aum) ? aumText(x.aum) : '', Number.isFinite(x.ter) ? pct(x.ter) : '', x.pea === true ? 'PEA' : '', x.leverage !== 1 ? `×${x.leverage}` : ''].filter(Boolean).join(' · '))}</span></span>
      <button type="button" class="td-link" data-td-add-isin="${esc(x.isin)}" data-td-add-lev="${x.leverage || 1}" ${busy ? 'disabled' : ''}>${esc(tr('Add', 'Ajouter'))}</button>
    </li>`).join('');
  const status = picker.loading
    ? `<p class="td-note">${esc(tr('Loading the ETFs of this index…', 'Chargement des ETF de l’indice…'))}</p>`
    : picker.error
      ? `<p class="td-note">${esc(tr('Full list unavailable right now: add an ISIN below.', 'Liste complète indisponible pour l’instant : ajoutez un ISIN ci-dessous.'))}</p>`
      : '';
  return `<div class="td-picker">
    <input type="search" class="td-pk-q" data-td-query value="${esc(picker.query || '')}" placeholder="${esc(tr('Search by name, ticker or ISIN', 'Rechercher par nom, ticker ou ISIN'))}" aria-label="${esc(tr('Search an ETF', 'Rechercher un ETF'))}" autocomplete="off">
    ${status}
    ${rows ? `<ul class="td-pk-list">${rows}</ul><p class="td-note" data-td-nohit hidden>${esc(tr('No ETF matches: enter its ISIN below.', 'Aucun ETF ne correspond : saisissez son ISIN ci-dessous.'))}</p>` : !picker.loading ? `<p class="td-note">${esc(tr('Every known ETF of this index is already shown.', 'Tous les ETF connus de cet indice sont déjà affichés.'))}</p>` : ''}
    ${picker.data?.source ? `<p class="td-note">${esc(tr('List: justETF, by assets under management.', 'Liste : justETF, par encours.'))}</p>` : ''}
    <form class="td-add" data-td-add>
      <input name="td-isin" placeholder="${esc(tr('Other ISIN, e.g. IE00B4L5Y983', 'Autre ISIN, ex. IE00B4L5Y983'))}" maxlength="12" autocomplete="off" aria-label="ISIN" required>
      <select name="td-lev" aria-label="${esc(tr('Leverage', 'Levier'))}"><option value="1">×1</option><option value="2">×2</option><option value="3">×3</option></select>
      <button type="submit" class="${mobile ? 'btn' : 'btn-secondary'}" ${busy ? 'disabled' : ''}>${esc(busy ? tr('Adding…', 'Ajout…') : tr('Add', 'Ajouter'))}</button>
    </form>
  </div>`;
}

/** Résumé de la comparaison : écart total sur la période commune, annualisé, et face aux frais. */
function summaryHtml(r, color, { mobile }) {
  const s = r.selection;
  if (!s?.rows?.length) return s?.error ? `<div class="td-warn">${esc(s.error)}</div>` : '';
  const byId = new Map(r.etfs.map((e) => [e.id, e]));
  const items = s.rows.map((x) => ({ x, e: byId.get(x.id) })).filter((v) => v.e);
  // Face à un autre ETF (indice sans série), dont les frais comptent aussi : « hors frais » n'a pas de sens.
  const beyond = (x, e) => (r.benchmark && Number.isFinite(x.diff) && Number.isFinite(e.ter) ? x.diff + e.ter : null);
  const ref = r.relative ? r.etfs.find((e) => e.reference) : null;
  const refName = ref ? tickerOf(ref) : '';
  const head = `<p class="td-period"><b>${esc(tr(`${day(s.start)} → ${day(s.end)}`, `Du ${day(s.start)} au ${day(s.end)}`))}</b> · ${esc(years(s.years))} · <span class="td-note">${esc(items.length > 1 ? tr('longest period shared by the selected ETFs', 'plus longue période commune des ETF sélectionnés') : ref ? tr(`since the first common date with ${refName}`, `depuis la première date commune avec ${refName}`) : tr('since the first common date with the index', 'depuis la première date commune avec l’indice'))}</span></p>`;
  const short = s.years < 0.5 ? `<p class="td-note">${esc(tr('Under 6 months: only the total gap is meaningful.', 'Moins de 6 mois : seul l’écart total a du sens.'))}</p>` : '';
  const yearTitle = tr('Total gap spread over the years, compounded: (1 + ETF return) ÷ (1 + index return) − 1.', 'Écart total réparti sur les années, composé : (1 + rendement de l’ETF) ÷ (1 + rendement de l’indice) − 1.');
  const beyondTitle = tr('Annual gap + fees: what the fund lost (or gained, e.g. securities lending) beyond its stated fees.', 'Écart annuel + frais : ce que le fonds a perdu (ou gagné, prêt de titres par ex.) en plus de ses frais affichés.');
  // Sur la fiche d'un indice à levier (ou un ETF à levier seul) : la référence est l'indice à levier.
  const levels = [...new Set(items.map((v) => v.e.leverage))];
  const name = r.benchmark ? benchName(r, levels.length === 1 ? levels[0] : 1) : '';
  const vs = r.benchmark ? tr(`vs ${name}`, `face au ${name}`) : ref ? tr(`vs ${refName}`, `face à ${refName}`) : '';
  if (items.length === 1 && !items[0].x.reference) {
    const { x, e } = items[0];
    const b = beyond(x, e);
    return `${head}${short}
      <div class="td-kpis" style="--td-c:${esc(color.get(e.id) || '')}">
        <div class="td-kpi"><span>${esc(tr('Total gap', 'Écart total'))}</span><b class="${cls(x.gapTotal)}">${esc(signed(x.gapTotal))}</b><em>${esc(vs)}</em></div>
        <div class="td-kpi" title="${esc(yearTitle)}"><span>${esc(tr('Per year', 'Par an'))}</span><b class="${cls(x.diff)}">${esc(signed(x.diff))}</b><em>${esc(tr(`ETF ${signed(x.annual)}, ${refName || 'index'} ${signed(x.indexAnnual)}`, `ETF ${signed(x.annual)}, ${refName || 'indice'} ${signed(x.indexAnnual)}`))}</em></div>
        <div class="td-kpi"><span>${esc(tr('Fees', 'Frais'))}</span><b>${esc(pct(e.ter))}</b><em>${esc(tr('per year (TER)', 'par an (TER)'))}</em></div>
        <div class="td-kpi" title="${esc(beyondTitle)}"><span>${esc(tr('Beyond fees', 'Hors frais'))}</span><b class="${cls(b)}">${esc(signed(b))}</b><em>${esc(b === null ? (ref ? tr('needs an index series', 'demande une série d’indice') : '') : b >= 0 ? tr('better than its fees', 'mieux que ses frais') : tr('worse than its fees', 'pire que ses frais'))}</em></div>
      </div>
      <p class="td-note">${esc([levNote(r, e) ? `${tickerOf(e)} ${levNote(r, e)}.` : '', basisNote(r, [e])].filter(Boolean).join(' '))}</p>`;
  }
  const levs = items.filter((v) => levNote(r, v.e));
  return `${head}${short}
    <div class="table-wrap"><table class="td-table td-sum">
      <thead><tr><th>ETF</th><th class="num">${esc(tr('Total gap', 'Écart total'))}</th><th class="num" title="${esc(yearTitle)}">${esc(tr('Per year', 'Par an'))}</th><th class="num">${esc(tr('Fees', 'Frais'))}</th><th class="num" title="${esc(beyondTitle)}">${esc(tr('Beyond fees', 'Hors frais'))}</th>${mobile ? '' : `<th class="num" title="${esc(tr('Volatility of the monthly gap, annualised', 'Volatilité de l’écart mensuel, annualisée'))}">${esc(tr('Tracking error', 'Tracking error'))}</th>`}</tr></thead>
      <tbody>${items.map(({ x, e }) => {
        const dot = `<span class="td-dot" style="background:${esc(color.get(e.id) || '')}"></span>`;
        if (x.reference) return `<tr><td>${dot}<b>${esc(tickerOf(e))}</b> <span class="td-note">${esc(tr('reference', 'référence'))}</span></td><td class="num">—</td><td class="num">—</td><td class="num">${esc(pct(e.ter))}</td><td class="num">—</td>${mobile ? '' : '<td class="num">—</td>'}</tr>`;
        const b = beyond(x, e);
        return `<tr>
          <td>${dot}<b>${esc(tickerOf(e))}</b>${e.leverage !== 1 ? ` <span class="td-tag lev">×${e.leverage}</span>` : ''}</td>
          <td class="num"><b class="${cls(x.gapTotal)}">${esc(signed(x.gapTotal))}</b></td>
          <td class="num ${cls(x.diff)}">${esc(signed(x.diff))}</td>
          <td class="num">${esc(pct(e.ter))}</td>
          <td class="num ${cls(b)}">${esc(signed(b))}</td>
          ${mobile ? '' : `<td class="num">${esc(pct(x.trackingError ?? NaN))}</td>`}
        </tr>`;
      }).join('')}</tbody></table></div>
    <p class="td-note">${esc(vs ? `${tr('Gaps', 'Écarts')} ${vs}. ` : '')}${esc(levs.map((v) => `${tickerOf(v.e)} ${levNote(r, v.e)}.`).join(' '))} ${esc(basisNote(r, items.map((v) => v.e)))}</p>`;
}

/** Bouton « Utiliser dans le backtest » d'un ETF (ou « Dans le backtest » s'il y est déjà). */
function useBtn(r, e, { usedTd = {}, canUse = true, block = false } = {}) {
  if (!canUse || !r.benchmark) return '';
  const td = backtestTd(e);
  if (td === null) return '';
  const used = usedTd[tdKey(r.benchmarkKey || r.indexKey, e.leverage)];
  return used !== undefined && used !== null && Math.abs(used - td) < 0.005
    ? `<span class="td-used">${esc(tr(`In the backtest (${pct(td)}/yr)`, `Dans le backtest (${pct(td)}/an)`))}</span>`
    : `<button type="button" class="${block ? 'td-use-btn' : 'td-link'}" data-td-use="${esc(e.id)}" title="${esc(tr(`Backtest tracking difference for ${benchName(r, e.leverage)}: ${pct(td)}/yr`, `Écart de suivi du backtest pour ${benchName(r, e.leverage)} : ${pct(td)}/an`))}">${esc(block ? tr(`Use ${pct(td)}/yr in the backtest`, `Utiliser ${pct(td)}/an dans le backtest`) : tr('Use in the backtest', 'Utiliser dans le backtest'))}</button>`;
}

const periodCell = (p) => (p ? `<span class="${cls(p.diff)}" title="${esc(tr(`ETF ${signed(p.annual)}/yr, index ${signed(p.indexAnnual)}/yr, from ${day(p.start)}`, `ETF ${signed(p.annual)}/an, indice ${signed(p.indexAnnual)}/an, depuis le ${day(p.start)}`))}">${esc(signed(p.diff))}</span>` : '<span class="td-note">—</span>');

/** Écart annualisé sur 1/3/5/10 ans et depuis le lancement (replié). */
function periodsHtml(r, rows, { usedTd = {}, canUse = true, open = false } = {}) {
  if (!rows.length) return '';
  const periods = r.periods || [1, 3, 5, 10];
  const withUse = canUse && r.benchmark && rows.length > 1;
  return `<details class="td-more"${open ? ' open' : ''}><summary>${esc(tr('Gap per year over 1, 3, 5, 10 years and since launch', 'Écart par an sur 1, 3, 5, 10 ans et depuis le lancement'))}</summary>
      <div class="table-wrap"><table class="td-table">
        <thead><tr><th>ETF</th>${periods.map((n) => `<th class="num">${esc(periodLabel(n))}</th>`).join('')}<th class="num">${esc(tr('Since launch', 'Lancement'))}</th>${withUse ? '<th></th>' : ''}</tr></thead>
        <tbody>${rows.map((e) => `<tr>
          <td><b>${esc(tickerOf(e))}</b>${e.leverage !== 1 ? ` <span class="td-tag lev">×${e.leverage}</span>` : ''}</td>
          ${periods.map((n) => `<td class="num">${periodCell(e.periods?.[n])}</td>`).join('')}
          <td class="num">${e.own ? `${periodCell(e.own)}<div class="td-note">${esc(day(e.own.start))}</div>` : '—'}</td>
          ${withUse ? `<td class="num">${useBtn(r, e, { usedTd, canUse })}</td>` : ''}
        </tr>`).join('')}</tbody></table></div>
      <p class="td-note">${esc(tr('Each ETF over its own periods, to the last common date. The backtest uses the 5-year gap (else 3 years, else since launch) as a yearly cost.', 'Chaque ETF sur ses propres périodes, jusqu’à la dernière date commune. Le backtest reprend l’écart sur 5 ans (sinon 3 ans, sinon depuis le lancement) comme coût annuel.'))}</p>
    </details>`;
}

/** Année par année, sur la période commune des ETF cochés (replié). */
function yearlyHtml(r) {
  const byId = new Map(r.etfs.map((e) => [e.id, e]));
  const withYears = (r.selection?.rows || []).filter((x) => x.yearly?.length);
  const yearsList = [...new Set(withYears.flatMap((x) => x.yearly.map((y) => y.year)))].sort((a, b) => b - a);
  if (!yearsList.length) return '';
  return `<details class="td-more"><summary>${esc(tr('Year by year', 'Année par année'))}</summary>
      <div class="table-wrap"><table class="td-table"><thead><tr><th>${esc(tr('Year', 'Année'))}</th>${withYears.map((x) => `<th class="num">${esc(tickerOf(byId.get(x.id) || {}))}</th>`).join('')}</tr></thead>
      <tbody>${yearsList.map((y) => `<tr><td>${y}</td>${withYears.map((x) => {
        const v = x.yearly.find((q) => q.year === y);
        return `<td class="num ${v ? cls(v.diff) : ''}">${v ? `${esc(signed(v.diff))}${v.partial ? '*' : ''}` : '—'}</td>`;
      }).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="td-note">${esc(tr('ETF return relative to the index return over the calendar year. * partial year. Measured on market prices, a single year can swing by a few tenths of a point (more on a leveraged ETF): look at several years.', 'Rendement de l’ETF rapporté à celui de l’indice sur l’année civile. * année partielle. Mesurée sur des cours de bourse, une année seule peut varier de quelques dixièmes de point (davantage à levier) : regardez plusieurs années.'))}</p></details>`;
}

/** Période retenue pour l'écart par an d'un ETF (la même que le backtest) : { p, label }. */
function headlinePeriod(e) {
  const p = e?.periods || {};
  if (p[5]) return { p: p[5], label: tr('over 5 years', 'sur 5 ans') };
  if (p[3]) return { p: p[3], label: tr('over 3 years', 'sur 3 ans') };
  if (e?.own?.years >= 1) return { p: e.own, label: tr('since launch', 'depuis le lancement') };
  if (p[1]) return { p: p[1], label: tr('over 1 year', 'sur 1 an') };
  return e?.own ? { p: e.own, label: tr('since launch', 'depuis le lancement') } : null;
}

/** Vue d'un seul ETF (ouverte depuis une ligne) : l'essentiel, le détail replié. */
function focusHtml(r, e, { color, usedTd, canUse, message, error, loading }) {
  const h = headlinePeriod(e);
  const diff = h?.p?.diff;
  const beyond = r.benchmark && Number.isFinite(diff) && Number.isFinite(e.ter) ? diff + e.ter : null;
  const row = (r.selection?.rows || []).find((x) => x.id === e.id);
  const vs = r.benchmark ? benchName(r, e.leverage) : '';
  const hasCurve = row?.grid?.length > 1;
  return `<p class="td-focus-h"><b>${esc(tickerOf(e))}</b> ${esc(vs ? tr(`vs ${vs}`, `face au ${vs}`) : '')} ${loading ? `<span class="td-note td-updating">${esc(tr('Updating…', 'Mise à jour…'))}</span>` : ''}</p>
    ${error ? `<div class="td-err">${esc(error)}</div>` : ''}
    ${message ? `<div class="td-info">${esc(message)}</div>` : ''}
    <div class="td-kpis td-kpis-3" style="--td-c:${esc(color || '')}">
      <div class="td-kpi"><span>${esc(tr('Gap per year', 'Écart par an'))}</span><b class="${cls(diff)}">${esc(signed(diff))}</b><em>${esc(h?.label || '')}</em></div>
      <div class="td-kpi"><span>${esc(tr('Fees', 'Frais'))}</span><b>${esc(pct(e.ter))}</b><em>${esc(tr('per year (TER)', 'par an (TER)'))}</em></div>
      <div class="td-kpi" title="${esc(tr('Gap per year + fees: what the fund lost (or gained) beyond its stated fees.', 'Écart par an + frais : ce que le fonds a perdu (ou gagné) en plus de ses frais affichés.'))}"><span>${esc(tr('Beyond fees', 'Hors frais'))}</span><b class="${cls(beyond)}">${esc(signed(beyond))}</b><em>${esc(beyond === null ? '' : beyond >= 0 ? tr('better than its fees', 'mieux que ses frais') : tr('worse than its fees', 'pire que ses frais'))}</em></div>
    </div>
    ${hasCurve ? `<div class="td-chart"><canvas id="td-chart" aria-label="${esc(tr('Cumulative gap vs the index', 'Écart cumulé face à l’indice'))}"></canvas></div>
      <p class="td-note">${esc(tr(`Cumulative gap since ${day(r.selection.start)}: ${signed(row.gapTotal)} (curve smoothed over a few months).`, `Écart cumulé depuis le ${day(r.selection.start)} : ${signed(row.gapTotal)} (courbe lissée sur quelques mois).`))}</p>` : ''}
    <p class="td-note">${esc(basisNote(r, [e]))}</p>
    ${useBtn(r, e, { usedTd, canUse, block: true })}
    ${yearlyHtml(r)}
    ${periodsHtml(r, [e], { usedTd, canUse: false })}
    ${r.warnings.map((w) => `<p class="td-note">${esc(w)}</p>`).join('')}
    <button type="button" class="td-add-btn" data-td-compare>${esc(tr('Compare with other ETFs of this index', 'Comparer à d’autres ETF de cet indice'))}</button>`;
}

/** Contenu du panneau (sans le conteneur). */
export function trackingHtml(r, { mobile = false, busy = false, error = '', loading = false, usedTd = {}, canUse = true, message = '', picker = null, focusId = null, compare = true } = {}) {
  if (!r) {
    return `${loading ? `<p class="td-note">${esc(tr('Loading price histories…', 'Chargement des historiques de cours…'))}</p>` : ''}${error ? `<div class="td-err">${esc(error)}</div>` : ''}`;
  }
  const sel = new Set(r.selection?.ids || []);
  const color = colors(r.selection?.ids);
  // Ouvert depuis une ligne : l'essentiel pour cet ETF, la comparaison sur demande.
  const focus = focusId ? r.etfs.find((e) => e.id === focusId && !e.error) : null;
  if (focus && !compare && sel.has(focus.id)) return focusHtml(r, focus, { color: color.get(focus.id), usedTd, canUse, message, error, loading });
  const back = focus ? `<button type="button" class="td-link td-back" data-td-focus>${esc(tr(`‹ Only ${tickerOf(focus)}`, `‹ ${tickerOf(focus)} seulement`))}</button>` : '';
  const noFocus = focusId && !focus && !compare ? `<div class="td-info">${esc(tr('No price history for this line: here are the other ETFs of the index.', 'Pas d’historique de cours pour cette ligne : voici les autres ETF de l’indice.'))}</div>` : '';
  // Sans historique de cours : pas de fiche (sauf un ETF que j'ai ajouté, pour pouvoir le retirer). Coté depuis
  // trop peu de temps : fiche grisée, avec la raison.
  const shown = (e) => !e.error || e.extra || Number.isFinite(e.price);
  const featured = r.etfs.filter((e) => e.featured && shown(e));
  const missing = r.etfs.filter((e) => e.featured && !shown(e)).length;
  const intro = r.benchmark && r.leveraged
    ? tr(`Tap ETFs to compare them with the ${benchName(r, r.leveraged.leverage)} daily (rebuilt from the ${r.benchmark.label} net, financing deducted).`, `Touchez les ETF à comparer au ${benchName(r, r.leveraged.leverage)} quotidien (reconstitué à partir du ${r.benchmark.label} net, financement déduit).`)
    : r.benchmark
    ? tr(`Tap ETFs to compare them with the ${r.benchmark.label} net, in euros.`, `Touchez les ETF à comparer au ${r.benchmark.label} net, en euros.`)
    : tr('No series for this index: tap ETFs to compare them with the reference.', 'Pas de série pour cet indice : touchez les ETF à comparer à la référence.');
  const group = (label, list) => (list.length
    ? `<div class="td-group"><div class="td-group-h"><span>${esc(label)}</span><span class="td-c-v">${esc(tr('AUM', 'Encours'))}</span><span class="td-c-v">${esc(tr('Price', 'Part'))}</span><span class="td-c-v">${esc(tr('Fees', 'Frais'))}</span></div><div class="td-cards">${list.map((e) => card(e, { selected: sel.has(e.id), color: color.get(e.id), busy })).join('')}</div></div>`
    : '');
  const pea = featured.filter((e) => e.pea === true);
  const other = featured.filter((e) => e.pea !== true);
  const cards = featured.length
    ? `${group(tr('PEA eligible', 'Éligibles au PEA'), pea)}${group(pea.length ? tr('Not PEA eligible', 'Hors PEA') : tr('ETFs', 'ETF'), other)}`
    : `<p class="td-note">${esc(missing ? tr('No price history for the ETFs of this index yet: add another one below.', 'Pas encore d’historique de cours pour les ETF de cet indice : ajoutez-en un autre ci-dessous.') : tr('No ETF yet: add one below.', 'Aucun ETF pour l’instant : ajoutez-en un ci-dessous.'))}</p>`;
  const addBtn = `<button type="button" class="td-add-btn" data-td-picker aria-expanded="${!!picker?.open}">${esc(picker?.open ? tr('Close', 'Fermer') : tr('+ Add an ETF', '+ Ajouter un ETF'))}</button>`;

  const detailRows = featured.filter((e) => !e.error && !e.reference && (e.own || Object.keys(e.periods || {}).length));
  const periodsTable = periodsHtml(r, detailRows, { usedTd, canUse });
  const yearly = yearlyHtml(r);

  const hasCurve = (r.selection?.rows || []).some((x) => x.grid?.length > 1);
  const chart = hasCurve ? `<div class="td-chart"><canvas id="td-chart" aria-label="${esc(tr('Cumulative gap vs the index over the common period', 'Écart cumulé face à l’indice sur la période commune'))}"></canvas></div>` : '';
  const updating = loading ? `<span class="td-note td-updating">${esc(tr('Updating…', 'Mise à jour…'))}</span>` : '';

  return `${back}${noFocus}
    <p class="td-note">${esc(intro)} ${updating}</p>
    ${r.warnings.map((w) => `<div class="td-warn">${esc(w)}</div>`).join('')}
    ${error ? `<div class="td-err">${esc(error)}</div>` : ''}
    ${message ? `<div class="td-info">${esc(message)}</div>` : ''}
    ${cards}
    ${addBtn}
    ${picker?.open ? pickerHtml(r, picker, { busy, mobile }) : ''}
    <div class="td-compare">
      ${summaryHtml(r, color, { mobile })}
      ${chart}
    </div>
    ${periodsTable}
    ${yearly}`;
}

/** Courbe de l'écart cumulé des ETF cochés, sur leur période commune. */
export function drawTrackingChart(canvas, r) {
  if (!canvas || typeof Chart === 'undefined' || !r?.selection?.rows?.length) return null;
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const color = colors(r.selection.ids);
  const byId = new Map(r.etfs.map((e) => [e.id, e]));
  const rows = r.selection.rows.filter((x) => x.grid?.length > 1);
  const datasets = rows.map((x) => ({
    label: tickerOf(byId.get(x.id) || { label: x.id }),
    // Courbe lissée (moyenne glissante de quelques mois, extrémités exactes) : sans les vaguelettes.
    data: x.grid.map((d, j) => ({ x: Date.parse(`${d}T00:00:00Z`), y: (x.trend || x.gap)[j] })),
    borderColor: color.get(x.id),
    backgroundColor: color.get(x.id),
    borderWidth: 2,
    pointRadius: 0,
    // Sans dépassement : une marche ne doit pas créer de faux creux à côté d'elle.
    cubicInterpolationMode: 'monotone',
  }));
  const xs = datasets.flatMap((d) => d.data.map((p) => p.x));
  const span = (Math.max(...xs) - Math.min(...xs)) / (365.25 * 86400000);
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
        legend: { display: false },
        tooltip: { callbacks: { title: (items) => day(new Date(items[0].parsed.x).toISOString().slice(0, 10)), label: (c) => `${c.dataset.label} : ${signed(c.parsed.y)}` } },
      },
      scales: {
        x: {
          type: 'linear',
          min: Math.min(...xs),
          max: Math.max(...xs),
          ticks: {
            color: muted,
            maxTicksLimit: 6,
            callback: (v) => (span < 2 ? new Date(v).toLocaleDateString(locale(), { month: 'short', year: '2-digit', timeZone: 'UTC' }) : new Date(v).getUTCFullYear()),
          },
          grid: { color: grid },
        },
        y: { ticks: { color: muted, callback: (v) => pct(v, 1) }, grid: { color: (c) => (c.tick?.value === 0 ? muted : grid) } },
      },
    },
  });
}

/**
 * Branche les actions du panneau (site et appli). `st` est son état
 * ({ key, data, selected, picker, busy, error, message, focusId, compare }) ; `render()` redessine,
 * `reload()` recharge.
 */
export function bindTracking(box, { api, st, render, reload, useInBacktest = null, onUse = null }) {
  if (!box) return;
  const k = st.key;
  const call = async (body) => {
    st.busy = true;
    st.error = '';
    render();
    try {
      await api(`/api/indices/${encodeURIComponent(k)}/tracking`, body);
      return true;
    } catch (err) {
      st.error = err.message;
      return false;
    } finally {
      st.busy = false;
    }
  };
  for (const b of box.querySelectorAll('[data-td-toggle]')) {
    b.addEventListener('click', () => {
      const id = b.dataset.tdToggle;
      const cur = st.data?.selection?.ids || [];
      const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
      if (!next.length) return; // au moins un ETF coché
      st.selected = next;
      // Coche visible tout de suite, chiffres à la réponse.
      if (st.data?.selection) st.data.selection = { ...st.data.selection, ids: next };
      reload();
    });
  }
  box.querySelector('[data-td-picker]')?.addEventListener('click', async () => {
    st.picker = { ...(st.picker || {}), open: !st.picker?.open };
    render();
    if (st.picker.open && !st.picker.data && !st.picker.loading) {
      st.picker.loading = true;
      render();
      try {
        st.picker.data = await api(`/api/indices/${encodeURIComponent(k)}/tracking-universe`);
      } catch {
        st.picker.error = true;
      }
      st.picker.loading = false;
      if (st.key === k) render();
    }
  });
  const q = box.querySelector('[data-td-query]');
  // Filtre sur place (sans redessiner : le clavier du téléphone resterait ouvert).
  q?.addEventListener('input', () => {
    st.picker.query = q.value;
    const needle = q.value.trim().toLowerCase();
    let shown = 0;
    for (const li of box.querySelectorAll('[data-td-hay]')) {
      li.hidden = !!needle && !li.dataset.tdHay.includes(needle);
      if (!li.hidden) shown++;
    }
    const none = box.querySelector('[data-td-nohit]');
    if (none) none.hidden = shown > 0;
  });
  const add = async (isin, leverage) => {
    if (await call({ op: 'add', isin, leverage })) {
      st.selected = [...new Set([...(st.data?.selection?.ids || []), isin])];
      st.picker = { ...(st.picker || {}), open: false, query: '' };
      reload();
    } else render();
  };
  for (const b of box.querySelectorAll('[data-td-add-isin]')) b.addEventListener('click', () => add(b.dataset.tdAddIsin, Number(b.dataset.tdAddLev) || 1));
  box.querySelector('[data-td-add]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    add(f.elements['td-isin'].value.trim().toUpperCase(), Number(f.elements['td-lev'].value) || 1);
  });
  for (const b of box.querySelectorAll('[data-td-remove]')) {
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      const isin = b.dataset.tdRemove;
      if (await call({ op: 'remove', isin })) {
        st.selected = (st.data?.selection?.ids || []).filter((x) => x !== isin);
        if (!st.selected.length) st.selected = null;
        reload();
      } else render();
    });
  }
  box.querySelector('[data-td-compare]')?.addEventListener('click', () => {
    st.compare = true;
    render();
  });
  box.querySelector('[data-td-focus]')?.addEventListener('click', () => {
    st.compare = false;
    const cur = st.data?.selection?.ids || [];
    if (st.focusId && !cur.includes(st.focusId)) {
      st.selected = [st.focusId];
      reload();
    } else render();
  });
  for (const b of box.querySelectorAll('[data-td-use]')) {
    b.addEventListener('click', () => {
      const r = st.data;
      const row = r?.etfs.find((x) => x.id === b.dataset.tdUse);
      const td = backtestTd(row);
      if (!row || td === null || !useInBacktest) return;
      useInBacktest(tdKey(r.benchmarkKey || r.indexKey, row.leverage), td);
      st.message = tr(`The backtest now uses ${td.toLocaleString(locale())}${NB}%/yr for ${benchName(r, row.leverage)} (strategy “My target”).`, `Le backtest utilise maintenant ${td.toLocaleString(locale())}${NB}%/an pour ${benchName(r, row.leverage)} (stratégie « Ma cible »).`);
      onUse?.();
      render();
    });
  }
}
