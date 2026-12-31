> 🇬🇧 **English** | [🇫🇷 Français](./README.fr.md)

# Wealth Lens

**Self-hosted, local-first personal wealth, ETF look-through, budget, index rebalance tracking, strategy backtesting, and AI (MCP) companion — backed by a single SQLite file.**

Wealth Lens gives you a unified view of your net worth across brokerage accounts, ETFs, active funds, real estate (REITs / SCPI), cash, savings, and crypto, paired with a full cashflow budget manager, historical strategy backtester, automatic index rebalance tracker (via physical ETF holdings), and a read-only-by-default [Model Context Protocol (MCP)](./docs/mcp.md) server for AI assistants.

- **100% self-hosted & private** — runs on Node.js 22 with built-in `node:sqlite`, zero external database, zero telemetry, zero accounts required.
- **Multi-profile from first launch** — starts cleanly with 0 profiles and guides you to create your first profile (or import a JSON backup); add, rename, or delete additional profiles anytime in Settings.
- **Full Desktop & Mobile parity** — Desktop (`/`) and Mobile web app / PWA (`/app`) share the same features, live intraday quotes, look-through analytics, budget engine, and backtester, plus an in-app **EN / FR** language toggle (first visit follows the browser language; the choice is remembered in the browser and saved on the server, so alerts and other devices follow it) and dark/light themes.

<p align="center">
  <img src="docs/screenshots/demo.gif" alt="Wealth Lens tour: overview, allocation, ETF look-through, performance vs index, transactions, budget, backtest" />
</p>

---

## Feature Showcase

### 1. Net Worth Overview & Expected Curve
Track your total net worth over time **against your theoretical expected curve** (return weighted by your target allocation, plus planned contributions): gap in euros and %, year-by-year review, and projection to your goal. The overview also shows live intraday performance (the **Today** chip & breakdown drawer), your **safety net** (a gauge of how many months of spending the accounts you tick as emergency savings cover, from your budget average), your effective market exposure (including daily leveraged ETFs), one-click crash stress tests (`-10%` to `-50%`), and allocation drift alerts.

<table>
  <tr>
    <td width="72%">
      <img src="docs/screenshots/desktop-overview.png" alt="Net worth overview vs expected curve (Desktop)" />
    </td>
    <td width="28%">
      <img src="docs/screenshots/mobile-overview.png" alt="Net worth overview (Mobile)" />
    </td>
  </tr>
</table>

### 2. Allocation Tracking by Asset Class & Sleeve
Set target weights at three levels (asset classes, equity sleeves, bond sleeve) with your own alert bands. Wealth Lens continuously compares the long-term portfolio with the target, quantifies drifts in points and euros, warns you when a sleeve leaves its band, and works out **where to put your next contribution** to move back toward target without selling anything. **Targets can change over time**: schedule a new weight and band for a line at a date or an age (e.g. halve a leveraged sleeve at 40); on the day the target switches by itself and an alert says what to buy or sell, and the projection follows the schedule until then. Safety savings and goal-based savings are tracked separately, outside the target.

<p align="center">
  <img src="docs/screenshots/desktop-allocation.png" alt="Allocation by asset class and sleeve" />
</p>

### 3. Look-Through Composition of an ETF Portfolio
See right through your ETFs and active funds (including Indépendance AM funds) to the **true composition of your portfolio**: underlying companies, countries, economic zones, GICS sectors, and overlap between funds, weighted by capital or by effective exposure (leverage included). Compositions come from the holdings files published by physical ETFs, with MSCI classification taking precedence so countries and sectors stay consistent across indices.

<p align="center">
  <img src="docs/screenshots/desktop-composition.png" alt="Look-through composition of an ETF portfolio" />
</p>

### 4. Performance (TWR) vs. a Benchmark Index
Measure net-of-fee performance for each fund, account, or sleeve: **TWR** (time-weighted return), **IRR** (money-weighted return), and unrealized vs. realized gains. Each line is compared with a benchmark (MSCI World, S&P 500, Nasdaq-100, or Stoxx Europe 600 for equities, Bitcoin for crypto, euro government bonds for bond funds) by replaying **the same amounts on the same dates in the index**, so you see in euros what you gained or lost versus a plain index ETF. The index only runs **while you are invested**: it is paused when a line is fully sold and resumes with your next purchase, and that empty period is cut out of the chart. A fund held in several accounts over time is tracked as one line, with the detail per account.

<p align="center">
  <img src="docs/screenshots/desktop-performance.png" alt="TWR performance vs MSCI World" />
</p>

