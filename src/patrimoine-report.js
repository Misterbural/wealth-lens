// Bilan mensuel du suivi de patrimoine, envoyé par email au début de chaque mois.
//
// monthlyReport() rassemble les chiffres d'un mois (module pur, testable) ;
// reportEmail() en fait un email HTML (styles en ligne, lisible dans Gmail) et
// sa version texte ; openReports() gère l'envoi (SMTP) et l'historique des envois.
//
// Un bilan par patrimoine, jamais de vue combinée : chaque personne listée dans
// REPORT_PEOPLE reçoit le sien.

import nodemailer from 'nodemailer';

import { goalsOverview } from './patrimoine-goals.js';
import { BENCHMARKS, benchmarkKey, isEquityKey, ledger, monthEnd, performance, perfMovements, positionKey, priceIndex } from './patrimoine-ledger.js';
import { addMonths, allocation, buildCurve, contributionFor, contributionPlan, currentMonth, isMonth, status, totals } from './patrimoine-model.js';
import { parisNow } from './patrimoine-sync.js';

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
/** « octobre 2026 » */
export const monthName = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const monthOnly = (m) => MONTHS[Number(m.slice(5, 7)) - 1];
/** « d'octobre », « de novembre » */
const ofMonth = (m) => (/^[aeiouyéèêàâîôû]/i.test(monthOnly(m)) ? `d’${monthOnly(m)}` : `de ${monthOnly(m)}`);
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const dateFr = (d) => (d ? d.split('-').reverse().join('/') : '—');

/** Indice de comparaison des fonds actions dans le bilan. */
export const REPORT_BENCHMARK = 'msci-world';

/**
 * Chiffres du bilan d'un mois (« AAAA-MM ») pour un patrimoine.
 * data : store.read(id) ; prices : cours enregistrés (store.prices) ; alerts : alertes
 * (alerts.list) ; today : « AAAA-MM-JJ » du calcul.
 */
