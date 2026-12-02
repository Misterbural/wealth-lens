[🇬🇧 English](../agent-install.md) | [🇫🇷 Français](./agent-install.md)

# Spécification d’installation par agent IA — Wealth Lens (VPS / Auto-hébergement)

> **Objectif :** Ce document est un runbook déterministe de bout en bout destiné aux agents IA autonomes (**Claude Code**, **Codex**, **Cursor**, **Aider**, **Antigravity**, etc.) disposant d’un accès SSH ou shell local au VPS Linux, serveur personnel, NAS ou Raspberry Pi de l’utilisateur.
>
> **Prompt prêt à copier pour votre agent (les 2 lignes d’options sont facultatives) :**
> ```text
> Installe et configure https://github.com/Misterbural/wealth-lens sur mon VPS (<user@host>) en suivant docs/fr/agent-install.md.
> - Domaine / sous-domaine à configurer (optionnel) : <ex. patrimoine.mondomaine.fr> (registrar / DNS : <ex. Cloudflare, OVH, Gandi…>)
> - Prise de contrôle du navigateur (optionnel) : <oui, tu peux me proposer de prendre la main sur mon navigateur pour configurer le DNS / Cloudflare Tunnel / intégrations | non, donne-moi simplement les étapes DNS à faire moi-même>
> ```

---

## 0. Invariants de sécurité et de fiabilité (NE JAMAIS enfreindre)

Avant d’exécuter la moindre commande sur la machine cible, appliquez ces règles impératives :

1. **Ne jamais exposer le port `3000` sur Internet :** Wealth Lens DOIT écouter uniquement sur `127.0.0.1:3000` côté hôte (ou sur le réseau interne Docker). Le trafic externe passe exclusivement en HTTPS via reverse proxy (Caddy, Nginx, Traefik) ou Cloudflare Tunnel.
2. **Verrouillé dès le démarrage en production :** Dès que `PUBLIC_HOSTS` est renseigné, vous DEVEZ définir `WEALTH_LENS_PASSWORD_HASH` dans `.env` **avant de démarrer** le service — sauf si l’utilisateur choisit explicitement Cloudflare Access (`CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD`) ou un SSO externe (`Tailscale`, `Authelia`, `Authentik` → définir `WEALTH_LENS_AUTH=none`).
   - Préférez toujours `WEALTH_LENS_PASSWORD_HASH` à `WEALTH_LENS_PASSWORD` en clair.
   - Générez le hash via l’entrée standard (`printf '%s' "$PW" | node src/cli.js hash-password`) pour éviter toute fuite dans `ps aux` ou l’historique shell.
   - **Piège d’échappement `$` (Bash / Docker Compose) :** Un hash scrypt contient des `$` littéraux (`scrypt$16384$8$1$...`). Écrivez `.env` sans ré-interpréter la valeur, et ne référencez jamais `${WEALTH_LENS_PASSWORD_HASH}` dans `environment:` de `docker-compose.yml` (laissez-le chargé via `env_file: .env`, lu littéralement par Docker Compose v2).
3. **Configurer `WEALTH_LENS_TRUST_PROXY` avec précision :** Doit refléter la topologie réseau réelle pour que la protection anti-bruteforce par IP ne puisse ni être usurpée ni confondre tous les visiteurs sous `127.0.0.1` :
   - Derrière **Cloudflare Tunnel** ou **DNS Cloudflare proxifié (nuage orange)** → `WEALTH_LENS_TRUST_PROXY=cloudflare`
   - Derrière **Caddy / Nginx / Traefik** exposé directement sur Internet → `WEALTH_LENS_TRUST_PROXY=proxy`
   - Accès LAN / Tailscale direct sans reverse proxy HTTP → `WEALTH_LENS_TRUST_PROXY=none`
4. **Données mutables hors du dépôt Git :**
   - Bare-metal : code dans `/opt/wealth-lens`, base SQLite + jeux de données hydratés dans `/var/lib/wealth-lens` (`WEALTH_LENS_DB=/var/lib/wealth-lens/wealth-lens.db`, `WEALTH_LENS_DATA_DIR=/var/lib/wealth-lens`).
   - Docker : volume nommé `wealth_lens_data` monté sur `/data` (déjà configuré dans `docker-compose.yml`).
   - Ne jamais placer de fichier `.db` ou de cache dans le dépôt Git — sinon la mise à jour 1 clic bare-metal (`git pull --ff-only`) refusera un arbre modifié.
