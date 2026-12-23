import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCashflowGraph,
  completedCycleRanges,
  cycleRange,
  effectiveBudgetDate,
  envelopeProgress,
  estimateEssentialExpenses,
  estimateMonthlySpending,
  filterByBudgetRange,
  filterTransactions,
  formatDueBadge,
  formatShortDate,
  groupConfirmedRecurring,
  groupUpcomingByDate,
  nextCadenceDate,
  normalizeCategoryName,
  predictNextSalaryDate,
  previousBusinessDay,
  estimateSalaryDate,
  subscriptionCalendar,
  recurringSummary,
  resolveCategoryFilter,
  shiftAnchor,
  spendingByCategory,
  transversalCategoryGroups,
} from '../src/budget-model.js';

const CATS = [
  { id: 1, parentId: null, slug: 'salaire', name: 'Salaire', kind: 'income', essential: false, color: '#16a34a' },
  { id: 2, parentId: null, slug: 'alimentation', name: 'Alimentation', kind: 'expense', essential: true, color: '#ea580c' },
  { id: 3, parentId: 2, slug: 'courses', name: 'Courses', kind: 'expense', essential: true, color: '#ea580c' },
  { id: 4, parentId: 2, slug: 'restaurants', name: 'Restaurants', kind: 'expense', essential: false, color: '#f59e0b' },
  { id: 5, parentId: null, slug: 'logement', name: 'Logement', kind: 'expense', essential: true, color: '#7c3aed' },
  { id: 6, parentId: 5, slug: 'loyer', name: 'Loyer', kind: 'expense', essential: true, color: '#7c3aed' },
  { id: 7, parentId: null, slug: 'virement-interne', name: 'Virement interne', kind: 'transfer', essential: false, color: '#64748b' },
  { id: 8, parentId: null, slug: 'epargne', name: 'Épargne', kind: 'transfer', essential: false, color: '#0284c7' },
  { id: 9, parentId: null, slug: 'investissement', name: 'Investissement', kind: 'transfer', essential: false, color: '#3e5bd8' },
];

test('cycleRange et shiftAnchor gèrent mois civil, cycle de paie (28) et février', () => {
  const civil = cycleRange('2026-02-15', 1, 'cycle', '2026-02-20');
  assert.deepEqual({ from: civil.from, to: civil.to }, { from: '2026-02-01', to: '2026-02-28' });

  // Jour de paie le 28 : le 10 mars est dans le cycle [28 févr. → 27 mars].
  const pay = cycleRange('2026-03-10', 28, 'cycle', '2026-03-15');
  assert.deepEqual({ from: pay.from, to: pay.to }, { from: '2026-02-28', to: '2026-03-27' });

  // Le 28 mars démarre le nouveau cycle [28 mars → 27 avr.].
  const pay2 = cycleRange('2026-03-28', 28, 'cycle', '2026-03-29');
  assert.deepEqual({ from: pay2.from, to: pay2.to }, { from: '2026-03-28', to: '2026-04-27' });

  // Mode année : borné à today sur l'année courante, année entière sinon.
  const yCur = cycleRange('2026-03-15', 1, 'year', '2026-04-10');
  assert.deepEqual({ from: yCur.from, to: yCur.to }, { from: '2026-01-01', to: '2026-04-10' });
  const yPrev = cycleRange('2025-05-01', 1, 'year', '2026-04-10');
  assert.deepEqual({ from: yPrev.from, to: yPrev.to }, { from: '2025-01-01', to: '2025-12-31' });

  // shiftAnchor ne dépasse jamais today.
  assert.equal(shiftAnchor('2026-04-05', +1, 1, 'cycle', '2026-04-10'), '2026-04-10');
  assert.equal(shiftAnchor('2026-04-05', -1, 1, 'cycle', '2026-04-10'), '2026-03-01');

  // completedCycleRanges exclut strictement le cycle en cours.
  const completed = completedCycleRanges('2026-04-10', 1, 3);
  assert.deepEqual(completed.map((r) => [r.from, r.to]), [
    ['2026-03-01', '2026-03-31'],
    ['2026-02-01', '2026-02-28'],
    ['2026-01-01', '2026-01-31'],
  ]);
});

test('spendingByCategory inclut les PDNG (D2), exclut les transferts et les opérations exclues', () => {
  const txs = [
    { id: 1, amount: 3000, categoryId: 1, status: 'BOOK', excluded: false },
    { id: 2, amount: -400, categoryId: 3, status: 'BOOK', excluded: false },
    { id: 3, amount: -50, categoryId: 4, status: 'PDNG', excluded: false }, // compté immédiatement (D2)
    { id: 4, amount: -500, categoryId: 8, status: 'BOOK', excluded: false }, // transfert épargne
    { id: 5, amount: -100, categoryId: 3, status: 'BOOK', excluded: true },  // exclu
    { id: 6, amount: -25, categoryId: null, status: 'BOOK', excluded: false }, // non catégorisé
  ];
  const sp = spendingByCategory({ transactions: txs, categories: CATS });
  assert.equal(sp.totalIncome, 3000);
  assert.equal(sp.totalExpense, 475);
  assert.equal(sp.net, 2525);
  assert.equal(sp.pendingCount, 1);
  assert.equal(sp.pendingExpense, 50);
  assert.equal(sp.uncategorizedCount, 1);
  // Alimentation cumule Courses (400) + Restaurants (50) = 450 sans double comptage.
  assert.equal(sp.groups[0].name, 'Alimentation');
  assert.equal(sp.groups[0].total, 450);
  assert.equal(sp.groups[0].children.length, 2);
});