export function monthlyReport({ data, month, prices = [], alerts = [], budget = null, today = new Date().toISOString().slice(0, 10) }) {
  if (!isMonth(month)) throw new Error(`Mois invalide : « ${month} » (AAAA-MM attendu).`);
  const { positions = [], history = [], movements = [], targets = [], settings = {}, goals = [], todos = [] } = data;
  const prev = addMonths(month, -1);
  const from = monthEnd(prev);
  const end = monthEnd(month);
  const byMonth = new Map(history.map((h) => [h.month, h]));
  const t = totals(positions);

  // Une clôture passée exige un relevé ; la période en cours peut utiliser les positions.
  const cur = byMonth.get(month) || null;
  const before = byMonth.get(prev) || null;
  const yearStart = byMonth.get(`${Number(month.slice(0, 4)) - 1}-12`) || null;
  const live = end >= today;
  const total = cur ? num(cur.total) : live ? t.total : null;
  const invested = cur && num(cur.invested) !== null ? num(cur.invested) : live ? t.invested : null;
  const change = before && total !== null ? total - num(before.total) : null;
  const changePct = change !== null && before && num(before.total) > 0 ? (change / num(before.total)) * 100 : null;
  const ytd = yearStart && total !== null ? total - num(yearStart.total) : null;
  const ytdPct = ytd !== null && yearStart && num(yearStart.total) > 0 ? (ytd / num(yearStart.total)) * 100 : null;

  // Performance des fonds actions suivis dans le journal (ceux qui existaient à la fin du mois),
  // face à l'indice. Enveloppes limitées à leurs supports actuels : lignes vendues ignorées.
  const perfMs = perfMovements(movements, data.accounts);
  const known = [...ledger(perfMs.filter((m) => m.date <= end)).keys()];
  const labels = new Map(perfMs.filter((m) => m.label).map((m) => [positionKey(m), m.label]));
  const equity = known.filter((k) => isEquityKey(positions, k, labels.get(k)));
  const benchPoints = prices.filter((p) => p.key === benchmarkKey(REPORT_BENCHMARK));
  const index = priceIndex(prices);
  const cache = new Map();
  const run = (keys, opts) => (keys.length ? performance({ keys, positions, movements: perfMs, prices: index, cache, end, asOf: today, ...opts }) : null);
  const periods = { month: { from }, ytd: { period: 'ytd' }, all: { period: 'all' } };
  const bench = {};
  for (const [k, opts] of Object.entries(periods)) bench[k] = withMoneyPct(run(equity, { ...opts, benchmark: benchPoints.length ? benchPoints : null }));

  // Fonds actions du mois : un par fonds, toutes enveloppes confondues, classés sur « % argent ».
  const byFund = new Map();
  for (const k of equity) {
    const id = k.slice(k.indexOf('|') + 1);
    if (!byFund.has(id)) byFund.set(id, []);
    byFund.get(id).push(k);
  }
  const funds = [];
  for (const keys of byFund.values()) {
    const p = withMoneyPct(run(keys, { from }));
    if (!p || p.moneyPct === null) continue;
    const pos = positions.find((x) => keys.includes(positionKey(x)));
    funds.push({ name: pos?.label || labels.get(keys[0]) || keys[0], gain: p.gain, pct: p.moneyPct });
  }
  funds.sort((a, b) => b.pct - a.pct || b.gain - a.gain);
  const nTop = Math.min(3, Math.ceil(funds.length / 2));
  const best = funds.slice(0, nTop);
  const worst = funds.slice(nTop).slice(-3).reverse();

  // Écart à la cible.
  const allocRows = (kind) => {
    const a = allocation(positions, targets, kind);
    return a.rows
      .filter((r) => r.targetPct !== null || r.current > 0.5)
      .map((r) => {
        const out = r.max !== null && r.pct > r.max + 1e-9 ? 'max' : r.min !== null && r.pct < r.min - 1e-9 ? 'min' : null;
        return { name: r.name, current: r.current, pct: r.pct, targetPct: r.targetPct, min: r.min, max: r.max, gap: r.gap, gapPts: r.gapPts, out };
      });
  };
  const allocationOut = { classes: allocRows('class'), pockets: allocRows('pocket') };

  // Apport du mois suivant : palier d'apport mensuel (hors primes annuelles), réparti selon les réglages.
  const next = addMonths(month, 1);
  const extra = num(settings.projection?.extraYearly) ?? 0;
  const monthly = Math.max(0, contributionFor(settings, next) - extra / 12);
  const plan = monthly > 0 ? contributionPlan(positions, targets, { amount: monthly, level: 'pocket', ...(settings.contribution || {}) }) : [];

  // Trajectoire : relevé du mois contre la courbe attendue, projection à l'objectif.
  let trajectory = null;
  const proj = settings.projection || {};
  if (cur) {
    const curve = buildCurve(settings, targets, history.filter((h) => h.month <= month));
    const row = curve.rows.find((r) => r.month === month);
    const st = status(curve, proj.goalMonth);
    if (row && row.real !== null) {
      trajectory = {
        real: row.real, theoretical: row.theoretical, gap: row.real - row.theoretical,
        gapPct: row.theoretical ? ((row.real - row.theoretical) / row.theoretical) * 100 : 0,
        goalMonth: st?.goalMonth || null, goalLabel: proj.goalLabel || '', goalProjection: st?.goalProjection ?? null, goalTheoretical: st?.goalTheoretical ?? null,
      };
    }
  }

  // Objectifs, alertes, tâches.
  const goalRows = goalsOverview(goals, positions, proj.returns || {}, currentMonth(new Date(`${today}T12:00:00Z`))).map((g) => ({
    name: g.name, target: g.target, due: g.due, current: g.current, progress: g.progress, projection: g.projection, verdict: g.verdict, level: g.level,
  }));
  const day = (iso) => String(iso || '').slice(0, 10);
  const alertRows = alerts
    .filter((a) => !a.closedAt || (day(a.openedAt) > from && day(a.openedAt) <= end))
    .map((a) => ({ title: a.title, text: a.text, level: a.level, open: !a.closedAt && a.kind !== 'event', openedAt: day(a.openedAt) }));
  // À faire : sans échéance, ou échéance dans le mois où l'email est lu (retards compris).
  const readEnd = monthEnd(today.slice(0, 7));
  const todoRows = todos
    .filter((x) => !x.done && (!x.due || String(x.due).slice(0, 10) <= readEnd))
    .slice(0, 6)
    .map((x) => ({ text: x.text, amount: x.amount, due: x.due ? String(x.due).slice(0, 10) : null, late: !!x.due && String(x.due).slice(0, 10) < today }));

  return {
    person: data.person || null,
    month, prev, from, end, today,
    total, invested, savings: total !== null && invested !== null ? total - invested : null, change, changePct, ytd, ytdPct, fromHistory: !!cur,
    funds: { best, worst, count: funds.length },
    bench, benchmark: { id: REPORT_BENCHMARK, ...BENCHMARKS[REPORT_BENCHMARK], loaded: benchPoints.length > 0 },
    allocation: allocationOut,
    contribution: { month: next, amount: monthly, mode: settings.contribution?.mode || 'split', envelope: settings.contribution?.envelope || '', plan },
    trajectory, goals: goalRows, alerts: alertRows, todos: todoRows,
    budget: budget && budget.count > 0 ? budget : null,
    pricesAt: data.pricesAt || null,
  };
}

