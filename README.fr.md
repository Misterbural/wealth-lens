> [🇬🇧 English](./README.md) | 🇫🇷 **Français**

# Wealth Lens

**Suivi de patrimoine personnel auto-hébergé et local-first : transparence ETF, budget & flux de trésorerie, suivi des rebalancements d’indices, backtest de stratégies et serveur IA (MCP) — le tout dans un unique fichier SQLite.**

Wealth Lens regroupe en un seul endroit l’ensemble de votre patrimoine (PEA, CTO, assurance-vie, ETF, fonds actifs, SCPI/immobilier, livrets, liquidités et crypto), avec un moteur de budget complet, un simulateur de backtest historique, le suivi automatique des rebalancements d’indices (en priorité via les ETF physiques) et un serveur [Model Context Protocol (MCP)](./docs/fr/mcp.md) en lecture seule par défaut pour vos assistants IA.

- **100 % auto-hébergé et privé** — fonctionne sur Node.js 22 avec `node:sqlite` intégré, aucune base de données externe, aucune télémétrie, aucun compte tiers requis.
- **Multi-profils dès le démarrage** — démarre proprement avec 0 profil et vous propose au lancement de créer votre premier profil (ou d’importer une sauvegarde JSON) ; ajoutez, renommez ou supprimez d’autres profils à tout moment dans les Paramètres.
- **Parité complète Desktop & Mobile** — l’interface bureau (`/`) et l’application mobile / PWA (`/app`) proposent exactement les mêmes fonctionnalités (cours intraday, transparence ETF, budget, backtest), avec un sélecteur de langue **EN / FR** intégré (première visite dans la langue du navigateur ; le choix est mémorisé dans le navigateur et enregistré sur le serveur, pour les alertes et les autres appareils) et un thème sombre/clair.

<p align="center">
  <img src="docs/screenshots/demo.gif" alt="Visite de Wealth Lens : synthèse, allocation, transparence ETF, performance face à l’indice, mouvements, budget, backtest" />
</p>

---

## Présentation des fonctionnalités

### 1. Synthèse du patrimoine & courbe attendue
Suivez l’évolution de votre patrimoine total **face à la courbe théorique attendue** (rendement pondéré par votre allocation cible et versements prévus) : écart en euros et en %, bilan année par année et projection jusqu’à votre objectif. La synthèse affiche aussi la variation du jour en direct (pastille **Aujourd’hui** et son tiroir détaillé), votre **matelas de sécurité** (une jauge des mois de dépenses couverts par les comptes cochés « épargne de précaution », d’après la moyenne de votre budget), votre exposition réelle aux marchés (ETF à levier journalier inclus), un krach simulé en un clic (`-10 %` à `-50 %`) et les alertes de dérive d’allocation.

<table>
  <tr>
    <td width="72%">
      <img src="docs/screenshots/desktop-overview.png" alt="Synthèse du patrimoine et courbe attendue (Desktop)" />
    </td>
    <td width="28%">
      <img src="docs/screenshots/mobile-overview.png" alt="Synthèse du patrimoine (Mobile)" />
    </td>
  </tr>
</table>

### 2. Suivi de l’allocation par classe d’actifs et par poche
Définissez vos pondérations cibles à trois niveaux (classes d’actifs, poches Actions, poche obligataire) avec vos fourchettes d’alerte. Wealth Lens compare en permanence le portefeuille long terme à la cible, chiffre les écarts en points et en euros, vous alerte quand une poche sort de sa fourchette et calcule **où placer votre prochain versement** pour revenir vers la cible sans rien vendre. **La cible peut évoluer dans le temps** : programmez une nouvelle part et une nouvelle fourchette pour une ligne à une date ou à un âge (par exemple réduire de moitié une poche à levier à 40 ans) ; le jour venu, la cible bascule toute seule et une alerte dit quoi acheter ou vendre, et d’ici là la projection suit ce calendrier. L’épargne de sécurité et les projets restent suivis à part, hors cible.

<p align="center">
  <img src="docs/screenshots/desktop-allocation.png" alt="Allocation par classe d’actifs et par poche" />
</p>