test('buildCashflowGraph garantit sum(sources) === sum(sinks) et annule un aller-retour livret à 0', () => {
  const accounts = [
    { accountKey: 'bank:1', name: 'Compte Courant', kind: 'CACC' },
    { accountKey: 'bank:2', name: 'Livret A', kind: 'SVGS' },
  ];
  // 1. Scénario normal avec épargne + investissement externe + reste sur comptes courants.
  const txs = [
    { id: 1, accountKey: 'bank:1', amount: 3200, categoryId: 1, status: 'BOOK' },
    { id: 2, accountKey: 'bank:1', amount: -900, categoryId: 6, status: 'BOOK' },
    { id: 3, accountKey: 'bank:1', amount: -450, categoryId: 3, status: 'PDNG' },
    // Virement interne appairé vers Livret A (+500 net) + aller-retour (+200 / -200 = 0 net).
    { id: 4, accountKey: 'bank:1', amount: -500, categoryId: 8, transferPairId: 5, status: 'BOOK' },
    { id: 5, accountKey: 'bank:2', amount: 500, categoryId: 8, transferPairId: 4, status: 'BOOK' },
    { id: 6, accountKey: 'bank:1', amount: -200, categoryId: 8, transferPairId: 7, status: 'BOOK' },
    { id: 7, accountKey: 'bank:2', amount: 200, categoryId: 8, transferPairId: 6, status: 'BOOK' },
    { id: 8, accountKey: 'bank:2', amount: -200, categoryId: 8, transferPairId: 9, status: 'BOOK' },
    { id: 9, accountKey: 'bank:1', amount: 200, categoryId: 8, transferPairId: 8, status: 'BOOK' },
    // Virement externe vers PEA non lié (-400).
    { id: 10, accountKey: 'bank:1', amount: -400, categoryId: 9, transferPairId: null, status: 'BOOK' },
  ];
  const g = buildCashflowGraph({ transactions: txs, categories: CATS, accounts });
  const sumIn = Math.round(g.sources.reduce((s, x) => s + x.value, 0) * 100) / 100;
  const sumOut = Math.round(g.sinks.reduce((s, x) => s + x.value, 0) * 100) / 100;
  assert.equal(sumIn, sumOut);
  assert.equal(g.hubTotal, 3200);
  assert.equal(g.saved, 900); // 500 Livret A + 400 Investissement externe
  assert.equal(g.savedCash, 500);
  assert.equal(g.invested, 400);
  assert.equal(g.unspent, 950); // 3200 - 900 - 450 - 500 - 400
  assert.equal(g.pendingCount, 1);

  // 2. Scénario déficitaire (shortfall puisé sur comptes courants) : toujours conservatif.
  const deficit = buildCashflowGraph({
    transactions: [
      { id: 1, accountKey: 'bank:1', amount: 1000, categoryId: 1, status: 'BOOK' },
      { id: 2, accountKey: 'bank:1', amount: -1400, categoryId: 6, status: 'BOOK' },
    ],
    categories: CATS,
    accounts,
  });
  assert.equal(deficit.shortfall, 400);
  assert.equal(
    deficit.sources.reduce((s, x) => s + x.value, 0),
    deficit.sinks.reduce((s, x) => s + x.value, 0),
  );
});

test('envelopeProgress cumule les sous-catégories sur une enveloppe parente et inclut PDNG', () => {
  const envs = [{ id: 10, categoryId: 2, amount: 500 }]; // Alimentation (parent)
  const txs = [
    { id: 1, amount: -320, categoryId: 3, status: 'BOOK', excluded: false },
    { id: 2, amount: -110, categoryId: 4, status: 'PDNG', excluded: false },
  ];
  const prog = envelopeProgress({
    envelopes: envs,
    transactions: txs,
    categories: CATS,
    range: { from: '2026-04-01', to: '2026-04-30' },
    today: '2026-04-15',
  });
  assert.equal(prog.length, 1);
  assert.equal(prog[0].rollup, true);
  assert.equal(prog[0].spent, 430);
  assert.equal(prog[0].remaining, 70);
  assert.equal(prog[0].pct, 86);
  assert.equal(prog[0].state, 'warn');
  assert.equal(prog[0].cyclePct, 50);
});

test('recurringSummary calcule le coût mensuel, les échéances 30 j, le statut stale et le fil 60 j', () => {
  const res = recurringSummary([
    { id: 1, label: 'Netflix', direction: 'expense', cadence: 'monthly', amount: 15.99, previousAmount: 13.49, priceChangedAt: '2026-04-01', status: 'confirmed', nextDueDate: '2026-04-18', categoryId: 3 },
    { id: 2, label: 'Assurance', direction: 'expense', cadence: 'annual', amount: 240, previousAmount: null, priceChangedAt: null, status: 'confirmed', nextDueDate: '2026-07-01', categoryId: 6 },
    { id: 3, label: 'Ancien abo', direction: 'expense', cadence: 'monthly', amount: 10, previousAmount: null, priceChangedAt: null, status: 'confirmed', nextDueDate: '2026-01-10', categoryId: 3 },
  ], '2026-04-15');

  const byId = new Map(res.items.map((x) => [x.id, x]));
  assert.equal(byId.get(1).runtimeStatus, 'due_soon');
  assert.equal(byId.get(2).runtimeStatus, 'scheduled');
  assert.equal(byId.get(3).runtimeStatus, 'stale');
  // Ancien abo (stale) est exclu du coût mensuel.
  assert.equal(res.monthlyExpense, 35.99);
  assert.equal(res.upcoming.length, 1);
  assert.equal(res.upcoming[0].label, 'Netflix');
  assert.equal(res.activity.length, 1);
  assert.equal(res.activity[0].type, 'price_change');
  assert.equal(nextCadenceDate('2026-01-31', 'monthly'), '2026-02-28');
});

test('recurringSummary totalise les abonnements restant à payer avant le prochain salaire', () => {
  const list = [
    { id: 1, label: 'Netflix', direction: 'expense', cadence: 'monthly', amount: 15.99, status: 'confirmed', nextDueDate: '2026-12-10', categoryId: 3 },
    { id: 2, label: 'Box', direction: 'expense', cadence: 'monthly', amount: 30, status: 'confirmed', nextDueDate: '2026-12-28', categoryId: 6 },
    { id: 3, label: 'Salle', direction: 'expense', cadence: 'weekly', amount: 5, status: 'confirmed', nextDueDate: '2026-12-08', categoryId: 3 },
    { id: 4, label: 'Salaire', direction: 'income', cadence: 'monthly', amount: 2500, status: 'confirmed', nextDueDate: '2026-12-28', categoryId: 1 },
    { id: 5, label: 'Suggestion', direction: 'expense', cadence: 'monthly', amount: 99, status: 'suggested', nextDueDate: '2026-12-09', categoryId: 3 },
  ];
  const res = recurringSummary(list, '2026-12-06', { nextSalary: { date: '2026-12-28', source: 'recurring' } });
  // Netflix (10) + Salle (8, 15, 22) ; la Box du 28 tombe le jour du salaire, donc après.
  assert.deepEqual(res.untilSalary, { date: '2026-12-28', source: 'recurring', expense: 30.99, count: 4 });
  // Sans salaire connu : pas de total.
  assert.equal(recurringSummary(list, '2026-12-06').untilSalary, null);
  // Salaire au-delà de 30 jours : les échéances jusqu'au salaire comptent, sans gonfler l'agenda 30 j.
  const far = recurringSummary(list, '2026-12-01', { nextSalary: { date: '2027-01-02', source: 'transactions' } });
  assert.equal(far.untilSalary.expense, 65.99); // 15,99 + 30 + 4 × 5
  assert.ok(far.upcoming.every((u) => u.date <= '2026-12-31'));
});