5. **Permissions strictes :** `.env` et toute clé privée Enable Banking `.pem` DOIVENT être en `chmod 600` et appartenir à l’utilisateur du service.
6. **Aucune fuite de secret dans les logs :** N’imprimez jamais `.env`, les hashes ou les jetons dans les journaux systemd ou des sorties publiques. Si vous générez un mot de passe maître aléatoire, remettez-le **une seule fois** dans le rapport final et invitez l’utilisateur à activer la **2FA (TOTP)** immédiatement.
7. **Idempotence et sécurité :** Vérifiez les services, vhosts reverse proxy et règles pare-feu existants avant toute modification. Ne jamais écraser un autre site hébergé ni couper l’accès SSH (`port 22` ou port personnalisé).

---

## 1. Phase 1 — Reconnaissance automatique (Preflight)

Exécutez une seule commande en lecture seule sur le VPS via SSH afin d’inspecter l’environnement avant d’interroger l’utilisateur :

```bash
bash -lc '
echo "=== OS & Ressources ==="
cat /etc/os-release 2>/dev/null | grep -E "^(PRETTY_NAME|ID|VERSION_ID)="
uname -m
free -h | awk "/^Mem:/{print \"RAM:\", \$2, \"dispo:\", \$7}"
df -h / | awk "NR==2{print \"Disque /:\", \$4, \"libres sur\", \$2}"

echo "=== Runtimes ==="
command -v docker >/dev/null && docker --version && docker compose version 2>/dev/null || echo "docker: absent"
command -v node >/dev/null && node -v || echo "node: absent"
command -v git >/dev/null && git --version || echo "git: absent"

echo "=== Reverse Proxies & Tunnels ==="
for bin in caddy nginx traefik cloudflared tailscale; do
  command -v "$bin" >/dev/null && echo "$bin: $(command -v "$bin")"
done

echo "=== Ports en écoute (80, 443, 3000) ==="
ss -tlnp 2>/dev/null | grep -E ":(80|443|3000)\b" || echo "aucun des ports 80/443/3000 en écoute"

echo "=== Pare-feu ==="
command -v ufw >/dev/null && sudo -n ufw status 2>/dev/null || echo "ufw: indisponible ou sudo requis"

echo "=== IP publique du VPS (pour les enregistrements DNS A/AAAA) ==="
curl -4fsS --max-time 3 https://ifconfig.me 2>/dev/null && echo "" || hostname -I
'
```

### Matrice de décision (recommandation automatique)

| Situation détectée | Mode recommandé | Exposition HTTPS recommandée |
| :--- | :--- | :--- |
| Docker + Compose v2 déjà installés | **Voie A : Docker Compose** | Reverse proxy déjà présent (`caddy`/`nginx`/`traefik`) ; sinon **Caddy** (VPS public avec DNS) ou **Cloudflare Tunnel** (aucun port ouvert / CGNAT) |
| Pas de Docker, Node.js `>= 22.13` présent (ou installable) | **Voie B : Node.js 22 bare-metal + `systemd`** | Idem |
| RAM faible (`< 1 Go`) ou souhait de mise à jour 1 clic `git pull` | **Voie B : Node.js 22 bare-metal + `systemd`** | **Caddy** ou **Cloudflare Tunnel** |

---

## 2. Phase 2 — Recueillir les informations manquantes (en UNE seule fois)

Ne posez pas de questions déjà résolues par le preflight ou déjà précisées dans le prompt initial de l’utilisateur. Présentez votre recommandation et demandez uniquement les éléments manquants dans un **seul message groupé** :

1. **Domaine et sous-domaine cible** (si non fournis dans le prompt) — ex. domaine `mondomaine.fr`, sous-domaine `patrimoine.mondomaine.fr`, et fournisseur DNS/registrar (Cloudflare, OVH, Gandi, Namecheap…) ou accès Cloudflare Tunnel / Tailscale / local uniquement.
   - Vérifiez d’abord si le DNS pointe déjà sur l’IP du VPS (`getent hosts <sous-domaine.domaine>`).
   - **Proposition de prise de contrôle du navigateur (si votre agent dispose d’un outil de contrôle navigateur) :** si le DNS n’est pas encore créé (ou pour configurer Cloudflare Tunnel / R2 / Enable Banking) et que l’utilisateur n’a pas refusé cette option dans le prompt, proposez-lui explicitement : *« Souhaitez-vous que je prenne le contrôle de votre navigateur pour créer l’enregistrement DNS / le tunnel dans votre espace registrar, ou préférez-vous les instructions à copier-coller ? »*
   - **Règles strictes en prise de contrôle navigateur :** ne demandez jamais le mot de passe du registrar dans le chat ; laissez toujours l’utilisateur se connecter lui-même et passer toute 2FA ou CAPTCHA ; affichez l’enregistrement exact (`Type`, `Hôte`, `Valeur`) et demandez validation avant d’enregistrer.