### 3. Composition réelle d’un portefeuille d’ETF (transparence)
Voyez à travers vos ETF et fonds actifs (y compris les fonds Indépendance AM) la **composition réelle de votre portefeuille** : sociétés sous-jacentes, pays, zones économiques, secteurs GICS et chevauchements entre fonds, en pourcentage du capital ou de l’exposition effective (levier inclus). Les compositions viennent des fichiers de positions publiés par les ETF physiques, avec une classification MSCI prioritaire pour que pays et secteurs restent cohérents d’un indice à l’autre.

<p align="center">
  <img src="docs/screenshots/desktop-composition.png" alt="Composition réelle du portefeuille d’ETF" />
</p>

### 4. Performance (TWR) face à un indice de référence
Mesurez la performance nette de frais de chaque fonds, compte ou poche : **TWR** (rendement pondéré par le temps), **TRI** (rendement pondéré par les flux), plus-values latentes et réalisées. Chaque ligne est comparée à un indice de référence (MSCI World, S&P 500, Nasdaq-100 ou Stoxx Europe 600 pour les actions, Bitcoin pour la crypto, obligations € pour les fonds obligataires) en rejouant **les mêmes montants aux mêmes dates dans l’indice** : vous voyez en euros ce que vous avez gagné ou perdu par rapport à un simple ETF indiciel. L’indice ne court que **quand vous êtes investi** : il s’arrête quand une ligne est entièrement vendue, reprend à l’achat suivant, et cette période vide est retirée de la courbe. Un fonds passé d’une enveloppe à une autre est suivi sur une seule ligne, avec le détail par enveloppe.

<p align="center">
  <img src="docs/screenshots/desktop-performance.png" alt="Performance TWR face au MSCI World" />
</p>

Ces calculs reposent sur le **journal des mouvements** (achats, ventes, versements, retraits, dividendes, frais), à saisir dans **Portefeuille → Mouvements** :

<p align="center">
  <img src="docs/screenshots/desktop-movements.png" alt="Liste des mouvements du portefeuille" />
</p>

> [!TIP]
> **Pas envie de saisir un mouvement ?** Décrivez simplement la transaction à votre assistant IA (« j’ai acheté hier 12 parts d’Amundi MSCI World à 98,40 € sur mon PEA, 1 € de frais ») ou donnez-lui l’avis d’opéré ou le relevé de votre courtier : via le serveur MCP (outil `add_movement`, scope `portefeuille:write`), il crée lui-même les mouvements nécessaires, après un aperçu en `dry_run` si vous le souhaitez.

**Un échange crypto n’est pas une vente.** Passer du Bitcoin en USDC, en USDT ou dans une autre crypto n’est pas une vente en euros : sur une vente crypto, cochez **« Échange, non imposable »** (à la saisie, ou plus tard dans la liste). Son gain sort des plus-values réalisées, et l’onglet Fiscalité le reporte jusqu’à la conversion en euros, toutes enveloppes crypto confondues ; une vraie vente en rend alors sa part imposable (article 150 VH bis du CGI). Le journal affiche chaque échange sous la forme **« Solana → Bitcoin »** : la vente est reliée à la crypto achetée le même jour pour le même montant.

**Récompenses de staking automatiques.** Sur la fiche d’une ligne Hyperliquid (HYPE), saisissez l’**adresse publique** de votre portefeuille : chaque 1er du mois, un mouvement regroupe les récompenses du mois qui vient de se terminer (quantité exacte, prix de revient de 0 €, donc le PRU baisse) et la quantité de la ligne suit. Les récompenses déjà saisies à la main sont gardées ou remplacées par l’historique exact, au choix, après un aperçu. L’adresse n’est envoyée qu’à l’API publique d’Hyperliquid ; ne saisissez jamais de clé privée ni de phrase de récupération.

### 5. Budget, diagramme Sankey & Open Banking (DSP2)
Visualisez précisément vos flux financiers grâce au diagramme Sankey interactif (net ou brut), à la neutralisation automatique des virements internes, à la détection des abonnements récurrents (avec alertes et notifications push quand un abonnement change de prix ou qu’un nouveau prélèvement récurrent apparaît), au **calendrier mensuel des abonnements** qui marque aujourd’hui et la date estimée du prochain salaire (avec ce qui reste à payer d’ici là), aux logos des enseignes sur les abonnements et les opérations, aux cartes **Épargne** (livrets) et **Investissement** (PEA, assurance-vie, compte-titres…) séparées dans la synthèse, aux enveloppes budgétaires mensuelles, aux règles de catégorisation personnalisables et à la synchronisation bancaire optionnelle via **Enable Banking (DSP2)**.

