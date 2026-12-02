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
| `suivi:write` | Ajouter/terminer des tâches, éditer vos notes et objectifs |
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
