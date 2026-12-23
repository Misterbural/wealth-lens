// Panneau du bas « Profil personnel & fiscal » dans Réglages (appli mobile /app).

import {
  deriveProfile,
  HOUSEHOLD_LABELS,
  RISK_PROFILE_LABELS,
  SAFETY_AVERAGES,
  safetyNetAverage,
  safetyNetBasis,
  TMI_VALUES,
} from '/patrimoine-indicators.js';
import { edits, esc, euro, hooks, pending, refreshSheet, save, seg, signedEuro, srow, state, tr } from '/mobile-core.js';
import { monthsLabel, safetyAccountsHtml, SAFETY_BASIS_LABELS, safetyBasisNote, safetyGaugeHtml, safetyState } from '/safety-net-ui.js';
import { labelHousehold, labelRiskProfile } from '/i18n-client.js';

export function profileSheet() {
  const p = state.data.settings.profile || {};
  const derived = deriveProfile(p, state.data.settings.rente || {});
  const opt = (list, cur) => `<option value="">${esc(tr('Not set', 'Non renseigné'))}</option>${list.map(([v, l]) => `<option value="${esc(v)}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}`;
  return `<h3>${esc(tr('Personal & tax profile', 'Profil personnel & fiscal'))}</h3>
    <p class="note">${esc(tr('Local fields for tax estimates and financial indicators. Every field is optional.', 'Données locales pour votre situation fiscale et vos revenus. Aucun champ obligatoire.'))}</p>
    <div class="field"><label for="prof-birthDate">${esc(tr('Date of birth', 'Date de naissance'))}</label><input id="prof-birthDate" name="prof-birthDate" type="date" data-prof="birthDate" value="${esc(p.birthDate || '')}"></div>
    <div class="field"><label for="prof-household">${esc(tr('Household status', 'Foyer fiscal'))}</label><select id="prof-household" name="prof-household" data-prof="household">${opt(Object.keys(HOUSEHOLD_LABELS).map((k) => [k, labelHousehold(k)]), p.household)}</select></div>
    <div class="field"><label for="prof-tmi">${esc(tr('Marginal tax rate (%)', 'TMI (%)'))}</label><select id="prof-tmi" name="prof-tmi" data-prof="tmi">${opt(TMI_VALUES.map((v) => [v, `${v}%`]), p.tmi)}</select></div>
    <div class="field"><label for="prof-monthlyNetBeforeTax">${esc(tr('Monthly net before tax (€)', 'Net mensuel avant impôt (€)'))}</label><input id="prof-monthlyNetBeforeTax" name="prof-monthlyNetBeforeTax" type="number" step="10" min="0" data-prof="monthlyNetBeforeTax" value="${p.monthlyNetBeforeTax ?? ''}"></div>
    <div class="field"><label for="prof-withholdingRatePct">${esc(tr('Withholding rate (%)', 'Taux de PAS (%)'))}</label><input id="prof-withholdingRatePct" name="prof-withholdingRatePct" type="number" step="0.1" min="0" max="60" data-prof="withholdingRatePct" value="${p.withholdingRatePct ?? ''}"></div>
    ${derived?.monthlyNetIncome !== null && derived?.monthlyNetIncome !== undefined ? srow(tr('Computed net after tax', 'Net après impôt calculé'), `${euro(derived.monthlyNetIncome, 0)}/${tr('mo', 'mois')}`, 'pos') : ''}
    <div class="field"><label for="prof-riskProfile">${esc(tr('Risk profile', 'Profil de risque'))}</label><select id="prof-riskProfile" name="prof-riskProfile" data-prof="riskProfile">${opt(Object.keys(RISK_PROFILE_LABELS).map((k) => [k, labelRiskProfile(k)]), p.riskProfile)}</select></div>
    <button type="button" class="btn block" data-open="safety">${esc(tr('Safety net', 'Matelas de sécurité'))} ›</button>`;
}

const targetField = (p) => `<div class="field"><label for="prof-safetyNetMonths">${esc(tr('Target (months)', 'Cible (mois)'))}</label><input id="prof-safetyNetMonths" name="prof-safetyNetMonths" type="number" step="1" min="1" max="36" inputmode="numeric" data-prof="safetyNetMonths" value="${p.safetyNetMonths ?? 6}"></div>`;

