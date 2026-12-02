[🇬🇧 English](./agent-install.md) | [🇫🇷 Français](./fr/agent-install.md)

# AI Agent Deployment Specification — Wealth Lens (VPS / Self-Hosted)

> **Purpose:** This document is a deterministic, end-to-end runbook designed for autonomous AI coding/ops agents (**Claude Code**, **Codex**, **Cursor**, **Aider**, **Antigravity**, etc.) that have SSH or local shell access to a user's Linux VPS, home server, NAS, or Raspberry Pi.
>
> **Copy-paste prompt for your agent (the 2 option lines are optional):**
> ```text
> Install and configure https://github.com/Misterbural/wealth-lens on my VPS (<user@host>) following docs/agent-install.md.
> - Domain / subdomain to configure (optional): <e.g. wealth.example.com> (registrar / DNS: <e.g. Cloudflare, OVH, Namecheap…>)
> - Browser control (optional): <yes, you may offer to take control of my browser to configure DNS / Cloudflare Tunnel / integrations | no, just give me the manual DNS steps>
> ```

---

## 0. Hard Security & Reliability Invariants (NEVER Violate)

Before executing any command on the target host, enforce these non-negotiable rules:

1. **No public port `3000`:** Wealth Lens MUST listen on `127.0.0.1:3000` on the host (or internal Docker network only). External traffic MUST enter exclusively via HTTPS (Caddy, Nginx, Traefik, or Cloudflare Tunnel).
2. **Locked from boot when exposed:** Whenever `PUBLIC_HOSTS` is non-empty, you MUST set `WEALTH_LENS_PASSWORD_HASH` in `.env` **before starting** the service — unless the user explicitly chooses Cloudflare Access (`CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD`) or another external SSO proxy (`Tailscale`, `Authelia`, `Authentik` → set `WEALTH_LENS_AUTH=none`).
   - Always prefer `WEALTH_LENS_PASSWORD_HASH` over plaintext `WEALTH_LENS_PASSWORD`.
   - Generate hashes via stdin (`printf '%s' "$PW" | node src/cli.js hash-password`) so the passphrase never appears in `ps aux` or shell history.
   - **Shell / Compose escaping gotcha:** A scrypt hash contains literal `$` characters (`scrypt$16384$8$1$...`). Write `.env` using single-quoted heredoc (`cat <<'EOF' > .env`) or literal write so bash never expands `$1` / `$8`. Never reference `${WEALTH_LENS_PASSWORD_HASH}` inside `docker-compose.yml` `environment:` (keep it loaded via `env_file: .env`, where Docker Compose v2 reads values literally).
3. **Accurate `WEALTH_LENS_TRUST_PROXY`:** Set this explicitly to match the ingress path so anti-bruteforce IP rate limiting cannot be spoofed or collapse all users into `127.0.0.1`:
   - Behind **Cloudflare Tunnel** or **Cloudflare Proxied DNS (orange cloud)** → `WEALTH_LENS_TRUST_PROXY=cloudflare`
   - Behind **Caddy / Nginx / Traefik** directly exposed to the internet → `WEALTH_LENS_TRUST_PROXY=proxy`
   - Direct LAN / Tailscale with no HTTP reverse proxy → `WEALTH_LENS_TRUST_PROXY=none`
4. **Mutable state outside the Git checkout:**
   - Bare-metal: code in `/opt/wealth-lens`, SQLite DB + runtime datasets in `/var/lib/wealth-lens` (`WEALTH_LENS_DB=/var/lib/wealth-lens/wealth-lens.db`, `WEALTH_LENS_DATA_DIR=/var/lib/wealth-lens`).
   - Docker: Docker named volume `wealth_lens_data` mounted at `/data` (already configured in `docker-compose.yml`).
   - Never store `.db` or hydrated data inside the Git working tree — otherwise bare-metal 1-click `git pull --ff-only` updates will reject the dirty worktree.
5. **Strict file permissions:** `.env` and any Enable Banking `.pem` private key MUST be `chmod 600` and owned by the service user.
6. **Do not expose credentials in logs:** Never print `.env`, password hashes, or tokens to systemd logs, public terminals, or commits. If you generate a temporary master password for the user, deliver it **once** in your final handoff response and remind them to enable **2FA (TOTP)** immediately.
7. **Idempotency & safety:** Check existing services, reverse-proxy configs, and firewall rules before modifying them. Never overwrite unrelated Caddy/Nginx vhosts or lock the user out of SSH (`port 22` or custom SSH port).