2. **Confirmation du runtime et de l’accès HTTPS** — ex. *« J’ai détecté Docker + Caddy sur Ubuntu 24.04 ; OK pour déployer via Docker Compose derrière Caddy ? »*
3. **Authentification** (par défaut : mot de passe maître intégré + activation 2FA TOTP dans l’interface juste après) :
   - Mot de passe choisi par l’utilisateur (`>= 12` car.), **OU** génération par l’agent d’une phrase secrète aléatoire de 24 caractères transmise une seule fois.
   - *(Alternative)* Cloudflare Access (`CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD`) ou SSO externe (`Tailscale`/`Authelia`/`Authentik`).
4. **Options facultatives** (désactivées par défaut, ajoutables à tout moment dans `.env`) :
   - **Mises à jour en 1 clic** — automatiques en bare-metal (`WEALTH_LENS_SELF_UPDATE=true`) ; en Docker, demander s’il faut activer le sidecar Watchtower à la demande (`--profile watchtower`).
   - **Sauvegardes SQLite hors-site Cloudflare R2** (`R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`).
   - **Open Banking / DSP2** via Enable Banking (`ENABLE_BANKING_APP_ID`, clé `.pem`, `BANK_COUNTRY`).
   - **Bilan mensuel par email & alertes** (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `REPORT_EMAIL_TO`).
   - **Notifications Web Push** (`PUSH_CONTACT` — déduit automatiquement de `https://<premier PUBLIC_HOSTS>`).
   - **Migration de données existantes** — sauvegarde JSON (à importer depuis l’UI) ou ancienne base SQLite à copier vers `WEALTH_LENS_DB`.

---

## 3. Phase 3 — Procédures d’installation

### Voie A — Docker Compose (recommandée si Docker est présent)

#### A.1. Cloner le dépôt dans `/opt/wealth-lens`

```bash
sudo mkdir -p /opt/wealth-lens
sudo chown "$USER":"$USER" /opt/wealth-lens
git clone https://github.com/Misterbural/wealth-lens.git /opt/wealth-lens
cd /opt/wealth-lens
```

*(Si `/opt/wealth-lens` existe déjà comme dépôt git, exécutez `git -C /opt/wealth-lens pull --ff-only`.)*

#### A.2. Récupérer l’image (GHCR avec repli sur build local)

Des images multi-arch (`linux/amd64`, `linux/arm64`) sont publiées sur `ghcr.io/misterbural/wealth-lens:latest` à chaque tag `v*`. Si aucune release n’est encore publiée sur GHCR (ou sur un fork/une branche), construisez localement :

```bash
cd /opt/wealth-lens
docker compose pull wealth-lens || docker compose build wealth-lens
```

#### A.3. Générer `WEALTH_LENS_PASSWORD_HASH` (sans Node.js requis sur l’hôte)

```bash
# Remplacer par le mot de passe choisi (ou générer via : openssl rand -base64 18)
PW_HASH=$(printf '%s' "$USER_PASSPHRASE" | docker compose run --rm -T --no-deps --entrypoint node wealth-lens src/cli.js hash-password)
unset USER_PASSPHRASE
```

*(Vérifiez que `echo "$PW_HASH" | grep -q '^scrypt\$'` réussit avant de continuer.)*

#### A.4. Écrire `/opt/wealth-lens/.env` (`chmod 600`)

Choisissez `TRUST_PROXY` : `cloudflare` (Cloudflare Tunnel / DNS proxifié), `proxy` (Caddy / Nginx / Traefik sur le VPS), ou `none` (sans proxy).