test('predictNextSalaryDate privilégie la série Salaire confirmée, sinon le jour de paie habituel des mois précédents', () => {
  const series = [{ status: 'confirmed', direction: 'income', cadence: 'monthly', nextDueDate: '2026-12-27' }];
  const tx = (date, amount = 2500) => ({ date, amount });
  const pick = (r) => r && { date: r.date, source: r.source, day: r.day };
  assert.deepEqual(pick(predictNextSalaryDate({ salarySeries: series, salaryTxs: [tx('2026-11-26')], today: '2026-12-06' })), { date: '2026-12-27', source: 'recurring', day: 27 });
  // Jour habituel = médiane des jours de versement (28, 28, 28, 26 → 28) ; lundi 28 décembre 2026.
  const eliott = [tx('2026-08-28', 4424), tx('2026-09-28', 4270), tx('2026-10-28', 3873), tx('2026-11-26', 3080)];
  const res = predictNextSalaryDate({ salaryTxs: eliott, today: '2026-12-18' });
  assert.deepEqual(pick(res), { date: '2026-12-28', source: 'transactions', day: 28 });
  assert.deepEqual(res.history, ['2026-08-28', '2026-09-28', '2026-10-28', '2026-11-26']);
  // Un jour de paie qui tombe un dimanche avant Noël est ramené au dernier jour ouvré (jeudi 24).
  // Un acompte en milieu de mois ne déplace pas le jour de paie et n'entre pas dans l'historique.
  const acompte = predictNextSalaryDate({ salaryTxs: [tx('2026-11-27'), tx('2026-12-02', 400)], today: '2026-12-06' });
  assert.deepEqual(pick(acompte), { date: '2026-12-24', source: 'transactions', day: 27 });
  assert.deepEqual(acompte.history, ['2026-11-27']);
  // Salaire reçu aujourd'hui : le prochain est le mois suivant.
  assert.deepEqual(pick(predictNextSalaryDate({ salaryTxs: [tx('2026-12-06')], today: '2026-12-06' })), { date: '2027-01-06', source: 'transactions', day: 6 });
  // Date estimée dépassée sans salaire reçu : attendu aujourd'hui.
  assert.equal(predictNextSalaryDate({ salaryTxs: [tx('2026-11-20')], today: '2026-12-22' }).date, '2026-12-22');
  // Aucun salaire récent : pas d'estimation.
  assert.equal(predictNextSalaryDate({ salaryTxs: [tx('2026-09-27')], today: '2026-12-06' }), null);
  assert.equal(previousBusinessDay('2027-05-01'), '2027-04-30');
  assert.equal(previousBusinessDay('2026-04-06'), '2026-04-02'); // lundi de Pâques puis Vendredi saint
  assert.equal(estimateSalaryDate('2027-02', 31), '2027-02-26'); // 28 février 2027 = dimanche
});

test('subscriptionCalendar place les prélèvements, le jour courant et le salaire, et liste les abonnements hors du mois', () => {
  const items = [
    { id: 1, label: 'Engie', direction: 'expense', cadence: 'monthly', amount: 74, status: 'confirmed', runtimeStatus: 'due_soon', lastDate: '2026-11-25', nextDueDate: '2026-12-25', occurrences: 3 },
    { id: 2, label: 'Zwift', direction: 'expense', cadence: 'monthly', amount: 19.99, status: 'confirmed', runtimeStatus: 'scheduled', lastDate: '2026-12-08', nextDueDate: '2027-01-08', occurrences: 4 },
    { id: 3, label: 'Google One', direction: 'expense', cadence: 'annual', amount: 109.99, status: 'confirmed', runtimeStatus: 'scheduled', lastDate: '2026-11-26', nextDueDate: '2027-11-26', occurrences: 4 },
    { id: 4, label: 'Tenue de compte', direction: 'expense', cadence: 'quarterly', amount: 7.65, status: 'confirmed', runtimeStatus: 'scheduled', lastDate: '2026-10-09', nextDueDate: '2027-01-09', occurrences: 1 },
    { id: 5, label: 'Netflix', direction: 'expense', cadence: 'monthly', amount: 14.99, status: 'ignored', runtimeStatus: 'ignored', lastDate: '2026-12-07', nextDueDate: '2027-01-07' },
  ];
  const salary = { next: '2026-12-28', day: 28, history: ['2026-10-28', '2026-11-26'] };
  const cal = subscriptionCalendar({ items, salary, yearMonth: '2026-12', today: '2026-12-18' });
  const cells = cal.weeks.flat();
  // Décembre 2026 commence un mardi : la grille démarre le lundi 30 novembre.
  assert.equal(cells[0].date, '2026-11-30');
  assert.equal(cells.length % 7, 0);
  assert.equal(cells.find((c) => c.isToday).date, '2026-12-18');
  const at = (d) => cells.find((c) => c.date === d);
  assert.deepEqual(at('2026-12-08').items.map((x) => [x.label, x.state]), [['Zwift', 'paid']]);
  assert.deepEqual(at('2026-12-25').items.map((x) => [x.label, x.state]), [['Engie', 'due']]);
  assert.deepEqual(cal.salary, { date: '2026-12-28', state: 'estimated' });
  assert.equal(at('2026-12-28').salary, 'estimated');
  assert.equal(cal.expenseTotal, 93.99);
  assert.equal(cal.remainingExpense, 74);
  // Annuel et trimestriel sans échéance en décembre → liste sous le calendrier ; l'ignoré n'apparaît nulle part.
  assert.deepEqual(cal.offMonth.map((x) => x.id), [4, 3]);

  // Novembre : salaire reçu le 26, prélèvements passés reconstitués (Engie le 25, Google One le 26).
  const nov = subscriptionCalendar({ items, salary, yearMonth: '2026-11', today: '2026-12-18' });
  assert.deepEqual(nov.salary, { date: '2026-11-26', state: 'received' });
  assert.ok(nov.weeks.flat().find((c) => c.date === '2026-11-26').items.some((x) => x.id === 3));
  // Zwift n'a que 4 prélèvements connus : rien avant septembre.
  const aug = subscriptionCalendar({ items, salary, yearMonth: '2026-08', today: '2026-12-18' });
  assert.ok(!aug.weeks.flat().some((c) => c.items.some((x) => x.id === 2)));
  // Janvier : salaire estimé au jour habituel (jeudi 28 janvier 2027), trimestriel de retour dans la grille.
  const jan = subscriptionCalendar({ items, salary, yearMonth: '2027-01', today: '2026-12-18' });
  assert.deepEqual(jan.salary, { date: '2027-01-28', state: 'estimated' });
  assert.ok(!jan.offMonth.some((x) => x.id === 4));
});

test('recurringSummary n’invente pas d’échéance à venir pour une série en retard (late)', () => {
  // Cas exact observé : Zwift mis en pause depuis fin août (nextDueDate 2026-09-30), au 24 nov. 2026.
  // Avant correctif, la boucle avançait 30 sept. → 30 oct. → 30 nov. et projetait 19,99 € dans upcoming et next30Net.
  const res = recurringSummary([
    { id: 1, label: 'Zwift', direction: 'expense', cadence: 'monthly', amount: 19.99, previousAmount: null, priceChangedAt: null, status: 'confirmed', lastDate: '2026-08-31', nextDueDate: '2026-09-30', categoryId: 3 },
    { id: 2, label: 'Orange Fibre', direction: 'expense', cadence: 'monthly', amount: 24.99, previousAmount: null, priceChangedAt: null, status: 'confirmed', lastDate: '2026-10-29', nextDueDate: '2026-11-29', categoryId: 6 },
    { id: 3, label: 'Ancien abo', direction: 'expense', cadence: 'monthly', amount: 9.99, previousAmount: null, priceChangedAt: null, status: 'confirmed', lastDate: '2025-12-10', nextDueDate: '2026-01-10', categoryId: 3 },
  ], '2026-11-24');

  const byId = new Map(res.items.map((x) => [x.id, x]));
  assert.equal(byId.get(1).runtimeStatus, 'late');
  assert.equal(byId.get(2).runtimeStatus, 'due_soon');
  assert.equal(byId.get(3).runtimeStatus, 'stale');

  // Zwift (late) ne doit pas apparaître dans upcoming ni peser dans next30Net.
  assert.deepEqual(res.upcoming.map((u) => [u.label, u.date]), [['Orange Fibre', '2026-11-29']]);
  assert.equal(res.next30Net, -24.99);
  // monthlyExpense garde les confirmées non-stale (cohérent avec le compteur « actives » de l'onglet Abos).
  assert.equal(res.monthlyExpense, 44.98);
});

