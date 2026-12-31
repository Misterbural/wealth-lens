import './people.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import { createAppServer } from '../src/server.js';
import { mcpWriteConfigFromEnv, openMcpStore } from '../src/patrimoine-mcp-write.js';
import { openStore } from '../src/patrimoine-store.js';

function httpJson(port, p, { method = 'POST', body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? '' : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: p,
      method,
      headers: {
        Host: `localhost:${port}`,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...headers,
      },
    }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

const rpc = (port, body, headers = {}) => httpJson(port, '/mcp', { method: 'POST', body, headers });
const callTool = async (port, name, args = {}, headers = {}) => {
  const r = await rpc(port, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, headers);
  return { httpStatus: r.status, result: r.body?.result, error: r.body?.error };
};

test('mcpWriteConfigFromEnv : désactivé par défaut et filtre les scopes inconnus', () => {
  assert.deepEqual(mcpWriteConfigFromEnv({}), { enabled: false, rawEnabled: false, scopes: [], writeLimit: 60 });
  assert.deepEqual(mcpWriteConfigFromEnv({ MCP_WRITE_ENABLED: 'true', MCP_WRITE_SCOPES: '' }), { enabled: false, rawEnabled: true, scopes: [], writeLimit: 60 });
  assert.deepEqual(
    mcpWriteConfigFromEnv({ MCP_WRITE_ENABLED: 'true', MCP_WRITE_SCOPES: 'budget:write, hack:all, suivi:write' }),
    { enabled: true, rawEnabled: true, scopes: ['budget:write', 'suivi:write'], writeLimit: 60 },
  );
});

test('MCP : double verrou (env × UI), nouveaux outils lecture, et refus en mode lecture seule', async () => {
  const server = createAppServer({
    patrimoineDb: ':memory:',
    mcpWriteConfig: { enabled: true, rawEnabled: true, scopes: ['budget:write', 'suivi:write', 'portefeuille:write', 'sync:trigger'] },
    fetchQuotes: async (ps) => ps.map((p, index) => ({ index, symbol: 'X.PA', price: 100, date: '2026-11-10' })),
    access: null,
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    // 1. Env activé mais UI OFF -> aucun outil d'écriture dans tools/list et appel refusé !
    const listOff = (await rpc(port, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).body.result.tools;
    assert.ok(listOff.every((t) => t.annotations.readOnlyHint === true));
    assert.ok(listOff.some((t) => t.name === 'get_budget_summary'));
    assert.ok(listOff.some((t) => t.name === 'get_budget_categories'));
    assert.ok(listOff.some((t) => t.name === 'get_wealth_indicators'));
    assert.ok(listOff.some((t) => t.name === 'get_bank_status'));

    const catRes = await callTool(port, 'get_budget_categories', { personne: 'alice' });
    assert.equal(catRes.result.isError, false);
    assert.ok(catRes.result.structuredContent.categories.some((c) => c.slug === 'courses' && c.feuille === true));
    assert.ok(Array.isArray(catRes.result.structuredContent.regles));

    const refused = await callTool(port, 'manage_task', { personne: 'alice', action: 'ajouter', texte: 'Refusée' });
    assert.equal(refused.result.isError, true);
    assert.match(refused.result.content[0].text, /non autorisé/);

    // 2. Activer tous les scopes dans les Réglages UI pour alice.
    const act = await httpJson(port, '/api/patrimoine/alice/mcp', {
      method: 'POST',
      body: { op: 'scopes', writeScopes: { 'budget:write': true, 'suivi:write': true, 'portefeuille:write': true, 'sync:trigger': true } },
    });
    assert.equal(act.status, 200);
    assert.equal(act.body.effectiveScopes.length, 4);

    // 3. Outils d'écriture maintenant visibles dans tools/list (aucun outil de suppression portefeuille).
    const listOn = (await rpc(port, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).body.result.tools;
    const names = new Set(listOn.map((t) => t.name));
    assert.ok(names.has('categorize_transactions'));
    assert.ok(names.has('add_movement'));
    assert.ok(names.has('sync_banks'));
    assert.ok(!names.has('supprimer_position') && !names.has('supprimer_mouvement'));

    // 4. budget:write — création idempotente, dry_run catégorisation, protection category_manual.
    const txCreate = await callTool(port, 'create_manual_transaction', {
      personne: 'alice', date: '2026-04-10', montant: -45.5, libelle: 'COMPTOIR ZELDA PARIS', cle_idempotence: 'mcp-tx-1',
    });
    assert.equal(txCreate.result.isError, false);
    const txId = txCreate.result.structuredContent.transaction.id;

    const txDup = await callTool(port, 'create_manual_transaction', {
      personne: 'alice', date: '2026-04-10', montant: -45.5, libelle: 'COMPTOIR ZELDA PARIS', cle_idempotence: 'mcp-tx-1',
    });
    assert.equal(txDup.result.structuredContent.deduplicated, true);
    assert.equal(txDup.result.structuredContent.transaction.id, txId);

    const dryCat = await callTool(port, 'categorize_transactions', {
      personne: 'alice', ids: [txId], categorie: 'restaurants', dry_run: true,
    });
    assert.equal(dryCat.result.structuredContent.dryRun, true);
    assert.equal(dryCat.result.structuredContent.misesAJour, 1);

    // Vérifier qu'en dry_run rien n'a été écrit.
    const budget = await server.patrimoineBudget();
    assert.equal(budget.store.getTransaction('alice', txId).categoryId, null);

    // Poser une catégorie manuellement, vérifier que MCP la respecte par défaut puis l'écrase avec forcer_manuel.
    const courses = budget.store.categoryBySlug('alice', 'courses');
    budget.store.updateTransaction('alice', txId, { categoryId: courses.id, categoryManual: true });

    const blockedMan = await callTool(port, 'categorize_transactions', {
      personne: 'alice', ids: [txId], categorie: 'restaurants',
    });
    assert.equal(blockedMan.result.structuredContent.misesAJour, 0);
    assert.deepEqual(blockedMan.result.structuredContent.ignoreesManuelles, [txId]);

    const forcedMan = await callTool(port, 'categorize_transactions', {
      personne: 'alice', ids: [txId], categorie: 'restaurants', forcer_manuel: true,
    });
    assert.equal(forcedMan.result.structuredContent.misesAJour, 1);

    // Règle, enveloppe, abonnement + lecture budget.
    const ruleRes = await callTool(port, 'create_budget_rule', { personne: 'alice', motif: 'comptoir zelda', categorie: 'restaurants', dry_run: false });
    assert.equal(ruleRes.result.isError, false);
    const envRes = await callTool(port, 'manage_budget_envelope', { personne: 'alice', action: 'definir', categorie: 'alimentation', montant: 600 });
    assert.equal(envRes.result.isError, false);
    const recRes = await callTool(port, 'manage_subscription', { personne: 'alice', action: 'creer', libelle: 'Netflix', montant: 15.99, cadence: 'monthly', prochaine_echeance: '2026-05-01' });
    assert.equal(recRes.result.isError, false);

    for (const roName of ['get_budget_summary', 'get_budget_cashflow', 'get_budget_transactions', 'get_budget_subscriptions', 'get_budget_envelopes', 'get_wealth_indicators', 'get_bank_status']) {
      const ro = await callTool(port, roName, { personne: 'alice' });
      assert.equal(ro.result.isError, false, `${roName}: ${ro.result.content[0].text}`);
    }

    // 5. suivi:write — tâche + note.
    const todo = await callTool(port, 'manage_task', { personne: 'alice', action: 'ajouter', texte: 'Vérifier PEA' });
    assert.equal(todo.result.isError, false);
    const done = await callTool(port, 'manage_task', { personne: 'alice', action: 'terminer', index: 0 });
    assert.equal(done.result.structuredContent.tache.done, true);
    const yearly = await callTool(port, 'manage_task', { personne: 'alice', action: 'ajouter', texte: 'Sortie PEE', echeance: '2026-06-01', repetition: 'annuelle' });
    assert.equal(yearly.result.isError, false);
    const yIdx = yearly.result.structuredContent.index;
    const yDone = await callTool(port, 'manage_task', { personne: 'alice', action: 'terminer', index: yIdx });
    assert.equal(yDone.result.structuredContent.tache.done, true);
    assert.equal(yDone.result.structuredContent.prochaine.tache.repeat, 'yearly');
    assert.ok(yDone.result.structuredContent.prochaine.tache.due > '2026-06-01');
    const yReopen = await callTool(port, 'manage_task', { personne: 'alice', action: 'rouvrir', index: yDone.result.structuredContent.index });
    assert.equal(yReopen.result.structuredContent.tache.done, false);
    assert.equal((await server.patrimoineStore()).read('alice').todos.filter((t) => t.text === 'Sortie PEE').length, 1);
    const note = await callTool(port, 'manage_note', { personne: 'alice', action: 'ajouter', titre: 'Stratégie', texte: 'DCA mensuel' });
    assert.equal(note.result.isError, false);

    // 6. portefeuille:write — add_movement atomique + idempotence + profil + relevé + protection banque.
    const dryMv = await callTool(port, 'add_movement', {
      personne: 'alice', date: '2026-04-01', type: 'achat', enveloppe: 'PEA', support: 'ETF World', isin: 'FR0011869353',
      quantite: 5, prix: 100, classe: 'Actions', cle_idempotence: 'mv-1', dry_run: true,
    });
    assert.equal(dryMv.result.structuredContent.dryRun, true);
    assert.equal((await server.patrimoineStore()).read('alice').movements.length, 0);

    const mv1 = await callTool(port, 'add_movement', {
      personne: 'alice', date: '2026-04-01', type: 'achat', enveloppe: 'PEA', support: 'ETF World', isin: 'FR0011869353',
      quantite: 5, prix: 100, classe: 'Actions', cle_idempotence: 'mv-1',
    });
    assert.equal(mv1.result.isError, false);
    assert.equal(mv1.result.structuredContent.position.quantity, 5);

    const mv1Dup = await callTool(port, 'add_movement', {
      personne: 'alice', date: '2026-04-01', type: 'achat', enveloppe: 'PEA', support: 'ETF World', isin: 'FR0011869353',
      quantite: 5, prix: 100, classe: 'Actions', cle_idempotence: 'mv-1',
    });
    assert.equal(mv1Dup.result.structuredContent.deduplicated, true);
    // Ancien nom français : alias non listé, même outil, même clé d'idempotence.
    const mv1Legacy = await callTool(port, 'ajouter_mouvement', {
      personne: 'alice', date: '2026-04-01', type: 'achat', enveloppe: 'PEA', support: 'ETF World', isin: 'FR0011869353',
      quantite: 5, prix: 100, classe: 'Actions', cle_idempotence: 'mv-1',
    });
    assert.equal(mv1Legacy.result.structuredContent.deduplicated, true);
    assert.equal((await server.patrimoineStore()).read('alice').movements.length, 1);

    const profRes = await callTool(port, 'update_profile', { personne: 'alice', profil: { tmi: 30, safetyNetMonths: 6, monthlyEssentialOverride: 2000 } });
    assert.equal(profRes.result.structuredContent.profil.tmi, 30);

    const snapRes = await callTool(port, 'record_monthly_statement', { personne: 'alice', mois: '2026-04' });
    assert.equal(snapRes.result.isError, false);

    // 7. Rate-limit sur refresh_quotes (6/h max -> 7e appel bloqué).
    for (let i = 0; i < 6; i++) {
      const q = await callTool(port, 'refresh_quotes', { personne: 'alice', forcer: true });
      assert.equal(q.result.isError, false, `appel ${i + 1}`);
    }
    const q7 = await callTool(port, 'refresh_quotes', { personne: 'alice', forcer: true });
    assert.equal(q7.result.isError, true);
    assert.match(q7.result.content[0].text, /Limite de fréquence/);

    // 8. Audit trail présent dans GET /api/patrimoine/alice/mcp.
    const status = await httpJson(port, '/api/patrimoine/alice/mcp', { method: 'GET' });
    assert.equal(status.status, 200);
    assert.ok(status.body.audit.length >= 10);
    assert.ok(status.body.audit.some((a) => a.ok === false && a.tool === 'manage_task'));

    // Ventes crypto marquées « échange » : tout ou rien, réversible, crypto seulement.
    const crypto = { personne: 'alice', enveloppe: 'Ledger', support: 'Bitcoin' };
    await callTool(port, 'add_movement', { ...crypto, date: '2026-01-05', type: 'achat', quantite: 1, montant: 1000, classe: 'Crypto', cle_idempotence: 'sw-1' });
    await callTool(port, 'add_movement', { ...crypto, date: '2026-02-05', type: 'vente', quantite: 0.2, montant: 300, cle_idempotence: 'sw-2' });
    const second = await callTool(port, 'add_movement', { ...crypto, date: '2026-02-05', type: 'vente', quantite: 0.1, montant: 150, echange_crypto: true, cle_idempotence: 'sw-3' });
    assert.equal(second.result.structuredContent.mouvement.swap, true);
    const swaps = async () => (await server.patrimoineStore()).read('alice').movements.filter((m) => m.swap).map((m) => m.quantity);
    const mark = (ventes, extra = {}) => callTool(port, 'mark_crypto_swaps', { personne: 'alice', enveloppe: 'Ledger', ventes, ...extra });
    const sale = { date: '2026-02-05', support: 'Bitcoin', quantite: 0.2 };
    assert.match((await mark([{ date: '2026-02-05', support: 'Bitcoin' }])).result.content[0].text, /Plusieurs ventes/);
    assert.match((await mark([sale, { date: '2026-02-06', support: 'Bitcoin' }])).result.content[0].text, /introuvable/);
    assert.equal((await mark([sale], { dry_run: true })).result.structuredContent.modifiees, 1);
    assert.deepEqual(await swaps(), [0.1]);
    assert.equal((await mark([sale])).result.structuredContent.modifiees, 1);
    assert.deepEqual(await swaps(), [0.2, 0.1]);
    assert.equal((await mark([sale])).result.structuredContent.dejaAJour, 1);
    const journal = await callTool(port, 'get_movements', { personne: 'alice', type: 'vente' });
    assert.deepEqual(journal.result.structuredContent.mouvements.map((m) => [m.libelleType, m.echangeCrypto]), [['Échange crypto', true], ['Échange crypto', true]]);
    const line = (await callTool(port, 'get_positions', { personne: 'alice', recherche: 'bitcoin' })).result.structuredContent.positions[0];
    assert.equal(line.plusValueRealisee, 0);
    assert.equal(line.plusValueEchangesNonImposee, 150);
    assert.equal((await mark([sale], { echange: false })).result.structuredContent.modifiees, 1);
    assert.deepEqual(await swaps(), [0.1]);
    // Vraie vente ensuite : le gain reporté correspondant entre dans la plus-value réalisée.
    // Coût 1 000 € ; échange de 0,1 pour 150 € (50 € reportés) ; ventes en euros de 0,2 avant l'échange (+100 €), puis de 0,35 au prix coûtant : 50 × 350 / 700 = 25 €.
    await callTool(port, 'add_movement', { ...crypto, date: '2026-03-05', type: 'vente', quantite: 0.35, montant: 350, cle_idempotence: 'sw-5' });
    const after = (await callTool(port, 'get_positions', { personne: 'alice', recherche: 'bitcoin' })).result.structuredContent.positions[0];
    assert.equal(after.dontGainsDEchangeDevenusImposables, 25);
    assert.equal(after.plusValueRealisee, 125);
    const notCrypto = await callTool(port, 'add_movement', { personne: 'alice', date: '2026-04-02', type: 'vente', enveloppe: 'PEA', support: 'ETF World', isin: 'FR0011869353', quantite: 1, prix: 100, echange_crypto: true, cle_idempotence: 'sw-4' });
    assert.equal(notCrypto.result.isError, true);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('MCP clés Bearer pdm_… : scopes, isolation par personne, révocation et refus hors /mcp', async () => {
  const server = createAppServer({
    patrimoineDb: ':memory:',
    mcpWriteConfig: { enabled: true, rawEnabled: true, scopes: ['budget:write', 'suivi:write'] },
    access: null,
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    // Active budget:write + suivi:write dans l'UI pour alice.
    await httpJson(port, '/api/patrimoine/alice/mcp', {
      method: 'POST',
      body: { op: 'scopes', writeScopes: { 'budget:write': true, 'suivi:write': true } },
    });

    // Crée une clé Bearer pour alice avec UNIQUEMENT suivi:write.
    const created = await httpJson(port, '/api/patrimoine/alice/mcp', {
      method: 'POST',
      body: { op: 'create-key', name: 'Test Agent', scopes: ['suivi:write'] },
    });
    assert.equal(created.status, 200);
    const token = created.body.key.token;
    const keyId = created.body.key.id;
    assert.match(token, /^pdm_[a-f0-9]{8}_[a-f0-9]{32}$/);
    const auth = { Authorization: `Bearer ${token}` };

    // 1. Refusée hors /mcp (ex. /api/patrimoine/alice) -> 403 !
    const apiBlocked = await httpJson(port, '/api/patrimoine/alice', { method: 'GET', headers: auth });
    assert.equal(apiBlocked.status, 403);

    // 2. Clé invalide sur /mcp -> 401 !
    const bad = await rpc(port, { jsonrpc: '2.0', id: 1, method: 'ping' }, { Authorization: 'Bearer pdm_00000000_00000000000000000000000000000000' });
    assert.equal(bad.status, 401);

    // 3. Clé valide : ne voit que alice, expose suivi:write mais PAS budget:write.
    const list = (await rpc(port, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, auth)).body.result.tools;
    const names = new Set(list.map((t) => t.name));
    assert.ok(names.has('manage_task'));
    assert.ok(!names.has('categorize_transactions'));

    // 4. Isolation personne : lecture de bob refusée.
    const cross = await callTool(port, 'get_summary', { personne: 'bob' }, auth);
    assert.equal(cross.result.isError, true);
    assert.match(cross.result.content[0].text, /limitée au patrimoine/);

    // 5. Scope autorisé sur alice : fonctionne.
    const okWrite = await callTool(port, 'manage_task', { personne: 'alice', action: 'ajouter', texte: 'Via Bearer' }, auth);
    assert.equal(okWrite.result.isError, false);

    // 6. Scope non inclus dans la clé : refusé.
    const noScope = await callTool(port, 'create_manual_transaction', {
      personne: 'alice', date: '2026-04-10', montant: -10, libelle: 'Test', cle_idempotence: 'k1',
    }, auth);
    assert.equal(noScope.result.isError, true);

    // 7. Révocation -> immédiatement 401 !
    await httpJson(port, '/api/patrimoine/alice/mcp', { method: 'POST', body: { op: 'revoke-key', id: keyId } });
    const revoked = await rpc(port, { jsonrpc: '2.0', id: 3, method: 'ping' }, auth);
    assert.equal(revoked.status, 401);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('MCP Budget complet : get_budget_merchants, update_transactions, règles avec renommer_en (présent & futur), manage_budget_rule/category et MCP_WRITE_RATE_LIMIT', async () => {
  // Configuration rate-limit personnalisée et bornée.
  assert.equal(mcpWriteConfigFromEnv({ MCP_WRITE_ENABLED: 'true', MCP_WRITE_SCOPES: 'budget:write' }).writeLimit, 60);
  assert.equal(mcpWriteConfigFromEnv({ MCP_WRITE_ENABLED: 'true', MCP_WRITE_SCOPES: 'budget:write', MCP_WRITE_RATE_LIMIT: '250' }).writeLimit, 250);
  assert.equal(mcpWriteConfigFromEnv({ MCP_WRITE_ENABLED: 'true', MCP_WRITE_SCOPES: 'budget:write', MCP_WRITE_RATE_LIMIT: '9999' }).writeLimit, 600);

  const server = createAppServer({
    patrimoineDb: ':memory:',
    mcpWriteConfig: { enabled: true, rawEnabled: true, scopes: ['budget:write'], writeLimit: 120 },
    access: null,
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    await httpJson(port, '/api/patrimoine/alice/mcp', {
      method: 'POST',
      body: { op: 'scopes', writeScopes: { 'budget:write': true } },
    });

    const budget = await server.patrimoineBudget();
    // Injecte des opérations bancaires DSP2 simulées (dont Amazon Prime 6,99 € vs achat Amazon 59 € et Free bruyant).
    budget.store.upsertBankTransactions('alice', 1, [
      { externalId: 'ext-1', date: '2026-04-02', amount: -6.99, counterparty: 'AMZN MKTP FR', description: 'CARTE 02/04 AMZN MKTP FR PRIME' },
      { externalId: 'ext-2', date: '2026-04-05', amount: -59.0, counterparty: 'AMZN MKTP FR', description: 'CARTE 05/04 AMZN MKTP FR LIVRES' },
      { externalId: 'ext-3', date: '2026-04-08', amount: -19.99, counterparty: 'PRLV SEPA FREE MOBILE 849201', description: 'PRLV SEPA FREE MOBILE 849201' },
      { externalId: 'ext-4', date: '2026-04-10', amount: -32.4, counterparty: 'BOULANGERIE DU COIN', description: 'CB BOULANGERIE DU COIN' },
      { externalId: 'ext-5', date: '2026-04-12', amount: 2800, counterparty: 'ACME SAS', description: 'VIR SEPA SALAIRE ACME SAS' },
    ]);
    budget.engine.processAfterSync('alice', '2026-04-15');

    // 1. get_budget_merchants + pagination get_budget_transactions.
    const mRes = await callTool(port, 'get_budget_merchants', { personne: 'alice' });
    assert.equal(mRes.result.isError, false);
    assert.equal(mRes.result.structuredContent.totalOperations, 5);
    assert.ok(mRes.result.structuredContent.marchands.length >= 4);

    const p1 = await callTool(port, 'get_budget_transactions', { personne: 'alice', direction: 'debit', limite: 2, decalage: 0 });
    assert.equal(p1.result.structuredContent.total, 4);
    assert.equal(p1.result.structuredContent.aPlus, true);
    assert.equal(p1.result.structuredContent.transactions.length, 2);
    const p2 = await callTool(port, 'get_budget_transactions', { personne: 'alice', direction: 'debit', limite: 2, decalage: 2 });
    assert.equal(p2.result.structuredContent.aPlus, false);
    assert.equal(p2.result.structuredContent.transactions.length, 2);

    // 2. create_budget_rule avec renommer_en + bornes de montant + priorité (Amazon Prime vs Amazon général).
    const rGen = await callTool(port, 'create_budget_rule', {
      personne: 'alice', motif: 'amzn mktp', direction: 'debit', categorie: 'shopping', renommer_en: 'Amazon', priorite: 0,
    });
    assert.equal(rGen.result.isError, false);
    assert.equal(rGen.result.structuredContent.renommees, 2);

    const rPrimeDry = await callTool(port, 'create_budget_rule', {
      personne: 'alice', motif: 'amzn mktp', direction: 'debit', montant_max: 8, categorie: 'services-numeriques', renommer_en: 'Amazon Prime', priorite: 10, dry_run: true,
    });
    assert.equal(rPrimeDry.result.structuredContent.dryRun, true);
    assert.equal(rPrimeDry.result.structuredContent.correspondances, 1);
    assert.equal(rPrimeDry.result.structuredContent.aRenommer, 1);

    const rPrime = await callTool(port, 'create_budget_rule', {
      personne: 'alice', motif: 'amzn mktp', direction: 'debit', montant_max: 8, categorie: 'services-numeriques', renommer_en: 'Amazon Prime', priorite: 10,
    });
    assert.equal(rPrime.result.isError, false);
    assert.equal(rPrime.result.structuredContent.renommees, 1);

    const allTx = budget.store.listTransactions('alice', { limit: 20 }).items;
    const txPrime = allTx.find((t) => t.externalId === 'ext-1');
    const txShop = allTx.find((t) => t.externalId === 'ext-2');
    assert.equal(txPrime.merchantLabel, 'Amazon Prime');
    assert.equal(budget.store.categoryById('alice', txPrime.categoryId).slug, 'services-numeriques');
    assert.equal(txShop.merchantLabel, 'Amazon');
    assert.equal(budget.store.categoryById('alice', txShop.categoryId).slug, 'shopping');
    // Les libellés bruts bancaires sont conservés intacts.
    assert.equal(txPrime.counterparty, 'AMZN MKTP FR');

    // 3. FUTURE transaction DSP2 : automatiquement catégorisée ET renommée selon la priorité des règles !
    budget.store.upsertBankTransactions('alice', 1, [
      { externalId: 'ext-future-prime', date: '2026-05-02', amount: -6.99, counterparty: 'AMZN MKTP FR', description: 'CARTE 02/05 AMZN MKTP FR' },
      { externalId: 'ext-future-shop', date: '2026-05-04', amount: -42.0, counterparty: 'AMZN MKTP FR', description: 'CARTE 04/05 AMZN MKTP FR' },
    ]);
    budget.engine.processAfterSync('alice', '2026-05-05');
    const futPrime = budget.store.listTransactions('alice', { limit: 20 }).items.find((t) => t.externalId === 'ext-future-prime');
    const futShop = budget.store.listTransactions('alice', { limit: 20 }).items.find((t) => t.externalId === 'ext-future-shop');
    assert.equal(futPrime.merchantLabel, 'Amazon Prime');
    assert.equal(budget.store.categoryById('alice', futPrime.categoryId).slug, 'services-numeriques');
    assert.equal(futShop.merchantLabel, 'Amazon');
    assert.equal(budget.store.categoryById('alice', futShop.categoryId).slug, 'shopping');

    // 4. update_transactions en lot hétérogène : renommer + verrouiller + note + exclure + refus date sur DSP2.
    const txBoul = allTx.find((t) => t.externalId === 'ext-4');
    const txFree = allTx.find((t) => t.externalId === 'ext-3');
    const modDry = await callTool(port, 'update_transactions', {
      personne: 'alice',
      modifications: [
        { id: txBoul.id, libelle: 'Boulangerie Artisanale', categorie: 'courses', note: 'Pain & croissants' },
        { id: txFree.id, exclu: true },
      ],
      verrouiller: true,
      dry_run: true,
    });
    assert.equal(modDry.result.structuredContent.dryRun, true);
    assert.equal(modDry.result.structuredContent.misesAJour, 2);
    assert.equal(budget.store.getTransaction('alice', txBoul.id).merchantManual, false);

    const modReal = await callTool(port, 'update_transactions', {
      personne: 'alice',
      modifications: [
        { id: txBoul.id, libelle: 'Boulangerie Artisanale', categorie: 'courses', note: 'Pain & croissants' },
        { id: txFree.id, exclu: true },
      ],
      verrouiller: true,
    });
    assert.equal(modReal.result.isError, false);
    assert.equal(modReal.result.structuredContent.renommees, 1);
    const boulAfter = budget.store.getTransaction('alice', txBoul.id);
    assert.equal(boulAfter.merchantLabel, 'Boulangerie Artisanale');
    assert.equal(boulAfter.merchantManual, true);
    assert.equal(boulAfter.categoryManual, true);
    assert.equal(boulAfter.note, 'Pain & croissants');
    assert.equal(budget.store.getTransaction('alice', txFree.id).excluded, true);

    // Une resynchro DSP2 ou enrichissement ne doit JAMAIS écraser un merchantManual=1.
    budget.store.upsertBankTransactions('alice', 1, [
      { externalId: 'ext-4', date: '2026-04-10', amount: -32.4, counterparty: 'BOULANGERIE DU COIN', description: 'CB BOULANGERIE DU COIN MAJ' },
    ]);
    budget.engine.enrichTransactions('alice', { force: true });
    assert.equal(budget.store.getTransaction('alice', txBoul.id).merchantLabel, 'Boulangerie Artisanale');

    // inclure_exclues dans get_budget_transactions permet de voir et ré-inclure txFree.
    const withExcl = await callTool(port, 'get_budget_transactions', { personne: 'alice', inclure_exclues: true });
    assert.ok(withExcl.result.structuredContent.transactions.some((t) => t.id === txFree.id && t.exclu === true));

    // Refus de modifier date/montant sur une opération bancaire DSP2.
    const badBankDate = await callTool(port, 'update_transactions', {
      personne: 'alice',
      modifications: [{ id: txBoul.id, date: '2026-04-01' }],
    });
    assert.equal(badBankDate.result.isError, true);
    assert.match(badBankDate.result.content[0].text, /synchronisée par la banque/);

    // 5. manage_budget_rule : modifier, reappliquer (forcer_toutes_auto), supprimer.
    const ruleId = rGen.result.structuredContent.regle.id;
    const modRule = await callTool(port, 'manage_budget_rule', {
      personne: 'alice', action: 'modifier', id: ruleId, renommer_en: 'Amazon FR', categorie: 'loisirs',
    });
    assert.equal(modRule.result.isError, false);
    assert.equal(modRule.result.structuredContent.regle.renameTo, 'Amazon FR');
    assert.equal(budget.store.getTransaction('alice', txShop.id).merchantLabel, 'Amazon FR');

    // Réapplication globale avec forcer_toutes_auto : Prime (priorité 10) reprend la main sur txPrime (6,99 €).
    const reap = await callTool(port, 'manage_budget_rule', {
      personne: 'alice', action: 'reappliquer', forcer_toutes_auto: true,
    });
    assert.equal(reap.result.isError, false);
    assert.equal(budget.store.getTransaction('alice', txPrime.id).merchantLabel, 'Amazon Prime');
    assert.equal(budget.store.categoryById('alice', budget.store.getTransaction('alice', txPrime.id).categoryId).slug, 'services-numeriques');

    const delRule = await callTool(port, 'manage_budget_rule', { personne: 'alice', action: 'supprimer', id: ruleId });
    assert.equal(delRule.result.isError, false);
    assert.equal(budget.store.getRule('alice', ruleId), null);

    // 6. manage_budget_category : creer sous-catégorie, modifier, archiver, restaurer, refus système.
    const newCat = await callTool(port, 'manage_budget_category', {
      personne: 'alice', action: 'creer', nom: 'Boulangerie', parent: 'alimentation', essentielle: true, couleur: '#d97706',
    });
    assert.equal(newCat.result.isError, false);
    const catId = newCat.result.structuredContent.categorie.id;
    assert.equal(newCat.result.structuredContent.categorie.kind, 'expense');

    const modCat = await callTool(port, 'manage_budget_category', {
      personne: 'alice', action: 'modifier', categorie: String(catId), nom: 'Boulangerie & Café',
    });
    assert.equal(modCat.result.structuredContent.categorie.name, 'Boulangerie & Café');

    const archCat = await callTool(port, 'manage_budget_category', {
      personne: 'alice', action: 'archiver', categorie: String(catId),
    });
    assert.equal(archCat.result.structuredContent.categorie.archived, true);

    const restCat = await callTool(port, 'manage_budget_category', {
      personne: 'alice', action: 'restaurer', categorie: String(catId),
    });
    assert.equal(restCat.result.structuredContent.categorie.archived, false);

    const badArch = await callTool(port, 'manage_budget_category', {
      personne: 'alice', action: 'archiver', categorie: 'virement-interne',
    });
    assert.equal(badArch.result.isError, true);

    // 7. Export / Import round-trip préserve renameTo et merchantManual.
    const dump = budget.store.exportPerson('alice');
    budget.store.importPerson('alice', dump);
    const reimportedBoul = budget.store.listTransactions('alice', { limit: 50 }).items.find((t) => t.externalId === 'ext-4');
    assert.equal(reimportedBoul.merchantLabel, 'Boulangerie Artisanale');
    assert.equal(reimportedBoul.merchantManual, true);
    const reimportedPrimeRule = budget.store.listRules('alice').find((r) => r.renameTo === 'Amazon Prime');
    assert.ok(reimportedPrimeRule);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('MCP Lots 1, 2 & 3 : Jeux d’argent net, règles abonnement=true + filtre abonnements_uniquement, sous-catégories homonymes & refus écriture ambiguë', async () => {
  const server = createAppServer({
    patrimoineDb: ':memory:',
    mcpWriteConfig: { enabled: true, rawEnabled: true, scopes: ['budget:write'], writeLimit: 120 },
    access: null,
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    await httpJson(port, '/api/patrimoine/alice/mcp', {
      method: 'POST',
      body: { op: 'scopes', writeScopes: { 'budget:write': true } },
    });

    const budget = await server.patrimoineBudget();

    // 1. Créer les catégories Jeux d'argent, Sport et Sport › Assurance (homonyme de Logement › Assurances).
    const cJeux = await callTool(port, 'manage_budget_category', {
      personne: 'alice', action: 'creer', nom: 'Jeux d’argent', slug: 'jeux-argent', type: 'expense', couleur: '#eab308',
    });
    assert.equal(cJeux.result.isError, false);
    assert.equal(cJeux.result.structuredContent.categorie.slug, 'jeux-argent');

    const cSport = await callTool(port, 'manage_budget_category', {
      personne: 'alice', action: 'creer', nom: 'Sport', type: 'expense', couleur: '#0ea5e9',
    });
    assert.equal(cSport.result.isError, false);
    assert.equal(cSport.result.structuredContent.categorie.slug, 'sport');

    const cAssurSport = await callTool(port, 'manage_budget_category', {
      personne: 'alice', action: 'creer', nom: 'Assurance', parent: 'sport', couleur: '#0284c7',
    });
    assert.equal(cAssurSport.result.isError, false);
    assert.equal(cAssurSport.result.structuredContent.categorie.slug, 'assurance-sport');

    // Injecter des transactions réalistes : AcmeGaming (-100 & +150), Zwift (-19.99), AcmeGuard (-9.50), Lemonade (-18.00), PlayStation Plus (-9.99).
    budget.store.upsertBankTransactions('alice', 1, [
      { externalId: 'bet-1', date: '2026-04-02', amount: -100, counterparty: 'ACMEGAMING', description: 'CARTE 02/04/26 ACMEGAMING' },
      { externalId: 'bet-2', date: '2026-04-04', amount: 150, counterparty: 'ACMEGAMING', description: 'VIR RECU ACMEGAMING' },
      { externalId: 'zwift-1', date: '2026-04-05', amount: -19.99, counterparty: 'ZWIFT', description: 'CARTE 05/04/26 ZWIFT' },
      { externalId: 'guard-1', date: '2026-04-06', amount: -9.5, counterparty: 'ACME SPORT GUARD', description: 'CARTE 06/04/26 ACME SPORT GUARD' },
      { externalId: 'lem-1', date: '2026-04-07', amount: -18.0, counterparty: 'LEMONADE', description: 'CARTE 07/04/26 LEMONADE' },
      { externalId: 'ps-1', date: '2026-04-08', amount: -9.99, counterparty: 'PLAYSTATION', description: 'CARTE 08/04/26 PLAYSTATION' },
    ]);
    budget.engine.processAfterSync('alice', '2026-04-15');

    // 2. Lot 1 : règle AcmeGaming (débits + crédits) → jeux-argent, puis vérifier get_budget_summary & get_budget_cashflow.
    const rBet = await callTool(port, 'create_budget_rule', {
      personne: 'alice', motif: 'acmegaming', categorie: 'jeux-argent', renommer_en: 'AcmeGaming',
    });
    assert.equal(rBet.result.isError, false);
    assert.equal(rBet.result.structuredContent.appliquees, 2);

    const flux = (await callTool(port, 'get_budget_cashflow', { personne: 'alice', mode: 'cycle', ancre: '2026-04-15' })).result.structuredContent.flow;
    const sumIn = Math.round(flux.sources.reduce((s, x) => s + x.value, 0) * 100) / 100;
    const sumOut = Math.round(flux.sinks.reduce((s, x) => s + x.value, 0) * 100) / 100;
    assert.equal(sumIn, sumOut);
    assert.ok(flux.sources.some((s) => s.label === 'Jeux d’argent' && s.value === 50), 'gain net Jeux d’argent présent dans flow.sources');

    // 3. Lot 3 : en écriture MCP, "Assurance" est ambigu -> erreur claire listant les slugs exacts !
    const ambRule = await callTool(port, 'create_budget_rule', {
      personne: 'alice', motif: 'acme sport guard', categorie: 'Assurance',
    });
    assert.equal(ambRule.result.isError, true);
    assert.match(ambRule.result.content[0].text, /ambiguë/);
    assert.match(ambRule.result.content[0].text, /assurance-habitation/);
    assert.match(ambRule.result.content[0].text, /assurance-sport/);

    // Avec chemin explicite "Sport > Assurance" + abonnement=true -> accepté !
    const rAcmeGuard = await callTool(port, 'create_budget_rule', {
      personne: 'alice', motif: 'acme sport guard', direction: 'debit', categorie: 'Sport > Assurance', renommer_en: 'Assurance vélo (AcmeGuard)', abonnement: true, cadence: 'monthly',
    });
    assert.equal(rAcmeGuard.result.isError, false);
    assert.equal(rAcmeGuard.result.structuredContent.regle.isRecurring, true);

    const cSportAct = await callTool(port, 'manage_budget_category', {
      personne: 'alice', action: 'creer', nom: 'Activités', parent: 'sport', slug: 'sport-activites', couleur: '#0ea5e9',
    });
    assert.equal(cSportAct.result.isError, false);

    // Zwift (1 occurrence) en abonnement via règle abonnement=true + PlayStation Plus via manage_subscription(creer).
    const rZwift = await callTool(port, 'create_budget_rule', {
      personne: 'alice', motif: 'zwift', direction: 'debit', categorie: 'sport-activites', renommer_en: 'Zwift', abonnement: true,
    });
    assert.equal(rZwift.result.isError, false);

    const rPs = await callTool(port, 'manage_subscription', {
      personne: 'alice', action: 'creer', libelle: 'Playstation', montant: 9.99, cadence: 'monthly', categorie: 'loisirs',
    });
    assert.equal(rPs.result.isError, false);

    // 4. Lot 2 : lecture MCP get_budget_transactions avec abonnements_uniquement=true et champ estAbonnement.
    const abosOnly = (await callTool(port, 'get_budget_transactions', { personne: 'alice', abonnements_uniquement: true })).result.structuredContent;
    assert.equal(abosOnly.total, 3);
    assert.ok(abosOnly.transactions.every((t) => t.estAbonnement === true));

    // Combiné avec categorie: "sport" -> Zwift + AcmeGuard Assurance vélo (2), exclut PlayStation Plus (loisirs).
    const sportAbos = (await callTool(port, 'get_budget_transactions', { personne: 'alice', categorie: 'sport', abonnements_uniquement: true })).result.structuredContent;
    assert.equal(sportAbos.total, 2);

    // 5. Lot 3 : lecture MCP transversale categorie: "Assurance" -> exactement l'union de Logement › Assurances (Lemonade) + Sport › Assurance (AcmeGuard).
    const allAssur = (await callTool(port, 'get_budget_transactions', { personne: 'alice', categorie: 'Assurance' })).result.structuredContent;
    assert.equal(allAssur.total, 2);
    const assurSlugs = new Set(allAssur.transactions.map((t) => t.categorie.slug));
    assert.deepEqual(assurSlugs, new Set(['assurance-habitation', 'assurance-sport']));

    // Filtre précis "Sport > Assurance" -> uniquement AcmeGuard (1).
    const sportAssurOnly = (await callTool(port, 'get_budget_transactions', { personne: 'alice', categorie: 'Sport > Assurance' })).result.structuredContent;
    assert.equal(sportAssurOnly.total, 1);
    assert.equal(sportAssurOnly.transactions[0].marchand, 'Assurance vélo (AcmeGuard)');

    // get_budget_categories expose chemin et abonnement/cadence sur les règles.
    const catDump = (await callTool(port, 'get_budget_categories', { personne: 'alice' })).result.structuredContent;
    assert.ok(catDump.categories.some((c) => c.slug === 'assurance-sport' && c.chemin === 'Sport > Assurance'));
    assert.ok(catDump.regles.some((r) => r.renommerEn === 'Zwift' && r.abonnement === true && r.cadence === 'monthly'));

    // Export / Import préserve isRecurring & recurringCadence sur les règles.
    const dump = budget.store.exportPerson('alice');
    budget.store.importPerson('alice', dump);
    const reimpAcmeGuard = budget.store.listRules('alice').find((r) => r.renameTo === 'Assurance vélo (AcmeGuard)');
    assert.equal(reimpAcmeGuard.isRecurring, true);
    assert.equal(reimpAcmeGuard.recurringCadence, 'monthly');

    // 6. Lot 1 (Net | Brut) en MCP : get_budget_summary & get_budget_cashflow avec mode_calcul='brut'.
    const synNet = (await callTool(port, 'get_budget_summary', { personne: 'alice', mode: 'cycle', ancre: '2026-04-15', mode_calcul: 'net' })).result.structuredContent;
    const synBrut = (await callTool(port, 'get_budget_summary', { personne: 'alice', mode: 'cycle', ancre: '2026-04-15', mode_calcul: 'brut' })).result.structuredContent;
    assert.equal(synNet.flowMode, 'net');
    assert.equal(synBrut.flowMode, 'gross');
    assert.equal(synBrut.kpis.net, synNet.kpis.net, 'épargne nette MCP identique entre net et brut');
    const brutExpJeux = synBrut.spending.find((g) => g.slug === 'jeux-argent');
    const brutIncJeux = synBrut.income.find((g) => g.slug === 'jeux-argent');
    assert.ok(brutExpJeux && brutExpJeux.total === 100 && brutExpJeux.netBalance === 50);
    assert.ok(brutIncJeux && brutIncJeux.total === 150 && brutIncJeux.netBalance === 50);

    const fluxBrutRes = (await callTool(port, 'get_budget_cashflow', { personne: 'alice', mode: 'cycle', ancre: '2026-04-15', mode_calcul: 'brut' })).result.structuredContent;
    assert.equal(fluxBrutRes.flowMode, 'gross');
    const bSumIn = Math.round(fluxBrutRes.flow.sources.reduce((s, x) => s + x.value, 0) * 100) / 100;
    const bSumOut = Math.round(fluxBrutRes.flow.sinks.reduce((s, x) => s + x.value, 0) * 100) / 100;
    assert.equal(bSumIn, bSumOut);
    assert.ok(fluxBrutRes.flow.sources.some((s) => s.label === 'Jeux d’argent' && s.value === 150 && s.netBalance === 50));
    assert.ok(fluxBrutRes.flow.sinks.some((s) => s.label === 'Jeux d’argent' && s.value === 100 && s.netBalance === 50));

    // 7. Lot 2 (report salaire) en MCP : dateBudgetaire exposé sur get_budget_transactions et salaire du 28/10 rattaché à novembre.
    const salaireCat = budget.store.categoryBySlug('alice', 'salaire');
    budget.store.createManualTransaction('alice', { date: '2026-10-28', amount: 3000, merchantLabel: 'Salaire Oct', categoryId: salaireCat.id });
    budget.store.createManualTransaction('alice', { date: '2026-11-28', amount: 3100, merchantLabel: 'Salaire Nov', categoryId: salaireCat.id });
    await httpJson(port, '/api/patrimoine/alice/settings-patch', {
      method: 'POST',
      body: { value: { budget: { salaryCarryoverDay: 25 } } },
    });

    const mcpNovSal = (await callTool(port, 'get_budget_transactions', {
      personne: 'alice', depuis: '2026-11-01', jusqua: '2026-11-30', categorie: 'salaire',
    })).result.structuredContent;
    assert.equal(mcpNovSal.total, 1);
    assert.equal(mcpNovSal.transactions[0].date, '2026-10-28');
    assert.equal(mcpNovSal.transactions[0].dateBudgetaire, '2026-11-01');
  } finally {
    await new Promise((r) => server.close(r));
  }
});


test('MCP : clés d’idempotence et audit enregistrés sous les anciens noms français repris à l’ouverture', async () => {
  const store = await openStore(':memory:');
  try {
    const first = openMcpStore(store);
    first.saveIdempotent('alice', 'ajouter_mouvement', 'mv-legacy', { ok: true });
    first.logAudit({ person: 'alice', tool: 'gerer_tache', scope: 'suivi:write', actor: 'local', ok: true, summary: 'avant renommage' });
    const reopened = openMcpStore(store);
    assert.deepEqual(reopened.getIdempotent('alice', 'add_movement', 'mv-legacy'), { ok: true });
    assert.equal(reopened.listAudit('alice')[0].tool, 'manage_task');
  } finally {
    store.close();
  }
});