These figures are built from the **transaction ledger** (buys, sells, contributions, withdrawals, dividends, fees), entered under **Portfolio → Transactions**:

<p align="center">
  <img src="docs/screenshots/desktop-movements.png" alt="Portfolio transaction ledger" />
</p>

> [!TIP]
> **Don’t feel like typing a transaction?** Just describe it to your AI assistant ("yesterday I bought 12 shares of Amundi MSCI World at €98.40 in my PEA, €1 fee") or hand it your broker’s trade confirmation or statement: through the MCP server (`add_movement` tool, `portefeuille:write` scope) it creates the transactions itself, with a `dry_run` preview first if you want one.

**Crypto swaps are not sales.** Moving Bitcoin into USDC, USDT or another crypto is not a sale for euros: on a crypto sale, tick **“Swap, not taxable”** (when you enter it, or later in the list). Its gain leaves the realized gains, and the Tax tab carries it forward until you convert to euros, across all your crypto accounts; a real sale then makes its share of the gain taxable (French rules, article 150 VH bis). The ledger shows each swap as **“Solana → Bitcoin”**: the sale is matched with the crypto bought the same day for the same amount.

**Staking rewards on their own.** On the sheet of a Hyperliquid (HYPE) line, enter your wallet's **public address**: on the 1st of each month, one transaction groups the rewards of the month that just ended (exact quantity, zero cost, so the average cost goes down) and the quantity of the line follows. Rewards you already typed are kept or replaced with the exact history, as you prefer, after a preview. The address goes to the Hyperliquid public API only; never enter a private key or a recovery phrase.

### 5. Cashflow Budget, Sankey Diagram & Open Banking (PSD2)
Understand where every euro goes with interactive Sankey cashflow charts (net or gross), automatic internal transfer cancellation, recurring subscription detection (with alerts and push notifications when a subscription changes price or a new recurring payment appears), a month **calendar of subscriptions** with today and your estimated next payday marked (plus the bills still due before it), merchant logos on subscriptions and transactions, separate **Savings** (savings accounts) and **Investment** (PEA, life insurance, brokerage…) cards in the overview, monthly spending envelopes, customizable categorization rules, and optional Open Banking sync via **Enable Banking (PSD2)**.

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

### 6. Historical Strategy Backtester
Compare two daily-replayed equity strategies going back to 1999 in EUR net total return — complete with daily leveraged ETFs (€STR or SOFR financing), recurring DCA contributions, rebalancing bands, calendar rebalancing, and brokerage fees.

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

### 7. AI Assistant (MCP)
Wealth Lens includes a built-in Streamable HTTP **Model Context Protocol** endpoint at `POST /mcp`, so **Claude.ai (Web & Mobile)**, **ChatGPT**, **Claude Code**, **Claude Desktop**, or **Cursor** can query your net worth, allocation drift, performance, projections, and budget, with the same figures as the app.

- **41 English-named tools** (`get_summary`, `get_performance`, `get_budget_cashflow`, `plan_contribution`…): 24 read tools and 17 write tools. Legacy French names are still accepted, so existing prompts keep working.
- **Read-only by default** — write tools (logging a transaction, categorizing or renaming bank transactions, creating budget rules, managing tasks and notes, triggering a bank sync or a quote refresh) require a **double lock**: `MCP_WRITE_ENABLED=true` with explicit `MCP_WRITE_SCOPES` on the server *and* per-scope activation in **Settings → AI Access (MCP)**. Most accept `dry_run=true`, and every write is recorded in an audit log.
- **Built-in OAuth 2.1 + PKCE (`S256`) & Dynamic Client Registration** — connect Claude.ai Web/Mobile or ChatGPT directly to `https://<your-domain>/mcp` with an in-app consent screen and revocable 30-day rotating tokens, **no Cloudflare Access required**. For CLI clients, create scoped per-profile Bearer keys (`wlm_...`) in Settings (Cloudflare Access remains an optional layer).

→ Full setup and tool reference in [docs/mcp.md](./docs/mcp.md).

### And Also

