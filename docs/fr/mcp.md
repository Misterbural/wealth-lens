[🇬🇧 English](../mcp.md) | [🇫🇷 Français](./mcp.md)

# Guide d’intégration IA (MCP)

Wealth Lens embarque un serveur **Model Context Protocol (MCP)** (Streamable HTTP) sur `/mcp`. Il permet à vos assistants IA (**Claude Desktop**, **Claude Code**, **Claude.ai**, **Cursor**, **ChatGPT**, etc.) de consulter votre patrimoine, simuler des scénarios, analyser votre allocation — et, uniquement si vous activez explicitement les permissions d’écriture, de trier votre budget ou d’enregistrer des opérations.

---

## 1. Sécurité : lecture seule par défaut & double verrou d’écriture

- **Lecture seule par défaut :** Par défaut, `/mcp` n’expose que les outils de lecture et de simulation. Aucune écriture n’est possible.
- **Double verrou pour l’écriture :** Pour autoriser un outil d’écriture, **les deux verrous** doivent être ouverts simultanément :
  1. **Verrou serveur (`.env`) :** `MCP_WRITE_ENABLED=true` et `MCP_WRITE_SCOPES=...`
  2. **Verrou interface par profil :** Activez le scope souhaité dans **Réglages → Accès IA (MCP)** sur le profil concerné.
- **Jetons scopés (`wlo_...` via OAuth 2.1 ou clés Bearer `wlm_...`) :** Restreints à **un seul profil**, à un **sous-ensemble de scopes**, et **uniquement à `/mcp`** (refusés en HTTP 403 sur toutes les autres routes API).
- **Aperçu & Journal d’audit :** Chaque outil d’écriture accepte `dry_run: true`, respecte une limite horaire (`MCP_WRITE_RATE_LIMIT`, défaut `60`), et est journalisé dans **Réglages → Accès IA (MCP) → Journal d’audit**.

### Scopes d’écriture disponibles

| Scope | Permissions |
| :--- | :--- |
| `budget:write` | Catégoriser des opérations, renommer des marchands, créer des règles auto, gérer enveloppes, catégories et abonnements |
| `suivi:write` | Ajouter/terminer des tâches (ponctuelles ou annuelles avec `repetition: annuelle`), éditer vos notes et objectifs |
| `portefeuille:write` | Enregistrer un mouvement (achat/vente/dividende/versement), modifier des positions |
| `sync:trigger` | Déclencher un rafraîchissement des cours ou une synchro bancaire |

---

## 2. Méthodes d’authentification

### Option A — OAuth 2.1 + PKCE intégré (Recommandé pour Claude.ai, ChatGPT & clients distants)

Wealth Lens embarque un serveur **OAuth 2.1 + PKCE (`S256`) + Dynamic Client Registration (RFC 7591)** sans dépendance externe (`src/oauth-mcp.js`) — **sans avoir besoin de Cloudflare Access** :

1. Exposez votre serveur en HTTPS (Caddy, Nginx, Traefik ou Cloudflare Tunnel simple) avec le mot de passe intégré activé (`WEALTH_LENS_PASSWORD` / `WEALTH_LENS_PASSWORD_HASH` ou via **Réglages → Sécurité**).
2. Ajoutez `https://patrimoine.exemple.fr/mcp` comme connecteur personnalisé dans **Claude.ai (Web & Mobile)**, **ChatGPT** ou **Claude Code**.
3. Le client IA découvre automatiquement `/.well-known/oauth-protected-resource` et `/.well-known/oauth-authorization-server`, s’enregistre sur `/oauth/register` et ouvre la page de consentement `/oauth/authorize` de Wealth Lens.
4. Connectez-vous avec votre mot de passe Wealth Lens, choisissez le profil (et les scopes d’écriture optionnels) à partager, puis cliquez sur **Autoriser**.
5. Les jetons d’accès (`wlo_...`, validité 1 h) se renouvellent automatiquement via des `refresh_token` de 30 jours (avec rotation et détection de rejeu) et sont révocables en un clic dans **Réglages → Accès IA (MCP)**.

### Option B — Clé Bearer dédiée (`wlm_...`)

Idéal pour **Claude Code**, **Cursor**, **Claude Desktop** en local ou vos scripts :

1. Ouvrez Wealth Lens → **Réglages → Accès IA (MCP)**.
2. Saisissez un nom (ex. `Claude Code`), cochez éventuellement les scopes d’écriture, puis cliquez sur **Créer une clé**.
3. Copiez la clé (`wlm_...`) — elle n’est affichée **qu’une seule fois**.

