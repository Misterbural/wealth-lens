import './people.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ageFromDate,
  classifyPyramid,
  computeIndicators,
  deriveProfile,
  INSEE_SAVINGS_RATE_PCT,
  resolvePyramidTargets,
  safetyNetAverage,
} from '../src/patrimoine-indicators.js';
import { DEFAULT_SETTINGS, openStore } from '../src/patrimoine-store.js';

test('deriveProfile : âge, net après PAS (0 % accepté, null si incomplet)', () => {
  assert.equal(ageFromDate('1990-06-15', null, '2026-06-14'), 35);
  assert.equal(ageFromDate('1990-06-15', null, '2026-06-15'), 36);
  assert.equal(ageFromDate(null, '1990-06', '2026-06-01'), 36);

  const empty = deriveProfile({}, {}, '2026-11-21');
  assert.equal(empty.monthlyNetIncome, null);
  assert.equal(empty.safetyNetMonths, 6);

  // Sans taux de PAS : ne pas inventer 0 %.
  const noPas = deriveProfile({ monthlyNetBeforeTax: 3000 }, {}, '2026-11-21');
  assert.equal(noPas.monthlyNetIncome, null);

  // PAS = 0 % explicitement saisi : calculé.
  const zeroPas = deriveProfile({ monthlyNetBeforeTax: 2000, withholdingRatePct: 0 }, {}, '2026-11-21');
  assert.equal(zeroPas.monthlyNetIncome, 2000);

  // Fiche de paie standard : 4 000 € net avant impôt, PAS 12,5 % → 3 500 € net disponible.
  const normal = deriveProfile({ birthDate: '1992-03-10', monthlyNetBeforeTax: 4000, withholdingRatePct: 12.5, tmi: 30, household: 'couple', taxParts: 2 }, {}, '2026-11-21');
  assert.equal(normal.age, 34);
  assert.equal(normal.monthlyNetIncome, 3500);
  assert.equal(normal.tmi, 30);
});

test('classifyPyramid : somme exacte du patrimoine et séparation comptes courants / projet / matelas / investissable', () => {
  const positions = [
    { envelope: 'BoursoBank', label: 'Compte courant', assetClass: 'Liquidités', scope: 'securite', value: 2500 },
    { envelope: 'BoursoBank', label: 'Livret A', assetClass: 'Liquidités', scope: 'securite', value: 12000 },
    { envelope: 'BoursoBank', label: 'LDDS Projet', assetClass: 'Liquidités', scope: 'projet', goal: 'voiture', value: 6000 },
    { envelope: 'PEA', label: 'Espèces PEA', assetClass: 'Liquidités', scope: 'invest', value: 1500 },
    { envelope: 'PEA', label: 'MSCI World', assetClass: 'Actions', scope: 'invest', quantity: 100, price: 500, indexKey: 'msci_world' },
    { envelope: 'AV', label: 'Fonds euros', assetClass: 'Fonds euros', scope: 'invest', value: 10000 },
    { envelope: 'AV', label: 'Obligations Euro', assetClass: 'Obligations', scope: 'invest', value: 5000 },
    { envelope: 'Direct', label: 'Corum Origin', assetClass: 'SCPI', scope: 'invest', value: 20000 },
    { envelope: 'Ledger', label: 'Bitcoin', assetClass: 'Crypto', scope: 'invest', value: 5000 },
    { envelope: 'Autre', label: 'Montre', assetClass: 'Autre', scope: 'invest', value: 4000 },
    { envelope: 'PEA', label: 'Ligne vendue', assetClass: 'Actions', scope: 'invest', quantity: 0, price: 100 },
  ];
  const c = classifyPyramid(positions);
  assert.equal(c.total, 116000);
  assert.equal(c.dailyCash, 2500);
  assert.equal(c.projectCash, 6000);
  assert.equal(c.safetyNet, 12000);
  assert.equal(c.realEstate, 20000);
  assert.equal(c.markets, 50000 + 10000 + 5000 + 1500);
  assert.equal(c.crypto, 5000);
  assert.equal(c.alternative, 4000);
  assert.equal(c.dailyCash + c.projectCash + c.safetyNet + c.realEstate + c.markets + c.crypto + c.alternative, c.total);
  assert.equal(c.allocatable, c.total - c.dailyCash - c.projectCash - c.safetyNet);
});

