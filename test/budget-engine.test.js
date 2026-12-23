import test from 'node:test';
import assert from 'node:assert/strict';

process.env.PATRIMOINE_PEOPLE = 'moi:Moi';

import { openStore } from '../src/patrimoine-store.js';
import { openBank } from '../src/patrimoine-bank.js';
import { openBudgetStore } from '../src/budget-store.js';
import { openBudgetEngine, ruleMatches } from '../src/budget-engine.js';
import { createAppServer } from '../src/server.js';
import { parisDate } from '../src/patrimoine-model.js';

async function setup() {
  const store = await openStore(':memory:', { people: [{ id: 'moi', name: 'Moi' }] });
  const budgetStore = openBudgetStore(store);
  const engine = openBudgetEngine(store, budgetStore);
  return { store, budgetStore, engine };
}

test('ruleMatches gère counterparty, keyword, keywords_all, keywords_any, direction et bornes', () => {
  const tx = { amount: -42.5, merchantLabel: 'Carrefour Market Paris', counterparty: 'CB CARREFOUR MARKET', description: 'Courses semaine' };
  assert.equal(ruleMatches({ matchType: 'keyword', pattern: 'carrefour', direction: 'debit' }, tx), true);
  assert.equal(ruleMatches({ matchType: 'keyword', pattern: 'carrefour', direction: 'credit' }, tx), false);
  assert.equal(ruleMatches({ matchType: 'keywords_all', pattern: 'carrefour paris', minAmount: 40, maxAmount: 50 }, tx), true);
  assert.equal(ruleMatches({ matchType: 'keywords_all', pattern: 'carrefour lyon' }, tx), false);
  assert.equal(ruleMatches({ matchType: 'keywords_any', pattern: 'auchan paris' }, tx), true);
  assert.equal(ruleMatches({ matchType: 'counterparty', pattern: 'cb carrefour market' }, tx), true);
});

test('appairage automatique des virements internes : qualification épargne, ambiguïté et verrou manuel', async () => {
  const { store, budgetStore, engine } = await setup();
  try {
    const checking = budgetStore.saveManualAccount('moi', { name: 'Compte Courant', kind: 'CACC' });
    const livret = budgetStore.saveManualAccount('moi', { name: 'Livret A', kind: 'SVGS' });

    // Paire unique CC -> Livret A à J+1 -> classée 'epargne' et liée.
    const d1 = budgetStore.createManualTransaction('moi', { date: '2026-04-02', amount: -500, merchantLabel: 'Virement Livret A', manualAccountId: checking.id }).transaction;
    const c1 = budgetStore.createManualTransaction('moi', { date: '2026-04-03', amount: 500, merchantLabel: 'Virement reçu', manualAccountId: livret.id }).transaction;

    // Cas ambigu (2 crédits identiques à 100 € dans ±3 j) -> NE DOIT PAS appairer.
    const ambD = budgetStore.createManualTransaction('moi', { date: '2026-04-05', amount: -100, merchantLabel: 'Vir 100', manualAccountId: checking.id }).transaction;
    budgetStore.createManualTransaction('moi', { date: '2026-04-05', amount: 100, merchantLabel: 'Vir 100 A', manualAccountId: livret.id });
    budgetStore.createManualTransaction('moi', { date: '2026-04-06', amount: 100, merchantLabel: 'Vir 100 B', manualAccountId: livret.id });

    // Cas avec catégorie manuelle sur un côté -> NE DOIT PAS écraser ni appairer.
    const courses = budgetStore.categoryBySlug('moi', 'courses');
    const manD = budgetStore.createManualTransaction('moi', { date: '2026-04-08', amount: -75, merchantLabel: 'Manuel', manualAccountId: checking.id, categoryId: courses.id }).transaction;
    const manC = budgetStore.createManualTransaction('moi', { date: '2026-04-08', amount: 75, merchantLabel: 'Manuel retour', manualAccountId: livret.id }).transaction;

    const pairs = engine.pairInternalTransfers('moi', '2026-04-10');
    assert.equal(pairs, 1);

    const epargne = budgetStore.categoryBySlug('moi', 'epargne');
    assert.equal(budgetStore.getTransaction('moi', d1.id).transferPairId, c1.id);
    assert.equal(budgetStore.getTransaction('moi', d1.id).categoryId, epargne.id);
    assert.equal(budgetStore.getTransaction('moi', c1.id).transferPairId, d1.id);

    assert.equal(budgetStore.getTransaction('moi', ambD.id).transferPairId, null);
    assert.equal(budgetStore.getTransaction('moi', manD.id).categoryId, courses.id);
    assert.equal(budgetStore.getTransaction('moi', manC.id).transferPairId, null);
  } finally {
    store.close();
  }
});

test('catégorisation hiérarchique (règle > enseigne), aperçu et rétro-application respectant category_manual', async () => {
  const { store, budgetStore, engine } = await setup();
  try {
    const courses = budgetStore.categoryBySlug('moi', 'courses');
    const restos = budgetStore.categoryBySlug('moi', 'restaurants');
    const loisirs = budgetStore.categoryBySlug('moi', 'loisirs');

    // Enseigne connue (Carrefour) -> catégorisée automatiquement par la base offline.
    const tBrand = budgetStore.createManualTransaction('moi', { date: '2026-04-01', amount: -55, merchantLabel: 'CB CARREFOUR MARKET PARIS' }).transaction;
    // Marchand inconnu -> non catégorisé, puis attrapé par une règle.
    const t1 = budgetStore.createManualTransaction('moi', { date: '2026-04-02', amount: -12, merchantLabel: 'COMPTOIR ZELDA LYON' }).transaction;
    const t2 = budgetStore.createManualTransaction('moi', { date: '2026-04-04', amount: -8, merchantLabel: 'COMPTOIR ZELDA CENTRE' }).transaction;
    // Même marchand mais verrouillé manuellement en Loisirs -> ne doit PAS être écrasé !
    const tLocked = budgetStore.createManualTransaction('moi', { date: '2026-04-05', amount: -20, merchantLabel: 'COMPTOIR ZELDA CADEAU', categoryId: loisirs.id }).transaction;

    const auto = engine.categorizeUncategorized('moi');
    assert.equal(auto.byBrand, 1);
    assert.equal(budgetStore.getTransaction('moi', tBrand.id).categoryId, courses.id);
    assert.equal(budgetStore.getTransaction('moi', tBrand.id).categorySource, 'brand');

    // Aperçu de règle ne compte que les lignes non verrouillées.
    const prev = engine.previewRule('moi', { matchType: 'keywords_all', pattern: 'comptoir zelda', direction: 'debit' });
    assert.equal(prev.count, 2);

    // Création et rétro-application sélective (cherry-pick t1 seulement).
    const created = engine.createAndApplyRule('moi', {
      matchType: 'keywords_all',
      pattern: 'comptoir zelda',
      direction: 'debit',
      categoryId: restos.id,
      applyIds: [t1.id],
      applyAll: false,
    });
    assert.equal(created.applied, 1);
    assert.equal(budgetStore.getTransaction('moi', t1.id).categoryId, restos.id);
    assert.equal(budgetStore.getTransaction('moi', t2.id).categoryId, null);
    assert.equal(budgetStore.getTransaction('moi', tLocked.id).categoryId, loisirs.id);

    // Une nouvelle passe categorizeUncategorized applique la règle sur t2 sans toucher tLocked.
    const second = engine.categorizeUncategorized('moi');
    assert.equal(second.byRule, 1);
    assert.equal(budgetStore.getTransaction('moi', t2.id).categoryId, restos.id);
    assert.equal(budgetStore.getTransaction('moi', tLocked.id).categoryId, loisirs.id);
  } finally {
    store.close();
  }
});