### Option C — Cloudflare Access (OAuth Zero Trust / Service Token en option)

Si vous utilisez déjà Cloudflare Access devant Wealth Lens :
- **Avec OAuth 2.1 intégré ou clés `wlm_...` :** Ajoutez des règles Cloudflare Access **Bypass** sur `/mcp`, `/.well-known/oauth-*` et `/oauth/*` (ou laissez `/oauth/authorize` derrière Cloudflare Access).
- **Ou utilisez l’OAuth géré / Service Token de Cloudflare Access** (`CF-Access-Client-Id` et `CF-Access-Client-Secret`) directement sur `/mcp`.

---

## 3. Connecter vos clients IA

### Claude.ai (Web & Mobile) & ChatGPT

1. Ouvrez **Paramètres → Connecteurs → Ajouter un connecteur personnalisé**.
2. URL : `https://patrimoine.exemple.fr/mcp`.
3. Cliquez sur **Connecter** → Wealth Lens ouvre sa page de connexion & consentement OAuth 2.1 intégrée → choisissez votre profil → **Autoriser**.

### Claude Code (CLI)

Avec OAuth 2.1 intégré (ouvre le navigateur une fois pour autoriser) :

```bash
claude mcp add --transport http wealth-lens https://patrimoine.exemple.fr/mcp
```

Ou avec une clé Bearer statique (`wlm_...`) :

```bash
claude mcp add --transport http wealth-lens https://patrimoine.exemple.fr/mcp \
  --header "Authorization: Bearer wlm_votre_cle_ici"
```

En local uniquement (loopback sans authentification) :

```bash
claude mcp add --transport http wealth-lens http://127.0.0.1:3000/mcp
```

### Claude Desktop (`claude_desktop_config.json`)

Via la passerelle `mcp-remote` (macOS, Linux, Windows — compatible OAuth 2.1 intégré et en-tête Bearer) :

```json
{
  "mcpServers": {
    "wealth-lens": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://patrimoine.exemple.fr/mcp",
        "--header",
        "Authorization: Bearer wlm_votre_cle_ici"
      ]
    }
  }
}
```

---

## 4. Activer les outils d’écriture (optionnel)

Dans votre `.env` côté serveur :

```env
MCP_WRITE_ENABLED=true
MCP_WRITE_SCOPES=budget:write,suivi:write
MCP_WRITE_RATE_LIMIT=60
```

Redémarrez Wealth Lens, puis activez les scopes voulus dans **Réglages → Accès IA (MCP)** pour chaque profil.

---

## 5. Outils MCP disponibles

Chaque outil accepte un argument facultatif `personne` (identifiant du profil ; par défaut le premier profil). Les noms des outils sont en anglais ; leurs arguments et les champs renvoyés restent pour l’instant en français.

### Outils de lecture (toujours actifs)

**Portefeuille & patrimoine**

- `list_profiles` — Patrimoines suivis (un profil = un foyer indépendant) avec leur total et la date des cours
- `get_summary` — Vue d’ensemble : total, portefeuille long terme / épargne, répartition par classe, enveloppe et liquidités, exposition actions effective (levier compris), écart à la courbe attendue et projection à l’objectif
- `get_positions` — Lignes détenues : enveloppe, ISIN, classe, poche, quantité, cours, valeur, poids, PRU et plus-values latentes / réalisées d’après le journal (filtres facultatifs)
- `get_target_allocation` — Répartition actuelle contre la cible à trois niveaux (classes, poches actions, poche obligations) avec fourchettes, écarts en points et en euros (actuel moins cible, comme dans l’appli : négatif = à renforcer), règles non respectées et changements de cible programmés (`changementsProgrammes` : date ou âge d’effet, nouvelles parts et fourchettes)
- `get_history` — Historique du patrimoine (relevés mensuels et points quotidiens) par jour, semaine ou mois
- `get_movements` — Journal des opérations (achats, ventes, versements, dividendes, frais…), du plus récent au plus ancien, avec filtres
- `get_daily_change` — Variation de la séance en cours (ou de la dernière séance) des lignes cotées, ligne par ligne et au total
- `get_goals` — Objectifs d’épargne avec positions rattachées, avancement, rendement nécessaire, projection et verdict
- `get_alerts_and_tasks` — Alertes des 30 derniers jours (fourchettes de la cible, baisses, synchro bancaire, changements de prix d’abonnement et nouveaux prélèvements récurrents, tâches à échéance sous 7 jours), tâches à faire (ponctuelles ou annuelles) et notes enregistrées
- `get_wealth_indicators` — Pyramide du patrimoine, matelas de sécurité (mois de dépenses couverts ; base : tout le budget, catégories essentielles ou montant fixe ; épargne : les comptes cochés « épargne de précaution »), profil fiscal, taux d’épargne, score /100 et observations
- `get_bank_status` — État des connexions bancaires DSP2 (Enable Banking), expiration du consentement, comptes synchronisés et dernières lectures

