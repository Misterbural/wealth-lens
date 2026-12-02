> 🇬🇧 **English** | [🇫🇷 Français](./README.fr.md)

# Wealth Lens

**Self-hosted, local-first personal wealth, ETF look-through, budget, index rebalance tracking, strategy backtesting, and AI (MCP) companion — backed by a single SQLite file.**

Wealth Lens gives you a unified view of your net worth across brokerage accounts, ETFs, active funds, real estate (REITs / SCPI), cash, savings, and crypto, paired with a full cashflow budget manager, historical strategy backtester, automatic index rebalance tracker (via physical ETF holdings), and a read-only-by-default [Model Context Protocol (MCP)](./docs/mcp.md) server for AI assistants.

- **100% self-hosted & private** — runs on Node.js 22 with built-in `node:sqlite`, zero external database, zero telemetry, zero accounts required.
- **Multi-profile from first launch** — starts cleanly with 0 profiles and guides you to create your first profile (or import a JSON backup); add, rename, or delete additional profiles anytime in Settings.
- **Full Desktop & Mobile parity** — Desktop (`/`) and Mobile web app / PWA (`/app`) share the same features, live intraday quotes, look-through analytics, budget engine, and backtester, plus an in-app **EN / FR** language toggle (first visit follows the browser language; the choice is remembered in the browser and saved on the server, so alerts and other devices follow it) and dark/light themes.

---

## Feature Showcase

### Net Worth Overview & Live Intraday Tracking
Track your total net worth over time against your personal expected growth curve, monitor live intraday performance with the **Today** chip & breakdown drawer, inspect effective market exposure (including daily leveraged ETFs), run instant crash stress tests (`-10%` to `-50%`), and surface allocation drift alerts.

<table>
  <tr>
    <td width="72%">
      <img src="docs/screenshots/desktop-overview.png" alt="Wealth Lens Desktop Overview" />
    </td>
    <td width="28%">
      <img src="docs/screenshots/mobile-overview.png" alt="Wealth Lens Mobile Overview" />
    </td>
  </tr>
</table>

### Target Allocation, Drift Guardrails & Look-Through ETF Composition
Define target weights by asset class and equity sleeve with custom alert bands, plan rebalancing contributions, and see right through your ETFs and active funds (including Indépendance AM funds) to your **true underlying companies, countries, economic zones, and GICS sectors** — weighted by both capital and effective levered exposure.

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/desktop-allocation.png" alt="Target Allocation & Drift Guardrails" />
    </td>
    <td width="50%">
      <img src="docs/screenshots/desktop-composition.png" alt="Equity Look-Through Composition" />
    </td>
  </tr>
</table>

### Index Rebalance Tracker, Index Data Explorer & Two-Index Comparator (Physical ETF-First)
Keep an eye on constituent additions, removals, and index weight turnover across the default indices (MSCI World / ACWI / EM / World Momentum / USA, S&P 500, Nasdaq-100, EURO STOXX 50, STOXX Europe 600), or any other index you add yourself with a name and its **physical ETF holdings URL** (plus its MSCI code for an MSCI index). Xtrackers, SPDR and Invesco since they answer from servers, MSCI public data last; no iShares, which blocks servers; see [docs/indices.md](./docs/indices.md). The built-in scheduler downloads every index once a day (06:00 Paris), stores the holdings in SQLite for the look-through and index pages, and compares each download with the previous one: entries and exits are recorded as rebalances, day-to-day weight moves from market prices are not. From **Settings → Index Data & Sources** (Desktop & Mobile), open a dedicated page for any index or active fund to inspect its active source & fallback chain, last sync date, interactive composition donuts (companies, countries/zones, sectors), rebalance history or **month-over-month active-fund manager movements** (entries, exits, Top 10 shifts, countries/sectors), or **compare any two indices side by side** (weight overlap, active share, common vs. unique companies, and country/zone/sector gaps).

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/desktop-rebalances.png" alt="Index Rebalances Tracker" />
    </td>
    <td width="50%">
      <img src="docs/screenshots/desktop-index-compare.png" alt="Two-Index Comparator" />
    </td>
  </tr>
</table>

### Historical Strategy Backtester (Desktop & Mobile)
Compare two daily-replayed equity strategies going back to 1999 in EUR net total return — complete with daily leveraged ETFs (€STR financing), recurring DCA contributions, rebalancing bands, calendar rebalancing, and brokerage fees.

On launch and on profile switch, **Starting Capital automatically defaults to your profile's long-term equity sleeve** (editable for the session with a one-click reset), and Strategy A syncs directly with your target equity allocation.