```bash
umask 077
cat <<EOF > /opt/wealth-lens/.env
PORT=3000
PUBLIC_HOSTS=${DOMAIN}
WEALTH_LENS_PASSWORD_HASH=${PW_HASH}
WEALTH_LENS_SESSION_DAYS=30
WEALTH_LENS_TRUST_PROXY=${TRUST_PROXY}
WEALTH_LENS_AUTO_HYDRATE=true
WEALTH_LENS_UPDATE_CHECK=true
EOF
chmod 600 /opt/wealth-lens/.env
```

> **À noter :** `docker-compose.yml` fixe déjà `HOST=0.0.0.0`, `ALLOW_NON_LOOPBACK=true`, `WEALTH_LENS_DB=/data/wealth-lens.db`, `WEALTH_LENS_DATA_DIR=/data`, publie uniquement `127.0.0.1:${PORT:-3000}:3000` sur l’hôte et monte le volume persistant `wealth_lens_data:/data`.
>
> **Vérification `$` :** `cat <<EOF` insère `${PW_HASH}` sans ré-évaluer les `$` internes. Vérifiez avec `grep '^WEALTH_LENS_PASSWORD_HASH=scrypt\$16384\$' /opt/wealth-lens/.env >/dev/null`.

#### A.5. Profils Docker Compose optionnels

- **Mises à jour Docker en 1 clic (sidecar Watchtower HTTP API — à la demande uniquement) :**
  ```bash
  WT_TOKEN=$(openssl rand -hex 32)
  cat <<EOF >> /opt/wealth-lens/.env
  WEALTH_LENS_UPDATE_WEBHOOK_URL=http://watchtower:8080/v1/update
  WEALTH_LENS_UPDATE_WEBHOOK_TOKEN=${WT_TOKEN}
  EOF
  ```
  Démarrer avec `--profile watchtower`.
- **Sidecar Cloudflare Tunnel intégré :**
  ```bash
  cat <<EOF >> /opt/wealth-lens/.env
  CLOUDFLARE_TUNNEL_TOKEN=${CF_TUNNEL_TOKEN}
  EOF
  ```
  Réglez `WEALTH_LENS_TRUST_PROXY=cloudflare`, pointez le Public Hostname du tunnel sur `http://wealth-lens:3000`, et démarrez avec `--profile cloudflare`.

#### A.6. Démarrer le(s) conteneur(s)

```bash
cd /opt/wealth-lens
# Ajouter --profile watchtower et/ou --profile cloudflare si activés ci-dessus
docker compose up -d
```

*(Si `docker compose pull` a échoué faute d’image GHCR publiée, utilisez `docker compose up -d --build`.)*

---

### Voie B — Node.js 22 bare-metal + `systemd`

#### B.1. Vérifier / installer Node.js `>= 22.13`

```bash
node -v 2>/dev/null | grep -Eq '^v(22\.(1[3-9]|[2-9][0-9])|2[3-9]\.|[3-9][0-9]\.)' || {
  # Debian / Ubuntu : Node.js 22 LTS via NodeSource
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
}
node -v
```

#### B.2. Créer l’utilisateur système dédié, le répertoire code et le répertoire données

```bash
id -u wealthlens >/dev/null 2>&1 || sudo useradd --system --home-dir /var/lib/wealth-lens --shell /usr/sbin/nologin wealthlens
sudo mkdir -p /opt/wealth-lens /var/lib/wealth-lens
sudo chown wealthlens:wealthlens /opt/wealth-lens /var/lib/wealth-lens
sudo chmod 700 /var/lib/wealth-lens

sudo -u wealthlens git clone https://github.com/Misterbural/wealth-lens.git /opt/wealth-lens
sudo -u wealthlens bash -lc 'cd /opt/wealth-lens && npm ci --omit=dev'
```

#### B.3. Générer le hash du mot de passe & créer `/opt/wealth-lens/.env` (`chmod 600`)

```bash
PW_HASH=$(printf '%s' "$USER_PASSPHRASE" | node /opt/wealth-lens/src/cli.js hash-password)
unset USER_PASSPHRASE

sudo tee /opt/wealth-lens/.env >/dev/null <<EOF
HOST=127.0.0.1
PORT=3000
ALLOW_NON_LOOPBACK=false
PUBLIC_HOSTS=${DOMAIN}
WEALTH_LENS_DB=/var/lib/wealth-lens/wealth-lens.db
WEALTH_LENS_DATA_DIR=/var/lib/wealth-lens
WEALTH_LENS_AUTO_HYDRATE=true
WEALTH_LENS_PASSWORD_HASH=${PW_HASH}
WEALTH_LENS_SESSION_DAYS=30
WEALTH_LENS_TRUST_PROXY=${TRUST_PROXY}
WEALTH_LENS_UPDATE_CHECK=true
WEALTH_LENS_SELF_UPDATE=true
EOF
sudo chown wealthlens:wealthlens /opt/wealth-lens/.env
sudo chmod 600 /opt/wealth-lens/.env
```

