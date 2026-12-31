[🇬🇧 English](./mcp.md) | [🇫🇷 Français](./fr/mcp.md)

# AI Integration Guide (MCP)

Wealth Lens includes a built-in **Model Context Protocol (MCP)** server over Streamable HTTP at `/mcp`. It lets AI assistants (**Claude Desktop**, **Claude Code**, **Claude.ai**, **Cursor**, **ChatGPT Connectors**, etc.) inspect your wealth, run what-if simulations, audit your allocation, and — only if you explicitly enable write scopes — categorize budget transactions or log portfolio trades.

---

## 1. Security Model: Read-Only by Default & Double-Lock Writes

- **Read-only by default:** Out of the box, `/mcp` exposes only read/simulation tools. No data can be modified.
- **Double-lock write protection:** To allow an AI client to write anything, **both** locks must be enabled:
  1. **Server lock (`.env`):** `MCP_WRITE_ENABLED=true` and `MCP_WRITE_SCOPES=...`
  2. **Per-profile UI lock:** Toggle the exact scope in **Settings → AI Access (MCP)** for the chosen profile.
- **Scoped tokens (`wlo_...` via OAuth 2.1 or `wlm_...` Bearer keys):** Restricted to a **single profile**, a **subset of scopes**, and **exclusively the `/mcp` route** (rejected with HTTP 403 on all other API endpoints).
- **Preview & Audit log:** Every write tool supports `dry_run: true`, respects a per-hour write cap (`MCP_WRITE_RATE_LIMIT`, default `60`), and logs every call to **Settings → AI Access (MCP) → Audit log**.

### Available Write Scopes

| Scope | Capabilities |
| :--- | :--- |
| `budget:write` | Categorize transactions, rename merchants, create auto-rules, manage envelopes, categories, and recurring bills |
| `suivi:write` | Add/complete tasks (todos, one-off or yearly with `repetition: annuelle`), update personal strategy notes, update goals |
| `portefeuille:write` | Log portfolio movements (buy/sell/dividend/deposit), update positions |
| `sync:trigger` | Trigger quote refresh or Open Banking sync on demand |

---

## 2. Authentication Options

### Option A — Built-In OAuth 2.1 + PKCE (Recommended for Claude.ai, ChatGPT & Remote Clients)

Wealth Lens includes a **zero-dependency OAuth 2.1 + PKCE (`S256`) + Dynamic Client Registration (RFC 7591)** provider built right into the server (`src/oauth-mcp.js`) — **no Cloudflare Access required**:

1. Expose your server over HTTPS (Caddy, Nginx, Traefik, or a plain Cloudflare Tunnel) with your built-in master password enabled (`WEALTH_LENS_PASSWORD` / `WEALTH_LENS_PASSWORD_HASH` or via **Settings → Security**).
2. Add `https://wealth.example.com/mcp` as a custom connector in **Claude.ai (Web & Mobile)**, **ChatGPT**, or **Claude Code**.
3. Your AI client automatically discovers `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`, registers via `/oauth/register`, and opens Wealth Lens's `/oauth/authorize` consent page.
4. Sign in with your Wealth Lens password, choose which profile (and optional write scopes) to share, and click **Authorize**.
5. Access tokens (`wlo_...`, 1-hour TTL) rotate automatically with 30-day refresh tokens (with replay/theft detection) and can be revoked anytime in **Settings → AI Access (MCP)**.

### Option B — Scoped Bearer Key (`wlm_...`)

Best for **Claude Code**, **Cursor**, local **Claude Desktop**, or headless scripts:

1. Open Wealth Lens → **Settings → AI Access (MCP)**.
2. Enter a name (e.g. `Claude Code`), optionally check write scopes, and click **Create key**.
3. Copy the token (`wlm_...`) — it is shown **only once**.

### Option C — Cloudflare Access (Optional Zero Trust OAuth / Service Token)

If you already use Cloudflare Access in front of Wealth Lens:
- **With built-in OAuth 2.1 or `wlm_...` keys:** Add Cloudflare Access Bypass rules for `/mcp`, `/.well-known/oauth-*`, and `/oauth/*` (or keep `/oauth/authorize` behind Cloudflare Access).
- **Or use Cloudflare Access Managed OAuth / Service Token** (`CF-Access-Client-Id` / `CF-Access-Client-Secret`) directly on `/mcp`.

---

## 3. Connecting Popular AI Clients

### Claude.ai (Web & Mobile) & ChatGPT Connectors

1. Go to **Settings → Connectors → Add custom connector**.
2. URL: `https://wealth.example.com/mcp`.
3. Click **Connect** → Wealth Lens opens its built-in OAuth 2.1 login & consent screen → choose your profile → **Authorize**.

### Claude Code (CLI)

With built-in OAuth 2.1 (opens browser once to authorize):

```bash
claude mcp add --transport http wealth-lens https://wealth.example.com/mcp
```

Or with a static scoped Bearer key (`wlm_...`):

```bash
claude mcp add --transport http wealth-lens https://wealth.example.com/mcp \
  --header "Authorization: Bearer wlm_your_key_here"
```

For local-only development (loopback without auth):

```bash
claude mcp add --transport http wealth-lens http://127.0.0.1:3000/mcp
```

### Claude Desktop (`claude_desktop_config.json`)

Using `mcp-remote` bridge (works on macOS, Linux, and Windows — supports both built-in OAuth 2.1 and static Bearer headers):

```json
{
  "mcpServers": {
    "wealth-lens": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://wealth.example.com/mcp",
        "--header",
        "Authorization: Bearer wlm_your_key_here"
      ]
    }
  }
}
```