**Budget**

- `get_budget_summary` — Synthèse d’un cycle de paie ou d’une année : revenus, dépenses, épargne nette, taux d’épargne, versements vers les livrets (`savedCash`) et vers l’investissement (`invested`), enveloppes, principales catégories, opérations à trier
- `get_budget_cashflow` — Graphe de flux (Sankey) : revenus, retraits livrets, dépenses par catégorie, épargne (`savedCash`) et investissement (`invested`) séparés, reste sur comptes courants
- `get_budget_transactions` — Opérations bancaires et manuelles filtrables et paginées, avec catégorie, source de catégorisation, verrous manuels et statut d’abonnement
- `get_budget_merchants` — Opérations regroupées par marchand normalisé (nombre, total, catégories, présence d’une règle, exemples de libellés bruts) pour auditer l’historique et préparer des règles
- `get_budget_categories` — Catégories budgétaires (arbre, feuilles, couleurs) et règles automatiques existantes
- `get_budget_subscriptions` — Abonnements détectés ou confirmés, coût mensuel normalisé, agenda à 30 jours, date estimée du prochain salaire avec ce qui reste à payer d’ici là, changements de prix (hausses et baisses)
- `get_budget_envelopes` — Avancement de chaque enveloppe budgétaire sur le cycle ou l’année (vue Année : plafond mensuel × mois couverts)

**Calculs & simulations** (rien n’est enregistré ; paramètres « et si » acceptés)

- `get_performance` — Performance nette par fonds, enveloppe ou poche : investi, valeur, plus-value, TWR, TRI et écart à l’indice avec les mêmes flux (indice arrêté quand rien n’est investi ; un fonds détenu dans plusieurs enveloppes forme une seule ligne, détaillée par enveloppe)
- `plan_contribution` — Où placer un versement pour revenir vers la cible (sans vente), avec les supports à acheter
- `get_projection` — Trajectoire attendue jusqu’à l’objectif, bilan année par année et percentiles Monte-Carlo (levier de la cible compris)
- `simulate_withdrawal` — Indépendance financière : capital nécessaire pour le revenu net visé (fiscalité par enveloppe), date d’atteinte, décaissement avec réserve de sécurité, verdict
- `get_effective_exposure` — Transparence des fonds actions par pays, région, secteur, devise, premières sociétés et chevauchement (levier compris), actuel ou à la cible
- `estimate_account_taxes` — Enveloppes (PEA, CTO, assurance-vie, PEE, SCPI…) : ancienneté, versements nets, valeur, plus-value, impôt estimé en cas de vente aujourd’hui et remplissage du plafond de versements PEA / PEA-PME (règles françaises, pas un conseil fiscal)

### Outils d’écriture (protégés par double verrou)

- **Budget (`budget:write`) :** `categorize_transactions`, `update_transactions`, `create_budget_rule`, `manage_budget_rule`, `manage_budget_category`, `create_manual_transaction`, `manage_budget_envelope`, `manage_subscription`
- **Suivi (`suivi:write`) :** `manage_task`, `manage_note`
- **Portefeuille (`portefeuille:write`) :** `add_movement`, `mark_crypto_swaps` (marquer des ventes crypto comme échanges en stablecoin ou autre crypto, non imposables), `update_position`, `update_profile`, `record_monthly_statement`, `plan_target_change` (programmer un changement de cible à une date ou à un âge ; appliqué tout seul le jour venu)
- **Synchro (`sync:trigger`) :** `sync_banks`, `refresh_quotes`

La plupart des outils d’écriture acceptent `dry_run=true` pour prévisualiser. Chaque écriture est journalisée dans l’audit visible dans **Réglages → Accès IA (MCP)**.

### Anciens noms français

Les versions précédentes utilisaient des noms d’outils français (`synthese`, `budget_transactions`, `ajouter_mouvement`…). Ils ne sont plus listés mais restent acceptés par `tools/call` : les prompts et clients existants continuent de fonctionner. La correspondance complète est dans [`src/mcp-tool-names.js`](../../src/mcp-tool-names.js).