<table>
  <tr>
    <td width="72%">
      <img src="docs/screenshots/desktop-backtest.png" alt="Desktop Strategy Backtest" />
    </td>
    <td width="28%">
      <img src="docs/screenshots/mobile-backtest.png" alt="Mobile Strategy Backtest" />
    </td>
  </tr>
</table>

### Cashflow Budget, Sankey Diagram & Open Banking (PSD2)
Understand where every euro goes with interactive Sankey cashflow charts (net or gross), automatic internal transfer cancellation, recurring subscription detection, monthly spending envelopes, customizable categorization rules, and optional Open Banking sync via **Enable Banking (PSD2)**.

<table>
  <tr>
    <td width="72%">
      <img src="docs/screenshots/desktop-budget.png" alt="Desktop Budget Sankey Cashflow" />
    </td>
    <td width="28%">
      <img src="docs/screenshots/mobile-budget.png" alt="Mobile Budget Overview" />
    </td>
  </tr>
</table>

### Portfolio Ledger, Performance, Projections, Tax & More
- **Portfolio & Ledger** — Group positions by account, asset class, sleeve, or goal; log buys, sells, dividends, and cash transfers; view multi-period returns (`1D` to `All`); assign any broker and built-in or uploaded custom SVG/PNG logos.
- **Performance & Attribution** — Track TWR/MWR returns, monthly performance heatmaps, benchmark comparisons, and unrealized vs. realized gains.
- **Goals, Projections, Monte Carlo & Retirement** — Model savings goals, deterministic growth curves, 10,000-path Monte Carlo simulations, retirement withdrawal horizons, and French tax estimates (PFU / PEA / life insurance).
- **Advice & Automation** — Guided contribution planner, personal notes & tasks, rule checks, automated email reports (SMTP), Web Push notifications (VAPID), and off-site encrypted backups to Cloudflare R2.

<p align="center">
  <img src="docs/screenshots/mobile-portfolio.png" alt="Mobile Portfolio Ledger" width="320" />
</p>

---

## Quick Start

### Option 1 — Docker Compose (Recommended)

```bash
git clone https://github.com/Misterbural/wealth-lens.git
cd wealth-lens
cp .env.example .env
docker compose up -d
```

Open **http://localhost:3000** (Desktop) or **http://localhost:3000/app** (Mobile). On first launch with an empty database, Wealth Lens walks you through creating your first profile or importing an existing JSON backup.

> [!TIP]
> **Built-in authentication included** — On `localhost`, you can test immediately with zero login friction and optionally enable a master password right from the onboarding screen or **Settings → Security**. When exposing externally (behind Caddy, Nginx, Traefik, or a Cloudflare Tunnel), set `WEALTH_LENS_PASSWORD` (or `WEALTH_LENS_PASSWORD_HASH`) in `.env` so the instance is locked from boot with persistent 30-day `HttpOnly` sessions — **no Cloudflare Access required** (though Cloudflare Tunnel & Access remain fully supported as optional layers).
>
> See the full [Installation & Self-Hosting Guide](./docs/installation.md) for reverse proxies, Cloudflare Tunnel/Access, R2 backups, and an **AI-assisted setup prompt** you can paste directly into Claude or ChatGPT.

### Option 2 — Bare-Metal Node.js 22

Requires **Node.js >= 22.13** (uses the built-in `node:sqlite` module — no native database compilation required):

```bash
git clone https://github.com/Misterbural/wealth-lens.git
cd wealth-lens
npm ci
npm start
```

By default, the server binds strictly to `127.0.0.1:3000` and stores its SQLite database outside the repository at `~/.local/share/wealth-lens/wealth-lens.db`.

### Option 3 — Autonomous AI Agent Install on Your VPS

Give **Claude Code**, **Codex**, **Cursor**, or any agent with SSH access to your VPS this prompt (the 2 option lines are optional):

```text
Install and configure https://github.com/Misterbural/wealth-lens on my VPS (<user@host>) following docs/agent-install.md.
- Domain / subdomain to configure (optional): <e.g. wealth.example.com> (registrar / DNS: <e.g. Cloudflare, OVH, Namecheap…>)
- Browser control (optional): <yes, you may offer to take control of my browser to configure DNS / Cloudflare Tunnel / integrations | no, just give me the manual DNS steps>
```

The repository ships a complete agent runbook ([`docs/agent-install.md`](./docs/agent-install.md) + root [`AGENTS.md`](./AGENTS.md)) covering preflight detection, Docker Compose vs. Node.js 22 `systemd`, scrypt password hashing, `WEALTH_LENS_TRUST_PROXY`, DNS (manual or browser-assisted) & HTTPS reverse proxy setup (Caddy / Nginx / Cloudflare Tunnel), firewall hygiene, and automated post-install verification checks.

---

## Documentation Guides