test('détection abonnements : auto-confirmation, hausse > 5 % → alerte, et ignored jamais ressuscité', async () => {
  const { store, budgetStore, engine } = await setup();
  try {
    const loisirs = budgetStore.categoryBySlug('moi', 'loisirs');
    // 3 mensualités Netflix à 13,49 € -> auto-confirmé.
    for (const d of ['2026-01-10', '2026-02-10', '2026-03-10']) {
      budgetStore.createManualTransaction('moi', { date: d, amount: -13.49, merchantLabel: 'Netflix', categoryId: loisirs.id });
    }
    // 2 mensualités Spotify à 10,99 € -> suggéré.
    for (const d of ['2026-02-12', '2026-03-12']) {
      budgetStore.createManualTransaction('moi', { date: d, amount: -10.99, merchantLabel: 'Spotify', categoryId: loisirs.id });
    }

    const r1 = engine.detectRecurring('moi', '2026-03-20');
    assert.equal(r1.detected, 2);
    const list1 = budgetStore.listRecurring('moi');
    const netflix = list1.find((x) => x.merchantKey === 'netflix');
    const spotify = list1.find((x) => x.merchantKey === 'spotify');
    assert.equal(netflix.status, 'confirmed');
    assert.ok(netflix.autoConfirmedAt);
    assert.equal(spotify.status, 'suggested');

    // Ignorer Spotify -> ne doit jamais être ressuscité même après une 3e occurrence.
    budgetStore.updateRecurringStatus('moi', spotify.id, 'ignore');
    budgetStore.createManualTransaction('moi', { date: '2026-04-12', amount: -10.99, merchantLabel: 'Spotify', categoryId: loisirs.id });

    // Hausse Netflix à 15,99 € (+18,5 %) le 10 avril -> détection hausse + alerte !
    budgetStore.createManualTransaction('moi', { date: '2026-04-10', amount: -15.99, merchantLabel: 'Netflix', categoryId: loisirs.id });

    const r2 = engine.detectRecurring('moi', '2026-04-15');
    assert.equal(r2.priceChanges, 1);
    const list2 = budgetStore.listRecurring('moi');
    const nf2 = list2.find((x) => x.merchantKey === 'netflix');
    const sp2 = list2.find((x) => x.merchantKey === 'spotify');
    assert.equal(nf2.previousAmount, 13.49);
    assert.equal(nf2.amount, 15.99);
    assert.equal(sp2.status, 'ignored');

    // Condition d'alerte émise tant que alertPriceChange !== false.
    const conds = engine.alertConditions('moi', '2026-04-15');
    assert.equal(conds.length, 1);
    assert.match(conds[0].title, /Hausse d’abonnement : Netflix/);

    // Désactivation dans les réglages -> plus d'alerte.
    store.write('moi', 'settings-patch', { budget: { alertPriceChange: false } });
    assert.equal(engine.alertConditions('moi', '2026-04-15').length, 0);
  } finally {
    store.close();
  }
});

test('alertes abonnements : baisse de prix, nouveau prélèvement récurrent (pas à la première synchro) et notification push', async () => {
  const { store, budgetStore, engine } = await setup();
  try {
    const loisirs = budgetStore.categoryBySlug('moi', 'loisirs');
    const courses = budgetStore.categoryBySlug('moi', 'courses');
    // Historique bancaire depuis janvier ; Netflix présent dès le début.
    for (const d of ['2026-01-05', '2026-02-05', '2026-03-05', '2026-04-05', '2026-05-05']) {
      budgetStore.createManualTransaction('moi', { date: d, amount: -61.2 - Number(d.slice(5, 7)) * 7, merchantLabel: 'Carrefour', categoryId: courses.id });
    }
    for (const d of ['2026-01-10', '2026-02-10', '2026-03-10']) {
      budgetStore.createManualTransaction('moi', { date: d, amount: -13.49, merchantLabel: 'Netflix', categoryId: loisirs.id });
    }
    engine.detectRecurring('moi', '2026-03-20');
    // Netflix existe depuis le début de l'historique : jamais signalé comme nouveau.
    assert.equal(engine.alertConditions('moi', '2026-03-20').length, 0);

    // Baisse Netflix à 10,99 € le 10 avril -> alerte de baisse.
    budgetStore.createManualTransaction('moi', { date: '2026-04-10', amount: -10.99, merchantLabel: 'Netflix', categoryId: loisirs.id });
    // Disney+ apparaît en avril, alors que l'historique remonte à janvier.
    for (const d of ['2026-04-03', '2026-05-03']) {
      budgetStore.createManualTransaction('moi', { date: d, amount: -8.99, merchantLabel: 'Disney Plus', categoryId: loisirs.id });
    }
    engine.detectRecurring('moi', '2026-05-08');
    const conds = engine.alertConditions('moi', '2026-05-08');
    const drop = conds.find((c) => c.key.startsWith('budget:price:'));
    assert.match(drop.title, /Baisse d’abonnement : Netflix \(-18\.5 %\)/);
    const fresh = conds.find((c) => c.key.startsWith('budget:new:'));
    assert.equal(fresh.key, 'budget:new:disney plus:2026-04-03');
    assert.match(fresh.title, /Nouveau prélèvement récurrent : Disney Plus \(8,99 €\/mois\)/);
    assert.match(fresh.text, /À confirmer/);
    assert.match(engine.alertConditions('moi', '2026-05-08', 'en').find((c) => c.key.startsWith('budget:new:')).title, /New recurring payment: Disney Plus \(€8\.99\/month\)/);

    // Passées dans le système d'alertes : notifiées en push une seule fois.
    const { openAlerts } = await import('../src/patrimoine-alerts.js');
    const alerts = openAlerts(store, { extra: (id, today, lang) => engine.alertConditions(id, today, lang) });
    const pushed = [];
    const notify = async (id, list) => { pushed.push(...list.map((a) => a.key)); return true; };
    await alerts.check('moi', { today: '2026-05-08', notify });
    assert.deepEqual(pushed.filter((k) => k.startsWith('budget:')).sort(), [drop.key, fresh.key].sort());
    await alerts.check('moi', { today: '2026-05-09', notify });
    assert.equal(pushed.filter((k) => k.startsWith('budget:')).length, 2);

    // Réglages : chaque type d'alerte se coupe séparément.
    store.write('moi', 'settings-patch', { budget: { alertNewRecurring: false } });
    assert.deepEqual(engine.alertConditions('moi', '2026-05-08').map((c) => c.key), [drop.key]);
    store.write('moi', 'settings-patch', { budget: { alertNewRecurring: true, alertPriceChange: false } });
    assert.deepEqual(engine.alertConditions('moi', '2026-05-08').map((c) => c.key), [fresh.key]);
    // Une fois ignorée, la série n'alerte plus.
    budgetStore.updateRecurringStatus('moi', budgetStore.listRecurring('moi').find((r) => r.merchantKey === 'disney plus').id, 'ignore');
    assert.equal(engine.alertConditions('moi', '2026-05-08').length, 0);
  } finally {
    store.close();
  }
});