---

## 1. Phase 1 — Automated Preflight Discovery

Run a single read-only discovery command on the target VPS over SSH to inspect the environment before asking the user questions:

```bash
bash -lc '
echo "=== OS & Resources ==="
cat /etc/os-release 2>/dev/null | grep -E "^(PRETTY_NAME|ID|VERSION_ID)="
uname -m
free -h | awk "/^Mem:/{print \"RAM:\", \$2, \"avail:\", \$7}"
df -h / | awk "NR==2{print \"Disk /:\", \$4, \"free of\", \$2}"

echo "=== Runtimes ==="
command -v docker >/dev/null && docker --version && docker compose version 2>/dev/null || echo "docker: none"
command -v node >/dev/null && node -v || echo "node: none"
command -v git >/dev/null && git --version || echo "git: none"

echo "=== Reverse Proxies & Tunnels ==="
for bin in caddy nginx traefik cloudflared tailscale; do
  command -v "$bin" >/dev/null && echo "$bin: $(command -v "$bin")"
done

echo "=== Listening Ports (80, 443, 3000) ==="
ss -tlnp 2>/dev/null | grep -E ":(80|443|3000)\b" || echo "none of 80/443/3000 listening"

echo "=== Firewall ==="
command -v ufw >/dev/null && sudo -n ufw status 2>/dev/null || echo "ufw: unavailable or needs sudo"

echo "=== Public VPS IP (for DNS A/AAAA records) ==="
curl -4fsS --max-time 3 https://ifconfig.me 2>/dev/null && echo "" || hostname -I
'
```

### Decision Matrix (Auto-Recommend Based on Preflight)

| Condition | Recommended Runtime | Recommended HTTPS Ingress |
| :--- | :--- | :--- |
| Docker + Compose v2 installed | **Path A: Docker Compose** | Existing reverse proxy (`caddy`/`nginx`/`traefik`) if running; else **Caddy** (public VPS with DNS) or **Cloudflare Tunnel** (no open ports / CGNAT) |
| No Docker, Node.js `>= 22.13` installed (or installable) | **Path B: Bare-Metal Node.js 22 + `systemd`** | Same as above |
| Low RAM (`< 1 GB`) or user wants bare-metal 1-click `git pull` | **Path B: Bare-Metal Node.js 22 + `systemd`** | **Caddy** or **Cloudflare Tunnel** |

---

## 2. Phase 2 — Gather Missing Inputs (Ask ONCE in One Batch)

Do **not** ask questions already answered during preflight or already supplied in the user's initial prompt. Present your recommended runtime & ingress choice and ask only for missing details in a **single message**:

1. **Target domain & subdomain** (if not provided in the prompt) — e.g. apex domain `example.com`, subdomain `wealth.example.com`, and DNS provider / registrar (Cloudflare, OVH, Namecheap, Gandi…), or Cloudflare Tunnel / Tailscale / local-only.
   - First check whether DNS already points to the VPS IP (`getent hosts <subdomain.domain>`).
   - **Browser-control offer (if your agent has browser-control tooling):** when DNS is not configured yet (or to configure Cloudflare Tunnel / R2 / Enable Banking) and the user has not opted out in the prompt, explicitly offer: *"Would you like me to take control of your browser to create the DNS record / tunnel in your registrar dashboard, or do you prefer copy-paste manual steps?"*
   - **Strict browser-control guardrails:** never ask for registrar passwords in chat; always let the user log in themselves and complete any 2FA or CAPTCHA; display the exact record (`Type`, `Host`, `Value`) and get confirmation before saving.
2. **Runtime & ingress confirmation** — e.g. *"I detected Docker + Caddy on Ubuntu 24.04; OK to deploy with Docker Compose behind Caddy?"*
3. **Authentication choice** (default: built-in master password, 2FA TOTP enabled afterward in UI):
   - Provide a strong passphrase (`>= 12` chars), **OR** let the agent generate a random 24-character passphrase and hand it back once.
   - *(Alternative)* Cloudflare Access (`CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD`) or external SSO (`Tailscale`/`Authelia`/`Authentik`).