<table>
  <tr>
    <td width="72%">
      <img src="docs/screenshots/desktop-budget.png" alt="Budget et flux Sankey Desktop" />
    </td>
    <td width="28%">
      <img src="docs/screenshots/mobile-budget.png" alt="Vue d'ensemble Budget Mobile" />
    </td>
  </tr>
</table>

### 6. Backtest historique de stratégies
Comparez deux stratégies Actions rejouées jour par jour depuis 1999 (en EUR dividendes nets réinvestis), avec prise en charge des ETF à levier journalier (coût de financement €STR ou SOFR), des versements programmés (DCA), des bandes de rééquilibrage, du rééquilibrage calendaire et des frais de courtage.

Au lancement de l’application et à chaque changement de profil, le **capital de départ est automatiquement initialisé sur le montant de la poche Actions long terme de votre patrimoine** (modifiable librement durant la session avec réinitialisation en un clic), et la stratégie A est synchronisée avec votre cible Actions.

<table>
  <tr>
    <td width="72%">
      <img src="docs/screenshots/desktop-backtest.png" alt="Backtest de stratégies Desktop" />
    </td>
    <td width="28%">
      <img src="docs/screenshots/mobile-backtest.png" alt="Backtest de stratégies Mobile" />
    </td>
  </tr>
</table>

### 7. Assistant IA (MCP)
Wealth Lens intègre un serveur **Model Context Protocol** (Streamable HTTP) sur `POST /mcp`, pour que **Claude.ai (Web & Mobile)**, **ChatGPT**, **Claude Code**, **Claude Desktop** ou **Cursor** puissent interroger votre patrimoine, vos dérives d’allocation, votre performance, vos projections et votre budget, avec les mêmes chiffres que l’application.

- **41 outils aux noms anglais** (`get_summary`, `get_performance`, `get_budget_cashflow`, `plan_contribution`…) : 24 outils de lecture et 17 outils d’écriture. Les anciens noms français restent acceptés pour ne pas casser les prompts existants.
- **Lecture seule par défaut** — les outils d’écriture (saisir un mouvement, catégoriser ou renommer des opérations, créer des règles de budget, gérer tâches et notes, déclencher une synchro bancaire ou un rafraîchissement des cours) sont protégés par un **double verrou** : activation serveur (`MCP_WRITE_ENABLED=true` + `MCP_WRITE_SCOPES`) **et** activation par scope dans **Paramètres → Accès IA (MCP)**. La plupart acceptent `dry_run=true` et chaque écriture est journalisée.
- **OAuth 2.1 + PKCE (`S256`) & Dynamic Client Registration intégré** — connectez Claude.ai Web/Mobile ou ChatGPT directement sur `https://<votre-domaine>/mcp` avec écran de consentement intégré et jetons rotatifs de 30 jours révocables, **sans Cloudflare Access**. Pour les clients CLI, créez des clés Bearer dédiées (`wlm_...`) par profil dans les Paramètres (Cloudflare Access reste possible en option).

→ Guide complet et liste des outils dans [docs/fr/mcp.md](./docs/fr/mcp.md).

### Et aussi

