[🇬🇧 English](./installation.md) | [🇫🇷 Français](./fr/installation.md)

# Installation & Self-Hosting Guide

Wealth Lens is designed to be **private, lightweight, and self-hosted**. It runs on a single **Node.js 22** process backed by a single **SQLite** database (`node:sqlite` built-in — no external database server required) and uses ~80 MB of RAM.

---

## Table of Contents

1. [Option 1 — Docker Compose (Recommended)](#option-1--docker-compose-recommended)
2. [Option 2 — Bare-Metal Node.js 22 + systemd](#option-2--bare-metal-nodejs-22--systemd)
3. [Built-In Password Authentication & Persistent Sessions](#built-in-password-authentication--persistent-sessions)
4. [AI-Assisted Installation Prompt](#ai-assisted-installation-prompt)
5. [Exposing Securely over HTTPS (Reverse Proxy or Cloudflare Tunnel)](#exposing-securely-over-https-reverse-proxy-or-cloudflare-tunnel)
6. [Automated SQLite Backups to Cloudflare R2](#automated-sqlite-backups-to-cloudflare-r2)
7. [Optional Integrations (Open Banking, Email Reports, Web Push)](#optional-integrations)
8. [Environment Variables Reference](#environment-variables-reference)

---

## Option 1 — Docker Compose (Recommended)

### 1. Clone and configure

```bash
git clone https://github.com/Misterbural/wealth-lens.git
cd wealth-lens
cp .env.example .env
```

Edit `.env` if needed. By default, `docker-compose.yml` sets `HOST=0.0.0.0` and `ALLOW_NON_LOOPBACK=true` **inside the container**, while binding port `3000` strictly to `127.0.0.1:3000` on the host machine so it is never accidentally exposed to the public internet without HTTPS.

### 2. Start Wealth Lens

```bash
docker compose up -d --build
```

Open `http://127.0.0.1:3000` in your browser. On first launch, Wealth Lens starts with **0 profiles** and prompts you to create your first profile (with optional password protection) or import a JSON backup.

Your SQLite database, daily backups, custom logos, and runtime data are persisted in the Docker volume `wealth_lens_data` (mounted at `/data` inside the container).

### 3. Start with built-in Cloudflare Tunnel sidecar (optional)

Set `CLOUDFLARE_TUNNEL_TOKEN` (and `PUBLIC_HOSTS` + `WEALTH_LENS_PASSWORD` or `WEALTH_LENS_PASSWORD_HASH`) in `.env` and start with the `cloudflare` profile:

```bash
docker compose --profile cloudflare up -d --build
```

---

## Option 2 — Bare-Metal Node.js 22 + systemd

### Prerequisites

- **Node.js 22+** (`node -v` must be `>= 22.13` for `node:sqlite`)
- **Linux / macOS** (Ubuntu 24.04 LTS / Debian 12 / Raspberry Pi OS)

### 1. Install dependencies

```bash
git clone https://github.com/Misterbural/wealth-lens.git
cd wealth-lens
npm ci --omit=dev
cp .env.example .env
```

### 2. Run directly

```bash
npm start
```

By default, Wealth Lens binds to `127.0.0.1:3000` and stores data under `~/.local/share/wealth-lens/wealth-lens.db` (mode `0600`).

> [!IMPORTANT]
> For safety, Wealth Lens **refuses to bind non-loopback addresses** (such as `0.0.0.0`) unless you explicitly set `ALLOW_NON_LOOPBACK=true`. Keep it on `127.0.0.1` when using a reverse proxy or Cloudflare Tunnel on the same host.

### 3. Run as a `systemd` service

Create `/etc/systemd/system/wealth-lens.service`:

```ini
[Unit]
Description=Wealth Lens Personal Wealth & Budget Tracker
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
# Include /opt/wealth-lens only if WEALTH_LENS_SELF_UPDATE=true (1-click bare-metal git pull);
# remove /opt/wealth-lens here if you prefer strictly read-only application code.
ReadWritePaths=/var/lib/wealth-lens /opt/wealth-lens

[Install]
WantedBy=multi-user.target
```

Then enable and start:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now wealth-lens
sudo journalctl -u wealth-lens -f
```

---

## Built-In Password Authentication & Persistent Sessions

Wealth Lens ships with **zero-dependency built-in authentication** (`src/auth.js`) so you can secure your self-hosted instance behind **any** HTTPS reverse proxy (Caddy, Nginx, Traefik, or a plain Cloudflare Tunnel) **without having to configure Cloudflare Access**.

### How it works

- **Zero friction on `localhost`:** When running locally without `PUBLIC_HOSTS`, Wealth Lens opens directly so you can try it immediately. You can enable password protection anytime from the onboarding screen or **Settings → Security & Password**.
- **Locked from boot in production (recommended):** When exposing Wealth Lens on a public domain (`PUBLIC_HOSTS=wealth.example.com`), set a password in `.env` before starting the server so there is never an unprotected first-run window:

```bash
# Option A: generate a scrypt hash (recommended so plaintext is never stored in .env)
node src/cli.js hash-password "your-strong-passphrase"
```

```env
PUBLIC_HOSTS=wealth.example.com
WEALTH_LENS_PASSWORD_HASH=scrypt$16384$8$1$...
# Or use plaintext directly:
# WEALTH_LENS_PASSWORD=your-strong-passphrase
WEALTH_LENS_SESSION_DAYS=30
```

- **Security details:**
  - Passwords are salted and hashed with Node's native `crypto.scryptSync` (`N=16384, r=8, p=1`) and checked in constant time (`timingSafeEqual`).
  - Failed login attempts on `POST /api/auth/login` are rate-limited per IP (HTTP `429` with exponential backoff after 5 failures) plus a global anti-botnet circuit breaker (a browser that already signed in keeps its own quota, so strangers' failures cannot lock you out of it) and anti-spoof proxy IP extraction (`WEALTH_LENS_TRUST_PROXY`).
  - Optional zero-dependency **2FA (TOTP, RFC 6238)** with inline SVG QR enrollment, 8 single-use recovery codes, and emergency CLI reset (`node src/cli.js reset-2fa`) can be activated in **Settings → Security & Password**.
  - Sessions are stored hashed (SHA-256) in SQLite and issued as `HttpOnly; SameSite=Lax` cookies (`Secure` automatically over HTTPS) with 30-day sliding renewal when *"Keep me signed in"* is checked.
  - Changing the password signs out every other session and, unless you untick the box, disconnects AI clients and mobile widgets. Signed-out devices stop receiving notifications and erase their offline copy the next time they reach the server. Turning on 2FA asks for the current password.
  - Pages carry a strict `Content-Security-Policy` (scripts from your server only). Over HTTPS, `Strict-Transport-Security` makes browsers refuse plain HTTP on your domain for 180 days.
  - Manage or revoke individual devices (or sign out all other devices) from **Settings → Security & Password** on both Desktop and Mobile.
  - Machine endpoints keep working independently: `/api/widget` uses `X-Widget-Key`, and `/mcp` uses OAuth 2.1 or scoped `wlm_...` Bearer keys.
- **External SSO (Tailscale, Authelia, Authentik, Cloudflare Access):**
  - If `PUBLIC_HOSTS` is set with neither a built-in password nor `CF_ACCESS_*`, Wealth Lens logs a startup warning and shows a persistent banner inviting you to set a password.
  - If you already protect Wealth Lens with Tailscale, Authelia, or Authentik, set `WEALTH_LENS_AUTH=none` to silence the warning.

> [!IMPORTANT]
> Built-in password authentication does **not** replace TLS/HTTPS. Always place an HTTPS terminator (Caddy, Nginx, Traefik, or Cloudflare Tunnel) in front of Wealth Lens when accessing it over the internet so your password and session cookies are encrypted in transit.

---

## AI-Assisted Installation Prompt

Wealth Lens includes a full **AI Agent Deployment Specification** ([`docs/agent-install.md`](./agent-install.md), also routed from [`AGENTS.md`](../AGENTS.md)) designed specifically for **Claude Code**, **Codex**, **Cursor**, or any coding agent with SSH access to your VPS.

Give your agent this prompt (the 2 option lines are optional):

```text
Install and configure https://github.com/Misterbural/wealth-lens on my VPS (<user@host>) following docs/agent-install.md.
- Domain / subdomain to configure (optional): <e.g. wealth.example.com> (registrar / DNS: <e.g. Cloudflare, OVH, Namecheap…>)
- Browser control (optional): <yes, you may offer to take control of my browser to configure DNS / Cloudflare Tunnel / integrations | no, just give me the manual DNS steps>
```

The agent will run preflight checks, ask only for missing details in one batch (domain/subdomain, password, optional browser takeover for DNS/Cloudflare setup, optional integrations), deploy Docker Compose or Node.js 22 `systemd`, configure HTTPS + `WEALTH_LENS_TRUST_PROXY`, verify `/healthz` + `/login` redirect + anti-DNS rebinding, and hand back your ready-to-use URLs.

---

## Exposing Securely over HTTPS (Reverse Proxy or Cloudflare Tunnel)

### Option A — Caddy / Nginx / Traefik + Built-In Password (Simplest on a VPS)

With built-in password authentication enabled (`WEALTH_LENS_PASSWORD_HASH` or via Settings), a 3-line Caddyfile gives you automatic Let's Encrypt HTTPS and full Desktop, Mobile, Widget, and MCP support with zero bypass rules to maintain:

```caddy
wealth.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

### Option B — Cloudflare Tunnel (No Open Ports on Home Router / NAS / Raspberry Pi)

1. In the **Cloudflare Zero Trust** dashboard, go to **Networks → Tunnels → Create a tunnel** (`cloudflared`).
2. Copy the tunnel token into `.env` (`CLOUDFLARE_TUNNEL_TOKEN=...`) or install `cloudflared` on your host.
3. Add a **Public Hostname**:
   - Subdomain / Domain: e.g. `wealth.example.com`
   - Service: `http://wealth-lens:3000` (Docker Compose) or `http://127.0.0.1:3000` (bare-metal)
4. Set `PUBLIC_HOSTS=wealth.example.com` and `WEALTH_LENS_PASSWORD_HASH=...` in `.env` — you're done!

### Option C — Cloudflare Access (Optional Zero Trust SSO Alternative or Second Layer)

If you prefer Cloudflare Access OTP / Google / GitHub / Passkey authentication (alone or layered in front of Wealth Lens's built-in password):

1. Go to **Access → Applications → Add an application → Self-hosted** for `wealth.example.com` and restrict the **Allow** policy to your email.
2. Copy your **Team Domain** (`myteam.cloudflareaccess.com`) and **Application Audience (AUD) tag** into `.env`:

```env
PUBLIC_HOSTS=wealth.example.com
CF_ACCESS_TEAM_DOMAIN=myteam.cloudflareaccess.com
CF_ACCESS_AUD=<your-aud-tag>
```

When both are set, Wealth Lens cryptographically verifies the `Cf-Access-Jwt-Assertion` JWT signature on every request using Cloudflare's public JWKS keys.

3. Create **Bypass** Access policies (same domain, specific paths) only for endpoints that authenticate independently:

| Path | Why | How it is secured |
| :--- | :--- | :--- |
| `/api/widget` | Mobile home-screen "Today" widget cannot complete interactive browser login | `X-Widget-Key` header (256-bit key generated per device, returns percentages only, never euro amounts) |
| `/.well-known/assetlinks.json` | Verified Android App Links | Public standard Android verification file |
| `/mcp` *(optional)* | If using scoped `wlm_...` Bearer keys instead of Cloudflare Access OAuth | Per-profile `wlm_...` Bearer token validated in SQLite (rejected on every other route) |

> [!TIP]
> If you connect **Claude.ai** via Cloudflare Access Managed OAuth, keep `/mcp` protected by Cloudflare Access rather than bypassing it. See the [MCP Guide](./mcp.md).

---

## Automated SQLite Backups to Cloudflare R2

Wealth Lens can push private off-site copies of the database and index history directly to **Cloudflare R2** (free tier includes 10 GB/month) by setting `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY` in `.env`, or you can mirror local SQLite backups with `rclone`:

1. Create a private R2 bucket (e.g. `wealth-lens-backups`) and an R2 API token with Object Read & Write permissions on that bucket.
2. Either set the `R2_*` variables in `.env` or configure `rclone` (`rclone config` → S3 → Cloudflare R2) with remote name `r2` and a daily cron job:

```cron
30 22 * * * /usr/bin/rclone sync /var/lib/wealth-lens/backups r2:wealth-lens-backups/sqlite --fast-list --quiet
```

To restore a backup, stop Wealth Lens and copy any backup file back over `wealth-lens.db` (or restore a JSON export from **Backup & data import**).

The index history (tracking gaps, backtest) is copied every day next to the database, in `backups/indices-YYYY-MM-DD.json.gz` (14 copies kept), and sent to R2 with it: MSCI refuses some servers, so these series cannot always be downloaded again. To restore it on a new server, put the latest `indices-….json.gz` file in the `backups` folder next to `wealth-lens.db`, then start Wealth Lens: missing or unreadable series are put back, those already there are left alone.

---

## Optional Integrations

### Open Banking (Enable Banking / PSD2)

Sync bank account balances and transactions automatically from European banks:

1. Create a free developer account at [enablebanking.com](https://enablebanking.com/) and register an application.
2. Set the redirect URL to `https://wealth.example.com/bank/callback`.
3. Download the RSA private key PEM file (`chmod 600`) and configure `.env`:

```env
ENABLE_BANKING_APP_ID=<your-app-id>
ENABLE_BANKING_KEY_FILE=/path/to/enable-banking-private.pem
BANK_COUNTRY=FR
PUBLIC_HOSTS=wealth.example.com
```

4. Open **Settings → Bank accounts** in Wealth Lens to link your bank and map each account to a cash position or Budget.

### Monthly Email Reports & Rule Breach Alerts (SMTP)

```env
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=wealth@example.com
SMTP_PASS=<app-password>
REPORT_EMAIL_FROM="Wealth Lens <wealth@example.com>"
REPORT_EMAIL_TO=you@example.com
```

### Web Push Notifications (VAPID)

Wealth Lens automatically generates and stores its VAPID key pair inside SQLite on first use. Simply configure `PUBLIC_HOSTS` (or `PUSH_CONTACT=mailto:you@example.com`) in `.env` and enable notifications from **Settings → Alerts & notifications** (works on desktop browsers, Android Chrome, and iOS 16.4+ Safari PWA added to Home Screen).

### Automatic Update Detection & 1-Click Updates

Wealth Lens checks GitHub Releases automatically (cached 6 hours + daily check at 09:00 Europe/Paris) and notifies you via:
- A **discreet in-app banner** (Desktop `/` and Mobile `/app`) with a **Changelog** preview modal and 1-click action;
- An optional **Web Push notification** (once per new release) linking straight to **Settings → Updates & Version**;
- **Frontend / PWA freshness detection**: if the server restarts on a newer build while a browser tab is open, a 1-click **Reload** button purges Service Worker caches and reloads cleanly;
- **Mobile app version detection**: the universal Android & iOS companion apps advertise `WealthLensApp/<version>` in their User-Agent so `/app` offers a 1-click **Download APK** link whenever a newer release is published.

#### 1-Click Server Updates
- **Bare-metal Node.js + `systemd`:** Enabled automatically on clean `git` checkouts (`WEALTH_LENS_SELF_UPDATE=true`). Clicking **Update in 1 click** runs `git fetch --tags && git pull --ff-only` (plus `npm ci --omit=dev` if `package-lock.json` changed) and exits with code `75`, triggering an immediate `systemd` restart (`Restart=on-failure` or `Restart=always`). The UI polls `/healthz` and reloads automatically once the new version is live.
- **Docker Compose (pre-built multi-arch GHCR image + optional Watchtower 1-click):**
  Every `v*` release publishes `ghcr.io/misterbural/wealth-lens:latest` (`linux/amd64` + `linux/arm64`).
  - **Without webhook:** Wealth Lens provides a 1-click copy command (`docker compose pull && docker compose up -d`).
  - **True 1-click in Docker via Watchtower HTTP API:** set these two variables in `.env` and launch the optional `watchtower` profile included in `docker-compose.yml`:
    ```env
    WEALTH_LENS_UPDATE_WEBHOOK_URL=http://watchtower:8080/v1/update
    WEALTH_LENS_UPDATE_WEBHOOK_TOKEN=<generate-a-long-random-token>
    ```
    ```bash
    docker compose --profile watchtower up -d
    ```
    *(Works with Portainer, Coolify, and Dockge webhooks too! Watchtower runs in on-demand HTTP mode only—no blind background updates.)*

Set `WEALTH_LENS_UPDATE_CHECK=false` for fully air-gapped deployments.

---

## Environment Variables Reference

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | Bind address (`ALLOW_NON_LOOPBACK=true` required for `0.0.0.0`) |
| `PORT` | `3000` | HTTP listening port |
| `ALLOW_NON_LOOPBACK` | `false` | Allow binding non-loopback addresses (containers behind HTTPS only) |
| `PUBLIC_HOSTS` | *(empty)* | Comma-separated allowed public hostnames (anti-DNS rebinding + email/bank links) |
| `WEALTH_LENS_PASSWORD` | *(unset)* | Built-in master password (locks instance from boot; immutable from UI) |
| `WEALTH_LENS_PASSWORD_HASH` | *(unset)* | Pre-hashed `scrypt$...` password from `node src/cli.js hash-password` |
| `WEALTH_LENS_SESSION_DAYS` | `30` | Sliding session cookie duration in days (`1..365`) |
| `WEALTH_LENS_TRUST_PROXY` | `auto` | Proxy IP trust for brute-force protection (`auto`, `cloudflare`, `proxy`, `none`) |
| `WEALTH_LENS_AUTH` | *(unset)* | Set to `none` to silence exposed-without-auth warning behind external SSO |
| `WEALTH_LENS_DB` | `~/.local/share/wealth-lens/wealth-lens.db` | SQLite database path (also reads legacy `PATRIMOINE_DB`) |
| `WEALTH_LENS_PEOPLE` | *(empty — 0 profiles)* | Optional pre-seeded profiles (`id:Name,id2:Name 2`; legacy `PATRIMOINE_PEOPLE`) |
| `WEALTH_LENS_DATA_DIR` | `<db-dir>` | Persistent runtime directory for locally hydrated datasets (backtest series, reference snapshot, active-fund reports, custom logos) |
| `WEALTH_LENS_AUTO_HYDRATE` | `true` | Automatically import missing backtest series, reference snapshot, and active-fund reports on first launch (`false` for offline/air-gapped installs) |
| `WEALTH_LENS_REBALANCE_CADENCE` | `daily` | The server downloads every index once a day (10:00 Paris) and checks rebalances on that download. This variable only sets the cadence of the standalone rebalance check (`daily`, `bimonthly` = 1st & 15th, `monthly` = 1st) when no index store is available |
| `WEALTH_LENS_MARKET_REFRESH_MINUTES` | `10` | Stock, ETF and fund quotes (Yahoo Finance, justETF) refresh interval in minutes, during Euronext hours only (Mon–Fri 9:00–17:55 Paris, source delay included; `0` disables, minimum `2`). Quotes are also refreshed at the close |
| `WEALTH_LENS_CRYPTO_REFRESH_MINUTES` | `10` | Crypto quotes (CoinGecko) refresh interval in minutes, 24/7 (`0` disables, minimum `2`). Stocks and ETFs keep their own schedule |
| `WEALTH_LENS_COINGECKO_API_KEY` | *(unset)* | Optional free CoinGecko Demo key (10,000 calls/month, 100/min). Without it, the keyless public API (~5 calls/min per IP) is used |
| `WEALTH_LENS_UPDATE_CHECK` | `true` | Check GitHub Releases for server/mobile updates (`false` to disable) |
| `WEALTH_LENS_SELF_UPDATE` | `true` | Enable 1-click bare-metal `git pull --ff-only` updates from Settings |
| `WEALTH_LENS_UPDATE_WEBHOOK_URL` / `_TOKEN` | *(unset)* | HTTP webhook (Watchtower / Portainer / Coolify) for 1-click Docker updates |
| `CF_ACCESS_TEAM_DOMAIN` / `CF_ACCESS_AUD` | *(unset)* | Optional Cloudflare Access JWT verification |
| `MCP_WRITE_ENABLED` | `false` | Master server switch for MCP write tools (see [MCP Guide](./mcp.md)) |
| `MCP_WRITE_SCOPES` | *(empty)* | Comma-separated allowed write scopes (`budget:write,suivi:write,portefeuille:write,sync:trigger`) |
| `ANDROID_PACKAGE` / `ANDROID_CERT_SHA256` | *(unset)* | Served at `/.well-known/assetlinks.json` for verified Android App Links |

**French employee-savings funds (PEE, PER COL):** for a line whose code starts with `QS…`, the server reads Amundi's public fund page service and Yahoo Finance, and keeps the most recent net asset value. Amundi's service needs no key but is not documented, so it may change: Yahoo then takes over. To force Amundi, enter `amundi:QS…` as the quote symbol.

**Indépendance AM funds:** the server also reads the net asset value on the manager's website (France Small & Mid, Europe Small and Europe Mid, except the Europe Small B share) and keeps the most recent one, with Yahoo as the fallback. Funds from other managers only use Yahoo.