4. **Optional integrations** (skip unless the user wants them now; all can be added later in `.env`):
   - **1-click updates** — enabled automatically on bare-metal (`WEALTH_LENS_SELF_UPDATE=true`); on Docker, ask whether to enable the optional on-demand Watchtower sidecar (`--profile watchtower`).
   - **Off-site SQLite backups to Cloudflare R2** (`R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`).
   - **Open Banking / PSD2** via Enable Banking (`ENABLE_BANKING_APP_ID`, `.pem` private key, `BANK_COUNTRY`).
   - **Monthly email report & alerts** (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `REPORT_EMAIL_TO`).
   - **Web Push notifications** (`PUSH_CONTACT` — defaults automatically to `https://<first PUBLIC_HOSTS>`).
   - **Existing data migration** — path to a JSON backup (imported later via UI) or legacy SQLite `.db` file to copy into `WEALTH_LENS_DB`.

---

## 3. Phase 3 — Installation Runbooks

### Path A — Docker Compose (Recommended when Docker is available)

#### A.1. Clone repository into `/opt/wealth-lens`

```bash
sudo mkdir -p /opt/wealth-lens
sudo chown "$USER":"$USER" /opt/wealth-lens
git clone https://github.com/Misterbural/wealth-lens.git /opt/wealth-lens
cd /opt/wealth-lens
```

*(If `/opt/wealth-lens` already exists as a git repo, run `git -C /opt/wealth-lens pull --ff-only` instead of re-cloning.)*

#### A.2. Obtain image (GHCR with local build fallback)

Prebuilt multi-arch images (`linux/amd64`, `linux/arm64`) are published to `ghcr.io/misterbural/wealth-lens:latest` on every `v*` release tag. If no release image exists yet on GHCR (or if deploying a branch/fork), build locally:

```bash
cd /opt/wealth-lens
docker compose pull wealth-lens || docker compose build wealth-lens
```

#### A.3. Generate `WEALTH_LENS_PASSWORD_HASH` (no host Node.js required)

```bash
# Replace with the user's passphrase (or generate with: openssl rand -base64 18)
PW_HASH=$(printf '%s' "$USER_PASSPHRASE" | docker compose run --rm -T --no-deps --entrypoint node wealth-lens src/cli.js hash-password)
unset USER_PASSPHRASE
```

*(Verify `echo "$PW_HASH" | grep -q '^scrypt\$'` succeeds before proceeding.)*

#### A.4. Write `/opt/wealth-lens/.env` (`chmod 600`)

Choose `TRUST_PROXY`: `cloudflare` (Cloudflare Tunnel / orange-cloud DNS), `proxy` (Caddy / Nginx / Traefik directly on VPS), or `none` (no proxy).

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

> **Note:** `docker-compose.yml` already sets `HOST=0.0.0.0`, `ALLOW_NON_LOOPBACK=true`, `WEALTH_LENS_DB=/data/wealth-lens.db`, `WEALTH_LENS_DATA_DIR=/data`, binds `127.0.0.1:${PORT:-3000}:3000` on the host, and mounts persistent volume `wealth_lens_data:/data`.
>
> **Check for `$` safety:** Because `cat <<EOF` expands `${PW_HASH}` directly from the shell variable (not re-evaluating `$` inside its value), `WEALTH_LENS_PASSWORD_HASH` is written verbatim as `scrypt$16384$8$1$...`. Verify with `grep '^WEALTH_LENS_PASSWORD_HASH=scrypt\$16384\$' /opt/wealth-lens/.env >/dev/null`.

#### A.5. Optional Docker Compose Profiles

- **1-Click Docker Updates (Watchtower HTTP API sidecar — on-demand only, no blind polling):**
  ```bash
  WT_TOKEN=$(openssl rand -hex 32)
  cat <<EOF >> /opt/wealth-lens/.env
  WEALTH_LENS_UPDATE_WEBHOOK_URL=http://watchtower:8080/v1/update
  WEALTH_LENS_UPDATE_WEBHOOK_TOKEN=${WT_TOKEN}
  EOF
  ```
  Start with `--profile watchtower`.