#### Index Rebalance Tracker, Index Data Explorer & Two-Index Comparator
Keep an eye on constituent additions, removals, and index weight turnover across the default indices (MSCI World / ACWI / EM / World Momentum / USA, S&P 500, Nasdaq-100, EURO STOXX 50, STOXX Europe 600, FTSE Global All Cap), or any other index you add yourself with a name and its **physical ETF holdings URL** (plus its MSCI code for an MSCI index). Sources are Xtrackers, SPDR, and Invesco, which answer from servers, with MSCI public data last; no iShares, which blocks servers (see [docs/indices.md](./docs/indices.md)). The built-in scheduler downloads every index once a day (10:00 Paris), stores the holdings in SQLite for the look-through and index pages, and compares each download with the previous one: entries and exits are recorded as rebalances (with an in-app alert), day-to-day weight moves from market prices are not. From **Settings → Index Data & Sources** (Desktop & Mobile), open a dedicated page for any index or active fund to inspect its active source & fallback chain, last sync date, interactive composition donuts (companies, countries/zones, sectors), rebalance history or **month-over-month active-fund manager movements** (entries, exits, Top 10 shifts, countries/sectors), **compare any two indices side by side** (weight overlap, active share, common vs. unique companies, and country/zone/sector gaps), or **measure the real tracking difference of the ETFs replicating an index**, fees included, in a light panel that never loads the composition (from a position: that line alone, gap per year, fees and beyond fees, smoothed curve; compare on demand). UCITS ETFs only for now, with mini cards of the most popular PEA and non-PEA ETFs of each index (assets, fees, unit price, first price used) plus your own lines and any ETF you add, ticked ETFs compared over their longest common period (total gap, per year, versus fees), leveraged ETFs on their own ×2 index pages (MSCI World ×2, MSCI USA ×2, Nasdaq-100 ×2, rebuilt daily, in dollars when needed), then reuse it in the backtest.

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

#### Portfolio, Projections, Tax & Automation
- **Portfolio** — Group positions by account, asset class, sleeve, or goal; view multi-period returns (`1D` to `All`); assign any broker and built-in or uploaded custom SVG/PNG logos; PEA and PEA-PME accounts show how full their contribution ceiling is (€150,000, €225,000 combined).
- **Goals, Projections, Monte Carlo & Retirement** — Model savings goals, deterministic growth curves, 10,000-path Monte Carlo simulations, retirement withdrawal horizons, and French tax estimates (PFU / PEA / life insurance).
- **Advice & Automation** — Guided contribution planner, personal notes & tasks (one-off or yearly, reminded a week ahead, plus a yearly tax-return reminder that hands your IFU statements to an AI assistant), rule checks, automated email reports (SMTP), Web Push notifications (VAPID), and off-site backups to Cloudflare R2.

<p align="center">
  <img src="docs/screenshots/mobile-portfolio.png" alt="Mobile Portfolio" width="320" />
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
| **Architecture, Security & Development** | [docs/architecture.md](./docs/architecture.md) | [docs/fr/architecture.md](./docs/fr/architecture.md) | Tech stack, authentication, 2FA and hardening, built-in scheduler, 1-click updates, no bundled third-party data, backwards compatibility, tests, and CLI commands. |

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

## Architecture & Security at a Glance

- **Easy to host:** pure ESM Node.js >= 22.13, a single SQLite file, no bundler, no external database server.
- **Secure by default:** `scrypt` master password, 2FA TOTP, revocable sessions, OAuth 2.1 + PKCE for `/mcp`, loopback-only `127.0.0.1` bind unless you opt out.
- **Self-contained:** built-in scheduler (quotes, net-worth curve, alerts, bank sync, indices, 1-click updates) and no proprietary market data committed in Git.

→ Full details, backwards compatibility, and development commands (tests, screenshots, CLI) in [docs/architecture.md](./docs/architecture.md). To contribute, see [`CONTRIBUTING.md`](./CONTRIBUTING.md); to report a vulnerability privately, see [`SECURITY.md`](./SECURITY.md).

---

## Legal Notice & Data Sources

- **Source Code License Only:** The [MIT License](./LICENSE) applies strictly to the Wealth Lens source code and documentation — it does **not** grant any rights over third-party market data, index compositions, issuer reports, quotes, trademarks, or logos. See [NOTICE](./NOTICE) for full details.
- **Personal, Non-Commercial & Non-Affiliated:** Wealth Lens is an independent, self-hosted personal project and is **not** affiliated with or endorsed by MSCI, S&P Dow Jones Indices, Nasdaq, BlackRock / iShares, DWS / Xtrackers, Amundi, Vanguard, SPDR, Invesco, Euronext, Yahoo Finance, JustETF, CoinGecko, Hyperliquid, Indépendance AM, Enable Banking, or Cloudflare.
- **Operator Responsibility:** Each self-hoster is solely responsible for complying with the Terms of Service of any external data sources they choose to query.
- **Not Financial Advice:** All analytics, backtests, Monte Carlo projections, and tax estimates are provided strictly for personal informational use ("AS IS") and do not constitute investment, tax, or legal advice.

## License

Released under the [MIT License](./LICENSE) (source code only — see [NOTICE](./NOTICE)).