test('computeIndicators : profil vide → score null (jamais 100/100 factice)', () => {
  const positions = [{ envelope: 'Banque', label: 'Compte courant', assetClass: 'Liquidités', scope: 'securite', value: 5000 }];
  const res = computeIndicators({ positions, targets: [], settings: DEFAULT_SETTINGS });
  assert.equal(res.score.global, null);
  assert.equal(res.score.safetyScore, null);
  assert.equal(res.score.allocationScore, null);
  assert.equal(res.savingsRate.inseeRefPct, INSEE_SAVINGS_RATE_PCT);
});

test('computeIndicators : score /100, matelas sur-dimensionné, cibles dérivées et observations objectives', () => {
  const positions = [
    { envelope: 'Banque A', label: 'Compte courant', assetClass: 'Liquidités', scope: 'securite', value: 2000 },
    { envelope: 'Banque A', label: 'Livret A', assetClass: 'Liquidités', scope: 'securite', value: 20000 },
    { envelope: 'PEA', label: 'World x2', assetClass: 'Actions', scope: 'invest', quantity: 600, price: 100, leverage: 2, indexKey: 'msci_world' },
    { envelope: 'Direct', label: 'SCPI', assetClass: 'SCPI', scope: 'invest', value: 20000 },
  ];
  const targets = [
    { kind: 'class', name: 'Actions', pct: 75 },
    { kind: 'class', name: 'SCPI', pct: 25 },
  ];
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.profile.monthlyNetBeforeTax = 4000;
  settings.profile.withholdingRatePct = 10; // net = 3600
  settings.profile.safetyNetMonths = 6;
  settings.profile.monthlyEssentialOverride = 2000; // cible matelas = 12 000 € (couvert à 10 mois = excédent 8 000 €)
  settings.projection.contributions = [{ until: null, monthly: 900 }];

  const res = computeIndicators({ positions, targets, settings, today: '2026-11-21' });
  assert.equal(res.pyramid.targetSource, 'allocation');
  assert.equal(res.safetyNet.targetEur, 12000);
  assert.equal(res.safetyNet.coverageMonths, 10);
  assert.equal(res.score.allocationScore, 100); // 60k / 80k = 75 %, 20k / 80k = 25 %
  assert.ok(res.score.safetyScore < 100 && res.score.safetyScore >= 60);
  assert.ok(res.score.global >= 90 && res.score.global <= 100);
  assert.equal(res.savingsRate.planned.monthlyEffort, 900);
  assert.equal(res.savingsRate.planned.pct, 25);

  const codes = res.observations.map((o) => o.code);
  assert.ok(codes.includes('CUSHION_OVERFUNDED'));
  assert.ok(codes.includes('HIGH_LEVERAGE'));
});

test('resolvePyramidTargets : cibles explicites prioritaires sur les classes', () => {
  const r = resolvePyramidTargets({ pyramid: { targets: { realEstate: 20, markets: 70, crypto: 10, alternative: 0 } } }, [{ kind: 'class', name: 'Actions', pct: 100 }]);
  assert.equal(r.source, 'custom');
  assert.deepEqual(r.targets, { realEstate: 20, markets: 70, crypto: 10, alternative: 0 });
});

test('patrimoine-store : nouveaux réglages par défaut conservés et patchables', async () => {
  const store = await openStore(':memory:');
  try {
    const s = store.read('alice').settings;
    assert.equal(s.budget.cycleStartDay, 1);
    assert.equal(s.profile.safetyNetMonths, 6);
    assert.equal(s.mcp.writeScopes['budget:write'], false);
    store.write('alice', 'settings-patch', { profile: { tmi: 30, monthlyNetBeforeTax: 3500 }, budget: { cycleStartDay: 28 } });
    const after = store.read('alice').settings;
    assert.equal(after.profile.tmi, 30);
    assert.equal(after.profile.safetyNetMonths, 6);
    assert.equal(after.budget.cycleStartDay, 28);
    assert.equal(after.mcp.writeScopes['budget:write'], false);
  } finally {
    store.close();
  }
});

