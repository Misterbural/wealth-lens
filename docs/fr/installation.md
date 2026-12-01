[🇬🇧 English](../installation.md) | [🇫🇷 Français](./installation.md)

# Guide d’installation et d’auto-hébergement

Wealth Lens est conçu pour être **privé, léger et auto-hébergeable**. Il tourne sur un seul processus **Node.js 22** avec une base **SQLite** intégrée (`node:sqlite` natif — aucun serveur de base de données externe requis) et consomme ~80 Mo de RAM.

---

## Sommaire

1. [Option 1 — Docker Compose (Recommandé)](#option-1--docker-compose-recommandé)
2. [Option 2 — Node.js 22 en direct + systemd](#option-2--nodejs-22-en-direct--systemd)
3. [Prompt d’installation assistée par IA](#prompt-dinstallation-assistée-par-ia)
4. [Exposer de façon sécurisée avec Cloudflare Tunnel & Access](#exposer-de-façon-sécurisée-avec-cloudflare-tunnel--access)
5. [Sauvegardes SQLite automatiques vers Cloudflare R2](#sauvegardes-sqlite-automatiques-vers-cloudflare-r2)
6. [Intégrations optionnelles (Open Banking, Bilan email, Push)](#intégrations-optionnelles)
7. [Référence des variables d’environnement](#référence-des-variables-denvironnement)

---

## Option 1 — Docker Compose (Recommandé)

### 1. Cloner et configurer

```bash
git clone https://github.com/Misterbural/wealth-lens.git
cd wealth-lens
cp .env.example .env
```

Modifiez `.env` selon vos besoins. Par défaut, `docker-compose.yml` active `HOST=0.0.0.0` et `ALLOW_NON_LOOPBACK=true` **à l’intérieur du conteneur**, tout en n’exposant le port `4173` que sur `127.0.0.1:4173` côté hôte afin d’éviter toute exposition involontaire sur Internet.

### 2. Lancer Wealth Lens

```bash
docker compose up -d --build
```

Ouvrez `http://127.0.0.1:4173` dans votre navigateur. Au premier lancement, l’application démarre avec **0 profil** et vous propose de créer votre premier profil (ou d’importer une sauvegarde JSON).

La base SQLite, les sauvegardes quotidiennes, les logos personnalisés et les données recalculées sont stockés dans `./data` (monté sur `/data` dans le conteneur).

### 3. Lancer avec le conteneur Cloudflare Tunnel intégré (optionnel)

Renseignez `CLOUDFLARE_TUNNEL_TOKEN` dans `.env` puis démarrez avec le profil `cloudflare` :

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

Par défaut, Wealth Lens écoute sur `127.0.0.1:4173` et crée la base dans `~/.local/share/wealth-lens/wealth-lens.db` (droits `0600`).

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
ReadWritePaths=/var/lib/wealth-lens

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

## Prompt d’installation assistée par IA

Vous pouvez copier-coller le prompt ci-dessous dans **Claude Code**, **Cursor**, **Codex** ou tout assistant connecté à votre serveur pour automatiser toute l’installation :

````markdown
Je veux auto-héberger Wealth Lens (https://github.com/Misterbural/wealth-lens) sur cette machine / ce serveur.

Aide-moi à tout installer proprement :
1. Vérifie si Docker + Docker Compose ou Node.js 22+ est installé et propose l’option la plus propre pour cette machine.
2. Clone le dépôt, crée un fichier `.env` protégé (`chmod 600`) et place la base SQLite dans un répertoire persistant avec sauvegardes quotidiennes.
3. Configure Cloudflare Tunnel (`cloudflared`) vers `http://127.0.0.1:4173` (ou `http://wealth-lens:4173` dans Docker), et donne-moi les règles Cloudflare Zero Trust Access exactes pour protéger mon domaine tout en autorisant :
   - `/api/widget` (authentifié par l’en-tête `X-Widget-Key` pour le widget mobile)
   - `/.well-known/assetlinks.json` (pour les liens d’application Android)
   - `/mcp` (si je connecte Claude ou un client IA via clé Bearer `wlm_...` ou OAuth Cloudflare Access)
4. Vérifie que `http://127.0.0.1:4173` répond en HTTP 200 et que le service redémarre automatiquement après un reboot.
5. N’expose JAMAIS le port 4173 directement sur le pare-feu public — tout trafic externe doit passer par Cloudflare Tunnel + Access.
````

---

## Exposer de façon sécurisée avec Cloudflare Tunnel & Access

Wealth Lens n’intègre volontairement **aucun système de mot de passe interne** : il s’appuie sur un périmètre Zero Trust tel que **Cloudflare Access** (ou Tailscale / Authelia / Caddy forward-auth).

### Étape 1 — Créer un Cloudflare Tunnel

1. Dans le tableau de bord **Cloudflare Zero Trust**, ouvrez **Networks → Tunnels → Create a tunnel** (Cloudflared).
2. Copiez le token du tunnel dans `.env` (`CLOUDFLARE_TUNNEL_TOKEN=...`) ou installez `cloudflared` sur votre serveur.
3. Ajoutez un **Public Hostname** :
   - Domaine : ex. `patrimoine.exemple.fr`
   - Service : `http://wealth-lens:4173` (Docker Compose) ou `http://127.0.0.1:4173` (hors Docker)

### Étape 2 — Protéger avec Cloudflare Access

1. Ouvrez **Access → Applications → Add an application → Self-hosted**.
2. Associez votre domaine `patrimoine.exemple.fr` et ajoutez une règle **Allow** limitée à votre adresse email (OTP, Google, GitHub ou Passkey).
3. Renseignez votre **Team Domain** et le tag **AUD** dans `.env` :

```env
SITE_URL=https://patrimoine.exemple.fr
CF_ACCESS_TEAM=monequipe.cloudflareaccess.com
CF_ACCESS_AUD=<votre-tag-aud>
```

Lorsque les deux variables sont définies, Wealth Lens vérifie cryptographiquement la signature JWT `Cf-Access-Jwt-Assertion` à chaque requête via les clés JWKS de Cloudflare.

### Étape 3 — Règles de contournement (Bypass) pour les routes spéciales

Créez des applications **Bypass** (même domaine, chemin spécifique) uniquement pour les routes qui s’authentifient elles-mêmes :

| Chemin | Pourquoi | Sécurité |
| :--- | :--- | :--- |
| `/api/widget` | Le widget mobile « Aujourd’hui » ne peut pas passer par une connexion interactive | En-tête `X-Widget-Key` (clé 256 bits par appareil, renvoie uniquement des %, jamais de montants €) |
| `/.well-known/assetlinks.json` | Vérification des liens d’application Android | Fichier public standard Android |
| `/mcp` *(optionnel)* | Si vous utilisez une clé Bearer `wlm_...` plutôt que l’OAuth Cloudflare Access | Jeton `wlm_...` dédié à un profil, rejeté sur toutes les autres routes |

> [!TIP]
> Si vous connectez **Claude.ai** via l’OAuth géré par Cloudflare Access, laissez `/mcp` protégé par Cloudflare Access. Consultez le [Guide MCP](./mcp.md).

---

## Sauvegardes SQLite automatiques vers Cloudflare R2

Wealth Lens crée automatiquement chaque jour une copie atomique (`VACUUM INTO`) dans `<dossier-db>/backups/wealth-lens-YYYY-MM-DD.db` (droits `0600`), en conservant les 14 derniers jours.

Pour répliquer ces sauvegardes hors site vers **Cloudflare R2** (10 Go gratuits/mois) :

1. Créez un bucket R2 privé (ex. `wealth-lens-backups`) et un jeton API R2 avec accès lecture/écriture sur ce bucket.
2. Configurez `rclone` (`rclone config` → S3 → Cloudflare R2) sous le nom `r2`.
3. Ajoutez une tâche cron quotidienne (`crontab -e`) :

```cron
30 22 * * * /usr/bin/rclone sync /var/lib/wealth-lens/backups r2:wealth-lens-backups/sqlite --fast-list --quiet
```

Pour restaurer, arrêtez Wealth Lens et remplacez `wealth-lens.db` par l’une des sauvegardes (ou importez une sauvegarde JSON depuis **Réglages → Importer JSON**).

---

## Intégrations optionnelles

### Open Banking (Enable Banking / DSP2)

Synchronisez automatiquement soldes et opérations bancaires avec les banques européennes :

1. Créez un compte développeur sur [enablebanking.com](https://enablebanking.com/) et créez une application.
2. Configurez l’URL de retour : `https://patrimoine.exemple.fr/bank/callback`.
3. Téléchargez la clé privée RSA (`chmod 600`) et renseignez `.env` :

```env
ENABLE_BANKING_APP_ID=<votre-app-id>
ENABLE_BANKING_KEY_PATH=/chemin/vers/enable-banking-private.pem
ENABLE_BANKING_COUNTRY=FR
SITE_URL=https://patrimoine.exemple.fr
```

4. Ouvrez **Réglages → Comptes bancaires** dans Wealth Lens pour autoriser votre banque et relier chaque compte.

### Bilans mensuels par email et alertes de seuils (SMTP)

```env
SMTP_HOST=smtp.exemple.fr
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=wealth@exemple.fr
SMTP_PASS=<mot-de-passe-application>
REPORT_FROM="Wealth Lens <wealth@exemple.fr>"
REPORT_TO=vous@exemple.fr
```

### Notifications Push Web (VAPID)

Générez une paire de clés VAPID :

```bash
npx web-push generate-vapid-keys
```

Ajoutez-les dans `.env` :

```env
VAPID_PUBLIC_KEY=<cle-publique>
VAPID_PRIVATE_KEY=<cle-privee>
VAPID_SUBJECT=mailto:vous@exemple.fr
```

Activez ensuite les notifications dans **Réglages → Alertes & Push** (fonctionne sur navigateur desktop, Chrome Android et PWA Safari iOS 16.4+ ajoutée à l’écran d’accueil).

---

## Référence des variables d’environnement

| Variable | Défaut | Description |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | Adresse d’écoute (`ALLOW_NON_LOOPBACK=true` requis pour `0.0.0.0`) |
| `PORT` | `4173` | Port HTTP |
| `ALLOW_NON_LOOPBACK` | `false` | Autorise l’écoute hors loopback (uniquement en conteneur derrière tunnel) |
| `WEALTH_LENS_DB` | `~/.local/share/wealth-lens/wealth-lens.db` | Chemin de la base SQLite (lit aussi `PATRIMOINE_DB` par compatibilité) |
| `WEALTH_LENS_PEOPLE` | *(vide — 0 profil)* | Profils pré-créés optionnels (`id:Nom,id2:Nom 2` ; compat `PATRIMOINE_PEOPLE`) |
| `SITE_URL` | `http://127.0.0.1:4173` | URL HTTPS publique pour les retours banque, emails et PWA |
| `CF_ACCESS_TEAM` / `CF_ACCESS_AUD` | *(non défini)* | Vérification des jetons JWT Cloudflare Access |
| `MCP_WRITE_ENABLED` | `false` | Verrou serveur global des outils d’écriture MCP (voir [Guide MCP](./mcp.md)) |
| `MCP_WRITE_SCOPES` | *(vide)* | Scopes d’écriture autorisés (`budget:write,suivi:write,portefeuille:write,sync:trigger`) |
| `ANDROID_PACKAGE` / `ANDROID_CERT_SHA256` | *(non défini)* | Servi sur `/.well-known/assetlinks.json` pour les liens Android vérifiés |
| `WEALTH_LENS_DATA_DIR` | `<dossier-db>` | Dossier runtime des logos personnalisés et des séries de backtest mises à jour |