test('estimateEssentialExpenses exclut le cycle en cours et exige >= 2 cycles complets', () => {
  const txs = [
    // Cycle en cours (avril 2026) : doit être ignoré !
    { id: 1, date: '2026-04-05', amount: -9999, categoryId: 6, status: 'BOOK', excluded: false },
    // Mars 2026 : 1000 € loyer (essentiel) + 400 € courses (essentiel) + 200 € restos (non essentiel)
    { id: 2, date: '2026-03-05', amount: -1000, categoryId: 6, status: 'BOOK', excluded: false },
    { id: 3, date: '2026-03-10', amount: -400, categoryId: 3, status: 'BOOK', excluded: false },
    { id: 4, date: '2026-03-12', amount: -200, categoryId: 4, status: 'BOOK', excluded: false },
    // Février 2026 : 1000 € loyer + 300 € courses
    { id: 5, date: '2026-02-05', amount: -1000, categoryId: 6, status: 'BOOK', excluded: false },
    { id: 6, date: '2026-02-15', amount: -300, categoryId: 3, status: 'BOOK', excluded: false },
  ];
  const est = estimateEssentialExpenses({ transactions: txs, categories: CATS, cycleStartDay: 1, today: '2026-04-10' });
  assert.equal(est.source, 'categories_essential');
  assert.equal(est.monthsCount, 2);
  assert.equal(est.monthly, 1350); // (1400 + 1300) / 2

  // 1 seul cycle complet -> none
  const tooShort = estimateEssentialExpenses({ transactions: txs.slice(0, 4), categories: CATS, cycleStartDay: 1, today: '2026-04-10' });
  assert.equal(tooShort.source, 'none');
  assert.equal(tooShort.monthly, null);
});

test('estimateMonthlySpending : toutes les dépenses, sans épargne ni investissement ni cycle en cours', () => {
  const cats = [
    { id: 1, name: 'Loyer', kind: 'expense', essential: true },
    { id: 2, name: 'Restaurants', kind: 'expense', essential: false },
    { id: 3, name: 'Épargne', kind: 'saving' },
    { id: 4, name: 'Investissement', kind: 'saving' },
    { id: 5, name: 'Virement interne', kind: 'transfer' },
    { id: 6, name: 'Salaire', kind: 'income' },
  ];
  let id = 0;
  const tx = (date, amount, categoryId) => ({ id: ++id, date, amount, categoryId, status: 'BOOK', excluded: false });
  const month = (m, resto) => [
    tx(`${m}-02`, 3000, 6), tx(`${m}-03`, -1000, 1), tx(`${m}-10`, -resto, 2),
    tx(`${m}-11`, 50, 2), // remboursement
    tx(`${m}-12`, -500, 3), tx(`${m}-13`, -700, 4), tx(`${m}-14`, -900, 5),
  ];
  const transactions = [...month('2026-01', 850), ...month('2026-02', 250), ...month('2026-03', 350), ...month('2026-04', 450), tx('2026-05-03', -9999, 2)];
  const args = { transactions, categories: cats, today: '2026-05-10' };
  assert.deepEqual(estimateMonthlySpending(args), { monthly: 1425, source: 'budget', monthsCount: 4 }); // 1 800, 1 200, 1 300, 1 400
  assert.deepEqual(estimateMonthlySpending({ ...args, months: 3 }), { monthly: 1300, source: 'budget', monthsCount: 3 });
  assert.equal(estimateMonthlySpending({ ...args, transactions: month('2026-04', 450) }).monthly, null);
});

test('Lot 1 : catégorie expense bidirectionnelle (Jeux d’argent) — gain net bascule en Entrées, perte nette reste en Dépenses, enveloppe bornée à 0', () => {
  const cats = [
    ...CATS,
    { id: 10, parentId: null, slug: 'jeux-argent', name: 'Jeux d’argent', kind: 'expense', essential: false, color: '#eab308' },
  ];
  const accounts = [{ accountKey: 'bank:1', name: 'Compte Courant', kind: 'CACC' }];

  // 1. Période gagnante : -100 € et +150 € dans jeux-argent (+50 € net) + Salaire 2000 € + Courses -300 €.
  const txsWin = [
    { id: 1, accountKey: 'bank:1', amount: 2000, categoryId: 1, status: 'BOOK', excluded: false },
    { id: 2, accountKey: 'bank:1', amount: -300, categoryId: 3, status: 'BOOK', excluded: false },
    { id: 3, accountKey: 'bank:1', amount: -100, categoryId: 10, status: 'BOOK', excluded: false },
    { id: 4, accountKey: 'bank:1', amount: 150, categoryId: 10, status: 'BOOK', excluded: false },
  ];
  const spWin = spendingByCategory({ transactions: txsWin, categories: cats });
  assert.equal(spWin.totalExpense, 300, 'totalExpense inchangé par un gain net');
  assert.equal(spWin.totalIncome, 2050, 'gain net ajouté à totalIncome');
  assert.equal(spWin.net, 1750);
  assert.equal(spWin.groups.some((g) => g.id === 10), false);
  const incJeux = spWin.incomeGroups.find((g) => g.id === 10);
  assert.ok(incJeux, 'jeux-argent basculé dans incomeGroups avec son id conservé');
  assert.equal(incJeux.total, 50);
  assert.equal(incJeux.netFromExpense, true);

  const flowWin = buildCashflowGraph({ transactions: txsWin, categories: cats, accounts });
  const sumInWin = Math.round(flowWin.sources.reduce((s, x) => s + x.value, 0) * 100) / 100;
  const sumOutWin = Math.round(flowWin.sinks.reduce((s, x) => s + x.value, 0) * 100) / 100;
  assert.equal(sumInWin, sumOutWin, 'invariant sum(sources) === sum(sinks) préservé en gain net');
  const srcJeux = flowWin.sources.find((s) => s.categoryId === 10);
  assert.ok(srcJeux && srcJeux.value === 50 && srcJeux.netFromExpense === true);
  assert.equal(flowWin.sinks.some((s) => s.categoryId === 10), false);
  assert.equal(flowWin.unspent, 1750);

  // Enveloppe sur catégorie en gain net : consommation bornée à 0 € (0 %).
  const envWin = envelopeProgress({
    envelopes: [{ id: 1, categoryId: 10, amount: 100 }],
    transactions: txsWin,
    categories: cats,
    range: { from: '2026-04-01', to: '2026-04-30' },
    today: '2026-04-15',
  });
  assert.equal(envWin[0].spent, 0);
  assert.equal(envWin[0].pct, 0);
  assert.equal(envWin[0].remaining, 100);
  assert.equal(envWin[0].state, 'ok');

  // 2. Période perdante : -150 € et +100 € dans jeux-argent (+50 € dépense nette).
  const txsLose = [
    { id: 1, accountKey: 'bank:1', amount: 2000, categoryId: 1, status: 'BOOK', excluded: false },
    { id: 2, accountKey: 'bank:1', amount: -300, categoryId: 3, status: 'BOOK', excluded: false },
    { id: 3, accountKey: 'bank:1', amount: -150, categoryId: 10, status: 'BOOK', excluded: false },
    { id: 4, accountKey: 'bank:1', amount: 100, categoryId: 10, status: 'BOOK', excluded: false },
  ];
  const spLose = spendingByCategory({ transactions: txsLose, categories: cats });
  assert.equal(spLose.totalExpense, 350);
  assert.equal(spLose.totalIncome, 2000);
  assert.equal(spLose.incomeGroups.some((g) => g.id === 10), false);
  const expJeux = spLose.groups.find((g) => g.id === 10);
  assert.ok(expJeux && expJeux.total === 50);

  const flowLose = buildCashflowGraph({ transactions: txsLose, categories: cats, accounts });
  assert.equal(
    Math.round(flowLose.sources.reduce((s, x) => s + x.value, 0) * 100) / 100,
    Math.round(flowLose.sinks.reduce((s, x) => s + x.value, 0) * 100) / 100,
  );
  assert.ok(flowLose.sinks.find((s) => s.categoryId === 10)?.value === 50);
  assert.equal(flowLose.sources.some((s) => s.categoryId === 10), false);

  // 3. Période neutre : -100 € et +100 € → absente des deux côtés.
  const spZero = spendingByCategory({
    transactions: [
      { id: 1, amount: -100, categoryId: 10, status: 'BOOK', excluded: false },
      { id: 2, amount: 100, categoryId: 10, status: 'BOOK', excluded: false },
    ],
    categories: cats,
  });
  assert.equal(spZero.totalExpense, 0);
  assert.equal(spZero.totalIncome, 0);
  assert.equal(spZero.groups.length, 0);
  assert.equal(spZero.incomeGroups.length, 0);
});