test('matelas de sécurité : dépenses comparées selon le choix (toutes, essentielles, montant fixe)', () => {
  const positions = [{ envelope: 'BoursoBank', label: 'Livret A', assetClass: 'Liquidités', scope: 'securite', value: 12000 }];
  const run = (profile) => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    Object.assign(settings.profile, { safetyNetMonths: 5 }, profile);
    return computeIndicators({
      positions, settings, today: '2026-11-21',
      spendingEstimate: { monthly: 2400, source: 'budget', monthsCount: 6 },
      essentialEstimate: { monthly: 1500, source: 'categories_essential', monthsCount: 6 },
    }).safetyNet;
  };
  const pick = (sn) => [sn.basis, sn.monthlyEssential, sn.coverageMonths, sn.essentialSource];
  assert.deepEqual(pick(run({})), ['all', 2400, 5, 'budget']);
  assert.deepEqual(pick(run({ safetyNetBasis: 'essential' })), ['essential', 1500, 8, 'categories_essential']);
  // Montant saisi avant l'arrivée du choix : il continue de s'appliquer.
  assert.deepEqual(pick(run({ monthlyEssentialOverride: 2000 })), ['manual', 2000, 6, 'manual']);
  // Un choix explicite l'emporte sur un montant resté dans le profil.
  assert.deepEqual(pick(run({ safetyNetBasis: 'all', monthlyEssentialOverride: 2000 })), ['all', 2400, 5, 'budget']);
  assert.deepEqual(pick(run({ safetyNetBasis: 'manual' })), ['manual', null, null, 'none']);
  assert.equal(safetyNetAverage({}), 6);
  assert.equal(safetyNetAverage({ safetyNetAverage: 12 }), 12);
  assert.equal(safetyNetAverage({ safetyNetAverage: 5 }), 6);
});

test('épargne de précaution : la case du compte décide, sans jamais perdre un euro du total', () => {
  const cash = (label, scope, value, precaution = null, extra = {}) => ({ envelope: 'Banque', label, assetClass: 'Liquidités', scope, value, precaution, ...extra });
  const net = (positions) => {
    const c = classifyPyramid(positions);
    assert.equal(c.dailyCash + c.projectCash + c.otherSavings + c.safetyNet + c.realEstate + c.markets + c.crypto + c.alternative, c.total);
    assert.equal(c.allocatable, c.total - c.dailyCash - c.projectCash - c.otherSavings - c.safetyNet);
    return c;
  };
  // Cases jamais touchées : l'épargne du portefeuille Sécurité, pas le compte courant ni le projet.
  const auto = [cash('Livret A', 'securite', 12000), cash('LDDS', 'securite', 5000), cash('Compte courant', 'securite', 2000), cash('Livret voyage', 'projet', 3000)];
  assert.equal(net(auto).safetyNet, 17000);
  // LDDS décoché : seul le Livret A compte, le LDDS reste de l'épargne.
  const only = net(auto.map((p) => (p.label === 'LDDS' ? { ...p, precaution: false } : p)));
  assert.deepEqual([only.safetyNet, only.otherSavings], [12000, 5000]);
  // Tout compte hors long terme peut être coché, fonds euros compris.
  const more = net([cash('Compte courant', 'securite', 2000, true), cash('Livret voyage', 'projet', 3000, true), cash('Fonds euros', 'securite', 4000, true, { assetClass: 'Fonds euros' })]);
  assert.equal(more.safetyNet, 9000);
  // Jamais le portefeuille long terme (il est comparé à la cible).
  assert.equal(net([cash('Espèces PEA', 'invest', 1500, true)]).safetyNet, 0);
});

test('épargne de précaution : la case est enregistrée (cochée, décochée, jamais touchée)', async () => {
  const store = await openStore(':memory:');
  const line = (label, precaution) => ({ label, assetClass: 'Liquidités', scope: 'securite', value: 1, precaution });
  store.write('alice', 'positions', [line('A', true), line('B', false), line('C'), { label: 'ETF', assetClass: 'Actions', value: 1, precaution: true }]);
  assert.deepEqual(store.read('alice').positions.map((p) => p.precaution), [true, false, null, null]);
});