test('enveloppes refusent le chevauchement parent/enfant et les transactions refusent une catégorie parente', async () => {
  const { store, budgetStore } = await setup();
  try {
    const alim = budgetStore.categoryBySlug('moi', 'alimentation');
    const courses = budgetStore.categoryBySlug('moi', 'courses');

    assert.throws(() => budgetStore.createManualTransaction('moi', { date: '2026-04-01', amount: -20, merchantLabel: 'Test', categoryId: alim.id }), /sous-catégorie/);

    budgetStore.saveEnvelope('moi', { categoryId: alim.id, amount: 600 });
    assert.throws(() => budgetStore.saveEnvelope('moi', { categoryId: courses.id, amount: 400 }), /parente possède déjà/);
    budgetStore.deleteEnvelope('moi', alim.id);

    budgetStore.saveEnvelope('moi', { categoryId: courses.id, amount: 400 });
    assert.throws(() => budgetStore.saveEnvelope('moi', { categoryId: alim.id, amount: 600 }), /sous-catégorie possède déjà/);
  } finally {
    store.close();
  }
});

test('routes HTTP /api/patrimoine/:person/budget/*, /indicators et export/import round-trip', async () => {
  const server = createAppServer({ patrimoineDb: ':memory:', access: null });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const req = async (method, p, body) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  };

  try {
    const catsRes = await req('GET', '/api/patrimoine/moi/budget/categories');
    assert.equal(catsRes.status, 200);
    const salaire = catsRes.data.categories.find((c) => c.slug === 'salaire');
    const courses = catsRes.data.categories.find((c) => c.slug === 'courses');
    const alim = catsRes.data.categories.find((c) => c.slug === 'alimentation');
    assert.ok(salaire && courses && alim);

    // Création compte manuel + opérations (dont une sans catégorie attrapée par la base offline).
    const accRes = await req('POST', '/api/patrimoine/moi/budget/accounts', { op: 'save', name: 'Espèces', kind: 'CASH' });
    assert.equal(accRes.status, 200);
    const accId = accRes.data.account.id;

    const tx1 = await req('POST', '/api/patrimoine/moi/budget/transactions', {
      op: 'create', date: '2026-04-02', amount: 3000, merchantLabel: 'Salaire ACME', categoryId: salaire.id, manualAccountId: accId, idempotencyKey: 'sal-2026-04',
    });
    assert.equal(tx1.status, 200);
    assert.equal(tx1.data.deduplicated, false);

    // Idempotence : même clé -> pas de doublon.
    const tx1Dup = await req('POST', '/api/patrimoine/moi/budget/transactions', {
      op: 'create', date: '2026-04-02', amount: 3000, merchantLabel: 'Salaire ACME', categoryId: salaire.id, manualAccountId: accId, idempotencyKey: 'sal-2026-04',
    });
    assert.equal(tx1Dup.data.deduplicated, true);
    assert.equal(tx1Dup.data.transaction.id, tx1.data.transaction.id);

    // Auto-catégorisation par enseigne à la création manuelle sans catégorie.
    const tx2 = await req('POST', '/api/patrimoine/moi/budget/transactions', {
      op: 'create', date: '2026-04-05', amount: -85, merchantLabel: 'CB CARREFOUR MARKET', manualAccountId: accId,
    });
    assert.equal(tx2.data.transaction.categoryId, courses.id);

    // Filtrage par catégorie parente « Alimentation » renvoie l'achat « Courses ».
    const filtered = await req('GET', `/api/patrimoine/moi/budget/transactions?categoryId=${alim.id}`);
    assert.equal(filtered.data.total, 1);

    // Création enveloppe parente + overview.
    const envRes = await req('POST', '/api/patrimoine/moi/budget/envelopes', { op: 'save', categoryId: alim.id, amount: 500 });
    assert.equal(envRes.status, 200);

    const ov = await req('GET', '/api/patrimoine/moi/budget/overview?mode=cycle&anchor=2026-04-10');
    assert.equal(ov.status, 200);
    assert.equal(ov.data.kpis.income, 3000);
    assert.equal(ov.data.kpis.expense, 85);
    assert.equal(ov.data.envelopes[0].spent, 85);

    // Indicateurs patrimoniaux.
    const ind = await req('GET', '/api/patrimoine/moi/indicators');
    assert.equal(ind.status, 200);
    assert.ok(ind.data.pyramid && ind.data.safetyNet && ind.data.savingsRate);

    // Export complet inclut budget, puis import round-trip sur un second serveur.
    const exp = await req('GET', '/api/patrimoine-export');
    assert.equal(exp.status, 200);
    assert.ok(exp.data.people.moi.budget);
    assert.equal(exp.data.people.moi.budget.transactions.length, 2);

    const server2 = createAppServer({ patrimoineDb: ':memory:', access: null });
    await new Promise((r) => server2.listen(0, '127.0.0.1', r));
    try {
      const imp = await fetch(`http://127.0.0.1:${server2.address().port}/api/patrimoine-import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(exp.data),
      });
      assert.equal(imp.status, 200);
      const impJson = await imp.json();
      assert.equal(impJson.people.moi.budget.transactions.length, 2);
      assert.equal(impJson.people.moi.budget.envelopes.length, 1);
    } finally {
      server2.close();
    }
  } finally {
    server.close();
  }
});

test('cleanupStaleData : purge les opérations résiduelles d’une carte désactivée, nettoie CARTE/CB*xxxx et supprime les abonnements en double', async () => {
  const { store, budgetStore: bStore, engine } = await setup();
  openBank(store, { budgetStore: bStore, log: () => {} });
  const linkId = Number(store.db.prepare("INSERT INTO bank_links (person, aspsp, country, session_id, valid_until, created_at) VALUES ('moi', 'Boursorama Banque', 'FR', 's1', '2027-05-04T00:00:00Z', '2026-11-21T00:00:00Z')").run().lastInsertRowid);
  const caccId = Number(store.db.prepare("INSERT INTO bank_accounts (link_id, person, uid, name, product, type, currency, sync_tx, in_budget) VALUES (?, 'moi', 'u1', 'CAV', 'Checking Account', 'CACC', 'EUR', 1, 1)").run(linkId).lastInsertRowid);
  const cardId = Number(store.db.prepare("INSERT INTO bank_accounts (link_id, person, uid, name, product, type, currency, sync_tx, in_budget, tx_synced_at, tx_cursor_date) VALUES (?, 'moi', 'u2', 'Carte', 'Carte bancaire à débit immédiat', 'CARD', 'EUR', 0, 0, '2026-11-21T18:00:00Z', '2026-11-09')").run(linkId).lastInsertRowid);

  // Simule l'état exact d'une base avant le correctif :
  // - 3 mois de paiements sur le compte courant avec anciens libellés « Carte Cloud* Ai Tool Cb*1234 »
  // - 3 mois de doublons résiduels sur le compte carte déjà décoché (sync_tx=0, in_budget=0)
  // - 2 abonnements auto-confirmés en double dans budget_recurring.
  const now = '2026-11-21T18:00:00Z';
  const insTx = store.db.prepare(`INSERT INTO bank_transactions
    (person, bank_account_id, source, external_id, date, amount, currency, status, counterparty, description, merchant_label, merchant_key, created_at, updated_at)
    VALUES ('moi', ?, 'dsp2', ?, ?, -21.60, 'EUR', 'BOOK', NULL, ?, ?, ?, ?, ?)`);
  for (const [i, d] of ['2026-09-09', '2026-10-09', '2026-11-09'].entries()) {
    insTx.run(caccId, `cacc-${i}`, d, `CARTE ${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(2, 4)} NETFLIX CB*1234`, 'Carte Netflix Cb*1234', 'carte netflix cb 1234', now, now);
    insTx.run(cardId, `card-${i}`, d, `CARTE ${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(2, 4)} NETFLIX SUB`, 'Carte Netflix Sub', 'carte netflix sub', now, now);
  }
  const insRec = store.db.prepare(`INSERT INTO budget_recurring
    (person, merchant_key, label, direction, cadence, amount_kind, amount, confidence, status, auto_confirmed_at, last_date, next_due_date, occurrences, created_at, updated_at)
    VALUES ('moi', ?, ?, 'expense', 'monthly', 'fixed', 21.60, 0.9, 'confirmed', ?, '2026-11-09', '2026-12-09', 3, ?, ?)`);
  insRec.run('carte netflix cb 1234', 'Carte Netflix Cb*1234', now, now, now);
  insRec.run('carte netflix sub', 'Carte Netflix Sub', now, now, now);

  // Un abonnement manuel doit être préservé même s'il n'a pas d'opérations liées.
  bStore.saveRecurring('moi', { label: 'Salle manuelle', amount: 30, cadence: 'monthly' });

  const clean = engine.cleanupStaleData('2026-11-21');
  assert.equal(clean.purged, 3, 'les 3 doublons DSP2 du compte carte désactivé sont purgés');
  assert.equal(clean.enriched, 3, 'les 3 libellés legacy CARTE/CB*1234 du compte courant sont ré-harmonisés');

  const remainingTx = bStore.listTransactions('moi').items;
  assert.equal(remainingTx.length, 3);
  assert.ok(remainingTx.every((t) => t.bankAccountId === caccId && t.merchantLabel === 'Netflix' && t.brandSlug === 'netflix'));

  const recs = bStore.listRecurring('moi');
  assert.equal(recs.length, 2, 'les 2 doublons legacy sont purgés ; restent Netflix + abonnement manuel');
  const nf = recs.find((r) => r.merchantKey === 'netflix');
  assert.ok(nf);
  assert.equal(nf.label, 'Netflix');
  assert.equal(nf.status, 'confirmed');
  assert.equal(nf.amount, 21.6);
  assert.ok(recs.some((r) => r.label === 'Salle manuelle'), 'abonnement manuel préservé');

  // Un second passage est 100 % idempotent.
  const second = engine.cleanupStaleData('2026-11-21');
  assert.equal(second.purged, 0);
  assert.equal(second.enriched, 0);
});

test('Lot 1 & Lot 2 (moteur) : règles crédit sur expense, abonnement confirmé à 1 occurrence, règle is_recurring et filtre recurringOnly', async () => {
  const { store, budgetStore, engine } = await setup();
  try {
    // 1. Lot 1 : règle sans direction sur catégorie expense (Jeux d'argent) classe débits ET crédits.
    const jeux = budgetStore.saveCategory('moi', { name: 'Jeux d’argent', slug: 'jeux-argent', kind: 'expense', color: '#eab308' });
    assert.equal(jeux.slug, 'jeux-argent');
    const txBet1 = budgetStore.createManualTransaction('moi', { date: '2026-04-02', amount: -100, merchantLabel: 'AcmeGaming' }).transaction;
    const txBet2 = budgetStore.createManualTransaction('moi', { date: '2026-04-04', amount: 150, merchantLabel: 'AcmeGaming' }).transaction;
    engine.createAndApplyRule('moi', { matchType: 'keyword', pattern: 'acmegaming', direction: null, categoryId: jeux.id });
    assert.equal(budgetStore.getTransaction('moi', txBet1.id).categoryId, jeux.id);
    assert.equal(budgetStore.getTransaction('moi', txBet2.id).categoryId, jeux.id);

    // Nouvelle opération crédit AcmeGaming -> catégorisée par categorizeUncategorized sans blocage okSign.
    const txBet3 = budgetStore.createManualTransaction('moi', { date: '2026-04-06', amount: 25, merchantLabel: 'AcmeGaming' }).transaction;
    const resCat = engine.categorizeUncategorized('moi');
    assert.equal(resCat.byRule, 1);
    assert.equal(budgetStore.getTransaction('moi', txBet3.id).categoryId, jeux.id);

    // 2. Lot 2 : règle avec isRecurring = true (1 seule occurrence Zwift) crée/confirme la série et lie recurring_id.
    const sport = budgetStore.saveCategory('moi', { name: 'Sport', kind: 'expense', color: '#0ea5e9' });
    const loisirs = budgetStore.categoryBySlug('moi', 'loisirs');
    const txZwift = budgetStore.createManualTransaction('moi', { date: '2026-04-05', amount: -19.99, merchantLabel: 'ZWIFT INC' }).transaction;
    const txPsPlus = budgetStore.createManualTransaction('moi', { date: '2026-04-08', amount: -9.99, merchantLabel: 'PlayStation Plus', categoryId: loisirs.id }).transaction;
    const txCinema = budgetStore.createManualTransaction('moi', { date: '2026-04-09', amount: -12, merchantLabel: 'UGC Ciné', categoryId: loisirs.id }).transaction;

    const ruleZwift = engine.createAndApplyRule('moi', {
      matchType: 'keyword',
      pattern: 'zwift',
      direction: 'debit',
      categoryId: sport.id,
      renameTo: 'Zwift',
      isRecurring: true,
      recurringCadence: 'monthly',
    });
    assert.equal(ruleZwift.rule.isRecurring, true);
    assert.equal(ruleZwift.rule.recurringCadence, 'monthly');

    // PlayStation Plus confirmé manuellement (1 occurrence) dans Loisirs.
    budgetStore.saveRecurring('moi', { label: 'PlayStation Plus', amount: 9.99, cadence: 'monthly', categoryId: loisirs.id, status: 'confirmed' });

    // Après detectRecurring(), les deux séries confirmées à 1 occurrence sont préservées et restent liées !
    engine.detectRecurring('moi', '2026-04-20');
    const zwiftAfter = budgetStore.getTransaction('moi', txZwift.id);
    const psAfter = budgetStore.getTransaction('moi', txPsPlus.id);
    assert.ok(zwiftAfter.recurringId, 'Zwift conserve recurring_id après detectRecurring');
    assert.equal(zwiftAfter.recurringConfirmed, true);
    assert.ok(psAfter.recurringId, 'PlayStation Plus conserve recurring_id après detectRecurring');
    assert.equal(psAfter.recurringConfirmed, true);

    // Filtre recurringOnly combiné avec catégorie Loisirs : renvoie PlayStation Plus mais pas UGC Ciné.
    const loisirsAbos = budgetStore.listTransactions('moi', { categoryId: loisirs.id, recurringOnly: true });
    assert.equal(loisirsAbos.total, 1);
    assert.equal(loisirsAbos.items[0].id, txPsPlus.id);

    // Tous les abonnements confirmés : Zwift + PlayStation Plus (pas UGC Ciné).
    const allAbos = budgetStore.listTransactions('moi', { recurringOnly: true });
    assert.equal(allAbos.total, 2);
    assert.equal(allAbos.items.some((t) => t.id === txCinema.id), false);

    // Si on ignore PlayStation Plus, recurring_id est détaché et recurringOnly ne le renvoie plus.
    const psRec = budgetStore.listRecurring('moi').find((r) => r.merchantKey === 'playstation plus');
    budgetStore.updateRecurringStatus('moi', psRec.id, 'ignore');
    assert.equal(budgetStore.listTransactions('moi', { recurringOnly: true }).total, 1);
    assert.equal(budgetStore.getTransaction('moi', txPsPlus.id).recurringConfirmed, false);

    // 3. Repli propre sur base existante ayant encore 'abonnements' au lieu de 'services-numeriques'.
    const numCat = budgetStore.categoryBySlug('moi', 'services-numeriques');
    store.db.prepare("UPDATE budget_categories SET slug = 'abonnements', name = 'Abonnements' WHERE id = ?").run(numCat.id);
    const txClaude = budgetStore.createManualTransaction('moi', { date: '2026-04-11', amount: -20, merchantLabel: 'Anthropic Claude' }).transaction;
    engine.categorizeUncategorized('moi');
    assert.equal(budgetStore.getTransaction('moi', txClaude.id).categoryId, numCat.id, 'repli propre sur abonnements pour base legacy');
  } finally {
    store.close();
  }
});

test('Lot 3 (store & HTTP) : sous-catégories homonymes (slug unique assurance-sport), filtres parent/feuille/transversal et pagination categoryIds', async () => {
  const server = createAppServer({ patrimoineDb: ':memory:', access: null });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const budget = await server.patrimoineBudget();
    const bStore = budget.store;

    const logement = bStore.categoryBySlug('moi', 'logement');
    const logAssur = bStore.categoryBySlug('moi', 'assurance-habitation');
    const loyer = bStore.categoryBySlug('moi', 'loyer');
    // Créer Sport (racine) puis Assurance sous Sport -> slug 'assurance-sport' sans collision avec Logement › Assurances.
    const sport = bStore.saveCategory('moi', { name: 'Sport', kind: 'expense', color: '#0ea5e9' });
    assert.equal(sport.slug, 'sport');
    const sportAssur = bStore.saveCategory('moi', { name: 'Assurance', kind: 'expense', parentId: sport.id, color: '#0284c7' });
    assert.equal(sportAssur.slug, 'assurance-sport');

    bStore.createManualTransaction('moi', { date: '2026-04-02', amount: -800, merchantLabel: 'Loyer', categoryId: loyer.id });
    bStore.createManualTransaction('moi', { date: '2026-04-03', amount: -18, merchantLabel: 'Lemonade', categoryId: logAssur.id });
    bStore.createManualTransaction('moi', { date: '2026-04-04', amount: -9.5, merchantLabel: 'Gear Guard', categoryId: sportAssur.id });
    bStore.createManualTransaction('moi', { date: '2026-04-05', amount: -19.99, merchantLabel: 'Zwift', categoryId: sportAssur.id });
    bStore.saveRecurring('moi', { label: 'Gear Guard', amount: 9.5, cadence: 'monthly', categoryId: sportAssur.id, status: 'confirmed' });

    const getJson = async (p) => (await fetch(`${base}${p}`)).json();

    // Filtre Logement -> Loyer + Logement › Assurance (exclut Sport › Assurance).
    const rLog = await getJson(`/api/patrimoine/moi/budget/transactions?categoryId=${logement.id}`);
    assert.equal(rLog.total, 2);

    // Filtre Sport -> uniquement Sport › Assurance (exclut Logement › Assurance).
    const rSport = await getJson(`/api/patrimoine/moi/budget/transactions?categoryId=${sport.id}`);
    assert.equal(rSport.total, 2);

    // Filtre transversal ?categoryIds=logAssur,sportAssur avec pagination limit=2&offset=1.
    const rTransAll = await getJson(`/api/patrimoine/moi/budget/transactions?categoryIds=${logAssur.id},${sportAssur.id}`);
    assert.equal(rTransAll.total, 3);
    assert.equal(rTransAll.items.length, 3);
    const rTransPage = await getJson(`/api/patrimoine/moi/budget/transactions?categoryIds=${logAssur.id},${sportAssur.id}&limit=2&offset=1`);
    assert.equal(rTransPage.total, 3);
    assert.equal(rTransPage.items.length, 2);

    // Combinaison HTTP categoryIds + recurringOnly=1.
    const rTransAbo = await getJson(`/api/patrimoine/moi/budget/transactions?categoryIds=${logAssur.id},${sportAssur.id}&recurringOnly=1`);
    assert.equal(rTransAbo.total, 1);
    assert.equal(rTransAbo.items[0].merchantLabel, 'Gear Guard');
    assert.equal(rTransAbo.items[0].recurringConfirmed, true);
  } finally {
    server.close();
  }
});

test('Lot 1 (HTTP & moteur) : overview ?flowMode=gross sépare débits et crédits, attache netBalance et conserve épargne nette & invariant Flux', async () => {
  const server = createAppServer({ patrimoineDb: ':memory:', access: null });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const budget = await server.patrimoineBudget();
    const bStore = budget.store;
    const salaire = bStore.categoryBySlug('moi', 'salaire');
    const courses = bStore.categoryBySlug('moi', 'courses');
    const jeux = bStore.saveCategory('moi', { name: 'Jeux d’argent', slug: 'jeux-argent', kind: 'expense', color: '#eab308' });

    bStore.createManualTransaction('moi', { date: '2026-04-02', amount: 2000, merchantLabel: 'Salaire', categoryId: salaire.id });
    bStore.createManualTransaction('moi', { date: '2026-04-03', amount: -300, merchantLabel: 'Courses', categoryId: courses.id });
    bStore.createManualTransaction('moi', { date: '2026-04-04', amount: -100, merchantLabel: 'AcmeGaming Stake', categoryId: jeux.id });
    bStore.createManualTransaction('moi', { date: '2026-04-05', amount: 150, merchantLabel: 'AcmeGaming Win', categoryId: jeux.id });

    const getJson = async (p) => (await fetch(`${base}${p}`)).json();
    const ovNet = await getJson('/api/patrimoine/moi/budget/overview?mode=cycle&anchor=2026-04-15');
    const ovGross = await getJson('/api/patrimoine/moi/budget/overview?mode=cycle&anchor=2026-04-15&flowMode=gross');

    assert.equal(ovNet.flowMode, 'net');
    assert.equal(ovNet.kpis.income, 2050);
    assert.equal(ovNet.kpis.expense, 300);
    assert.equal(ovNet.kpis.net, 1750);
    assert.equal(ovNet.spending.some((g) => g.id === jeux.id), false);

    assert.equal(ovGross.flowMode, 'gross');
    assert.equal(ovGross.kpis.income, 2150);
    assert.equal(ovGross.kpis.expense, 400);
    assert.equal(ovGross.kpis.net, ovNet.kpis.net, 'épargne nette identique entre net et gross');

    const expJeux = ovGross.spending.find((g) => g.id === jeux.id);
    const incJeux = ovGross.income.find((g) => g.id === jeux.id);
    assert.ok(expJeux && expJeux.total === 100 && expJeux.netBalance === 50);
    assert.ok(incJeux && incJeux.total === 150 && incJeux.netBalance === 50);

    const sumIn = Math.round(ovGross.flow.sources.reduce((s, x) => s + x.value, 0) * 100) / 100;
    const sumOut = Math.round(ovGross.flow.sinks.reduce((s, x) => s + x.value, 0) * 100) / 100;
    assert.equal(sumIn, sumOut, 'invariant sum(sources) === sum(sinks) conservé en mode gross');
  } finally {
    server.close();
  }
});

test('Lot 2 (moteur & HTTP) : report du salaire de fin de mois (salaryCarryoverDay) sur overview (cycle & year), indicatorsContext, monthSummary et GET /transactions', async () => {
  const server = createAppServer({ patrimoineDb: ':memory:', access: null });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const budget = await server.patrimoineBudget();
    const bStore = budget.store;
    const { engine } = budget;
    const salaire = bStore.categoryBySlug('moi', 'salaire');
    const loyer = bStore.categoryBySlug('moi', 'loyer');
    const courses = bStore.categoryBySlug('moi', 'courses');
    const jeux = bStore.saveCategory('moi', { name: 'Jeux d’argent', slug: 'jeux-argent', kind: 'expense', color: '#eab308' });

    // Salaires de fin de mois : 28/12/2025 (→ janv. 2026), 28/09/2026 (→ oct. 2026), 28/10/2026 (→ nov. 2026), 28/11/2026 (→ déc. 2026).
    bStore.createManualTransaction('moi', { date: '2025-12-28', amount: 2800, merchantLabel: 'Salaire Déc 2025', categoryId: salaire.id });
    bStore.createManualTransaction('moi', { date: '2026-09-28', amount: 3000, merchantLabel: 'Salaire Sept', categoryId: salaire.id });
    bStore.createManualTransaction('moi', { date: '2026-10-02', amount: -900, merchantLabel: 'Loyer Oct', categoryId: loyer.id });
    bStore.createManualTransaction('moi', { date: '2026-10-28', amount: 3100, merchantLabel: 'Salaire Oct', categoryId: salaire.id });
    // Gain Jeux d'argent le 28/10 : ne doit JAMAIS être reporté.
    bStore.createManualTransaction('moi', { date: '2026-10-28', amount: 120, merchantLabel: 'Acme Gaming Win', categoryId: jeux.id });
    bStore.createManualTransaction('moi', { date: '2026-11-01', amount: -900, merchantLabel: 'Loyer Nov', categoryId: loyer.id });
    bStore.createManualTransaction('moi', { date: '2026-11-05', amount: -200, merchantLabel: 'Courses Nov', categoryId: courses.id });
    // Salaire mi-mois (< 25) : ne doit pas être reporté.
    bStore.createManualTransaction('moi', { date: '2026-11-15', amount: 400, merchantLabel: 'Acompte Salaire', categoryId: salaire.id });
    // Salaire du 28/11 : reporté en déc. 2026 (donc exclu de nov. 2026 et du cumul annuel au 29/11).
    bStore.createManualTransaction('moi', { date: '2026-11-28', amount: 3200, merchantLabel: 'Salaire Nov', categoryId: salaire.id });

    const getJson = async (p) => (await fetch(`${base}${p}`)).json();

    // 0. Par défaut, le report est actif dès le 25.
    assert.equal(engine.overview('moi', { mode: 'cycle', anchor: '2026-11-10', today: '2026-11-29' }).salaryCarryoverDay, 25);
    const offRes = await fetch(`${base}/api/patrimoine/moi/settings-patch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: { budget: { salaryCarryoverDay: 0 } } }),
    });
    assert.equal(offRes.status, 200);

    // 1. Report désactivé (salaryCarryoverDay = 0) : comportement inchangé.
    const ovNovOff = engine.overview('moi', { mode: 'cycle', anchor: '2026-11-10', today: '2026-11-29' });
    assert.equal(ovNovOff.salaryCarryoverDay, 0);
    assert.equal(ovNovOff.kpis.income, 3600); // 400 + 3200 (pas le 3100 du 28/10)
    const txNovOff = await getJson(`/api/patrimoine/moi/budget/transactions?from=2026-11-01&to=2026-11-30&categoryId=${salaire.id}`);
    assert.equal(txNovOff.total, 2);
    assert.ok(txNovOff.items.every((t) => t.budgetDate === undefined));

    // 2. Activer salaryCarryoverDay = 25 via HTTP settings-patch.
    const patchRes = await fetch(`${base}/api/patrimoine/moi/settings-patch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: { budget: { salaryCarryoverDay: 25 } } }),
    });
    assert.equal(patchRes.status, 200);

    // Synthèse novembre 2026 : reçoit le salaire du 28/10 (3100) + acompte du 15/11 (400) = 3500 ; exclut le 28/11 (3200).
    const ovNov = engine.overview('moi', { mode: 'cycle', anchor: '2026-11-10', today: '2026-11-29' });
    assert.equal(ovNov.salaryCarryoverDay, 25);
    assert.equal(ovNov.kpis.income, 3500);
    assert.equal(ovNov.kpis.expense, 1100);

    // Synthèse octobre 2026 : reçoit le salaire du 28/09 (3000) + gain Jeux du 28/10 (120) = 3120 ; n'inclut plus le 28/10 (3100).
    const ovOct = engine.overview('moi', { mode: 'cycle', anchor: '2026-10-15', today: '2026-11-29' });
    assert.equal(ovOct.kpis.income, 3120);
    assert.equal(ovOct.kpis.expense, 900);

    // Cas bord mode === 'year' au 2026-11-29 :
    // inclut 28/12/2025 (budgetDate 2026-01-01) + 28/09 (3000) + 28/10 (3100) + 15/11 (400) + Acme Gaming 28/10 (120) = 9420 ;
    // exclut 28/11/2026 (budgetDate 2026-12-01 > 2026-11-29) !
    const ovYear = engine.overview('moi', { mode: 'year', anchor: '2026-11-29', today: '2026-11-29' });
    assert.equal(ovYear.kpis.income, 9420);

    // indicatorsContext au 2026-11-15 : cycle courant (nov.) compte bien le salaire du 28/10 (3100) + acompte 15/11 (400) = 3500 !
    const ind = engine.indicatorsContext('moi', '2026-11-15');
    assert.equal(ind.budgetSummary.cycleIncome, 3500);
    assert.equal(ind.budgetSummary.cycleExpense, 1100);

    // monthSummary('moi', '2026-11') cohérent avec la Synthèse de novembre.
    const msNov = engine.monthSummary('moi', '2026-11');
    assert.equal(msNov.income, 3500);
    assert.equal(msNov.expense, 1100);

    // HTTP GET /budget/transactions filtré sur novembre + catégorie Salaire : renvoie 28/10 (avec budgetDate) + 15/11 (sans budgetDate), exclut 28/11.
    const txNovSal = await getJson(`/api/patrimoine/moi/budget/transactions?from=2026-11-01&to=2026-11-30&categoryId=${salaire.id}`);
    assert.equal(txNovSal.total, 2);
    const salOct28 = txNovSal.items.find((t) => t.date === '2026-10-28');
    const salNov15 = txNovSal.items.find((t) => t.date === '2026-11-15');
    assert.ok(salOct28 && salOct28.budgetDate === '2026-11-01', 'salaire du 28/10 rattaché à novembre avec budgetDate exposé');
    assert.ok(salNov15 && salNov15.budgetDate === undefined, 'salaire du 15/11 sans budgetDate');
    assert.equal(txNovSal.items.some((t) => t.date === '2026-11-28'), false);

    // Pagination exacte sur la fenêtre élargie (novembre toutes catégories = 4 ops : 15/11, 05/11, 01/11, 28/10).
    const txNovPage = await getJson('/api/patrimoine/moi/budget/transactions?from=2026-11-01&to=2026-11-30&limit=2&offset=2');
    assert.equal(txNovPage.total, 4);
    assert.equal(txNovPage.items.length, 2);
    assert.equal(txNovPage.items[1].date, '2026-10-28');
    assert.equal(txNovPage.items[1].budgetDate, '2026-11-01');

    // HTTP GET /budget/transactions octobre : Acme Gaming 28/10 reste présent sans budgetDate, salaire 28/10 absent, salaire 28/09 présent avec budgetDate.
    const txOct = await getJson('/api/patrimoine/moi/budget/transactions?from=2026-10-01&to=2026-10-31');
    assert.equal(txOct.total, 3);
    assert.ok(txOct.items.some((t) => t.merchantLabel === 'Acme Gaming Win' && t.budgetDate === undefined));
    assert.ok(txOct.items.some((t) => t.merchantLabel === 'Salaire Sept' && t.budgetDate === '2026-10-01'));
    assert.equal(txOct.items.some((t) => t.merchantLabel === 'Salaire Oct'), false);

    // Bundle HTTP GET /budget/overview?bundle=full et bundle=period : renvoie tout le nécessaire en une seule requête,
    // tout en laissant la réponse par défaut (sans bundle) inchangée.
    const ovPlain = await getJson('/api/patrimoine/moi/budget/overview?mode=cycle&anchor=2026-11-10');
    assert.equal(ovPlain.periodTransactions, undefined);
    assert.equal(ovPlain.categories, undefined);

    const ovPeriod = await getJson('/api/patrimoine/moi/budget/overview?mode=cycle&anchor=2026-11-10&bundle=period');
    assert.equal(ovPeriod.categories, undefined);
    assert.equal(ovPeriod.periodTransactions.complete, true);
    assert.equal(ovPeriod.periodTransactions.items.length, 4);
    assert.ok(ovPeriod.periodTransactions.items.some((t) => t.date === '2026-10-28' && t.budgetDate === '2026-11-01'));

    const ovFull = await getJson('/api/patrimoine/moi/budget/overview?mode=cycle&anchor=2026-11-10&bundle=full');
    assert.equal(ovFull.periodTransactions.complete, true);
    assert.equal(ovFull.periodTransactions.items.length, 4);
    assert.ok(Array.isArray(ovFull.categories) && ovFull.categories.length > 0);
    assert.ok(Array.isArray(ovFull.accounts));
    assert.ok(Array.isArray(ovFull.rules));
    assert.ok(ovFull.recurringFull && Array.isArray(ovFull.recurringFull.items));
    assert.equal(bStore.countUncategorized('moi'), 0);
  } finally {
    server.close();
  }
});

test('Resynchro DSP2 + processAfterSync : conserve les renommages de règles, le rattachement récurrent et ré-applique renameTo après enrichissement', async () => {
  const { store, budgetStore, engine } = await setup();
  try {
    openBank(store, { budgetStore, log: () => {} });
    const linkId = Number(store.db.prepare("INSERT INTO bank_links (person, aspsp, country, session_id, valid_until, created_at) VALUES ('moi', 'BoursoBank', 'FR', 's1', '2027-05-04T00:00:00Z', '2026-11-01T00:00:00Z')").run().lastInsertRowid);
    const caccId = Number(store.db.prepare("INSERT INTO bank_accounts (link_id, person, uid, name, product, type, currency, sync_tx, in_budget) VALUES (?, 'moi', 'u1', 'CAV', 'Checking Account', 'CACC', 'EUR', 1, 1)").run(linkId).lastInsertRowid);

    const assur = budgetStore.categoryBySlug('moi', 'assurance-habitation');
    const telecom = budgetStore.categoryBySlug('moi', 'telecom');

    // Règles avec renameTo + isRecurring.
    engine.createAndApplyRule('moi', {
      matchType: 'keyword',
      pattern: 'acme sport guard',
      direction: 'debit',
      categoryId: assur.id,
      renameTo: 'Gear Insurance',
      isRecurring: true,
      recurringCadence: 'monthly',
    });
    engine.createAndApplyRule('moi', {
      matchType: 'keywords_all',
      pattern: 'orange fibre',
      direction: 'debit',
      categoryId: telecom.id,
      renameTo: 'Orange Fibre',
      isRecurring: true,
      recurringCadence: 'monthly',
    });

    // Synchro initiale : 3 mensualités Gear Insurance + 2 mensualités Orange Fibre + 1 Orange initialement sans détail fibre + 1 verrouillée manuellement.
    budgetStore.upsertBankTransactions('moi', caccId, [
      { externalId: 'guard-09', date: '2026-09-28', amount: -9.9, currency: 'EUR', status: 'BOOK', description: 'CARTE 27/09/26 ACME SPORT GUARD CB*1234' },
      { externalId: 'guard-10', date: '2026-10-28', amount: -9.9, currency: 'EUR', status: 'BOOK', description: 'CARTE 27/10/26 ACME SPORT GUARD CB*1234' },
      { externalId: 'guard-11', date: '2026-11-28', amount: -9.9, currency: 'EUR', status: 'BOOK', description: 'CARTE 27/11/26 ACME SPORT GUARD CB*1234' },
      { externalId: 'ora-10', date: '2026-10-30', amount: -34.99, currency: 'EUR', status: 'BOOK', description: 'PRLV SEPA ORANGE SA · Votre abonnement fibre 0123' },
      { externalId: 'ora-11', date: '2026-11-30', amount: -34.99, currency: 'EUR', status: 'BOOK', description: 'PRLV SEPA ORANGE SA · Votre abonnement fibre 0123' },
      { externalId: 'ora-enrich', date: '2026-11-29', amount: -34.99, currency: 'EUR', status: 'BOOK', description: 'PRLV SEPA ORANGE SA' },
      { externalId: 'ora-locked', date: '2026-11-25', amount: -34.99, currency: 'EUR', status: 'BOOK', description: 'PRLV SEPA ORANGE SA' },
    ], { now: new Date('2026-11-30T08:00:00Z'), complete: true });

    engine.processAfterSync('moi', '2026-11-30');

    const txGuard11 = budgetStore.listTransactions('moi').items.find((x) => x.externalId === 'guard-11');
    const txOra11 = budgetStore.listTransactions('moi').items.find((x) => x.externalId === 'ora-11');
    const txOraEnrich = budgetStore.listTransactions('moi').items.find((x) => x.externalId === 'ora-enrich');
    const txOraLocked = budgetStore.listTransactions('moi').items.find((x) => x.externalId === 'ora-locked');

    assert.equal(txGuard11.merchantLabel, 'Gear Insurance');
    assert.equal(txGuard11.merchantKey, 'gear insurance');
    assert.ok(txGuard11.recurringId, 'guard-11 rattachée à sa série récurrente');
    assert.equal(txOra11.merchantLabel, 'Orange Fibre');
    assert.ok(txOra11.recurringId, 'ora-11 rattachée à sa série récurrente');

    // Verrouillage manuel sur ora-locked : ne doit jamais être écrasé par la règle même après enrichissement.
    budgetStore.updateTransaction('moi', txOraLocked.id, { merchantLabel: 'Orange Perso', categoryId: telecom.id });

    // Resynchro DSP2 :
    // - guard-11 revient avec des espaces supplémentaires
    // - ora-11 revient tronquée sans la partie fibre
    // - ora-enrich et ora-locked reviennent enrichies avec la mention fibre
    budgetStore.upsertBankTransactions('moi', caccId, [
      { externalId: 'guard-11', date: '2026-11-28', amount: -9.9, currency: 'EUR', status: 'BOOK', description: 'CARTE 27/11/26 ACME SPORT GUARD   CB*1234' },
      { externalId: 'ora-11', date: '2026-11-30', amount: -34.99, currency: 'EUR', status: 'BOOK', description: 'PRLV SEPA ORANGE SA' },
      { externalId: 'ora-enrich', date: '2026-11-29', amount: -34.99, currency: 'EUR', status: 'BOOK', description: 'PRLV SEPA ORANGE SA · Votre abonnement fibre 0123' },
      { externalId: 'ora-locked', date: '2026-11-25', amount: -34.99, currency: 'EUR', status: 'BOOK', description: 'PRLV SEPA ORANGE SA · Votre abonnement fibre 0123' },
    ], { now: new Date('2026-12-01T08:00:00Z'), complete: true });

    engine.processAfterSync('moi', '2026-12-01');

    // Vérification Test 1 : Gear Insurance conserve son renommage et son rattachement récurrent (lastDate = 2026-11-28).
    const guard11After = budgetStore.getTransaction('moi', txGuard11.id);
    assert.equal(guard11After.merchantLabel, 'Gear Insurance');
    assert.equal(guard11After.merchantKey, 'gear insurance');
    assert.ok(guard11After.recurringId, 'guard-11 reste rattachée à sa série après resynchro');
    const recGuard = budgetStore.listRecurring('moi').find((r) => r.merchantKey === 'gear insurance');
    assert.ok(recGuard && recGuard.lastDate === '2026-11-28');

    // Vérification Test 2 : Orange Fibre conserve sa description complète et son renommage.
    const ora11After = budgetStore.getTransaction('moi', txOra11.id);
    assert.equal(ora11After.description, 'PRLV SEPA ORANGE SA · Votre abonnement fibre 0123');
    assert.equal(ora11After.merchantLabel, 'Orange Fibre');
    assert.equal(ora11After.merchantKey, 'orange fibre');
    assert.ok(ora11After.recurringId);

    // Vérification Test 3 & filet de sécurité : ora-enrich reçoit la description riche ET est renommée Orange Fibre avant detectRecurring.
    const oraEnrichAfter = budgetStore.getTransaction('moi', txOraEnrich.id);
    assert.equal(oraEnrichAfter.description, 'PRLV SEPA ORANGE SA · Votre abonnement fibre 0123');
    assert.equal(oraEnrichAfter.merchantLabel, 'Orange Fibre');
    assert.equal(oraEnrichAfter.merchantKey, 'orange fibre');
    assert.ok(oraEnrichAfter.recurringId, 'ora-enrich rattachée à la série Orange Fibre dès le processAfterSync');

    // Verrou manuel préservé malgré l'enrichissement.
    const oraLockedAfter = budgetStore.getTransaction('moi', txOraLocked.id);
    assert.equal(oraLockedAfter.merchantLabel, 'Orange Perso');
    assert.equal(oraLockedAfter.merchantManual, true);
  } finally {
    store.close();
  }
});


test('Abonnements : reste à payer avant le prochain salaire (moteur, overview et HTTP)', async () => {
  const server = createAppServer({ patrimoineDb: ':memory:', access: null });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const { store: bStore, engine } = await server.patrimoineBudget();
    const salaire = bStore.categoryBySlug('moi', 'salaire');
    const loisirs = bStore.categoryBySlug('moi', 'loisirs');
    const today = parisDate();
    const shift = (d) => { const x = new Date(`${today}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + d); return x.toISOString().slice(0, 10); };

    // Sans salaire : pas de total.
    assert.equal(engine.recurring('moi', today).untilSalary, null);

    // Salaire reçu il y a 20 jours + acompte il y a 3 jours → prochain salaire ≈ dans 10-11 jours.
    bStore.createManualTransaction('moi', { date: shift(-20), amount: 2600, merchantLabel: 'Salaire', categoryId: salaire.id });
    bStore.createManualTransaction('moi', { date: shift(-3), amount: 300, merchantLabel: 'Acompte', categoryId: salaire.id });
    bStore.saveRecurring('moi', { label: 'Netflix', amount: 15.99, cadence: 'monthly', categoryId: loisirs?.id ?? null, status: 'confirmed', nextDueDate: shift(2) });
    bStore.saveRecurring('moi', { label: 'Box', amount: 30, cadence: 'monthly', categoryId: loisirs?.id ?? null, status: 'confirmed', nextDueDate: shift(25) });

    const res = engine.recurring('moi', today);
    assert.equal(res.untilSalary.source, 'transactions');
    assert.ok(res.untilSalary.date > shift(5) && res.untilSalary.date < shift(15));
    assert.equal(res.untilSalary.expense, 15.99);
    assert.equal(res.untilSalary.count, 1);

    assert.deepEqual(engine.overview('moi', { today }).recurring.untilSalary, res.untilSalary);
    const http = await (await fetch(`http://127.0.0.1:${port}/api/patrimoine/moi/budget/recurring`)).json();
    assert.deepEqual(http.untilSalary, res.untilSalary);
  } finally {
    server.close();
  }
});

test('overview : nom du mois dans la langue de l’instance, vue Année marquée', async () => {
  const { store, engine } = await setup();
  try {
    const label = (mode = 'cycle') => engine.overview('moi', { mode, anchor: '2026-08-10', today: '2026-12-22' }).range;
    store.setLanguage('fr');
    assert.match(label().label, /août/i);
    store.setLanguage('en');
    assert.match(label().label, /aug/i);
    assert.equal(label('year').mode, 'year');
  } finally {
    store.close?.();
  }
});