#### Suivi des rebalancements, fiches d’indices & comparateur
Surveillez les entrées, sorties et rotations de poids des indices par défaut (MSCI World / ACWI / EM / World Momentum / USA, S&P 500, Nasdaq-100, EURO STOXX 50, STOXX Europe 600, FTSE Global All Cap), ou de tout autre indice que vous ajoutez vous-même avec un nom et l’**URL de son ETF physique** (et son code MSCI pour un indice MSCI). Les sources sont Xtrackers, SPDR et Invesco, qui répondent depuis un serveur, puis les données publiques MSCI en dernier recours ; plus d’iShares, qui bloque les serveurs (voir [docs/fr/indices.md](./docs/fr/indices.md)). Le planificateur intégré télécharge chaque indice une fois par jour (10 h, heure de Paris), enregistre les positions en base pour le look-through et les fiches d’indices, et compare chaque téléchargement au précédent : les entrées et sorties sont enregistrées comme rebalancements (avec une alerte dans l’app), les variations de poids dues aux cours de la veille ne le sont pas. Depuis **Réglages → Données des indices** (Desktop & Mobile), ouvrez une page dédiée par indice ou fonds actif pour consulter la source utilisée et l’ordre de repli, la date de synchronisation, les donuts de composition interactifs (sociétés, pays/zones, secteurs), l’historique des rebalancements ou les **mouvements mensuels des fonds actifs** (entrées, sorties, variations Top 10, pays/secteurs), **comparez deux indices entre eux** (chevauchement pondéré, part active, sociétés communes / exclusives et écarts pays, zones et secteurs), ou **mesurez l’écart de suivi réel des ETF qui répliquent un indice**, frais compris, dans un panneau léger qui ne charge jamais la composition (depuis une ligne : cette ligne seule, écart par an, frais et hors frais, courbe lissée ; la comparaison sur demande). ETF UCITS seulement pour l’instant, avec des mini fiches des ETF PEA et hors PEA les plus suivis de chaque indice (encours, frais, prix de part, premier cours retenu), plus vos lignes et tout ETF ajouté, les ETF cochés comparés sur leur plus longue période commune (écart total, par an, face aux frais), ETF à levier sur leurs propres fiches ×2 (MSCI World ×2, MSCI USA ×2, Nasdaq-100 ×2, reconstitués jour par jour, en dollars si besoin), puis reprenez-le dans le backtest.

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/desktop-rebalances.png" alt="Suivi des rebalancements d’indices" />
    </td>
    <td width="50%">
      <img src="docs/screenshots/desktop-index-compare.png" alt="Comparateur de deux indices" />
    </td>
  </tr>
</table>

#### Portefeuille, projections, fiscalité & automatisations
- **Portefeuille** — Regroupement par compte, classe d’actifs, poche ou projet ; performance multi-périodes (`1J` à `Tout`) ; choix libre du courtier et ajout de logos personnalisés (SVG/PNG) ; jauge de remplissage du plafond de versements des PEA et PEA-PME (150 000 €, 225 000 € à eux deux).
- **Projets, projections, Monte Carlo & retraite** — Suivi d’objectifs d’épargne, trajectoire déterministe, simulations Monte Carlo (10 000 trajectoires), planification retraite et estimation fiscale (PFU, PEA, assurance-vie).
- **Conseils & automatisations** — Planificateur d’investissement mensuel, notes et tâches (ponctuelles ou annuelles, rappelées une semaine avant, plus un rappel annuel de la déclaration qui confie vos IFU à un assistant IA), bilans mensuels par email (SMTP), notifications Push Web (VAPID) et sauvegardes SQLite déportées sur Cloudflare R2.

<p align="center">
  <img src="docs/screenshots/mobile-portfolio.png" alt="Portefeuille Mobile" width="320" />
</p>

---

## Démarrage rapide

### Option 1 — Docker Compose (Recommandé)

```bash
git clone https://github.com/Misterbural/wealth-lens.git
cd wealth-lens
cp .env.example .env
docker compose up -d
```

Ouvrez **http://localhost:3000** (Desktop) ou **http://localhost:3000/app** (Mobile). Lors du premier lancement avec une base vide, Wealth Lens vous accompagne pour créer votre premier profil ou importer une sauvegarde JSON existante.

> [!TIP]
> **Authentification intégrée incluse** — En local (`localhost`), testez l’application sans aucune friction et activez librement un mot de passe maître dès l’écran d’onboarding ou dans **Réglages → Sécurité**. En déploiement exposé (derrière Caddy, Nginx, Traefik ou un Cloudflare Tunnel), définissez `WEALTH_LENS_PASSWORD` (ou `WEALTH_LENS_PASSWORD_HASH`) dans `.env` pour verrouiller l’instance dès le démarrage avec des sessions persistantes `HttpOnly` de 30 jours — **sans avoir besoin de Cloudflare Access** (Cloudflare Tunnel & Access restent supportés en option).
>
> Consultez le [Guide d’installation et d’auto-hébergement](./docs/fr/installation.md) complet : reverse proxy HTTPS, Cloudflare Tunnel/Access, sauvegardes R2 et **prompt d’installation assistée par IA** prêt à coller dans Claude ou ChatGPT.

### Option 2 — Node.js 22 en direct

Nécessite **Node.js >= 22.13** (utilise le module natif `node:sqlite` — aucune compilation de base de données requise) :

```bash
git clone https://github.com/Misterbural/wealth-lens.git
cd wealth-lens
npm ci
npm start
```