- **Built-in Cloudflare Tunnel sidecar:**
  ```bash
  cat <<EOF >> /opt/wealth-lens/.env
  CLOUDFLARE_TUNNEL_TOKEN=${CF_TUNNEL_TOKEN}
  EOF
  ```
  Ensure `WEALTH_LENS_TRUST_PROXY=cloudflare`, point the tunnel Public Hostname to `http://wealth-lens:3000`, and start with `--profile cloudflare`.

#### A.6. Start container(s)

```bash
cd /opt/wealth-lens
# Add --profile watchtower and/or --profile cloudflare if enabled above
docker compose up -d
```

*(If `docker compose pull` failed earlier because no GHCR image exists yet, use `docker compose up -d --build`.)*

---

### Path B — Bare-Metal Node.js 22 + `systemd`

#### B.1. Ensure Node.js `>= 22.13`

```bash
node -v 2>/dev/null | grep -Eq '^v(22\.(1[3-9]|[2-9][0-9])|2[3-9]\.|[3-9][0-9]\.)' || {
  # Debian / Ubuntu: install Node.js 22 LTS from NodeSource
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
}
node -v
```

#### B.2. Create dedicated system user, code directory, and persistent data directory

```bash
id -u wealthlens >/dev/null 2>&1 || sudo useradd --system --home-dir /var/lib/wealth-lens --shell /usr/sbin/nologin wealthlens
sudo mkdir -p /opt/wealth-lens /var/lib/wealth-lens
sudo chown wealthlens:wealthlens /opt/wealth-lens /var/lib/wealth-lens
sudo chmod 700 /var/lib/wealth-lens

sudo -u wealthlens git clone https://github.com/Misterbural/wealth-lens.git /opt/wealth-lens
sudo -u wealthlens bash -lc 'cd /opt/wealth-lens && npm ci --omit=dev'
```

#### B.3. Generate password hash & write `/opt/wealth-lens/.env` (`chmod 600`)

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

> **Note:** `npm start` (`node src/server.js`) does **not** automatically parse `.env` on its own — `systemd`'s `EnvironmentFile=/opt/wealth-lens/.env` injects all variables cleanly at startup. If ever running manually for debugging, use `node --env-file=/opt/wealth-lens/.env /opt/wealth-lens/src/server.js`.

#### B.4. Create & enable `/etc/systemd/system/wealth-lens.service`

> **Important (`ProtectSystem=strict` + 1-click updates):**
> - When `WEALTH_LENS_SELF_UPDATE=true`, bare-metal 1-click updates run `git pull --ff-only` inside `/opt/wealth-lens` and exit with code `75` so `systemd` restarts automatically. You MUST include `/opt/wealth-lens` in `ReadWritePaths=`.
> - If the user prefers immutable code (`WEALTH_LENS_SELF_UPDATE=false`), restrict `ReadWritePaths=/var/lib/wealth-lens` only.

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

## 4. Phase 4 — DNS, HTTPS Reverse Proxy & Firewall

### Prerequisite — Domain / Subdomain DNS Record

Before issuing a Let's Encrypt certificate (Caddy / Certbot), verify that the subdomain resolves to the VPS IP:

```bash
getent hosts wealth.example.com || dig +short A wealth.example.com
```

- **If DNS is not configured yet:**
  - **With browser control (if the user opted in):** open the registrar/DNS dashboard (Cloudflare, OVH, Namecheap, Gandi…), let the user sign in and complete any 2FA/CAPTCHA themselves, then create the record after user confirmation:
    - **Caddy / Nginx:** `Type: A`, `Host / Subdomain: wealth` (or `@` for apex domain), `Value: <VPS public IPv4>` (plus `AAAA` if IPv6).
    - **Cloudflare Tunnel:** add the *Public Hostname* in **Cloudflare Zero Trust → Networks → Tunnels** (Cloudflare creates the `CNAME` automatically).
  - **Without browser control:** give the user the exact record above, wait for confirmation, and re-verify `getent hosts` before enabling HTTPS.

Then choose the ingress option matching Phase 1 & 2. **Never break existing sites** on the VPS.

### Option 1 — Caddy (Simplest automatic Let's Encrypt HTTPS on a VPS)

