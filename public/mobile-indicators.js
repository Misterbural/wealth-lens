// Panneau du bas « Profil personnel & fiscal » dans Réglages (appli mobile /app).

import {
  deriveProfile,
  HOUSEHOLD_LABELS,
  RISK_PROFILE_LABELS,
  TMI_VALUES,
} from '/patrimoine-indicators.js';
import { esc, euro, refreshSheet, save, srow, state, tr } from '/mobile-core.js';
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
    <div class="field"><label for="prof-safetyNetMonths">${esc(tr('Target safety net (months)', 'Matelas cible (mois)'))}</label><input id="prof-safetyNetMonths" name="prof-safetyNetMonths" type="number" step="1" min="1" max="36" data-prof="safetyNetMonths" value="${p.safetyNetMonths ?? 6}"></div>
    <div class="field"><label for="prof-monthlyEssentialOverride">${esc(tr('Manual essential expenses (€/mo)', 'Dépenses essentielles manuelles (€/mois)'))}</label><input id="prof-monthlyEssentialOverride" name="prof-monthlyEssentialOverride" type="number" step="10" min="0" data-prof="monthlyEssentialOverride" value="${p.monthlyEssentialOverride ?? ''}" placeholder="${esc(tr('Auto from Budget', 'Auto via Budget'))}"></div>`;
}

const NUM_PROF = new Set(['tmi', 'monthlyNetBeforeTax', 'withholdingRatePct', 'safetyNetMonths', 'monthlyEssentialOverride']);

function updateProfileField(field, raw) {
  const prof = (state.data.settings.profile ||= {});
  if (NUM_PROF.has(field)) prof[field] = raw === '' ? null : Number(raw);
  else prof[field] = raw || null;
  save('settings');
}

document.addEventListener('change', (e) => {
  if (e.target.dataset.prof) {
    updateProfileField(e.target.dataset.prof, e.target.value);
    refreshSheet();
  }
});

document.addEventListener('input', (e) => {
  if (e.target.dataset.prof && e.target.tagName !== 'SELECT') {
    updateProfileField(e.target.dataset.prof, e.target.value);
  }
});
