[🇬🇧 English](../mcp.md) | [🇫🇷 Français](./mcp.md)

# Guide d’intégration IA (MCP)

Wealth Lens embarque un serveur **Model Context Protocol (MCP)** (Streamable HTTP) sur `/mcp`. Il permet à vos assistants IA (**Claude Desktop**, **Claude Code**, **Claude.ai**, **Cursor**, **ChatGPT**, etc.) de consulter votre patrimoine, simuler des scénarios, analyser votre allocation — et, uniquement si vous activez explicitement les permissions d’écriture, de trier votre budget ou d’enregistrer des opérations.

---

## 1. Sécurité : lecture seule par défaut & double verrou d’écriture

- **Lecture seule par défaut :** Par défaut, `/mcp` n’expose que les outils de lecture et de simulation. Aucune écriture n’est possible.
- **Double verrou pour l’écriture :** Pour autoriser un outil d’écriture, **les deux verrous** doivent être ouverts simultanément :
  1. **Verrou serveur (`.env`) :** `MCP_WRITE_ENABLED=true` et `MCP_WRITE_SCOPES=...`
  2. **Verrou interface par profil :** Activez le scope souhaité dans **Réglages → Accès IA (MCP)** sur le profil concerné.
- **Clés Bearer dédiées (`wlm_...`) :** Clés optionnelles restreintes à **un seul profil**, à un **sous-ensemble de scopes**, et **uniquement à `/mcp`** (refusées sur toutes les autres routes API).
- **Aperçu & Journal d’audit :** Chaque outil d’écriture accepte `dry_run: true`, respecte une limite horaire (`MCP_WRITE_LIMIT`, défaut `30`), et est journalisé dans **Réglages → Accès IA (MCP) → Journal d’audit**.

### Scopes d’écriture disponibles

| Scope | Permissions |
| :--- | :--- |
| `budget:write` | Catégoriser des opérations, renommer des marchands, créer des règles auto, gérer enveloppes, catégories et abonnements |
| `suivi:write` | Ajouter/terminer des tâches, éditer vos notes et objectifs |
| `portefeuille:write` | Enregistrer un mouvement (achat/vente/dividende/versement), modifier des positions |
| `sync:trigger` | Déclencher un rafraîchissement des cours ou une synchro bancaire |

---

## 2. Méthodes d’authentification

### Option A — Clé Bearer dédiée (`wlm_...`)

Idéal pour **Claude Code**, **Cursor**, **Claude Desktop** en local ou à distance (si une règle Cloudflare Access **Bypass** est posée sur `/mcp`) :

1. Ouvrez Wealth Lens → **Réglages → Accès IA (MCP)**.
2. Saisissez un nom (ex. `Claude Code`), cochez éventuellement les scopes d’écriture, puis cliquez sur **Créer une clé**.
3. Copiez la clé (`wlm_...`) — elle n’est affichée **qu’une seule fois**.

### Option B — Cloudflare Access (OAuth géré / Service Token)

Si vous ne souhaitez pas contourner Cloudflare Access sur `/mcp` :
- **Claude.ai (Web & Mobile) :** Utilisez un connecteur distant avec l’OAuth géré de Cloudflare Access vers `https://patrimoine.exemple.fr/mcp`.
- **Clients automatisés :** Ajoutez les en-têtes `CF-Access-Client-Id` et `CF-Access-Client-Secret`.

---

## 3. Connecter vos clients IA

### Claude Code (CLI)

```bash
claude mcp add --transport http wealth-lens https://patrimoine.exemple.fr/mcp \
  --header "Authorization: Bearer wlm_votre_cle_ici"
```

En local uniquement (loopback sans authentification) :

```bash
claude mcp add --transport http wealth-lens http://127.0.0.1:4173/mcp
```

### Claude Desktop (`claude_desktop_config.json`)

Via la passerelle `mcp-remote` (macOS, Linux, Windows) :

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

### Claude.ai (Web & Mobile)

1. Ouvrez **Paramètres → Connecteurs → Ajouter un connecteur personnalisé**.
2. URL : `https://patrimoine.exemple.fr/mcp`.
3. Authentifiez-vous via Cloudflare Access OAuth (ou renseignez la clé Bearer).

---

## 4. Activer les outils d’écriture (optionnel)

Dans votre `.env` côté serveur :

```env
MCP_WRITE_ENABLED=true
MCP_WRITE_SCOPES=budget:write,suivi:write
MCP_WRITE_LIMIT=30
```

Redémarrez Wealth Lens, puis activez les scopes voulus dans **Réglages → Accès IA (MCP)** pour chaque profil.

---

## 5. Outils MCP disponibles

### Outils de lecture & simulation (toujours actifs)

- `synthese` — Patrimoine total, exposition actions effective, variation mensuelle, alertes actives et écart à la courbe
- `positions` — Lignes détaillées avec PRU, plus-values latentes et enveloppes
- `allocation` — Répartition actuelle vs cible et écarts (classes, poches actions, obligations)
- `composition` — Transparence par sociétés, pays et secteurs à travers vos ETF actions
- `performance` — TWR, TRI et comparaison aux indices de référence
- `projection` — Courbe attendue, projection à l’objectif et percentiles Monte-Carlo
- `simulation_rente` — Simulation de rente / décaissement avec fiscalité et matelas de réserve
- `repartir_versement` — Plan d’achat mensuel sans vente
- `fiscalite_enveloppes` — Impôt estimé en cas de vente par enveloppe (PEA, PEA-PME, AV, CTO, PEE, SCPI, Crypto)
- `exposition_reelle` — Exposition actions avec levier et stress-test de baisse (`-10 %` à `-50 %`)
- `indicateurs` — Indicateurs patrimoniaux (pyramide, matelas de sécurité, taux d’épargne)
- `budget_synthese`, `budget_flux`, `budget_transactions`, `budget_categories`, `budget_marchands`, `budget_abonnements` — Consultation complète du budget
- `historique`, `mouvements`, `objectifs`, `suivi`, `alertes`, `banques` — Historique, journal, objectifs, tâches/notes, alertes et synchro bancaire

### Outils d’écriture (protégés par double verrou)

- **Budget (`budget:write`) :** `modifier_transactions`, `creer_regle_budget`, `gerer_categorie_budget`, `gerer_enveloppe_budget`, `gerer_abonnement`, `ajouter_transaction_budget`
- **Suivi (`suivi:write`) :** `gerer_taches`, `gerer_notes`, `gerer_objectifs`
- **Portefeuille (`portefeuille:write`) :** `enregistrer_mouvement`, `modifier_positions`
- **Synchro (`sync:trigger`) :** `rafraichir_cours`, `synchroniser_banques`