> **Note :** `npm start` (`node src/server.js`) ne lit pas `.env` tout seul — c’est `EnvironmentFile=/opt/wealth-lens/.env` de `systemd` qui injecte les variables au démarrage. En test manuel, utilisez `node --env-file=/opt/wealth-lens/.env /opt/wealth-lens/src/server.js`.

#### B.4. Créer et activer `/etc/systemd/system/wealth-lens.service`

> **Point important (`ProtectSystem=strict` + mise à jour en 1 clic) :**
> - Avec `WEALTH_LENS_SELF_UPDATE=true`, la mise à jour 1 clic exécute `git pull --ff-only` dans `/opt/wealth-lens` puis quitte avec le code `75` afin que `systemd` redémarre le service. Il FAUT donc inclure `/opt/wealth-lens` dans `ReadWritePaths=`.
> - Si l’utilisateur préfère un code strictement en lecture seule (`WEALTH_LENS_SELF_UPDATE=false`), limitez `ReadWritePaths=/var/lib/wealth-lens`.

```bash
NODE_BIN=$(command -v node)
sudo tee /etc/systemd/system/wealth-lens.service >/dev/null <<EOF
[Unit]
Description=Wealth Lens Personal Wealth & Budget Tracker
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=wealthlens
Group=wealthlens
WorkingDirectory=/opt/wealth-lens
EnvironmentFile=/opt/wealth-lens/.env
ExecStart=${NODE_BIN} /opt/wealth-lens/src/server.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/var/lib/wealth-lens /opt/wealth-lens

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now wealth-lens
```

---

## 4. Phase 4 — DNS, Reverse proxy HTTPS & Pare-feu

### Étape préalable — Enregistrement DNS du domaine / sous-domaine

Avant d’émettre un certificat Let’s Encrypt (Caddy / Certbot), vérifiez que le sous-domaine résout bien vers l’IP du VPS :

```bash
getent hosts patrimoine.exemple.fr || dig +short A patrimoine.exemple.fr
```

- **Si le DNS n’est pas encore configuré :**
  - **Avec prise de contrôle du navigateur (si l’utilisateur a accepté) :** ouvrez le tableau de bord du registrar (Cloudflare, OVH, Gandi…), laissez l’utilisateur s’authentifier et passer sa 2FA/CAPTCHA, puis créez après sa validation l’enregistrement :
    - **Caddy / Nginx :** `Type: A`, `Hôte / Sous-domaine: patrimoine` (ou `@` pour le domaine racine), `Valeur: <IP publique du VPS>` (et `AAAA` si IPv6).
    - **Cloudflare Tunnel :** créez le *Public Hostname* directement dans **Cloudflare Zero Trust → Networks → Tunnels** (Cloudflare crée automatiquement le `CNAME`).
  - **Sans prise de contrôle du navigateur :** donnez à l’utilisateur l’enregistrement exact ci-dessus, attendez confirmation et re-testez `getent hosts` avant d’activer HTTPS.

Sélectionnez ensuite l’option correspondant aux phases 1 et 2. **Ne cassez jamais les autres sites existants** sur le VPS.

### Option 1 — Caddy (HTTPS Let’s Encrypt automatique le plus simple sur VPS)

Installez Caddy si aucun reverse proxy n’existe, puis ajoutez le bloc dans `/etc/caddy/Caddyfile` (ou `/etc/caddy/conf.d/wealth-lens.caddy`) :

```caddy
patrimoine.exemple.fr {
    reverse_proxy 127.0.0.1:3000
}
```

Validez et rechargez :
```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Vérifiez que `WEALTH_LENS_TRUST_PROXY=proxy` dans `.env` (ou `cloudflare` si le DNS passe par le proxy orange Cloudflare).

### Option 2 — Nginx + Certbot

Créez `/etc/nginx/sites-available/wealth-lens` :

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name patrimoine.exemple.fr;

    client_max_body_size 25m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 120s;
    }
}
```

