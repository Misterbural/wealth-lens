[🇬🇧 English](./installation.md) | [🇫🇷 Français](./fr/installation.md)

# Installation & Self-Hosting Guide

Wealth Lens is designed to be **private, lightweight, and self-hosted**. It runs on a single **Node.js 22** process backed by a single **SQLite** database (`node:sqlite` built-in — no external database server required) and uses ~80 MB of RAM.

---

## Table of Contents

1. [Option 1 — Docker Compose (Recommended)](#option-1--docker-compose-recommended)
2. [Option 2 — Bare-Metal Node.js 22 + systemd](#option-2--bare-metal-nodejs-22--systemd)
3. [AI-Assisted Installation Prompt](#ai-assisted-installation-prompt)
4. [Exposing Securely with Cloudflare Tunnel & Access](#exposing-securely-with-cloudflare-tunnel--access)
5. [Automated SQLite Backups to Cloudflare R2](#automated-sqlite-backups-to-cloudflare-r2)
6. [Optional Integrations (Open Banking, Email Reports, Web Push)](#optional-integrations)
7. [Environment Variables Reference](#environment-variables-reference)

---

## Option 1 — Docker Compose (Recommended)

### 1. Clone and configure

```bash
git clone https://github.com/Misterbural/wealth-lens.git
cd wealth-lens
cp .env.example .env
```

Edit `.env` if needed. By default, `docker-compose.yml` sets `HOST=0.0.0.0` and `ALLOW_NON_LOOPBACK=true` **inside the container**, while binding port `4173` strictly to `127.0.0.1:4173` on the host machine so it is never accidentally exposed to the public internet without a reverse proxy or tunnel.

### 2. Start Wealth Lens

```bash
docker compose up -d --build
```

Open `http://127.0.0.1:4173` in your browser. On first launch, Wealth Lens starts with **0 profiles** and prompts you to create your first profile (or import a JSON backup).

Your SQLite database, daily backups, custom logos, and runtime data are stored in `./data` (mounted to `/data` inside the container).

### 3. Start with built-in Cloudflare Tunnel sidecar (optional)

Set `CLOUDFLARE_TUNNEL_TOKEN` in `.env` and start with the `cloudflare` profile:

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

By default, Wealth Lens binds to `127.0.0.1:4173` and stores data under `~/.local/share/wealth-lens/wealth-lens.db` (mode `0600`).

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
ReadWritePaths=/var/lib/wealth-lens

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

## AI-Assisted Installation Prompt

You can paste the prompt below into **Claude Code**, **Cursor**, **Codex**, or any coding assistant connected to your server or machine to automate setup end-to-end:

````markdown
I want to self-host Wealth Lens (https://github.com/Misterbural/wealth-lens) on this machine/server.

Please help me set it up cleanly:
1. Check whether Docker + Docker Compose or Node.js 22+ is available and recommend the cleanest option for this host.
2. Clone the repo, configure `.env` with secure file permissions (`chmod 600`), and ensure the SQLite database lives in a persistent directory with daily backups enabled.
3. Configure Cloudflare Tunnel (`cloudflared`) pointing to `http://127.0.0.1:4173` (or `http://wealth-lens:4173` in Docker), and give me the exact Cloudflare Zero Trust Access policies to protect my domain while allowing:
   - `/api/widget` (authenticated via `X-Widget-Key` header for the mobile widget)
   - `/.well-known/assetlinks.json` (for Android App Links)
   - `/mcp` (if I connect Claude / AI clients via scoped `wlm_...` Bearer keys or Cloudflare Access OAuth)
4. Verify that `http://127.0.0.1:4173` returns HTTP 200 and that the service restarts automatically on reboot.
5. Do NOT expose port 4173 publicly on the firewall — keep all external traffic behind Cloudflare Tunnel + Access.
````

---

## Exposing Securely with Cloudflare Tunnel & Access

Wealth Lens has **no built-in username/password login** by design: it relies on a zero-trust perimeter such as **Cloudflare Access** (or Tailscale / Authelia / Caddy forward-auth).

### Step 1 — Create a Cloudflare Tunnel

1. In the **Cloudflare Zero Trust** dashboard, go to **Networks → Tunnels → Create a tunnel** (Cloudflared).
2. Copy the tunnel token into `.env` (`CLOUDFLARE_TUNNEL_TOKEN=...`) or install `cloudflared` on your host.
3. Add a **Public Hostname**:
   - Subdomain / Domain: e.g. `wealth.example.com`
   - Service: `http://wealth-lens:4173` (Docker Compose) or `http://127.0.0.1:4173` (bare-metal)

### Step 2 — Protect with Cloudflare Access

1. Go to **Access → Applications → Add an application → Self-hosted**.
2. Set the application domain to `wealth.example.com` and add an **Allow** policy restricted to your email address (OTP, Google, GitHub, or Passkey).
3. Copy your **Team Domain** (e.g. `myteam.cloudflareaccess.com`) and **Application Audience (AUD) tag** into `.env`:

```env
SITE_URL=https://wealth.example.com
CF_ACCESS_TEAM=myteam.cloudflareaccess.com
CF_ACCESS_AUD=<your-aud-tag>
```

When both are set, Wealth Lens verifies the `Cf-Access-Jwt-Assertion` JWT signature on every request using Cloudflare's public JWKS keys.

### Step 3 — Bypass Policies for Special Endpoints

Create **Bypass** Access applications (same domain, specific paths) only for the endpoints that authenticate independently:

| Path | Why | How it is secured |
| :--- | :--- | :--- |
| `/api/widget` | Mobile home-screen "Today" widget cannot complete interactive browser login | `X-Widget-Key` header (256-bit key generated per device, returns percentages only, never euro amounts) |
| `/.well-known/assetlinks.json` | Verified Android App Links | Public standard Android verification file |
| `/mcp` *(optional)* | If using scoped `wlm_...` Bearer keys instead of Cloudflare Access OAuth | Per-profile `wlm_...` Bearer token validated in SQLite (rejected on every other route) |

> [!TIP]
> If you connect **Claude.ai** via Cloudflare Access Managed OAuth, keep `/mcp` protected by Cloudflare Access rather than bypassing it. See the [MCP Guide](./mcp.md).

---

## Automated SQLite Backups to Cloudflare R2

Wealth Lens automatically creates a daily atomic SQLite snapshot (`VACUUM INTO`) under `<db-dir>/backups/wealth-lens-YYYY-MM-DD.db` (mode `0600`), retaining the last 14 days.

To mirror these backups offsite to **Cloudflare R2** (free tier includes 10 GB/month):

1. Create a private R2 bucket (e.g. `wealth-lens-backups`) and an R2 API token with Object Read & Write permissions on that bucket.
2. Configure `rclone` (`rclone config` → S3 → Cloudflare R2) with remote name `r2`.
3. Add a daily cron job (`crontab -e`):

```cron
30 22 * * * /usr/bin/rclone sync /var/lib/wealth-lens/backups r2:wealth-lens-backups/sqlite --fast-list --quiet
```

To restore a backup, stop Wealth Lens and copy any `wealth-lens-YYYY-MM-DD.db` file back over `wealth-lens.db` (or restore a JSON export from **Settings → Import JSON**).

---

## Optional Integrations

### Open Banking (Enable Banking / PSD2)

Sync bank account balances and transactions automatically from European banks:

1. Create a free developer account at [enablebanking.com](https://enablebanking.com/) and register an application.
2. Set the redirect URL to `https://wealth.example.com/bank/callback`.
3. Download the RSA private key PEM file (`chmod 600`) and configure `.env`:

```env
ENABLE_BANKING_APP_ID=<your-app-id>
ENABLE_BANKING_KEY_PATH=/path/to/enable-banking-private.pem
ENABLE_BANKING_COUNTRY=FR
SITE_URL=https://wealth.example.com
```

4. Open **Settings → Bank accounts** in Wealth Lens to link your bank and map each account to a cash position or Budget.

### Monthly Email Reports & Rule Breach Alerts (SMTP)

```env
SMTP_HOST=smtp.example.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=wealth@example.com
SMTP_PASS=<app-password>
REPORT_FROM="Wealth Lens <wealth@example.com>"
REPORT_TO=you@example.com
```

### Web Push Notifications (VAPID)

Generate a VAPID key pair once:

```bash
npx web-push generate-vapid-keys
```

Add them to `.env`:

```env
VAPID_PUBLIC_KEY=<public-key>
VAPID_PRIVATE_KEY=<private-key>
VAPID_SUBJECT=mailto:you@example.com
```

Enable notifications from **Settings → Alerts & Push** (works on desktop browsers, Android Chrome, and iOS 16.4+ Safari PWA added to Home Screen).

---

## Environment Variables Reference

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | Bind address (`ALLOW_NON_LOOPBACK=true` required for `0.0.0.0`) |
| `PORT` | `4173` | HTTP listening port |
| `ALLOW_NON_LOOPBACK` | `false` | Allow binding non-loopback addresses (containers behind tunnel only) |
| `WEALTH_LENS_DB` | `~/.local/share/wealth-lens/wealth-lens.db` | SQLite database path (also reads legacy `PATRIMOINE_DB`) |
| `WEALTH_LENS_PEOPLE` | *(empty — 0 profiles)* | Optional pre-seeded profiles (`id:Name,id2:Name 2`; legacy `PATRIMOINE_PEOPLE`) |
| `SITE_URL` | `http://127.0.0.1:4173` | Public HTTPS URL used for bank callbacks, email links, and PWA |
| `CF_ACCESS_TEAM` / `CF_ACCESS_AUD` | *(unset)* | Cloudflare Access JWT verification |
| `MCP_WRITE_ENABLED` | `false` | Master server switch for MCP write tools (see [MCP Guide](./mcp.md)) |
| `MCP_WRITE_SCOPES` | *(empty)* | Comma-separated allowed write scopes (`budget:write,suivi:write,portefeuille:write,sync:trigger`) |
| `ANDROID_PACKAGE` / `ANDROID_CERT_SHA256` | *(unset)* | Served at `/.well-known/assetlinks.json` for verified Android App Links |
| `WEALTH_LENS_DATA_DIR` | `<db-dir>` | Runtime directory for custom logos & refreshed backtest series |