Install Caddy if no reverse proxy exists yet, then append a site block to `/etc/caddy/Caddyfile` (or `/etc/caddy/conf.d/wealth-lens.caddy` if `import conf.d/*` is enabled):

```caddy
wealth.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Validate & reload:
```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Ensure `WEALTH_LENS_TRUST_PROXY=proxy` in `.env` (or `cloudflare` if behind orange-cloud Cloudflare DNS).

### Option 2 — Nginx + Certbot

Create `/etc/nginx/sites-available/wealth-lens`:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name wealth.example.com;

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

Enable, test, and issue TLS certificate:
```bash
sudo ln -sf /etc/nginx/sites-available/wealth-lens /etc/nginx/sites-enabled/wealth-lens
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d wealth.example.com --non-interactive --agree-tos -m admin@example.com --redirect
```

*(Keep `proxy_buffering off;` so Streamable HTTP `/mcp` and SSE/streaming work smoothly, and `client_max_body_size 25m;` for JSON backup & custom logo uploads.)*

### Option 3 — Cloudflare Tunnel (`cloudflared`) — Zero Open Ports

- Docker: use `--profile cloudflare` with `CLOUDFLARE_TUNNEL_TOKEN` in `.env` and set Public Hostname service to `http://wealth-lens:3000`.
- Bare-metal: install `cloudflared` and set Public Hostname service to `http://127.0.0.1:3000`.
- Set `WEALTH_LENS_TRUST_PROXY=cloudflare` in `.env`.
- *(Optional Cloudflare Access layer)*: set `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD` in `.env`, and add Cloudflare Access **Bypass** rules for `/api/widget` (secured via `X-Widget-Key`) and `/.well-known/assetlinks.json` (plus `/mcp` only if using static `wlm_` Bearer keys instead of Cloudflare Access OAuth).

### Firewall Hygiene (UFW example — only if UFW is active or requested)

Never lock out SSH! Always verify the active SSH port first (`ss -tlnp | grep sshd`), ensure SSH is allowed, allow only `80/tcp` and `443/tcp` (or **neither** when using Cloudflare Tunnel), and ensure `3000/tcp` is **NOT** allowed externally:

```bash
# Inspect first; NEVER enable ufw blindly without confirming the SSH port is allowed.
sudo ufw status verbose
```

---

## 5. Phase 5 — Mandatory Post-Install Verification Suite

Run **every check below** before declaring installation complete. Fix any failure before responding to the user.

```bash
DOMAIN="wealth.example.com"

# 1. Local healthz returns HTTP 200 with ok:true + version + bootId
curl -sf http://127.0.0.1:3000/healthz
echo ""

# 2. Port 3000 is bound strictly to loopback on the host (never 0.0.0.0:3000)
ss -tlnp | grep ':3000 '

# 3. Anti-DNS rebinding: arbitrary Host header is rejected with HTTP 403
CODE_HOST=$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: evil.invalid' http://127.0.0.1:3000/)
test "$CODE_HOST" = "403" && echo "OK: Host guard returned 403" || echo "FAIL: Host guard returned $CODE_HOST"

# 4. HTTPS public endpoint redirects unauthenticated requests to /login (302)
#    (Skip if user explicitly configured external SSO with WEALTH_LENS_AUTH=none)
HEADERS=$(curl -sI "https://${DOMAIN}/")
echo "$HEADERS" | head -n 10
echo "$HEADERS" | grep -qiE '^location: .*/login' && echo "OK: Redirects to /login" || echo "WARN: Check auth redirect"

# 5. .env permissions are locked to 600
stat -c '%a %U:%G %n' /opt/wealth-lens/.env

# 6. Auto-restart persistence enabled
# Docker: docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' wealth-lens
# Systemd: systemctl is-enabled wealth-lens && systemctl is-active wealth-lens

# 7. Check logs for startup errors or auto-hydration progress (non-blocking background import)
# Docker: docker compose -f /opt/wealth-lens/docker-compose.yml logs --tail=30 wealth-lens
# Systemd: sudo journalctl -u wealth-lens -n 30 --no-pager
```

> **About background auto-hydration:** On first boot with an empty `WEALTH_LENS_DATA_DIR`, Wealth Lens starts serving HTTP immediately and imports historical backtest series, the country/sector reference snapshot, and active-fund reports asynchronously in the background (`[hydrate]` log lines, ~10–30 seconds). You do not need to manually download any dataset files.