All detailed setup and operational guides are available in both English and French:

| Guide | English | Français | What it covers |
| :--- | :--- | :--- | :--- |
| **Installation & Self-Hosting** | [docs/installation.md](./docs/installation.md) | [docs/fr/installation.md](./docs/fr/installation.md) | Docker Compose, bare-metal Node.js 22 + `systemd`, **built-in password auth, 2FA TOTP & sessions**, reverse proxies / Cloudflare Tunnel & Access, automated R2 SQLite backups, Enable Banking (PSD2), SMTP, Web Push, and full `.env` reference. |
| **AI Agent VPS Install Spec** | [docs/agent-install.md](./docs/agent-install.md) | [docs/fr/agent-install.md](./docs/fr/agent-install.md) | Deterministic end-to-end deployment runbook for Claude Code / Codex / Cursor agents with SSH access (security invariants, preflight, Docker/`systemd`, Caddy/Nginx/Cloudflare, verification suite, and Day-2 ops). Also referenced by [`AGENTS.md`](./AGENTS.md). |
| **AI Integration (MCP)** | [docs/mcp.md](./docs/mcp.md) | [docs/fr/mcp.md](./docs/fr/mcp.md) | Connect Claude Code, Claude Desktop, or Claude.ai to `/mcp`, built-in OAuth 2.1 + PKCE, scoped `wlm_` Bearer keys, Cloudflare Access auth, double-lock write scopes, and the complete tool reference. |
| **Mobile Apps & Widgets** | [docs/mobile.md](./docs/mobile.md) | [docs/fr/mobile.md](./docs/fr/mobile.md) | Universal Android APK from GitHub Releases (enter your server URL on first launch) + Home-Screen **Today** widget, custom GitHub Actions/Gradle builds, iOS Safari PWA, and experimental universal native iOS SwiftUI + WidgetKit app. |
| **Importing Wealth History** | [docs/import-history.md](./docs/import-history.md) | [docs/fr/import-history.md](./docs/fr/import-history.md) | How the wealth curve merges `history` and `points` in `src/patrimoine-model.js`, supported CSV/JSON formats, and step-by-step instructions to recreate your curve from **Finary**, spreadsheets, or HTTP API. |

---

## AI Assistant Integration (MCP)

Wealth Lens includes a built-in Streamable HTTP **Model Context Protocol** endpoint at `POST /mcp` so AI assistants (**Claude.ai Web & Mobile**, **ChatGPT**, **Claude Code**, **Claude Desktop**, **Cursor**) can query your portfolio, analyze allocation drift, inspect cashflow budgets, and run backtests on demand.

- **Built-in OAuth 2.1 + PKCE (`S256`) & Dynamic Client Registration** — connect Claude.ai Web/Mobile or ChatGPT directly to `https://<your-domain>/mcp` with an in-app consent screen and revocable 30-day rotating tokens — **no Cloudflare Access required**.
- **Scoped Bearer keys (`wlm_...`) & optional Cloudflare Access** — create static per-profile keys in Settings for CLI clients or keep Cloudflare Access if preferred.
- **Read-only by default** — write tools (creating transactions, logging movements, updating todos, triggering bank sync) require a **double lock**: both `MCP_WRITE_ENABLED=true` with explicit `MCP_WRITE_SCOPES` on the server *and* per-scope activation in **Settings → AI Access (MCP)**.

→ Full setup instructions in [docs/mcp.md](./docs/mcp.md).

---

## Mobile Apps & Home-Screen Widget

Wealth Lens runs natively on mobile browsers via `/app`, and ships **universal companion apps** (no fork or compilation required):