/** Panneau « Matelas de sécurité » : jauge, montants comparés et réglages (dépenses prises en compte, moyenne, cible). */
export function safetySheet() {
  const p = state.data.settings.profile || {};
  const sn = state.safety;
  const basis = safetyNetBasis(p);
  const known = safetyState(sn) !== 'none';
  return `<h3>${esc(tr('Safety net', 'Matelas de sécurité'))}</h3>
    <div class="sub">${esc(tr('How long your savings would cover your spending with no income at all.', 'Combien de temps votre épargne paierait vos dépenses, sans aucun revenu.'))}</div>
    ${known ? `<div class="td-big"><span class="v">${esc(monthsLabel(sn.coverageMonths))}</span><span class="p muted">${esc(tr(`target ${sn.targetMonths}`, `sur ${sn.targetMonths} visés`))}</span></div>${safetyGaugeHtml(sn)}` : ''}
    ${sn ? srow(esc(tr('Emergency savings', 'Épargne de précaution')), euro(sn.value, 0)) : ''}
    ${known ? srow(esc(tr('Spending per month', 'Dépenses par mois')), euro(sn.monthlyEssential, 0))
      + srow(esc(tr('Target amount', 'Montant visé')), euro(sn.targetEur, 0))
      + srow(esc(sn.gapEur > 0 ? tr('Still missing', 'Il manque') : tr('Above target', 'Au-dessus de la cible')), sn.gapEur > 0 ? euro(sn.gapEur, 0) : signedEuro(-sn.gapEur, 0), sn.gapEur > 0 ? '' : 'pos') : ''}
    <h3 class="sub-h">${esc(tr('Emergency savings accounts', 'Comptes de l’épargne de précaution'))}</h3>
    ${safetyAccountsHtml(state.data.positions, { euro: (v) => euro(v, 0), attr: 'data-sn-acc' })}
    <h3 class="sub-h">${esc(tr('Spending taken into account', 'Dépenses prises en compte'))}</h3>
    ${seg('data-sn-basis', SAFETY_BASIS_LABELS(), basis, `role="group" aria-label="${esc(tr('Spending taken into account', 'Dépenses prises en compte'))}"`)}
    <p class="note flush">${esc(safetyBasisNote(sn, basis))}</p>
    ${basis === 'manual'
      ? `<div class="field"><label for="prof-monthlyEssentialOverride">${esc(tr('Spending per month (€)', 'Dépenses par mois (€)'))}</label><input id="prof-monthlyEssentialOverride" name="prof-monthlyEssentialOverride" type="number" step="10" min="0" inputmode="decimal" data-prof="monthlyEssentialOverride" value="${p.monthlyEssentialOverride ?? ''}"></div>`
      : `<h3 class="sub-h">${esc(tr('Average over', 'Moyenne sur'))}</h3>${seg('data-sn-average', SAFETY_AVERAGES.map((n) => [String(n), esc(monthsLabel(n))]), String(safetyNetAverage(p)), `role="group" aria-label="${esc(tr('Average over', 'Moyenne sur'))}"`)}`}
    ${targetField(p)}`;
}

// Appui en cours, jusqu'au clic qui le suit : redessiner entre les deux ferait perdre ce toucher.
let pressing = false;
document.addEventListener('pointerdown', () => { pressing = true; }, true);
for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => setTimeout(() => { pressing = false; }, 50), true);

/** Redessine le panneau s'il est ouvert, sans couper un appui ni fermer le clavier d'une saisie en cours. */
let sheetTimer = null;
export function refreshSafetySheet() {
  clearTimeout(sheetTimer);
  const sheet = document.querySelector('[data-sn-basis]')?.closest('.sheet');
  if (!sheet) return;
  const field = document.activeElement;
  if (pressing || (field?.matches('input:not([type="checkbox"])') && sheet.contains(field))) sheetTimer = setTimeout(refreshSafetySheet, 150);
  else refreshSheet();
}

/** Après l'enregistrement des réglages : nouveaux chiffres du serveur. */
let safetyTimer = null;
export function reloadSafety() {
  clearTimeout(safetyTimer);
  safetyTimer = setTimeout(() => (pending.size || edits.inFlight > 0 ? reloadSafety() : hooks.loadSafety()), 120);
}

const SAFETY_FIELDS = new Set(['safetyNetMonths', 'monthlyEssentialOverride', 'safetyNetBasis', 'safetyNetAverage']);
const NUM_PROF = new Set(['tmi', 'monthlyNetBeforeTax', 'withholdingRatePct', 'safetyNetMonths', 'safetyNetAverage', 'monthlyEssentialOverride']);

function updateProfileField(field, raw) {
  const prof = (state.data.settings.profile ||= {});
  if (NUM_PROF.has(field)) prof[field] = raw === '' ? null : Number(raw);
  else prof[field] = raw || null;
  save('settings');
  if (SAFETY_FIELDS.has(field)) reloadSafety();
}

document.addEventListener('click', (e) => {
  const el = e.target.closest?.('[data-sn-basis], [data-sn-average]');
  if (!el) return;
  updateProfileField(el.dataset.snBasis ? 'safetyNetBasis' : 'safetyNetAverage', el.dataset.snBasis || el.dataset.snAverage);
  refreshSheet();
});

document.addEventListener('change', (e) => {
  if (e.target.dataset.snAcc !== undefined) {
    state.data.positions[Number(e.target.dataset.snAcc)].precaution = e.target.checked;
    save('positions', 0);
    reloadSafety();
    return;
  }
  if (e.target.dataset.prof) {
    updateProfileField(e.target.dataset.prof, e.target.value);
    // Matelas de sécurité : redessiné au retour des nouveaux chiffres (voir refreshSafetySheet).
    if (!SAFETY_FIELDS.has(e.target.dataset.prof)) refreshSheet();
  }
});

document.addEventListener('input', (e) => {
  if (e.target.dataset.prof && e.target.tagName !== 'SELECT') {
    updateProfileField(e.target.dataset.prof, e.target.value);
  }
});