Activez, vérifiez et générez le certificat TLS :
```bash
sudo ln -sf /etc/nginx/sites-available/wealth-lens /etc/nginx/sites-enabled/wealth-lens
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d patrimoine.exemple.fr --non-interactive --agree-tos -m admin@exemple.fr --redirect
```

*(Conservez `proxy_buffering off;` pour le bon fonctionnement de `/mcp` en Streamable HTTP, et `client_max_body_size 25m;` pour les imports JSON et logos personnalisés.)*

### Option 3 — Cloudflare Tunnel (`cloudflared`) — Aucun port ouvert

- Docker : utilisez `--profile cloudflare` avec `CLOUDFLARE_TUNNEL_TOKEN` dans `.env` et pointez le Public Hostname sur `http://wealth-lens:3000`.
- Bare-metal : installez `cloudflared` et pointez le Public Hostname sur `http://127.0.0.1:3000`.
- Réglez `WEALTH_LENS_TRUST_PROXY=cloudflare` dans `.env`.
- *(Couche Cloudflare Access optionnelle)* : ajoutez `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD` dans `.env`, et créez des règles **Bypass** pour `/api/widget` (protégé par `X-Widget-Key`) et `/.well-known/assetlinks.json` (plus `/mcp` uniquement si vous utilisez des clés Bearer `wlm_` au lieu d’OAuth Cloudflare Access).

### Hygiène pare-feu (UFW — uniquement si actif ou demandé)

Ne coupez jamais l’accès SSH ! Vérifiez toujours le port SSH actif (`ss -tlnp | grep sshd`), autorisez uniquement SSH + `80/tcp` et `443/tcp` (ou **aucun port web** avec Cloudflare Tunnel), et assurez-vous que `3000/tcp` n’est **pas** ouvert vers l’extérieur :

```bash
sudo ufw status verbose
```

---

## 5. Phase 5 — Batterie de vérifications obligatoire

Exécutez **l’ensemble des tests ci-dessous** avant de déclarer l’installation terminée. Corrigez tout échec avant de répondre à l’utilisateur.

```bash
DOMAIN="patrimoine.exemple.fr"

# 1. /healthz local retourne HTTP 200 avec ok:true + version + bootId
curl -sf http://127.0.0.1:3000/healthz
echo ""

# 2. Port 3000 strictement lié à loopback sur l'hôte (jamais 0.0.0.0:3000)
ss -tlnp | grep ':3000 '

# 3. Anti-DNS rebinding : un en-tête Host inconnu renvoie HTTP 403
CODE_HOST=$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: evil.invalid' http://127.0.0.1:3000/)
test "$CODE_HOST" = "403" && echo "OK : protection Host active (403)" || echo "ECHEC : code $CODE_HOST"

# 4. L'URL publique HTTPS redirige les requêtes non authentifiées vers /login (302)
#    (Ignorer uniquement si SSO externe avec WEALTH_LENS_AUTH=none)
HEADERS=$(curl -sI "https://${DOMAIN}/")
echo "$HEADERS" | head -n 10
echo "$HEADERS" | grep -qiE '^location: .*/login' && echo "OK : redirige vers /login" || echo "WARN : vérifier redirection auth"

# 5. Permissions de .env verrouillées en 600
stat -c '%a %U:%G %n' /opt/wealth-lens/.env

# 6. Redémarrage automatique au reboot activé
# Docker  : docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' wealth-lens
# Systemd : systemctl is-enabled wealth-lens && systemctl is-active wealth-lens

# 7. Logs de démarrage et auto-hydratation des données en arrière-plan
# Docker  : docker compose -f /opt/wealth-lens/docker-compose.yml logs --tail=30 wealth-lens
# Systemd : sudo journalctl -u wealth-lens -n 30 --no-pager
```

> **À propos de l’auto-hydratation :** au premier démarrage avec un `WEALTH_LENS_DATA_DIR` vide, Wealth Lens démarre le serveur HTTP immédiatement et télécharge en arrière-plan (non bloquant, ~10–30 s) les séries historiques du backtest, la copie pays/secteurs de référence et les rapports des fonds actifs (`[hydrate]` dans les logs). Aucun téléchargement manuel n’est nécessaire.

---

## 6. Phase 6 — Rapport de fin d’installation à l’utilisateur

Une fois toutes les vérifications au vert, présentez un résumé concis :