Par défaut, le serveur écoute uniquement sur `127.0.0.1:3000` et stocke sa base SQLite hors du dépôt dans `~/.local/share/wealth-lens/wealth-lens.db`.

### Option 3 — Installation autonome sur votre VPS par agent IA

Donnez simplement ce prompt à **Claude Code**, **Codex**, **Cursor** ou tout agent IA ayant accès en SSH à votre VPS (les 2 lignes d’options sont facultatives) :

```text
Installe et configure https://github.com/Misterbural/wealth-lens sur mon VPS (<user@host>) en suivant docs/fr/agent-install.md.
- Domaine / sous-domaine à configurer (optionnel) : <ex. patrimoine.mondomaine.fr> (registrar / DNS : <ex. Cloudflare, OVH, Gandi…>)
- Prise de contrôle du navigateur (optionnel) : <oui, tu peux me proposer de prendre la main sur mon navigateur pour configurer le DNS / Cloudflare Tunnel / intégrations | non, donne-moi simplement les étapes DNS à faire moi-même>
```

Le dépôt inclut une spécification d’installation dédiée ([`docs/fr/agent-install.md`](./docs/fr/agent-install.md) + [`AGENTS.md`](./AGENTS.md) à la racine) : détection de l’environnement, choix Docker Compose ou Node.js 22 `systemd`, génération sécurisée du hash `scrypt`, réglage de `WEALTH_LENS_TRUST_PROXY`, configuration DNS (manuelle ou assistée par navigateur) & HTTPS (Caddy / Nginx / Cloudflare Tunnel), hygiène pare-feu et batterie de vérifications post-installation.

---

## Guides de documentation

Tous les guides détaillés sont disponibles en français et en anglais :

| Guide | Français | English | Contenu |
| :--- | :--- | :--- | :--- |
| **Installation & auto-hébergement** | [docs/fr/installation.md](./docs/fr/installation.md) | [docs/installation.md](./docs/installation.md) | Docker Compose, Node.js 22 + `systemd`, **authentification intégrée, 2FA TOTP & sessions**, reverse proxy / Cloudflare Tunnel & Access, sauvegardes SQLite R2, Enable Banking (DSP2), SMTP, Web Push et référence complète `.env`. |
| **Spécification d’installation par agent IA** | [docs/fr/agent-install.md](./docs/fr/agent-install.md) | [docs/agent-install.md](./docs/agent-install.md) | Runbook déterministe de déploiement VPS pour Claude Code / Codex / Cursor via SSH (invariants de sécurité, preflight, Docker/`systemd`, Caddy/Nginx/Cloudflare, vérifications et exploitation Day-2). Référencé par [`AGENTS.md`](./AGENTS.md). |
| **Intégration IA (MCP)** | [docs/fr/mcp.md](./docs/fr/mcp.md) | [docs/mcp.md](./docs/mcp.md) | Connexion à Claude Code, Claude Desktop ou Claude.ai sur `/mcp`, OAuth 2.1 + PKCE intégré, clés Bearer `wlm_`, authentification Cloudflare Access, double verrou d’écriture et liste des outils MCP. |
| **Applications mobiles & widgets** | [docs/fr/mobile.md](./docs/fr/mobile.md) | [docs/mobile.md](./docs/mobile.md) | APK Android universel sur GitHub Releases (saisie de l’URL serveur au premier lancement) + widget « Aujourd’hui », builds personnalisés GitHub Actions/Gradle, PWA Safari iOS et application native universelle iOS SwiftUI + WidgetKit (expérimentale). |
| **Recréer l’historique de la courbe** | [docs/fr/import-history.md](./docs/fr/import-history.md) | [docs/import-history.md](./docs/import-history.md) | Fonctionnement interne de la fusion `history` / `points` dans `src/patrimoine-model.js`, formats CSV/JSON pris en charge et tutoriel complet pour importer son historique depuis **Finary**, un tableur ou l’API HTTP. |
| **Architecture, sécurité & développement** | [docs/fr/architecture.md](./docs/fr/architecture.md) | [docs/architecture.md](./docs/architecture.md) | Pile technique, authentification, 2FA et protections, planificateur intégré, mises à jour en 1 clic, données tierces non embarquées, rétrocompatibilité, tests et commandes CLI. |

---