/** Ajoute « % argent » à un résultat de performance : plus-value / sommes investies (valeur de départ comprise). */
function withMoneyPct(p) {
  if (!p) return null;
  const base = p.startValue + p.invested;
  const moneyPct = base > 0 ? (p.gain / base) * 100 : null;
  const bench = p.bench ? { ...p.bench, moneyPct: base > 0 ? (p.bench.gain / base) * 100 : null } : null;
  return { ...p, moneyPct, bench };
}

// ------------------------------------------------------------------ email

const minus = (s) => s.replace(/^-/, '−');
const nbsp = (s) => s.replace(/[\u202f\u00a0 ]/g, '\u00a0');
export const eur = (v) => (v === null || v === undefined ? '—' : nbsp(minus(`${Math.round(v).toLocaleString('fr-FR')} €`)));
export const signedEur = (v) => (v === null || v === undefined ? '—' : `${v > 0.5 ? '+' : ''}${eur(v)}`);
export const pct = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : nbsp(minus(`${v.toFixed(d).replace('.', ',')} %`)));
export const signedPct = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${v > 0.05 ? '+' : ''}${pct(v, d)}`);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const C = {
  bg: '#f3f3f9', card: '#ffffff', ink: '#141326', muted: '#767794', line: '#e2e2ee', soft: '#ededf6',
  accent: '#3d3aa0', pos: '#138562', neg: '#d43d45', warn: '#b57a22', bar: '#d4d4f4',
};
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const color = (v) => (v === null || v === undefined || Math.abs(v) < 1e-9 ? C.ink : v > 0 ? C.pos : C.neg);

const h2 = (title, note = '') => `<tr><td style="padding:28px 28px 8px;font-family:${FONT}">
  <div style="font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:${C.muted};font-weight:600">${esc(title)}</div>
  ${note ? `<div style="font-size:13px;color:${C.muted};margin-top:2px">${note}</div>` : ''}</td></tr>`;
const block = (inner) => `<tr><td style="padding:0 28px;font-family:${FONT};font-size:14px;color:${C.ink}">${inner}</td></tr>`;
const table = (rows, head = null, widths = []) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-family:${FONT};font-size:14px;color:${C.ink}">
  ${head ? `<tr>${head.map((x, i) => `<td style="padding:6px 0;font-size:12px;color:${C.muted};border-bottom:1px solid ${C.line};${i ? 'text-align:right;' : ''}${widths[i] ? `width:${widths[i]};` : ''}">${x}</td>`).join('')}</tr>` : ''}
  ${rows.map((r) => `<tr>${r.map((x, i) => `<td style="padding:8px 0;border-bottom:1px solid ${C.line};vertical-align:top;${i ? 'text-align:right;white-space:nowrap;padding-left:12px;' : ''}">${x}</td>`).join('')}</tr>`).join('')}
</table>`;
const colored = (v, text) => `<span style="color:${color(v)};font-weight:600">${text}</span>`;
const small = (s) => `<div style="font-size:12px;color:${C.muted};margin-top:2px">${s}</div>`;
const badge = (text, c) => `<span style="display:inline-block;font-size:11px;font-weight:600;color:${c};border:1px solid ${c};border-radius:10px;padding:0 7px;margin-left:6px;white-space:nowrap">${esc(text)}</span>`;
const bar = (share, c = C.accent) => {
  const w = Math.max(0, Math.min(100, share));
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:4px"><tr>
    <td style="background:${C.line};height:6px;border-radius:3px;padding:0;font-size:0;line-height:0">
      <div style="width:${w.toFixed(1)}%;background:${c};height:6px;border-radius:3px;font-size:0;line-height:0">&nbsp;</div>
    </td></tr></table>`;
};

function heroSection(r) {
  const name = r.person?.name || '';
  return `<tr><td style="padding:28px 28px 4px;font-family:${FONT}">
    <div style="font-size:13px;color:${C.muted}">Bilan mensuel${name ? ` · patrimoine ${esc(/^[aeiouyéè]/i.test(name) ? `d’${name}` : `de ${name}`)}` : ''}</div>
    <div style="font-size:22px;font-weight:700;color:${C.ink};margin-top:2px">Bilan ${esc(ofMonth(r.month))} ${r.month.slice(0, 4)}</div>
  </td></tr>
  <tr><td style="padding:16px 28px 0;font-family:${FONT}">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:${C.soft};border-radius:10px"><tr><td style="padding:18px 20px">
      <div style="font-size:13px;color:${C.muted}">Patrimoine au ${dateFr(r.end)}</div>
      <div style="font-size:32px;font-weight:700;color:${C.ink};margin-top:2px">${eur(r.total)}</div>
      <div style="font-size:15px;margin-top:4px">${r.change === null ? `<span style="color:${C.muted}">${r.total === null ? 'Relevé de clôture absent' : 'Pas de relevé le mois précédent'}</span>` : `${colored(r.change, `${signedEur(r.change)} (${signedPct(r.changePct)})`)} <span style="color:${C.muted}">sur le mois</span>`}</div>
      ${r.ytd !== null ? `<div style="font-size:13px;color:${C.muted};margin-top:4px">Depuis le 1<sup>er</sup> janvier : ${colored(r.ytd, `${signedEur(r.ytd)} (${signedPct(r.ytdPct)})`)}</div>` : ''}
      ${r.fromHistory ? '' : small(r.total === null ? 'Valorisation indisponible pour cette clôture.' : 'Relevé de fin de mois absent : valeur actuelle des positions.')}
    </td></tr></table>
  </td></tr>`;
}

function monthSection(r) {
  const { best, worst, count } = r.funds;
  if (!count) return '';
  const rows = (title, list) => table(list.map((f) => [esc(f.name), colored(f.pct, signedPct(f.pct)), colored(f.gain, signedEur(f.gain))]), [title, 'Mois', 'Gain'], ['', '20%', '22%']);
  let html = rows(best.length > 1 ? `Les ${best.length} plus performants` : 'Le plus performant', best);
  if (worst.length) html += `<div style="height:14px"></div>${rows(worst.length > 1 ? `Les ${worst.length} moins performants` : 'Le moins performant', worst)}`;
  return h2('Le mois en bref', 'Fonds actions sur le mois : plus-value rapportée aux sommes investies, toutes enveloppes confondues') + block(html);
}

function perfSection(r) {
  const b = r.bench;
  if (!b.all && !b.ytd && !b.month) return '';
  const label = r.benchmark.label;
  let html = '';
  if (!r.benchmark.loaded) html += `<div style="color:${C.muted}">Cours de l’indice pas encore chargés : ouvrir l’onglet Performance une fois.</div>`;
  else {
    const own = (p) => (p ? colored(p.moneyPct, signedPct(p.moneyPct)) : '—');
    const idx = (p) => (p?.bench ? signedPct(p.bench.moneyPct) : '—');
    const diff = (p) => (p?.bench ? colored(p.bench.diff, signedEur(p.bench.diff)) : '—');
    html += table([
      ['Fonds actions', own(b.month), own(b.ytd), own(b.all)],
      [`${esc(label)}${small(`ETF ${esc(r.benchmark.symbol)}`)}`, idx(b.month), idx(b.ytd), idx(b.all)],
      [`<strong>Écart en euros</strong>`, diff(b.month), diff(b.ytd), diff(b.all)],
    ], ['', 'Mois', 'Année', 'Origine'], ['', '22%', '22%', '22%']);
    if (b.all) html += small(`Origine : ${dateFr(b.all.start)}.`);
  }
  return h2(`Fonds actions face au ${label}`, 'Mêmes montants aux mêmes dates · plus-value rapportée aux sommes investies, nette de frais') + block(html);
}

function allocationSection(r) {
  const rowsFor = (rows) => {
    const scale = Math.max(1, ...rows.map((x) => Math.max(x.pct, x.targetPct ?? 0, x.max ?? 0)));
    return rows.map((x) => {
    const range = x.min !== null || x.max !== null ? `${x.min === null ? '–' : pct(x.min, 0)} à ${x.max === null ? '–' : pct(x.max, 0)}` : '';
    const outBadge = x.out ? badge(x.out === 'max' ? 'au-dessus de la fourchette' : 'sous la fourchette', C.neg) : '';
    const c = x.out ? C.neg : C.accent;
    return [
      `${esc(x.name)}${outBadge}${bar((x.pct / scale) * 100, c)}${x.targetPct !== null ? bar((x.targetPct / scale) * 100, C.bar) : ''}${range ? small(`fourchette ${range}`) : ''}`,
      `<strong>${pct(x.pct)}</strong>`,
      x.targetPct === null ? '<span style="color:#6b7280">—</span>' : pct(x.targetPct),
      x.gapPts === null ? '' : `<span style="color:${Math.abs(x.gapPts) < 1 ? C.muted : x.out ? C.neg : C.ink}">${signedPct(-x.gapPts).replace('%', 'pt')}</span>`,
    ];
    });
  };
  let html = '';
  const { classes, pockets } = r.allocation;
  if (classes.length) html += table(rowsFor(classes), ['Classes d’actifs', 'Actuel', 'Cible', 'Écart'], ['', '16%', '16%', '16%']);
  if (pockets.length) html += `<div style="height:14px"></div>${table(rowsFor(pockets), ['Poches de la partie actions', 'Actuel', 'Cible', 'Écart'], ['', '16%', '16%', '16%'])}`;
  const c = r.contribution;
  if (c.amount > 0 && c.plan.length) {
    html += `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:16px;background:${C.soft};border-radius:10px"><tr><td style="padding:14px 16px;font-family:${FONT};font-size:14px;color:${C.ink}">
      <div style="font-size:13px;color:${C.muted}">Apport ${esc(ofMonth(c.month))} : ${eur(c.amount)}${c.mode === 'single' ? ' sur la poche la plus en retard' : ' réparti selon les retards'}${c.envelope ? ` (${esc(c.envelope)})` : ''}</div>
      ${c.plan.map((p) => `<div style="margin-top:6px"><strong>${eur(p.amount)}</strong> → ${esc(p.name)}${p.lines.length ? `<span style="color:${C.muted}"> · ${esc(p.lines.slice(0, 2).join(', '))}</span>` : ''}</div>`).join('')}
    </td></tr></table>`;
  }
  if (!html) return '';
  return h2('Écart à la cible', 'Partie investie, hors épargne de précaution · barre pleine : actuel, barre claire : cible') + block(html);
}

function trajectorySection(r) {
  const t = r.trajectory;
  if (!t) return '';
  const ahead = t.gap >= 0;
  let html = `<div>Fin ${esc(monthOnly(r.month))} : <strong>${eur(t.real)}</strong> contre ${eur(t.theoretical)} attendus sur la courbe, soit ${colored(t.gap, `${signedEur(t.gap)} (${signedPct(t.gapPct)})`)} ${ahead ? 'd’avance' : 'de retard'}.</div>`;
  if (t.goalMonth && t.goalProjection !== null) {
    html += `<div style="margin-top:6px">Projection ${t.goalLabel ? `à l’objectif « ${esc(t.goalLabel)} » ` : ''}(${esc(monthName(t.goalMonth))}) : <strong>${eur(t.goalProjection)}</strong>${t.goalTheoretical ? `<span style="color:${C.muted}"> · courbe ${eur(t.goalTheoretical)}</span>` : ''}.</div>`;
  }
  return h2('Trajectoire') + block(html);
}

function goalsSection(r) {
  if (!r.goals.length) return '';
  const lc = { ok: C.pos, warn: C.warn, bad: C.neg };
  const html = table(r.goals.map((g) => [
    `<strong>${esc(g.name)}</strong>${badge(g.verdict, lc[g.level] || C.muted)}${bar(g.progress, lc[g.level] || C.accent)}${small(`${eur(g.current)} sur ${g.target ? eur(g.target) : '—'}${g.due ? ` · échéance ${esc(monthName(g.due))}` : ''}${g.projection !== null && g.projection !== undefined ? ` · projeté ${eur(g.projection)}` : ''}`)}`,
    `<strong>${pct(g.progress, 0)}</strong>`,
  ]));
  return h2('Objectifs') + block(html);
}

function alertsSection(r) {
  if (!r.alerts.length) return h2('Alertes') + block(`<div style="color:${C.muted}">Aucune alerte ce mois-ci.</div>`);
  const html = table(r.alerts.slice(0, 10).map((a) => [
    `<span style="color:${a.level === 'alert' ? C.neg : C.warn}">●</span>&nbsp; <strong>${esc(a.title)}</strong>${a.open ? badge('en cours', a.level === 'alert' ? C.neg : C.warn) : ''}${a.text ? small(esc(a.text)) : ''}`,
    `<span style="color:${C.muted};font-size:12px">${dateFr(a.openedAt).slice(0, 5)}</span>`,
  ]));
  return h2('Alertes', 'Ouvertes pendant le mois ou toujours en cours') + block(html);
}

function todosSection(r) {
  if (!r.todos.length) return '';
  const html = table(r.todos.map((x) => [`☐&nbsp; ${esc(x.text)}${x.due ? small(`${x.late ? 'en retard · ' : ''}pour le ${dateFr(x.due)}`) : ''}`, x.amount ? eur(x.amount) : '']));
  return h2('À faire', 'Sans échéance ou à faire ce mois-ci') + block(html);
}

/**
 * Lien « Ouvrir le suivi » : /app, que l'appli Android intercepte sur le téléphone ; sur
 * ordinateur, le serveur renvoie ce lien vers /patrimoine (voir openLink).
 */
export const OPEN_PARAM = 'depuis';
export function openLink(siteUrl, personId = '') {
  if (!siteUrl) return '';
  return `${siteUrl.replace(/\/$/, '')}/app?${OPEN_PARAM}=bilan${personId ? `&p=${encodeURIComponent(personId)}` : ''}`;
}
/** Navigateur de téléphone ou tablette (User-Agent). */
export const isMobileAgent = (ua = '') => /Android|iPhone|iPad|iPod|Mobile/i.test(ua);

function budgetSection(r) {
  const b = r.budget;
  if (!b) return '';
  const rate = b.savingsRatePct !== null && b.savingsRatePct !== undefined ? ` (${pct(b.savingsRatePct)})` : '';
  let html = table([
    ['Revenus', colored(b.income, eur(b.income))],
    ['Dépenses', eur(b.expense)],
    ['<strong>Épargne nette</strong>', `${colored(b.net, signedEur(b.net))}${rate ? `<span style="color:${C.muted}">${rate}</span>` : ''}`],
  ], null, ['', '40%']);
  if (b.topCategories?.length) {
    html += `<div style="height:12px"></div>${table(
      b.topCategories.slice(0, 5).map((c) => [esc(c.name), eur(c.total), pct(c.pct)]),
      ['Principales dépenses', 'Montant', 'Part'],
      ['', '24%', '18%'],
    )}`;
  }
  return h2('Budget & Épargne', `${b.count} opération${b.count > 1 ? 's' : ''} sur ${monthName(r.month)}`) + block(html);
}

/**
 * Email HTML (styles en ligne, lisible dans Gmail et Apple Mail) + version texte.
 */
export function reportEmail(r, { siteUrl = '' } = {}) {
  const who = r.person?.name ? ` · ${r.person.name}` : '';
  const subject = `Bilan patrimoine ${monthName(r.month)}${who} : ${eur(r.total)}${r.change !== null ? ` (${signedPct(r.changePct)})` : ''}`;
  const pre = `${eur(r.total)} au ${dateFr(r.end)}${r.change !== null ? `, ${signedEur(r.change)} sur le mois` : ''}${r.bench.ytd?.bench ? `. Fonds actions vs ${r.benchmark.label} sur l’année : ${signedEur(r.bench.ytd.bench.diff)}` : ''}.`;
  const link = openLink(siteUrl, r.person?.id);
  const html = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${C.bg}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(pre)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:${C.bg}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;max-width:620px;background:${C.card};border-radius:14px;border:1px solid ${C.line}">
${heroSection(r)}
${monthSection(r)}
${perfSection(r)}
${allocationSection(r)}
${budgetSection(r)}
${trajectorySection(r)}
${goalsSection(r)}
${alertsSection(r)}
${todosSection(r)}
<tr><td style="padding:28px;font-family:${FONT}">
  ${link ? `<a href="${esc(link)}" style="display:inline-block;background:${C.accent};color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:8px">Ouvrir le suivi</a>` : ''}
  <div style="font-size:12px;color:${C.muted};margin-top:16px;line-height:1.5">Patrimoine : relevé de fin de mois. Fonds actions : journal des mouvements, cours enregistrés${r.pricesAt ? ` (derniers cours du ${dateFr(String(r.pricesAt).slice(0, 10))})` : ''}. Bilan calculé le ${dateFr(r.today)}.</div>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
  return { subject, html, text: reportText(r, link) };
}

/** Version texte de l'email (clients sans HTML, aperçu des notifications). */
export function reportText(r, link = '') {
  const L = [];
  L.push(`Bilan ${ofMonth(r.month)} ${r.month.slice(0, 4)}${r.person?.name ? ` — ${r.person.name}` : ''}`, '');
  L.push(`Patrimoine au ${dateFr(r.end)} : ${eur(r.total)}`);
  if (r.change !== null) L.push(`Sur le mois : ${signedEur(r.change)} (${signedPct(r.changePct)})`);
  if (r.ytd !== null) L.push(`Depuis le 1er janvier : ${signedEur(r.ytd)} (${signedPct(r.ytdPct)})`);
  const { best, worst } = r.funds;
  if (best.length) {
    L.push('', 'Le mois en bref (fonds actions)');
    for (const f of best) L.push(`  + ${f.name} : ${signedPct(f.pct)} (${signedEur(f.gain)})`);
    for (const f of worst) L.push(`  − ${f.name} : ${signedPct(f.pct)} (${signedEur(f.gain)})`);
  }
  const b = r.bench;
  if (b.all && r.benchmark.loaded) {
    L.push('', `Fonds actions vs ${r.benchmark.label} (mois / année / origine)`);
    L.push(`  Fonds actions : ${signedPct(b.month?.moneyPct)} / ${signedPct(b.ytd?.moneyPct)} / ${signedPct(b.all?.moneyPct)}`);
    L.push(`  ${r.benchmark.label} : ${signedPct(b.month?.bench?.moneyPct)} / ${signedPct(b.ytd?.bench?.moneyPct)} / ${signedPct(b.all?.bench?.moneyPct)}`);
    L.push(`  Écart : ${signedEur(b.month?.bench?.diff)} / ${signedEur(b.ytd?.bench?.diff)} / ${signedEur(b.all?.bench?.diff)}`);
  }
  const out = [...r.allocation.classes, ...r.allocation.pockets].filter((x) => x.out);
  L.push('', 'Écart à la cible');
  for (const x of r.allocation.pockets.filter((p) => p.targetPct !== null)) L.push(`  ${x.name} : ${pct(x.pct)} (cible ${pct(x.targetPct)})${x.out ? ' — HORS FOURCHETTE' : ''}`);
  if (!out.length) L.push('  Toutes les poches sont dans leur fourchette.');
  if (r.contribution.plan.length) L.push(`  Apport ${ofMonth(r.contribution.month)} : ${r.contribution.plan.map((p) => `${eur(p.amount)} → ${p.name}`).join(', ')}`);
  if (r.budget) {
    const bg = r.budget;
    L.push('', 'Budget & Épargne');
    L.push(`  Revenus : ${eur(bg.income)} · Dépenses : ${eur(bg.expense)} · Épargne nette : ${signedEur(bg.net)}${bg.savingsRatePct !== null && bg.savingsRatePct !== undefined ? ` (${pct(bg.savingsRatePct)})` : ''}`);
    for (const c of (bg.topCategories || []).slice(0, 5)) L.push(`  · ${c.name} : ${eur(c.total)} (${pct(c.pct)})`);
  }
  if (r.trajectory) L.push('', `Trajectoire : ${signedEur(r.trajectory.gap)} (${signedPct(r.trajectory.gapPct)}) par rapport à la courbe attendue.`);
  if (r.goals.length) {
    L.push('', 'Objectifs');
    for (const g of r.goals) L.push(`  ${g.name} : ${pct(g.progress, 0)} (${g.verdict})`);
  }
  L.push('', r.alerts.length ? 'Alertes' : 'Aucune alerte ce mois-ci.');
  for (const a of r.alerts.slice(0, 10)) L.push(`  • ${a.title}${a.open ? ' (en cours)' : ''}`);
  if (r.todos.length) {
    L.push('', 'À faire');
    for (const x of r.todos) L.push(`  ☐ ${x.text}${x.due ? ` (${x.late ? 'en retard, ' : ''}pour le ${dateFr(x.due)})` : ''}`);
  }
  if (link) L.push('', link);
  return L.join('\n');
}

// ------------------------------------------------------------------ envoi

const SCHEMA = `
CREATE TABLE IF NOT EXISTS report_sends (
  person TEXT NOT NULL, month TEXT NOT NULL, sent_at TEXT NOT NULL, recipient TEXT, subject TEXT, PRIMARY KEY (person, month));
`;

/** Heure d'envoi (Paris) et nombre de jours de rattrapage en début de mois. */
export const REPORT_SCHEDULE = { time: '08:00', catchUpDays: 7 };

/**
 * Configuration de l'envoi depuis l'environnement, ou null si l'email n'est pas configuré :
 * REPORT_EMAIL_TO (destinataire), SMTP_USER et SMTP_PASS (compte d'envoi), SMTP_HOST
 * (smtp.gmail.com), SMTP_PORT (465), REPORT_EMAIL_FROM (SMTP_USER), REPORT_PEOPLE (ids séparés par des virgules ; vide = patrimoine
 * affiché par défaut, le premier de la base).
 */
export function mailConfigFromEnv(env = process.env) {
  const to = String(env.REPORT_EMAIL_TO || '').trim();
  const user = String(env.SMTP_USER || '').trim();
  const pass = String(env.SMTP_PASS || '').replace(/\s+/g, '');
  const people = String(env.REPORT_PEOPLE || '').split(',').map((x) => x.trim()).filter(Boolean);
  const publicHost = String(env.PUBLIC_HOSTS || '').split(',')[0].trim();
  const base = { to, people, siteUrl: env.REPORT_SITE_URL || (publicHost ? `https://${publicHost}` : '') };
  if (!to || !user || !pass) return { ...base, configured: false };
  const port = Number(env.SMTP_PORT || 465);
  return {
    ...base,
    configured: true,
    from: String(env.REPORT_EMAIL_FROM || `Suivi de patrimoine <${user}>`),
    smtp: { host: env.SMTP_HOST || 'smtp.gmail.com', port, secure: port === 465, auth: { user, pass } },
  };
}

