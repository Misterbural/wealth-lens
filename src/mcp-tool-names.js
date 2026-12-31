// Legacy MCP tool names (French, before the open-source release) mapped to their English names.
//
// tools/list only advertises the English names. tools/call still accepts the legacy names as
// unlisted aliases so that existing clients, saved prompts and agent configs keep working.

export const LEGACY_TOOL_NAMES = Object.freeze({
  // Read
  lister_patrimoines: 'list_profiles',
  synthese: 'get_summary',
  positions: 'get_positions',
  allocation_cible: 'get_target_allocation',
  evolution: 'get_history',
  mouvements: 'get_movements',
  variation_du_jour: 'get_daily_change',
  objectifs: 'get_goals',
  alertes_et_suivi: 'get_alerts_and_tasks',
  budget_synthese: 'get_budget_summary',
  budget_flux: 'get_budget_cashflow',
  budget_transactions: 'get_budget_transactions',
  budget_marchands: 'get_budget_merchants',
  budget_categories: 'get_budget_categories',
  budget_abonnements: 'get_budget_subscriptions',
  budget_enveloppes: 'get_budget_envelopes',
  indicateurs_patrimoniaux: 'get_wealth_indicators',
  statut_banques: 'get_bank_status',
  // Read (calculations)
  performance: 'get_performance',
  repartir_versement: 'plan_contribution',
  projection: 'get_projection',
  simulation_rente: 'simulate_withdrawal',
  exposition_reelle: 'get_effective_exposure',
  fiscalite_enveloppes: 'estimate_account_taxes',
  // Write
  categoriser_transactions: 'categorize_transactions',
  modifier_transactions: 'update_transactions',
  creer_regle_budget: 'create_budget_rule',
  gerer_regle_budget: 'manage_budget_rule',
  gerer_categorie_budget: 'manage_budget_category',
  creer_transaction_manuelle: 'create_manual_transaction',
  gerer_enveloppe_budget: 'manage_budget_envelope',
  gerer_abonnement: 'manage_subscription',
  gerer_tache: 'manage_task',
  gerer_note: 'manage_note',
  ajouter_mouvement: 'add_movement',
  marquer_echanges_crypto: 'mark_crypto_swaps',
  mettre_a_jour_position: 'update_position',
  mettre_a_jour_profil: 'update_profile',
  enregistrer_releve_mensuel: 'record_monthly_statement',
  programmer_changement_cible: 'plan_target_change',
  synchroniser_banques: 'sync_banks',
  rafraichir_cours: 'refresh_quotes',
});

/** Returns the current (English) tool name for a requested name, legacy or not. */
export function canonicalToolName(name) {
  return Object.hasOwn(LEGACY_TOOL_NAMES, name) ? LEGACY_TOOL_NAMES[name] : name;
}
