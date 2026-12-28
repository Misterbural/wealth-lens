[🇬🇧 English](../installation.md) | [🇫🇷 Français](./installation.md)

# Guide d’installation et d’auto-hébergement

Wealth Lens est conçu pour être **privé, léger et auto-hébergeable**. Il tourne sur un seul processus **Node.js 22** avec une base **SQLite** intégrée (`node:sqlite` natif — aucun serveur de base de données externe requis) et consomme ~80 Mo de RAM.

---

## Sommaire

1. [Option 1 — Docker Compose (Recommandé)](#option-1--docker-compose-recommandé)
2. [Option 2 — Node.js 22 en direct + systemd](#option-2--nodejs-22-en-direct--systemd)
3. [Authentification intégrée par mot de passe & sessions persistantes](#authentification-intégrée-par-mot-de-passe--sessions-persistantes)
4. [Prompt d’installation assistée par IA](#prompt-dinstallation-assistée-par-ia)
5. [Exposer en HTTPS (Reverse proxy ou Cloudflare Tunnel)](#exposer-en-https-reverse-proxy-ou-cloudflare-tunnel)
6. [Sauvegardes SQLite automatiques vers Cloudflare R2](#sauvegardes-sqlite-automatiques-vers-cloudflare-r2)
7. [Intégrations optionnelles (Open Banking, Bilan email, Push)](#intégrations-optionnelles)
8. [Référence des variables d’environnement](#référence-des-variables-denvironnement)

---

## Option 1 — Docker Compose (Recommandé)

### 1. Cloner et configurer

```bash
git clone https://github.com/Misterbural/wealth-lens.git
cd wealth-lens
cp .env.example .env
```

Modifiez `.env` selon vos besoins. Par défaut, `docker-compose.yml` active `HOST=0.0.0.0` et `ALLOW_NON_LOOPBACK=true` **à l’intérieur du conteneur**, tout en n’exposant le port `3000` que sur `127.0.0.1:3000` côté hôte afin d’éviter toute exposition involontaire sur Internet sans HTTPS.

### 2. Lancer Wealth Lens

```bash
docker compose up -d --build
```

Ouvrez `http://127.0.0.1:3000` dans votre navigateur. Au premier lancement, l’application démarre avec **0 profil** et vous propose de créer votre premier profil (avec protection par mot de passe optionnelle) ou d’importer une sauvegarde JSON.

La base SQLite, les sauvegardes, les logos personnalisés et les données recalculées sont conservés dans le volume Docker `wealth_lens_data` (monté sur `/data` dans le conteneur).

### 3. Lancer avec le conteneur Cloudflare Tunnel intégré (optionnel)

Renseignez `CLOUDFLARE_TUNNEL_TOKEN` (ainsi que `PUBLIC_HOSTS` et `WEALTH_LENS_PASSWORD` ou `WEALTH_LENS_PASSWORD_HASH`) dans `.env` puis démarrez avec le profil `cloudflare` :

```bash
docker compose --profile cloudflare up -d --build
```

---

## Option 2 — Node.js 22 en direct + systemd

### Prérequis

- **Node.js 22+** (`node -v` >= `22.13` pour `node:sqlite`)
- **Linux / macOS** (Ubuntu 24.04 LTS / Debian 12 / Raspberry Pi OS)

### 1. Installer les dépendances

```bash
git clone https://github.com/Misterbural/wealth-lens.git
cd wealth-lens
npm ci --omit=dev
cp .env.example .env
```

### 2. Démarrer le serveur

```bash
npm start
```

Par défaut, Wealth Lens écoute sur `127.0.0.1:3000` et crée la base dans `~/.local/share/wealth-lens/wealth-lens.db` (droits `0600`).

> [!IMPORTANT]
> Par sécurité, Wealth Lens **refuse d’écouter hors boucle locale** (`0.0.0.0`) sauf si `ALLOW_NON_LOOPBACK=true` est explicitement défini. Laissez-le sur `127.0.0.1` derrière un reverse proxy ou un Cloudflare Tunnel sur le même serveur.

### 3. Déployer en service `systemd`

Créez `/etc/systemd/system/wealth-lens.service` :

```ini
[Unit]
Description=Wealth Lens — Suivi de patrimoine et budget
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=wealthlens
WorkingDirectory=/opt/wealth-lens
EnvironmentFile=/opt/wealth-lens/.env
ExecStart=/usr/bin/node /opt/wealth-lens/src/server.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
# Inclure /opt/wealth-lens uniquement si WEALTH_LENS_SELF_UPDATE=true (mise à jour git pull en 1 clic) ;
# retirez /opt/wealth-lens ici si vous préférez garder le code strictement en lecture seule.
ReadWritePaths=/var/lib/wealth-lens /opt/wealth-lens

[Install]
WantedBy=multi-user.target
```

Activez et lancez le service :

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now wealth-lens
sudo journalctl -u wealth-lens -f
```

---

## Authentification intégrée par mot de passe & sessions persistantes

Wealth Lens intègre nativement **une authentification par mot de passe sans dépendance externe** (`src/auth.js`), ce qui permet de protéger votre instance derrière **n’importe quel** reverse proxy HTTPS (Caddy, Nginx, Traefik ou un simple Cloudflare Tunnel) **sans avoir besoin de configurer Cloudflare Access**.

### Fonctionnement

- **Zéro friction en local (`localhost`) :** sans `PUBLIC_HOSTS`, Wealth Lens s’ouvre directement pour un test immédiat. Vous pouvez activer un mot de passe à tout moment dès l’écran d’onboarding ou dans **Réglages → Sécurité & Mot de passe**.
- **Verrouillé dès le démarrage en production (recommandé) :** dès que vous exposez Wealth Lens sur un domaine public (`PUBLIC_HOSTS=patrimoine.exemple.fr`), configurez le mot de passe dans `.env` avant de lancer le serveur afin qu’aucune fenêtre d’accès ouvert n’existe :

```bash
# Option A : générer un hash scrypt (recommandé pour éviter le mot de passe en clair dans .env)
node src/cli.js hash-password "votre-phrase-de-passe-solide"
```

```env
PUBLIC_HOSTS=patrimoine.exemple.fr
WEALTH_LENS_PASSWORD_HASH=scrypt$16384$8$1$...
# Ou directement en clair :
# WEALTH_LENS_PASSWORD=votre-phrase-de-passe-solide
WEALTH_LENS_SESSION_DAYS=30
```

- **Détails de sécurité :**
  - Mots de passe salés et hachés avec `crypto.scryptSync` natif Node.js (`N=16384, r=8, p=1`) et comparés en temps constant (`timingSafeEqual`).
  - Protection anti-brute-force par IP sur `POST /api/auth/login` (HTTP `429` avec temporisation exponentielle après 5 échecs), coupe-circuit global anti-botnet (un navigateur déjà connecté garde sa propre limite : les échecs d’inconnus ne peuvent pas vous y bloquer) et extraction d’IP proxy anti-usurpation (`WEALTH_LENS_TRUST_PROXY`).
  - **Double authentification 2FA (TOTP, RFC 6238)** optionnelle sans dépendance avec QR code SVG intégré, 8 codes de secours à usage unique et commande de reset CLI d’urgence (`node src/cli.js reset-2fa`) activable dans **Réglages → Sécurité & Mot de passe**.
  - Sessions stockées sous forme de hash SHA-256 en SQLite, transmises via cookie `HttpOnly; SameSite=Lax` (`Secure` automatique en HTTPS) avec renouvellement glissant de 30 jours lorsque *« Rester connecté »* est coché.
  - Changer le mot de passe déconnecte toutes les autres sessions et, sauf si vous décochez la case, les clients IA et les widgets mobiles. Les appareils déconnectés ne reçoivent plus de notifications et effacent leur copie hors ligne dès qu’ils joignent le serveur. Activer la 2FA demande le mot de passe actuel.
  - Les pages portent une `Content-Security-Policy` stricte (scripts de votre serveur uniquement). En HTTPS, `Strict-Transport-Security` fait refuser le HTTP simple sur votre domaine pendant 180 jours.
  - Gestion et révocation des appareils actifs (individuellement ou *« Déconnecter les autres appareils »*) dans **Réglages → Sécurité & Mot de passe** sur Desktop comme sur Mobile.
  - Compatibilité totale avec l’écosystème : `/api/widget` continue d’utiliser `X-Widget-Key`, et `/mcp` utilise OAuth 2.1 ou des clés Bearer `wlm_...`.
- **SSO externe (Tailscale, Authelia, Authentik, Cloudflare Access) :**
  - Si `PUBLIC_HOSTS` est renseigné sans mot de passe intégré ni `CF_ACCESS_*`, Wealth Lens affiche un avertissement dans les logs au démarrage ainsi qu’un bandeau de sécurité dans l’interface.
  - Si vous utilisez déjà Tailscale, Authelia ou Authentik devant l’application, définissez `WEALTH_LENS_AUTH=none` pour masquer cet avertissement.

> [!IMPORTANT]
> L’authentification applicative **ne remplace pas HTTPS**. Placez toujours un terminateur TLS (Caddy, Nginx, Traefik ou Cloudflare Tunnel) devant Wealth Lens en cas d’accès externe afin que le mot de passe et le cookie de session soient chiffrés.

---

## Prompt d’installation assistée par IA

Wealth Lens inclut une **spécification complète d’installation par agent IA** ([`docs/fr/agent-install.md`](./agent-install.md), également référencée par [`AGENTS.md`](../../AGENTS.md)) conçue pour **Claude Code**, **Codex**, **Cursor** ou tout agent disposant d’un accès SSH à votre VPS.

Il suffit de donner ce prompt à votre agent (les 2 lignes d’options sont facultatives) :

```text
Installe et configure https://github.com/Misterbural/wealth-lens sur mon VPS (<user@host>) en suivant docs/fr/agent-install.md.
- Domaine / sous-domaine à configurer (optionnel) : <ex. patrimoine.mondomaine.fr> (registrar / DNS : <ex. Cloudflare, OVH, Gandi…>)
- Prise de contrôle du navigateur (optionnel) : <oui, tu peux me proposer de prendre la main sur mon navigateur pour configurer le DNS / Cloudflare Tunnel / intégrations | non, donne-moi simplement les étapes DNS à faire moi-même>
```

L’agent réalise automatiquement la reconnaissance du serveur, regroupe ses questions en une seule fois (domaine/sous-domaine, mot de passe, prise de contrôle navigateur pour le DNS si souhaitée, intégrations optionnelles), déploie Docker Compose ou Node.js 22 `systemd`, configure HTTPS et `WEALTH_LENS_TRUST_PROXY`, vérifie `/healthz`, la redirection `/login` et la protection anti-DNS rebinding, puis vous remet vos URLs prêtes à l’emploi.

---

## Exposer en HTTPS (Reverse proxy ou Cloudflare Tunnel)

### Option A — Caddy / Nginx / Traefik + Mot de passe intégré (le plus simple sur un VPS)

Avec l’authentification intégrée activée (`WEALTH_LENS_PASSWORD_HASH` ou via Réglages), un `Caddyfile` de 3 lignes suffit pour obtenir un certificat HTTPS Let’s Encrypt automatique et faire fonctionner Desktop, Mobile, Widget et MCP sans aucune règle de contournement à gérer :

```caddy
patrimoine.exemple.fr {
    reverse_proxy 127.0.0.1:3000
}
```

### Option B — Cloudflare Tunnel (aucun port à ouvrir sur votre box / NAS / Raspberry Pi)

1. Dans le tableau de bord **Cloudflare Zero Trust**, ouvrez **Networks → Tunnels → Create a tunnel** (`cloudflared`).
2. Copiez le token du tunnel dans `.env` (`CLOUDFLARE_TUNNEL_TOKEN=...`) ou installez `cloudflared` sur votre serveur.
3. Ajoutez un **Public Hostname** :
   - Domaine : ex. `patrimoine.exemple.fr`
   - Service : `http://wealth-lens:3000` (Docker Compose) ou `http://127.0.0.1:3000` (hors Docker)
4. Définissez `PUBLIC_HOSTS=patrimoine.exemple.fr` et `WEALTH_LENS_PASSWORD_HASH=...` dans `.env` — c’est prêt !

### Option C — Cloudflare Access (alternative SSO Zero Trust ou double sécurité optionnelle)

Si vous préférez une connexion par email OTP / Google / GitHub / Passkey via Cloudflare Access (seule ou en complément du mot de passe intégré) :

1. Ouvrez **Access → Applications → Add an application → Self-hosted** pour `patrimoine.exemple.fr` et limitez la règle **Allow** à votre adresse email.
2. Renseignez votre **Team Domain** et le tag **AUD** dans `.env` :

```env
PUBLIC_HOSTS=patrimoine.exemple.fr
CF_ACCESS_TEAM_DOMAIN=monequipe.cloudflareaccess.com
CF_ACCESS_AUD=<votre-tag-aud>
```

Lorsque les deux variables sont définies, Wealth Lens vérifie cryptographiquement la signature JWT `Cf-Access-Jwt-Assertion` à chaque requête via les clés JWKS de Cloudflare.

3. Créez des applications **Bypass** (même domaine, chemin spécifique) uniquement pour les routes qui s’authentifient elles-mêmes :

| Chemin | Pourquoi | Sécurité |
| :--- | :--- | :--- |
| `/api/widget` | Le widget mobile « Aujourd’hui » ne peut pas passer par une connexion interactive | En-tête `X-Widget-Key` (clé 256 bits par appareil, renvoie uniquement des %, jamais de montants €) |
| `/.well-known/assetlinks.json` | Vérification des liens d’application Android | Fichier public standard Android |
| `/mcp` *(optionnel)* | Si vous utilisez une clé Bearer `wlm_...` plutôt que l’OAuth Cloudflare Access | Jeton `wlm_...` dédié à un profil, rejeté sur toutes les autres routes |

> [!TIP]
> Si vous connectez **Claude.ai** via l’OAuth géré par Cloudflare Access, laissez `/mcp` protégé par Cloudflare Access. Consultez le [Guide MCP](./mcp.md).

---

## Sauvegardes SQLite automatiques vers Cloudflare R2

Wealth Lens peut envoyer des copies de la base et de l’historique des indices hors site vers **Cloudflare R2** (10 Go gratuits/mois) en renseignant `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` et `R2_SECRET_ACCESS_KEY` dans `.env`, ou via `rclone` :

1. Créez un bucket R2 privé (ex. `wealth-lens-backups`) et un jeton API R2 avec accès lecture/écriture sur ce bucket.
2. Renseignez les variables `R2_*` dans `.env`, ou configurez `rclone` (`rclone config` → S3 → Cloudflare R2) sous le nom `r2` avec une tâche cron quotidienne :

```cron
30 22 * * * /usr/bin/rclone sync /var/lib/wealth-lens/backups r2:wealth-lens-backups/sqlite --fast-list --quiet
```

Pour restaurer, arrêtez Wealth Lens et remplacez `wealth-lens.db` par l’une des sauvegardes (ou importez une sauvegarde JSON depuis **Sauvegarde et import des données**).

L’historique des indices (écarts de suivi, backtest) est copié chaque jour à côté de la base, dans `backups/indices-AAAA-MM-JJ.json.gz` (14 copies gardées), et envoyé vers R2 avec elle : MSCI refuse certains serveurs, ces séries ne se retéléchargent donc pas toujours. Pour le restaurer sur un nouveau serveur, placez le dernier fichier `indices-….json.gz` dans le dossier `backups`, à côté de `wealth-lens.db`, puis démarrez Wealth Lens : les séries absentes ou illisibles sont remises, celles déjà en place ne changent pas.

---

## Intégrations optionnelles

### Open Banking (Enable Banking / DSP2)

Synchronisez automatiquement soldes et opérations bancaires avec les banques européennes :

1. Créez un compte développeur sur [enablebanking.com](https://enablebanking.com/) et créez une application.
2. Configurez l’URL de retour : `https://patrimoine.exemple.fr/bank/callback`.
3. Téléchargez la clé privée RSA (`chmod 600`) et renseignez `.env` :

```env
ENABLE_BANKING_APP_ID=<votre-app-id>
ENABLE_BANKING_KEY_FILE=/chemin/vers/enable-banking-private.pem
BANK_COUNTRY=FR
PUBLIC_HOSTS=patrimoine.exemple.fr
```

4. Ouvrez **Réglages → Comptes bancaires** dans Wealth Lens pour autoriser votre banque et relier chaque compte.

### Bilans mensuels par email et alertes de seuils (SMTP)

```env
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=wealth@exemple.fr
SMTP_PASS=<mot-de-passe-application>
REPORT_EMAIL_FROM="Wealth Lens <wealth@exemple.fr>"
REPORT_EMAIL_TO=vous@exemple.fr
```

### Notifications Push Web (VAPID)

Wealth Lens génère et stocke automatiquement sa paire de clés VAPID dans SQLite au premier usage. Renseignez simplement `PUBLIC_HOSTS` (ou `PUSH_CONTACT=mailto:vous@exemple.fr`) dans `.env`, puis activez les notifications dans **Réglages → Alertes & notifications** (compatible navigateur desktop, Chrome Android et PWA Safari iOS 16.4+ ajoutée à l’écran d’accueil).

### Détection de mises à jour et mise à jour en 1 clic

Wealth Lens vérifie automatiquement les GitHub Releases (cache de 6 h + vérification quotidienne à 09 h 00 heure de Paris) et vous prévient via :
- Un **bandeau discret dans l’interface** (Desktop `/` et Mobile `/app`) avec aperçu du **Changelog** et action en 1 clic ;
- Une **notification Push Web** optionnelle (une fois par nouvelle version) renvoyant vers **Réglages → Mises à jour & Version** ;
- **Détection de fraîcheur front / PWA** : si le serveur redémarre sur une nouvelle version pendant qu’un onglet est ouvert, un bouton **Recharger** en 1 clic purge le cache Service Worker et recharge l’interface ;
- **Détection de version mobile** : les applications compagnons universelles Android & iOS envoient `WealthLensApp/<version>` dans leur User-Agent afin de proposer un téléchargement **APK en 1 clic** dès qu’une release plus récente est publiée.

#### Mise à jour serveur en 1 clic
- **Node.js en direct + `systemd` :** Activé automatiquement sur un dépôt `git` propre (`WEALTH_LENS_SELF_UPDATE=true`). Le bouton **Mettre à jour en 1 clic** exécute `git fetch --tags && git pull --ff-only` (plus `npm ci --omit=dev` si `package-lock.json` a changé) puis quitte avec le code `75`, déclenchant immédiatement le redémarrage par `systemd` (`Restart=on-failure` ou `Restart=always`). L’interface surveille `/healthz` et se recharge automatiquement dès que la nouvelle version répond.
- **Docker Compose (image multi-arch GHCR + Watchtower 1 clic optionnel) :**
  Chaque tag `v*` publie `ghcr.io/misterbural/wealth-lens:latest` (`linux/amd64` + `linux/arm64`).
  - **Sans webhook :** Wealth Lens affiche la commande `docker compose pull && docker compose up -d` copiable en 1 clic.
  - **Vrai 1 clic en Docker via l’API HTTP Watchtower :** définissez ces deux variables dans `.env` et lancez le profil `watchtower` inclus dans `docker-compose.yml` :
    ```env
    WEALTH_LENS_UPDATE_WEBHOOK_URL=http://watchtower:8080/v1/update
    WEALTH_LENS_UPDATE_WEBHOOK_TOKEN=<jeton-aleatoire-long>
    ```
    ```bash
    docker compose --profile watchtower up -d
    ```
    *(Compatible également avec les webhooks Portainer, Coolify et Dockge. Watchtower tourne uniquement à la demande via HTTP, sans mise à jour aveugle en arrière-plan.)*

Définissez `WEALTH_LENS_UPDATE_CHECK=false` pour une installation totalement hors-ligne.

---

## Référence des variables d’environnement

| Variable | Défaut | Description |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | Adresse d’écoute (`ALLOW_NON_LOOPBACK=true` requis pour `0.0.0.0`) |
| `PORT` | `3000` | Port HTTP |
| `ALLOW_NON_LOOPBACK` | `false` | Autorise l’écoute hors loopback (uniquement en conteneur derrière HTTPS) |
| `PUBLIC_HOSTS` | *(vide)* | Noms d’hôtes publics autorisés séparés par virgules (anti-DNS rebinding + liens emails/banque) |
| `WEALTH_LENS_PASSWORD` | *(non défini)* | Mot de passe maître intégré (verrouille dès le démarrage ; non modifiable via l’UI) |
| `WEALTH_LENS_PASSWORD_HASH` | *(non défini)* | Hash `scrypt$...` généré avec `node src/cli.js hash-password` |
| `WEALTH_LENS_SESSION_DAYS` | `30` | Durée de session glissante en jours (`1..365`) |
| `WEALTH_LENS_TRUST_PROXY` | `auto` | Mode proxy IP anti-brute-force (`auto`, `cloudflare`, `proxy`, `none`) |
| `WEALTH_LENS_AUTH` | *(non défini)* | Mettre `none` pour masquer l’avertissement si vous utilisez un SSO externe |
| `WEALTH_LENS_DB` | `~/.local/share/wealth-lens/wealth-lens.db` | Chemin de la base SQLite (lit aussi `PATRIMOINE_DB` par compatibilité) |
| `WEALTH_LENS_PEOPLE` | *(vide — 0 profil)* | Profils pré-créés optionnels (`id:Nom,id2:Nom 2` ; compat `PATRIMOINE_PEOPLE`) |
| `WEALTH_LENS_DATA_DIR` | `<dossier-db>` | Dossier runtime persistant pour les données hydratées localement (séries de backtest, copie de référence, rapports de fonds actifs, logos personnalisés) |
| `WEALTH_LENS_AUTO_HYDRATE` | `true` | Importe automatiquement au premier démarrage les séries de backtest, la copie de référence et les rapports de fonds actifs manquants (`false` en mode hors-ligne) |
| `WEALTH_LENS_REBALANCE_CADENCE` | `daily` | Le serveur télécharge chaque indice une fois par jour (10 h, heure de Paris) et vérifie les rebalancements sur ce téléchargement. Cette variable ne règle que la fréquence de la vérification autonome des rebalancements (`daily`, `bimonthly` = 1er & 15, `monthly` = 1er) quand aucune base d’indices n’est disponible |
| `WEALTH_LENS_MARKET_REFRESH_MINUTES` | `10` | Intervalle de mise à jour des cours d'actions, ETF et fonds (Yahoo Finance, justETF) en minutes, pendant la séance Euronext seulement (lun.–ven. 9 h – 17 h 55, heure de Paris, différé de la source compris ; `0` désactive, minimum `2`). Les cours sont aussi mis à jour à la clôture |
| `WEALTH_LENS_CRYPTO_REFRESH_MINUTES` | `10` | Intervalle de mise à jour des cours crypto (CoinGecko) en minutes, 7 j/7 (`0` désactive, minimum `2`). Actions et ETF gardent leur propre calendrier |
| `WEALTH_LENS_COINGECKO_API_KEY` | *(vide)* | Clé gratuite CoinGecko « Demo » facultative (10 000 appels/mois, 100/min). Sans clé : API publique (environ 5 appels/min par IP) |
| `WEALTH_LENS_UPDATE_CHECK` | `true` | Vérifie les GitHub Releases (serveur et apps mobiles ; `false` pour désactiver) |
| `WEALTH_LENS_SELF_UPDATE` | `true` | Active la mise à jour bare-metal en 1 clic (`git pull --ff-only`) depuis Réglages |
| `WEALTH_LENS_UPDATE_WEBHOOK_URL` / `_TOKEN` | *(non défini)* | Webhook HTTP (Watchtower / Portainer / Coolify) pour la mise à jour Docker en 1 clic |
| `CF_ACCESS_TEAM_DOMAIN` / `CF_ACCESS_AUD` | *(non défini)* | Vérification optionnelle des jetons JWT Cloudflare Access |
| `MCP_WRITE_ENABLED` | `false` | Verrou serveur global des outils d’écriture MCP (voir [Guide MCP](./mcp.md)) |
| `MCP_WRITE_SCOPES` | *(vide)* | Scopes d’écriture autorisés (`budget:write,suivi:write,portefeuille:write,sync:trigger`) |
| `ANDROID_PACKAGE` / `ANDROID_CERT_SHA256` | *(non défini)* | Servi sur `/.well-known/assetlinks.json` pour les liens Android vérifiés |

**Fonds d'épargne salariale (PEE, PER COL) :** pour une ligne dont le code commence par `QS…`, le serveur lit le service des fiches publiques d'Amundi et Yahoo Finance, et garde la valeur liquidative la plus récente. Le service d'Amundi ne demande pas de clé mais n'est pas documenté, il peut donc changer : Yahoo prend alors le relais. Pour choisir Amundi, indiquez `amundi:QS…` comme symbole de cotation.

**Fonds d'Indépendance AM :** le serveur lit aussi la valeur liquidative sur le site du gérant (France Small & Mid, Europe Small et Europe Mid, sauf la part B d'Europe Small) et garde la plus récente, avec Yahoo en secours. Les fonds des autres gérants n'utilisent que Yahoo.