test('Lot 3 : normalizeCategoryName, transversalCategoryGroups et resolveCategoryFilter (homonymes multi-parents)', () => {
  assert.equal(normalizeCategoryName('Assurances'), 'assurance');
  assert.equal(normalizeCategoryName('  Assurance '), 'assurance');
  assert.equal(normalizeCategoryName('Énergie & eau'), 'energie & eau');

  const cats = [
    { id: 5, parentId: null, slug: 'logement', name: 'Logement', kind: 'expense', archived: false },
    { id: 10, parentId: 5, slug: 'assurance-habitation', name: 'Assurances', kind: 'expense', archived: false },
    { id: 11, parentId: 5, slug: 'loyer', name: 'Loyer', kind: 'expense', archived: false },
    { id: 40, parentId: null, slug: 'sport', name: 'Sport', kind: 'expense', archived: false },
    { id: 42, parentId: 40, slug: 'assurance-sport', name: 'Assurance', kind: 'expense', archived: false },
  ];

  const groups = transversalCategoryGroups(cats);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, 'assurance');
  assert.equal(groups[0].label, 'Assurance');
  assert.deepEqual(groups[0].categoryIds, [10, 42]);
  assert.deepEqual(groups[0].parentNames, ['Logement', 'Sport']);

  assert.deepEqual(resolveCategoryFilter(cats, 'Logement'), [5, 10, 11]);
  assert.deepEqual(resolveCategoryFilter(cats, 'Sport'), [40, 42]);
  assert.deepEqual(resolveCategoryFilter(cats, 'Logement > Assurance'), [10]);
  assert.deepEqual(resolveCategoryFilter(cats, 'Sport › Assurance'), [42]);
  assert.deepEqual(resolveCategoryFilter(cats, 'assurance-sport'), [42]);
  assert.deepEqual(resolveCategoryFilter(cats, 'Assurance'), [10, 42]);
});

test('Lot 1 (flowMode gross) : sépare débits et crédits, attache netBalance sur les catégories mixtes, conserve épargne nette et invariant Flux', () => {
  const cats = [
    ...CATS,
    { id: 10, parentId: null, slug: 'jeux-argent', name: 'Jeux d’argent', kind: 'expense', essential: false, color: '#eab308' },
  ];
  const accounts = [{ accountKey: 'bank:1', name: 'Compte Courant', kind: 'CACC' }];

  // 1. Catégorie expense gagnante (-100 € & +150 €) + Salaire 2000 € + Courses -300 € + transfert ignoré + exclu ignoré.
  const txsWin = [
    { id: 1, accountKey: 'bank:1', amount: 2000, categoryId: 1, status: 'BOOK', excluded: false },
    { id: 2, accountKey: 'bank:1', amount: -300, categoryId: 3, status: 'BOOK', excluded: false },
    { id: 3, accountKey: 'bank:1', amount: -100, categoryId: 10, status: 'BOOK', excluded: false },
    { id: 4, accountKey: 'bank:1', amount: 150, categoryId: 10, status: 'BOOK', excluded: false },
    { id: 5, accountKey: 'bank:1', amount: -500, categoryId: 8, status: 'BOOK', excluded: false }, // transfert épargne
    { id: 6, accountKey: 'bank:1', amount: -99, categoryId: 10, status: 'BOOK', excluded: true },  // exclu
  ];
  const spNet = spendingByCategory({ transactions: txsWin, categories: cats, flowMode: 'net' });
  const spGross = spendingByCategory({ transactions: txsWin, categories: cats, flowMode: 'gross' });

  assert.equal(spGross.totalExpense, 400);
  assert.equal(spGross.totalIncome, 2150);
  assert.equal(spGross.net, spNet.net, 'totalIncome - totalExpense strictement identique entre net et gross');

  const expJeux = spGross.groups.find((g) => g.id === 10);
  const incJeux = spGross.incomeGroups.find((g) => g.id === 10);
  assert.ok(expJeux && expJeux.total === 100 && expJeux.netBalance === 50);
  assert.ok(incJeux && incJeux.total === 150 && incJeux.netBalance === 50);
  // Catégories non mixtes n'ont pas netBalance.
  assert.equal(spGross.groups.find((g) => g.id === 2).netBalance, undefined);
  assert.equal(spGross.incomeGroups.find((g) => g.id === 1).netBalance, undefined);

  const flowGross = buildCashflowGraph({ transactions: txsWin, categories: cats, accounts, flowMode: 'gross' });
  const sumIn = Math.round(flowGross.sources.reduce((s, x) => s + x.value, 0) * 100) / 100;
  const sumOut = Math.round(flowGross.sinks.reduce((s, x) => s + x.value, 0) * 100) / 100;
  assert.equal(sumIn, sumOut, 'sum(sources) === sum(sinks) garanti en mode gross');
  assert.equal(flowGross.sources.find((s) => s.categoryId === 10)?.value, 150);
  assert.equal(flowGross.sinks.find((s) => s.categoryId === 10)?.value, 100);

  // 2. Rollup parent/enfant mixte (Alimentation : Courses -100 & +120, Restaurants -50 → E=150, I=120, netBalance=-30).
  const txsParent = [
    { id: 1, amount: -100, categoryId: 3, status: 'BOOK', excluded: false },
    { id: 2, amount: 120, categoryId: 3, status: 'BOOK', excluded: false },
    { id: 3, amount: -50, categoryId: 4, status: 'BOOK', excluded: false },
  ];
  const spParentNet = spendingByCategory({ transactions: txsParent, categories: cats, flowMode: 'net' });
  const spParentGross = spendingByCategory({ transactions: txsParent, categories: cats, flowMode: 'gross' });
  assert.equal(spParentGross.net, spParentNet.net);
  assert.equal(spParentGross.groups.find((g) => g.id === 2)?.total, 150);
  assert.equal(spParentGross.incomeGroups.find((g) => g.id === 2)?.total, 120);
  assert.equal(spParentGross.groups.find((g) => g.id === 2)?.netBalance, -30);
  assert.equal(spParentGross.incomeGroups.find((g) => g.id === 2)?.netBalance, -30);

  // 3. Catégorie mixte neutre (-100 € & +100 €) : visible des deux côtés avec netBalance === 0 en mode gross.
  const spZeroGross = spendingByCategory({
    transactions: [
      { id: 1, amount: -100, categoryId: 10, status: 'BOOK', excluded: false },
      { id: 2, amount: 100, categoryId: 10, status: 'BOOK', excluded: false },
    ],
    categories: cats,
    flowMode: 'gross',
  });
  assert.equal(spZeroGross.totalExpense, 100);
  assert.equal(spZeroGross.totalIncome, 100);
  assert.equal(spZeroGross.net, 0);
  assert.equal(spZeroGross.groups[0].netBalance, 0);
  assert.equal(spZeroGross.incomeGroups[0].netBalance, 0);
});