---

## 6. Phase 6 — Handoff Report to the User

Once all checks pass, deliver a concise summary containing:

1. **URLs:**
   - Desktop UI: `https://<domain>/`
   - Mobile / PWA UI: `https://<domain>/app`
   - AI / MCP endpoint (OAuth 2.1 + Bearer): `https://<domain>/mcp`
2. **Deployment details:** Runtime (Docker Compose or Bare-metal `systemd`), install directory (`/opt/wealth-lens`), persistent data location (`wealth_lens_data` or `/var/lib/wealth-lens`), reverse proxy / TLS status, `WEALTH_LENS_TRUST_PROXY` value, and 1-click update status.
3. **Credentials (only if you generated a password):** Provide the generated master password once (and confirm only its scrypt hash is stored in `.env`).
4. **Immediate next steps for the user:**
   1. Open `https://<domain>/login`, sign in, and create the first profile (or import an existing JSON backup).
   2. Open **Settings → Security & Password** and enable **2FA (TOTP)** (scan the inline QR code and save the 8 single-use recovery codes).
   3. Open `https://<domain>/app` on their phone — the automatic mobile-browser banner lets them download the **universal Android APK** from GitHub Releases (or follow the **iOS Safari PWA** / experimental `.ipa` guide) and optionally enable **Web Push** notifications.

---

## 7. Day-2 Operations & Troubleshooting Quick Reference

| Task | Docker Compose (`/opt/wealth-lens`) | Bare-Metal (`systemd`) |
| :--- | :--- | :--- |
| **View logs** | `docker compose logs -f wealth-lens` | `sudo journalctl -u wealth-lens -f` |
| **Restart** | `docker compose restart wealth-lens` | `sudo systemctl restart wealth-lens` |
| **Manual update** | `docker compose pull && docker compose up -d` *(or `git pull && docker compose up -d --build`)* | `sudo -u wealthlens git -C /opt/wealth-lens pull --ff-only && sudo -u wealthlens npm --prefix /opt/wealth-lens ci --omit=dev && sudo systemctl restart wealth-lens` |
| **Emergency 2FA reset** *(keeps master password)* | `docker compose exec wealth-lens node src/cli.js reset-2fa --db /data/wealth-lens.db` | `sudo -u wealthlens node /opt/wealth-lens/src/cli.js reset-2fa --db /var/lib/wealth-lens/wealth-lens.db` |
| **Rotate password hash** | `printf '%s' "$NEW_PW" \| docker compose run --rm -T --no-deps --entrypoint node wealth-lens src/cli.js hash-password` → update `.env` → `docker compose up -d` | `printf '%s' "$NEW_PW" \| node /opt/wealth-lens/src/cli.js hash-password` → update `.env` → `sudo systemctl restart wealth-lens` |
| **Backup SQLite** | `docker compose exec wealth-lens cp /data/wealth-lens.db /data/manual-backup.db` (or download JSON backup in UI / configure `R2_*`) | `sudo -u wealthlens sqlite3 /var/lib/wealth-lens/wealth-lens.db ".backup '/var/lib/wealth-lens/manual-backup.db'"` |

### Common Failure Modes

- **HTTP `403 Forbidden` on valid domain:** `PUBLIC_HOSTS` in `.env` does not include the exact hostname, or Nginx is missing `proxy_set_header Host $host;`.
- **HTTP `429 Too Many Requests` blocking everyone after failed attempts:** `WEALTH_LENS_TRUST_PROXY` does not match the proxy topology (e.g. left on `none` behind Nginx/Caddy, causing all clients to share `127.0.0.1`), or `X-Forwarded-For` is missing.
- **1-click bare-metal update returns `409` or `EACCES`:** Working tree in `/opt/wealth-lens` has local edits (`git status`), OR `systemd` unit has `ProtectSystem=strict` without `/opt/wealth-lens` in `ReadWritePaths=`.
- **Backtest shows "data not imported yet":** Either background auto-hydration is still finishing (wait ~15s and click Import/Refresh) or outbound internet access is blocked on the VPS (`WEALTH_LENS_AUTO_HYDRATE=false`).