## Applications mobiles & Widget écran d’accueil

Wealth Lens est utilisable directement sur mobile via `/app`, et fournit des **applications compagnons universelles** (sans fork ni compilation) :

- **APK Android universel (`android/`)** — Téléchargez `wealth-lens-android.apk` directement depuis [**GitHub Releases**](https://github.com/Misterbural/wealth-lens/releases), saisissez l’URL de votre serveur auto-hébergé au premier lancement (HTTPS ou réseau local), connectez-vous avec votre mot de passe et reliez en un clic le **widget natif « Aujourd’hui »** (variation du jour en % des lignes cotées, sans aucun montant). Changez de serveur à tout moment dans **Réglages → URL du serveur** (`wealth-lens://server`), ou compilez un APK sur mesure via `.github/workflows/android.yml`.
- **PWA Safari iOS** — Solution recommandée et testée sur iPhone/iPad : ouvrez `https://<votre-domaine>/app` dans Safari → Partager → **Sur l’écran d’accueil**.
- **iOS natif universel (`ios/`)** — Écran de configuration serveur SwiftUI + `WKWebView` + widget `WidgetKit` « Aujourd’hui » (`ios/project.yml` XcodeGen, publié en `.ipa` non signé via `.github/workflows/ios.yml` & `.github/workflows/release.yml`).

> [!WARNING]
> **L’application native iOS (`ios/`) est expérimentale et non testée.** N’ayant pas pu être compilée et vérifiée sur matériel Apple physique par le mainteneur, le dossier `ios/` et `.github/workflows/ios.yml` sont fournis comme base de départ communautaire — vos retours de test Xcode et PR sont les bienvenus ! Pour un usage quotidien fiable sur iOS aujourd’hui, privilégiez la **PWA Safari** (`/app`).

→ Instructions détaillées (installation, appairage du widget, keystore de signature et compilation personnalisée) dans [docs/fr/mobile.md](./docs/fr/mobile.md).

---

## Architecture & sécurité en bref

- **Simple à héberger :** Node.js >= 22.13 en ESM pur, un unique fichier SQLite, aucun bundler ni serveur de base de données externe.
- **Sécurisé par défaut :** mot de passe maître `scrypt`, 2FA TOTP, sessions révocables, OAuth 2.1 + PKCE pour `/mcp`, écoute sur `127.0.0.1` sauf configuration explicite.
- **Autonome :** planificateur intégré (cours, courbe, alertes, synchro bancaire, indices, mises à jour en 1 clic) et aucune donnée de marché propriétaire embarquée dans Git.

→ Détails, rétrocompatibilité et commandes de développement (tests, captures, CLI) dans [docs/fr/architecture.md](./docs/fr/architecture.md). Pour contribuer : [`CONTRIBUTING.md`](./CONTRIBUTING.md) ; pour signaler une vulnérabilité : [`SECURITY.md`](./SECURITY.md).

---

## Mentions légales & Sources de données

- **Licence MIT limitée au code source :** la [licence MIT](./LICENSE) s’applique exclusivement au code source et à la documentation de Wealth Lens — elle n’accorde **aucun droit** sur les données financières tierces, compositions d’indices, rapports d’émetteurs, cours, marques ou logos. Voir [NOTICE](./NOTICE) pour le détail.
- **Projet personnel, non commercial et non affilié :** Wealth Lens est un projet open-source indépendant, destiné à un usage personnel auto-hébergé, **sans aucune affiliation ni validation** de la part de MSCI, S&P Dow Jones Indices, Nasdaq, BlackRock / iShares, DWS / Xtrackers, Amundi, Vanguard, SPDR, Invesco, Euronext, Yahoo Finance, JustETF, CoinGecko, Hyperliquid, Indépendance AM, Enable Banking ou Cloudflare.
- **Responsabilité de l’auto-hébergeur :** chaque utilisateur qui déploie Wealth Lens est seul responsable du respect des conditions générales d’utilisation des sources de données tierces qu’il choisit d’interroger.
- **Absence de conseil financier :** les analyses, backtests, simulations Monte-Carlo et estimations fiscales sont fournis uniquement à titre informatif (« en l’état ») et ne constituent en aucun cas un conseil en investissement, fiscal ou juridique.

## Licence

Distribué sous [licence MIT](./LICENSE) (code source uniquement — voir [NOTICE](./NOTICE)).