test('Lot 2 : effectiveBudgetDate et filterByBudgetRange gèrent le report du salaire de fin de mois', () => {
  const cats = [
    ...CATS,
    { id: 10, parentId: null, slug: 'jeux-argent', name: 'Jeux d’argent', kind: 'expense', essential: false, color: '#eab308' },
  ];
  const catById = new Map(cats.map((c) => [c.id, c]));

  const salOct28 = { id: 1, date: '2026-10-28', amount: 3000, categoryId: 1 };
  const salDec28 = { id: 2, date: '2026-12-28', amount: 3000, categoryId: 1 };
  const salNov15 = { id: 3, date: '2026-11-15', amount: 500, categoryId: 1 };
  const salDebit = { id: 4, date: '2026-10-28', amount: -100, categoryId: 1 };
  const jeuxOct28 = { id: 5, date: '2026-10-28', amount: 150, categoryId: 10 };
  const salSep28 = { id: 6, date: '2026-09-28', amount: 2900, categoryId: 1 };

  // Désactivé (0) ou hors bornes (< 20 / > 28) : date inchangée.
  assert.equal(effectiveBudgetDate(salOct28, catById, 0), '2026-10-28');
  assert.equal(effectiveBudgetDate(salOct28, catById, 19), '2026-10-28');
  assert.equal(effectiveBudgetDate(salOct28, catById, 29), '2026-10-28');

  // Actif à partir du 25 :
  assert.equal(effectiveBudgetDate(salOct28, catById, 25), '2026-11-01');
  assert.equal(effectiveBudgetDate({ ...salOct28, date: '2026-10-25' }, catById, 25), '2026-11-01');
  assert.equal(effectiveBudgetDate({ ...salOct28, date: '2026-10-24' }, catById, 25), '2026-10-24');
  assert.equal(effectiveBudgetDate(salDec28, catById, 25), '2027-01-01', 'passage d’année correct');
  assert.equal(effectiveBudgetDate(salNov15, catById, 25), '2026-11-15', 'salaire avant le 25 non reporté');
  assert.equal(effectiveBudgetDate(salDebit, catById, 25), '2026-10-28', 'débit non reporté');
  assert.equal(effectiveBudgetDate(jeuxOct28, catById, 25), '2026-10-28', 'catégorie hors salaire non reportée');
  assert.equal(salOct28.date, '2026-10-28', 'date bancaire source jamais mutée');

  // filterByBudgetRange sur octobre et novembre 2026.
  const all = [salSep28, salOct28, jeuxOct28, salNov15, salDec28];
  const oct = filterByBudgetRange(all, { from: '2026-10-01', to: '2026-10-31', catById, salaryCarryoverDay: 25 });
  assert.deepEqual(oct.map((t) => t.id), [6, 5]);
  assert.equal(oct[0].budgetDate, '2026-10-01');
  assert.equal(oct[0].date, '2026-09-28');
  assert.equal(oct[1].budgetDate, undefined);

  const nov = filterByBudgetRange(all, { from: '2026-11-01', to: '2026-11-30', catById, salaryCarryoverDay: 25 });
  assert.deepEqual(nov.map((t) => t.id), [1, 3]);
  assert.equal(nov[0].budgetDate, '2026-11-01');
  assert.equal(nov[0].date, '2026-10-28');
  assert.equal(nov[1].budgetDate, undefined);
});

test('filterTransactions reproduit exactement les filtres serveur (parent, transversal, recherche, abo, statut, à trier, exclues)', () => {
  const txs = [
    { id: 1, accountKey: 'bank:1', categoryId: 3, status: 'BOOK', recurringConfirmed: false, excluded: false, merchantLabel: 'Carrefour Market', counterparty: null, description: 'CB CARREFOUR', note: null },
    { id: 2, accountKey: 'bank:1', categoryId: 4, status: 'PDNG', recurringConfirmed: false, excluded: false, merchantLabel: 'Bistrot Léon', counterparty: null, description: null, note: 'déjeuner équipe' },
    { id: 3, accountKey: 'bank:1', categoryId: 6, status: 'BOOK', recurringConfirmed: true, excluded: false, merchantLabel: 'Loyer Appart', counterparty: 'SCI Immo', description: null, note: null },
    { id: 4, accountKey: 'manual:2', categoryId: null, status: 'BOOK', recurringConfirmed: false, excluded: false, merchantLabel: 'Café Inconnu', counterparty: null, description: null, note: null },
    { id: 5, accountKey: 'bank:1', categoryId: 3, status: 'BOOK', recurringConfirmed: false, excluded: true, merchantLabel: 'Achat Exclu', counterparty: null, description: null, note: null },
  ];

  // Par défaut : exclues masquées.
  assert.deepEqual(filterTransactions(txs, {}, CATS).items.map((t) => t.id), [1, 2, 3, 4]);
  assert.deepEqual(filterTransactions(txs, { includeExcluded: true }, CATS).items.map((t) => t.id), [1, 2, 3, 4, 5]);

  // Catégorie parente « Alimentation » (id 2) → inclut enfants Courses (3) + Restaurants (4), hors exclues.
  assert.deepEqual(filterTransactions(txs, { categoryId: '2' }, CATS).items.map((t) => t.id), [1, 2]);

  // Groupe transversal ids:3,6 → Courses + Loyer.
  assert.deepEqual(filterTransactions(txs, { categoryId: 'ids:3,6' }, CATS).items.map((t) => t.id), [1, 3]);

  // Recherche insensible à la casse dans merchantLabel, counterparty, description, note.
  assert.deepEqual(filterTransactions(txs, { search: 'ÉQUIPE' }, CATS).items.map((t) => t.id), [2]);
  assert.deepEqual(filterTransactions(txs, { search: 'sci immo' }, CATS).items.map((t) => t.id), [3]);

  // Statut, compte, abonnements uniquement, à trier.
  assert.deepEqual(filterTransactions(txs, { status: 'PDNG' }, CATS).items.map((t) => t.id), [2]);
  assert.deepEqual(filterTransactions(txs, { accountKey: 'manual:2' }, CATS).items.map((t) => t.id), [4]);
  assert.deepEqual(filterTransactions(txs, { recurringOnly: true }, CATS).items.map((t) => t.id), [3]);
  assert.deepEqual(filterTransactions(txs, { uncategorized: true }, CATS).items.map((t) => t.id), [4]);

  // Pagination (total conservé, items découpés).
  const page = filterTransactions(txs, { limit: 2, offset: 1 }, CATS);
  assert.equal(page.total, 4);
  assert.deepEqual(page.items.map((t) => t.id), [2, 3]);
});