---

## 4. Enabling Write Tools (Optional)

In your server `.env`:

```env
MCP_WRITE_ENABLED=true
MCP_WRITE_SCOPES=budget:write,suivi:write
MCP_WRITE_RATE_LIMIT=60
```

Restart Wealth Lens, then open **Settings → AI Access (MCP)** and enable the scopes you want for each profile.

---

## 5. Available MCP Tools

Every tool takes an optional `personne` argument (the profile ID; defaults to the first profile). Tool arguments and returned fields are currently in French.

### Read Tools (Always Available)

**Portfolio & net worth**

- `list_profiles` — Tracked profiles (one profile = one independent household) with their total and quote timestamp
- `get_summary` — Net worth overview: totals, long-term portfolio vs savings, split by asset class / account / cash, effective equity exposure (leverage included), gap to the expected curve and projection to goal
- `get_positions` — Holdings with account, ISIN, asset class, pocket, quantity, price, value, weight, plus cost basis and unrealized / realized gains from the ledger (optional filters)
- `get_target_allocation` — Current vs target weights at three levels (asset classes, equity pockets, bond sleeve) with bands, gaps in points and euros (actual minus target, as on the Allocation page: negative = to top up), broken band rules, and planned target changes (`changementsProgrammes`: effective date or age, new weights and bands)
- `get_history` — Net worth history (monthly snapshots and daily closing points) by day, week, or month
- `get_movements` — Transaction ledger (buys, sells, contributions, dividends, fees…), newest first, with filters
- `get_daily_change` — Today's (or last session's) move of listed holdings, per line and in total
- `get_goals` — Savings goals with linked holdings, progress, required return, projection and verdict
- `get_alerts_and_tasks` — Alerts from the last 30 days (target bands, drops, bank sync, subscription price changes and new recurring payments, tasks due within a week), to-do tasks (one-off or yearly), and saved notes
- `get_wealth_indicators` — Wealth pyramid, safety net (months of spending covered; basis: whole budget, essential categories or a fixed amount; savings: the accounts ticked as emergency savings), tax profile, savings rate, score out of 100 and observations
- `get_bank_status` — Open Banking (Enable Banking / PSD2) connections, consent expiry, synced accounts and last reads

**Budget**

- `get_budget_summary` — Pay-cycle or yearly budget overview: income, spending, net savings, savings rate, money moved to savings accounts (`savedCash`) and to investments (`invested`), envelopes, top categories, items to triage
- `get_budget_cashflow` — Cashflow graph (Sankey): income, savings withdrawals, spending by category, savings (`savedCash`) and investment (`invested`) contributions shown apart, remaining balance
- `get_budget_transactions` — Filterable, paginated bank and manual transactions with category, categorization source, manual locks and subscription flag
- `get_budget_merchants` — Transactions grouped by normalized merchant (count, total, current categories, rule coverage, raw label samples) to audit history and prepare rules
- `get_budget_categories` — Budget categories (tree, leaf flag, color) and existing automatic rules
- `get_budget_subscriptions` — Detected or confirmed subscriptions, normalized monthly cost, 30-day agenda, estimated next payday with the bills still due before it, price changes (rises and drops)
- `get_budget_envelopes` — Progress of each budget envelope over the cycle or year (year view: monthly limit × months covered)

**Calculations & simulations** (nothing is saved; what-if parameters are accepted)

- `get_performance` — Net performance by fund, account, or pocket: invested, value, gain, TWR, IRR, and gap vs benchmark with the same cash flows (index paused while nothing is invested; a fund held in several accounts is one line, detailed per account)
- `plan_contribution` — Where to put a contribution to move back toward target (no-sell rebalancing), with the funds to buy
- `get_projection` — Expected trajectory to goal, year-by-year review, and Monte Carlo percentiles (leverage of the target included)
- `simulate_withdrawal` — Financial independence: capital needed for a target net income (tax per account), date reached, drawdown with safety reserve, verdict
- `get_effective_exposure` — Look-through of equity funds by country, region, sector, currency, top companies and overlap (leverage included), current or at target
- `estimate_account_taxes` — Accounts (PEA, CTO, life insurance, PEE, SCPI…): age, net contributions, value, gain, estimated tax if sold today, and PEA / PEA-PME contribution ceiling used (French rules, not tax advice)

### Write Tools (Double-Lock Protected)

- **Budget (`budget:write`):** `categorize_transactions`, `update_transactions`, `create_budget_rule`, `manage_budget_rule`, `manage_budget_category`, `create_manual_transaction`, `manage_budget_envelope`, `manage_subscription`
- **Tracking (`suivi:write`):** `manage_task`, `manage_note`
- **Portfolio (`portefeuille:write`):** `add_movement`, `mark_crypto_swaps` (flag crypto sales as swaps into a stablecoin or another crypto, not taxable), `update_position`, `update_profile`, `record_monthly_statement`, `plan_target_change` (schedule a target change at a date or an age; applied automatically on the day)
- **Sync (`sync:trigger`):** `sync_banks`, `refresh_quotes`

Most write tools accept `dry_run=true` to preview changes. Every write call is recorded in the audit log shown in **Settings → AI Access (MCP)**.

### Legacy French Tool Names

Earlier versions used French tool names (`synthese`, `budget_transactions`, `ajouter_mouvement`…). They are no longer listed but are still accepted by `tools/call`, so existing prompts and clients keep working. The full mapping lives in [`src/mcp-tool-names.js`](../src/mcp-tool-names.js).