- **Universal Android APK (`android/`)** — Download `wealth-lens-android.apk` directly from [**GitHub Releases**](https://github.com/Misterbural/wealth-lens/releases), enter your self-hosted server URL on first launch (HTTPS or local LAN), sign in with your password, and optionally pair the native Home-Screen **Today** widget (daily % changes of quoted holdings, never euro amounts). Switch servers anytime from **Settings → Server URL** (`wealth-lens://server`), or compile a custom APK via `.github/workflows/android.yml`.
- **iOS Safari PWA** — Recommended & tested on iOS: open `https://<your-domain>/app` in Safari → Share → **Add to Home Screen**.
- **Universal Native iOS (`ios/`)** — SwiftUI server setup + `WKWebView` + `WidgetKit` Today widget (`ios/project.yml` XcodeGen, published as an unsigned `.ipa` via `.github/workflows/ios.yml` & `.github/workflows/release.yml`).

> [!WARNING]
> **Native iOS (`ios/`) is experimental and untested.** Because it could not be compiled and verified on physical Apple hardware by the maintainer, treat `ios/` and `.github/workflows/ios.yml` as a community starting point — PRs and Xcode test feedback are welcome! For daily use on iOS today, use the tested **Safari PWA** (`/app`).

→ Full installation, widget pairing, signing keystore, and custom build instructions in [docs/mobile.md](./docs/mobile.md).

---

## Architecture & Security

- **Runtime:** Pure ESM Node.js >= 22.13 (`node:http`, `node:sqlite`), zero frontend build step, zero external database server.
- **Built-in Auth, 2FA TOTP & Security defaults:** Optional master password (`scrypt`, anti-spoof proxy IP extraction, per-IP exponential backoff + global anti-botnet circuit breaker, sliding 30-day `HttpOnly` SQLite sessions with multi-device revocation), built-in zero-dependency **2FA TOTP (RFC 6238)** with inline SVG QR enrollment, 8 single-use recovery codes, and emergency `node src/cli.js reset-2fa` CLI recovery, built-in OAuth 2.1 + PKCE + DCR for `/mcp`, strict `127.0.0.1` loopback bind unless `ALLOW_NON_LOOPBACK=true`, anti-DNS rebinding `Host` validation (`PUBLIC_HOSTS`), same-origin CSRF checks, optional Cloudflare Access JWT verification (`CF_ACCESS_*`), sanitized SVG logo uploads, and all private data stored outside the repository.
- **Built-in Scheduler:** Runs closing quote refreshes, weekday net-worth snapshots, threshold alerts, monthly email digests, PSD2 bank syncs, a daily download of every index (physical ETF holdings stored in SQLite, used all day by the look-through) with rebalance detection, weekly backtest dataset refreshes, daily active-fund refreshes, and daily GitHub release checks (with Web Push notification) automatically inside the Node process.
- **1-Click Updates, Mobile Install Banner & Changelog:** Detects server, web/PWA, and mobile app updates with a discreet in-app banner and changelog viewer — supporting 1-click bare-metal `git` updates, 1-click Docker webhook updates (Watchtower / Portainer + multi-arch GHCR images), 1-click PWA cache reloads, 1-click Android APK downloads, and an automatic mobile-browser banner pointing to GitHub Releases (direct Android APK or iOS Safari PWA + experimental `.ipa` guide).
- **No Bundled Proprietary Market Data:** Proprietary third-party datasets (daily backtest series, ETF country/sector reference snapshot, active-fund monthly reports) are **not** committed in Git — your self-hosted instance automatically fetches and caches them locally into `WEALTH_LENS_DATA_DIR` on first launch (disableable with `WEALTH_LENS_AUTO_HYDRATE=false`).
- **Backwards Compatibility:** Existing SQLite databases, JSON backups, `PATRIMOINE_*` environment variables, and `pdm_` MCP keys from legacy installations remain readable seamlessly.

### Development & Testing

```bash
# Run unit & integration tests (369 tests)
npm test

# Run headless Chromium desktop & mobile E2E suite (27 tests)
CHROME_PATH=/usr/bin/google-chrome npm run test:app

# Generate a scrypt password hash for WEALTH_LENS_PASSWORD_HASH
node src/cli.js hash-password "your-strong-password"

# Emergency 2FA reset (disables TOTP while keeping your master password active)
node src/cli.js reset-2fa

# Regenerate dark-mode README screenshots in docs/screenshots/
CHROME_PATH=/usr/bin/google-chrome npm run screenshots
```

See [`CONTRIBUTING.md`](./CONTRIBUTING.md) for pull request guidelines and [`SECURITY.md`](./SECURITY.md) for private vulnerability disclosure.

---

## Legal Notice & Data Sources

- **Source Code License Only:** The [MIT License](./LICENSE) applies strictly to the Wealth Lens source code and documentation — it does **not** grant any rights over third-party market data, index compositions, issuer reports, quotes, trademarks, or logos. See [NOTICE](./NOTICE) for full details.
- **Personal, Non-Commercial & Non-Affiliated:** Wealth Lens is an independent, self-hosted personal project and is **not** affiliated with or endorsed by MSCI, S&P Dow Jones Indices, Nasdaq, BlackRock / iShares, Amundi, Vanguard, SPDR, Invesco, Euronext, Yahoo Finance, JustETF, CoinGecko, Hyperliquid, Indépendance AM, Enable Banking, or Cloudflare.
- **Operator Responsibility:** Each self-hoster is solely responsible for complying with the Terms of Service of any external data sources they choose to query.
- **Not Financial Advice:** All analytics, backtests, Monte Carlo projections, and tax estimates are provided strictly for personal informational use ("AS IS") and do not constitute investment, tax, or legal advice.

## License

Released under the [MIT License](./LICENSE) (source code only — see [NOTICE](./NOTICE)).