test('formatShortDate et formatDueBadge gèrent date courte sans année superflue, compte à rebours et retards', () => {
  const today = '2026-11-24';

  // English default: same year or within 6 months omits year; beyond includes year.
  assert.equal(formatShortDate('2026-11-26', today), '26 Nov');
  assert.equal(formatShortDate('2026-12-02', today), '2 Dec');
  assert.equal(formatShortDate('2027-01-15', today), '15 Jan');
  assert.equal(formatShortDate('2027-10-15', today), '15 Oct 2027');
  assert.equal(formatShortDate('2025-12-10', today), '10 Dec 2025');
  assert.equal(formatShortDate('', today), '—');

  // Explicit French locale.
  assert.equal(formatShortDate('2026-12-02', today, 'fr'), '2 déc.');
  assert.equal(formatDueBadge('2026-11-26', 'due_soon', today, 'fr').desktopCountdown, 'dans 2 j');

  // Overdue.
  const late = formatDueBadge('2026-09-30', 'late', today);
  assert.equal(late.tone, 'neg');
  assert.equal(late.delta, -55);
  assert.equal(late.text, 'Overdue · 30 Sep');
  assert.equal(late.desktopCountdown, '55d overdue');
  assert.equal(late.relativeLong, '55 days overdue');
  assert.equal(late.fullDate, '30 Sep 2026');

  // Today & Tomorrow.
  const d0 = formatDueBadge('2026-11-24', 'due_soon', today);
  assert.equal(d0.tone, 'warn');
  assert.equal(d0.text, 'Today');
  assert.equal(d0.desktopCountdown, 'Today');

  const d1 = formatDueBadge('2026-11-25', 'due_soon', today);
  assert.equal(d1.tone, 'warn');
  assert.equal(d1.text, 'Tomorrow');
  assert.equal(d1.desktopCountdown, 'Tomorrow');

  // 2 to 7 days.
  const d2 = formatDueBadge('2026-11-26', 'due_soon', today);
  assert.equal(d2.tone, 'warn');
  assert.equal(d2.text, '26 Nov · D-2');
  assert.equal(d2.desktopCountdown, 'in 2d');
  assert.equal(d2.relativeLong, 'in 2 days');

  const d7 = formatDueBadge('2026-12-01', 'due_soon', today);
  assert.equal(d7.tone, 'warn');
  assert.equal(d7.text, '1 Dec · D-7');

  // > 7 days.
  const d8 = formatDueBadge('2026-12-02', 'scheduled', today);
  assert.equal(d8.tone, 'muted');
  assert.equal(d8.text, '2 Dec');
  assert.equal(d8.desktopCountdown, 'D-8');

  // Far future (> 6 months).
  const far = formatDueBadge('2027-10-15', 'scheduled', today);
  assert.equal(far.tone, 'muted');
  assert.equal(far.text, '15 Oct 2027');

  // Stale (inactive): neutral style, no red pill.
  const stale = formatDueBadge('2026-01-10', 'stale', today);
  assert.equal(stale.tone, 'muted');
  assert.equal(stale.text, 'Inactive · 10 Jan');
  assert.equal(stale.desktopCountdown, '');
});

test('groupConfirmedRecurring regroupe chronologiquement (Overdue, Next 7 days, mois) avec sous-totaux', () => {
  const today = '2026-11-24';
  const items = [
    { id: 1, label: 'OVHcloud', direction: 'expense', amount: 12.99, nextDueDate: '2026-12-02', runtimeStatus: 'scheduled' },
    { id: 2, label: 'Engie', direction: 'expense', amount: 74, nextDueDate: '2026-11-26', runtimeStatus: 'due_soon' },
    { id: 3, label: 'Zwift', direction: 'expense', amount: 19.99, nextDueDate: '2026-09-30', runtimeStatus: 'late' },
    { id: 4, label: 'Orange Fibre', direction: 'expense', amount: 24.99, nextDueDate: '2026-11-29', runtimeStatus: 'due_soon' },
    { id: 5, label: 'YouTube abo', direction: 'expense', amount: 0.99, nextDueDate: '2026-11-29', runtimeStatus: 'due_soon' },
    { id: 6, label: 'Assurance auto', direction: 'expense', amount: 180, nextDueDate: '2027-01-15', runtimeStatus: 'scheduled' },
    { id: 7, label: 'Ancien abo', direction: 'expense', amount: 9.99, nextDueDate: '2026-01-10', runtimeStatus: 'stale' },
  ];

  const groups = groupConfirmedRecurring(items, today);
  assert.deepEqual(groups.map((g) => g.label), ['Overdue', 'Next 7 days', 'December 2026', 'January 2027', 'Inactive']);
  assert.equal(groups[0].expenseTotal, 19.99);
  assert.deepEqual(groups[0].items.map((x) => x.label), ['Zwift']);

  assert.equal(groups[1].expenseTotal, 99.98);
  assert.deepEqual(groups[1].items.map((x) => x.label), ['Engie', 'Orange Fibre', 'YouTube abo']);

  assert.equal(groups[2].expenseTotal, 12.99);
  assert.equal(groups[3].expenseTotal, 180);
  assert.equal(groups[4].expenseTotal, 9.99);

  // Explicit French locale.
  const frGroups = groupConfirmedRecurring(items, today, 'fr');
  assert.deepEqual(frGroups.map((g) => g.label), ['En retard', '7 prochains jours', 'Décembre 2026', 'Janvier 2027', 'Inactifs']);

  // Empty groups omitted.
  const onlySoon = groupConfirmedRecurring([items[1]], today);
  assert.deepEqual(onlySoon.map((g) => g.label), ['Next 7 days']);
});