/**
 * Bilans mensuels d'un store. Options : config (mailConfigFromEnv), getAlerts (alertes),
 * send(message) pour remplacer l'envoi SMTP (tests), beforeBuild(id) pour compléter
 * les cours de l'indice avant le calcul, budgetMonthSummary(id, month), log.
 */
export function openReports(store, { config = mailConfigFromEnv(), getAlerts = null, send = null, beforeBuild = null, budgetMonthSummary = null, log = console.log } = {}) {
  store.db.exec(SCHEMA);
  let transport = null;
  const deliver = send || (async (message) => {
    transport ||= nodemailer.createTransport(config.smtp);
    return transport.sendMail(message);
  });
  const lastTry = new Map();

  async function build(id, month, { now = new Date() } = {}) {
    if (beforeBuild) {
      try {
        await beforeBuild(id);
      } catch (e) {
        log(`bilan ${id} : cours de l’indice non mis à jour (${e.message})`);
      }
    }
    const data = store.read(id);
    const alerts = getAlerts ? (await getAlerts()).list(id, { days: 62, now }) : [];
    const budget = budgetMonthSummary ? await budgetMonthSummary(id, month) : null;
    const report = monthlyReport({ data, month, prices: store.prices(id), alerts, budget, today: parisNow(now).date });
    return { report, ...reportEmail(report, { siteUrl: config.siteUrl }) };
  }

  async function sendReport(id, month, { now = new Date(), record = true } = {}) {
    if (!config.configured && !send) throw new Error('Envoi par email non configuré sur le serveur (REPORT_EMAIL_TO, SMTP_USER, SMTP_PASS).');
    const mail = await build(id, month, { now });
    await deliver({ from: config.from, to: config.to, subject: mail.subject, html: mail.html, text: mail.text });
    if (record) {
      store.db.prepare('INSERT OR REPLACE INTO report_sends (person, month, sent_at, recipient, subject) VALUES (?, ?, ?, ?, ?)')
        .run(id, month, now.toISOString(), config.to, mail.subject);
    }
    return { sent: true, to: config.to, subject: mail.subject };
  }

  // Destinataires du bilan : REPORT_PEOPLE, sinon le patrimoine affiché par défaut.
  const reportPeople = () => (config.people?.length ? config.people : [store.defaultPerson?.() ?? store.people()[0]?.id].filter(Boolean));
  const sentFor = (id, month) => !!store.db.prepare('SELECT 1 FROM report_sends WHERE person = ? AND month = ?').get(id, month);

  /** Email libre (avertissements) à une personne de REPORT_PEOPLE ; false si non configuré. */
  async function sendMessage(id, { subject, text, html }) {
    if ((!config.configured && !send) || !reportPeople().includes(id)) return false;
    await deliver({ from: config.from, to: config.to, subject, html, text });
    return true;
  }

  /** Email d'alerte à l'adresse du bilan, pour tout patrimoine (pas seulement REPORT_PEOPLE) ; false si non configuré. */
  async function sendAlertMessage(id, { subject, text, html }) {
    if (!config.configured && !send) return false;
    await deliver({ from: config.from, to: config.to, subject, html, text });
    return true;
  }

  return {
    build,
    sendMessage,
    sendAlertMessage,
    siteUrl: config.siteUrl,
    send: sendReport,
    sentFor,
    status(id) {
      const rows = store.db.prepare('SELECT month, sent_at, recipient, subject FROM report_sends WHERE person = ? ORDER BY month DESC LIMIT 12').all(id);
      return {
        configured: !!config.configured,
        enabled: reportPeople().includes(id),
        to: config.to || null,
        schedule: REPORT_SCHEDULE,
        sends: rows.map((r) => ({ month: r.month, sentAt: r.sent_at, to: r.recipient, subject: r.subject })),
      };
    },
    /**
     * Passage du planificateur : à partir de 8 h (Paris) les premiers jours du mois, envoie
     * le bilan du mois écoulé à chaque personne de REPORT_PEOPLE, une seule fois. En cas
     * d'échec, nouvel essai une heure plus tard. Renvoie la liste des envois faits.
     */
    async tick(now = new Date()) {
      if (!config.configured && !send) return [];
      const t = parisNow(now);
      const day = Number(t.date.slice(8, 10));
      if (t.time < REPORT_SCHEDULE.time || day > REPORT_SCHEDULE.catchUpDays) return [];
      const month = addMonths(t.month, -1);
      const done = [];
      for (const id of reportPeople()) {
        if (!store.people().some((p) => p.id === id) || sentFor(id, month)) continue;
        const k = `${id}|${month}`;
        if (lastTry.has(k) && now - lastTry.get(k) < 3_600_000) continue;
        lastTry.set(k, now);
        try {
          await sendReport(id, month, { now });
          done.push(`${id}: bilan ${month} envoyé`);
        } catch (e) {
          log(`bilan ${id} ${month} : envoi impossible (${e.message})`);
        }
      }
      return done;
    },
  };
}