1. **URLs d’accès :**
   - Interface bureau : `https://<domaine>/`
   - Interface mobile / PWA : `https://<domaine>/app`
   - Serveur IA / MCP (OAuth 2.1 + Bearer) : `https://<domaine>/mcp`
2. **Détails du déploiement :** mode choisi (Docker Compose ou Node.js 22 `systemd`), répertoire `/opt/wealth-lens`, emplacement des données persistantes (`wealth_lens_data` ou `/var/lib/wealth-lens`), reverse proxy / TLS, valeur de `WEALTH_LENS_TRUST_PROXY` et statut des mises à jour en 1 clic.
3. **Identifiants (uniquement si l’agent a généré le mot de passe) :** transmettre le mot de passe maître une seule fois en confirmant que seul son hash `scrypt` figure dans `.env`.
4. **3 prochaines actions pour l’utilisateur :**
   1. Ouvrir `https://<domaine>/login`, se connecter et créer le premier profil (ou importer une sauvegarde JSON).
   2. Ouvrir **Réglages → Sécurité & Mot de passe** pour activer la **2FA (TOTP)** (scanner le QR code et enregistrer les 8 codes de secours).
   3. Ouvrir `https://<domaine>/app` sur smartphone : le bandeau automatique permet de télécharger l’**APK Android universel** depuis GitHub Releases (ou de suivre le guide **PWA Safari iOS** / `.ipa` expérimental) et d’activer les notifications **Web Push**.

---

## 7. Exploitation courante (Day-2) & dépannage rapide

| Action | Docker Compose (`/opt/wealth-lens`) | Bare-metal (`systemd`) |
| :--- | :--- | :--- |
| **Consulter les logs** | `docker compose logs -f wealth-lens` | `sudo journalctl -u wealth-lens -f` |
| **Redémarrer** | `docker compose restart wealth-lens` | `sudo systemctl restart wealth-lens` |
| **Mise à jour manuelle** | `docker compose pull && docker compose up -d` *(ou `git pull && docker compose up -d --build`)* | `sudo -u wealthlens git -C /opt/wealth-lens pull --ff-only && sudo -u wealthlens npm --prefix /opt/wealth-lens ci --omit=dev && sudo systemctl restart wealth-lens` |
| **Reset 2FA d’urgence** *(conserve le mot de passe)* | `docker compose exec wealth-lens node src/cli.js reset-2fa --db /data/wealth-lens.db` | `sudo -u wealthlens node /opt/wealth-lens/src/cli.js reset-2fa --db /var/lib/wealth-lens/wealth-lens.db` |
| **Changer le hash mot de passe** | `printf '%s' "$NEW_PW" \| docker compose run --rm -T --no-deps --entrypoint node wealth-lens src/cli.js hash-password` → maj `.env` → `docker compose up -d` | `printf '%s' "$NEW_PW" \| node /opt/wealth-lens/src/cli.js hash-password` → maj `.env` → `sudo systemctl restart wealth-lens` |
| **Sauvegarde SQLite** | `docker compose exec wealth-lens cp /data/wealth-lens.db /data/manual-backup.db` (ou export JSON UI / config `R2_*`) | `sudo -u wealthlens sqlite3 /var/lib/wealth-lens/wealth-lens.db ".backup '/var/lib/wealth-lens/manual-backup.db'"` |

### Diagnostics fréquents

- **HTTP `403 Forbidden` sur un domaine valide :** `PUBLIC_HOSTS` dans `.env` ne contient pas le nom d’hôte exact, ou Nginx n’a pas `proxy_set_header Host $host;`.
- **HTTP `429 Too Many Requests` pour tous les clients :** `WEALTH_LENS_TRUST_PROXY` ne correspond pas au reverse proxy (ex. laissé à `none` derrière Nginx/Caddy, regroupant tout le monde sur `127.0.0.1`), ou `X-Forwarded-For` n’est pas transmis.
- **Mise à jour bare-metal 1 clic en `409` ou `EACCES` :** modifications locales dans `/opt/wealth-lens` (`git status`), OU unité `systemd` avec `ProtectSystem=strict` sans `/opt/wealth-lens` dans `ReadWritePaths=`.
- **Backtest indique « données non importées » :** l’auto-hydratation initiale est encore en cours (~15 s, cliquer sur Importer/Actualiser) ou le VPS n’a pas d’accès Internet sortant (`WEALTH_LENS_AUTO_HYDRATE=false`).