test('groupUpcomingByDate cumule les échéances par date chronologique', () => {
  const today = '2026-11-24';
  const days = groupUpcomingByDate([
    { id: 4, label: 'Orange Fibre', date: '2026-11-29', amount: 24.99, direction: 'expense', categoryId: 10 },
    { id: 5, label: 'YouTube', date: '2026-11-29', amount: 0.99, direction: 'expense', categoryId: 11 },
    { id: 2, label: 'Engie', date: '2026-11-26', amount: 74, direction: 'expense', categoryId: 12 },
  ], today);

  assert.equal(days.length, 2);
  assert.equal(days[0].date, '2026-11-26');
  assert.equal(days[0].shortDate, '26 Nov');
  assert.equal(days[0].expenseTotal, 74);
  assert.equal(days[0].badge.desktopCountdown, 'in 2d');

  assert.equal(days[1].date, '2026-11-29');
  assert.equal(days[1].shortDate, '29 Nov');
  assert.equal(days[1].expenseTotal, 25.98);
  assert.deepEqual(days[1].items.map((x) => x.label), ['Orange Fibre', 'YouTube']);
});


test('buildCashflowGraph sépare épargne (livrets) et investissement, y compris sur un compte lié', () => {
  const accounts = [
    { accountKey: 'bank:1', name: 'Compte Courant', kind: 'CACC' },
    { accountKey: 'bank:2', name: 'Livret A', kind: 'SVGS' },
    { accountKey: 'bank:3', name: 'Espèces PEA épargne', kind: 'SVGS' },
  ];
  const txs = [
    { id: 1, accountKey: 'bank:1', amount: 3000, categoryId: 1, status: 'BOOK' },
    { id: 2, accountKey: 'bank:1', amount: -300, categoryId: 8, transferPairId: 3, status: 'BOOK' },
    { id: 3, accountKey: 'bank:2', amount: 300, categoryId: 8, transferPairId: 2, status: 'BOOK' },
    { id: 4, accountKey: 'bank:1', amount: -700, categoryId: 9, transferPairId: 5, status: 'BOOK' },
    { id: 5, accountKey: 'bank:3', amount: 700, categoryId: 9, transferPairId: 4, status: 'BOOK' },
    // Versements externes non appairés : livret non lié et assurance-vie.
    { id: 6, accountKey: 'bank:1', amount: -150, categoryId: 8, status: 'BOOK' },
    { id: 7, accountKey: 'bank:1', amount: -500, categoryId: 9, status: 'BOOK' },
  ];
  const g = buildCashflowGraph({ transactions: txs, categories: CATS, accounts });
  assert.equal(g.savedCash, 450);
  assert.equal(g.invested, 1200);
  assert.equal(g.saved, 1650);
  assert.equal(g.unspent, 1350);
  const pea = g.sinks.find((x) => x.key === 'save:bank:3');
  assert.equal(pea.kind, 'investment');
  assert.equal(g.sinks.find((x) => x.key === 'save:bank:2').kind, 'savings');
  const sumIn = Math.round(g.sources.reduce((s, x) => s + x.value, 0) * 100) / 100;
  const sumOut = Math.round(g.sinks.reduce((s, x) => s + x.value, 0) * 100) / 100;
  assert.equal(sumIn, sumOut);
});

test('buildCashflowGraph : épargne et investissement en net (arbitrage CTO → AV, livret versé/retiré)', () => {
  const accounts = [{ accountKey: 'bank:1', name: 'Compte Courant', kind: 'CACC' }];
  const tx = (id, amount, categoryId) => ({ id, accountKey: 'bank:1', amount, categoryId, status: 'BOOK' });
  // Novembre type : ventes CTO rapatriées (+), versements AV / PEA (−), livrets versés et retirés.
  const txs = [
    tx(1, 4000, 1),
    tx(2, -1500, 6),
    tx(3, 17952.38, 9), // vente CTO rapatriée
    tx(4, 8719.02, 9), // vente CTO rapatriée
    tx(5, -10000, 9), // versement AV
    tx(6, -11500, 9), // versement AV
    tx(7, -500, 9), // versement PEA
    tx(8, -400, 8), // LDDS
    tx(9, 650, 8), // retrait LDDS
    tx(10, -300, 8),
  ];
  const g = buildCashflowGraph({ transactions: txs, categories: CATS, accounts });
  assert.equal(g.invested, -4671.4); // 22 000 versés − 26 671,40 rapatriés
  assert.equal(g.disinvested, 4671.4);
  assert.equal(g.savedCash, 50); // 700 versés − 650 retirés
  assert.equal(g.withdrawn, 0);
  assert.equal(g.saved, round(g.savedCash + g.invested));
  assert.ok(g.sources.some((s) => s.kind === 'disinvestment' && s.value === 4671.4));
  assert.ok(!g.sinks.some((s) => s.kind === 'investment'));
  const sumIn = round(g.sources.reduce((s, x) => s + x.value, 0));
  const sumOut = round(g.sinks.reduce((s, x) => s + x.value, 0));
  assert.equal(sumIn, sumOut);
  assert.equal(g.unspent, 7121.4); // 4000 + 4671,40 − 1500 − 50

  // Un virement interne non appairé reste à part : il ne gonfle ni ne compense l'investissement.
  const g2 = buildCashflowGraph({ transactions: [tx(1, 3000, 1), tx(2, 5000, 7), tx(3, -6000, 9)], categories: CATS, accounts });
  assert.equal(g2.invested, 6000);
  assert.equal(g2.transferredIn, 5000);
  assert.equal(g2.unspent, 2000);
});

function round(x) {
  return Math.round(x * 100) / 100;
}

test('envelopeProgress en vue Année : plafond mensuel × mois couverts par les opérations', () => {
  const run = (range, transactions) => envelopeProgress({ envelopes: [{ id: 10, categoryId: 2, amount: 500 }], transactions, categories: CATS, range, today: '2026-10-15' })[0];
  const txs = [
    { id: 1, amount: -450, date: '2026-08-12', categoryId: 3, status: 'BOOK', excluded: false },
    { id: 2, amount: -600, date: '2026-10-03', categoryId: 4, status: 'BOOK', excluded: false },
    // Avant le début du budget : exclue, juillet ne compte pas dans les mois couverts.
    { id: 3, amount: -80, date: '2026-07-28', categoryId: 3, status: 'BOOK', excluded: true },
  ];
  const year = run({ from: '2026-01-01', to: '2026-10-31', mode: 'year' }, txs);
  assert.deepEqual([year.months, year.monthlyLimit, year.limit, year.spent, year.remaining, year.state], [3, 500, 1500, 1050, 450, 'ok']);
  assert.equal(year.cyclePct, 82.6); // 76 jours sur 92 (août à octobre)
  const month = run({ from: '2026-10-01', to: '2026-10-31', mode: 'month' }, [txs[1]]);
  assert.deepEqual([month.months, month.limit, month.state], [1, 500, 'over']);
});
