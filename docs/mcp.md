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
| `suivi:write` | Add/complete tasks (todos), update personal strategy notes, update goals |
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

### Read & Simulation Tools (Always Available)

- `synthese` — Net worth totals, effective equity exposure, monthly delta, active alerts, and curve status
- `positions` — Detailed positions with cost basis, unrealized gains, and account wrappers
- `allocation` — Current vs target weights & drifts (asset classes, equity pockets, bond sleeves)
- `composition` — Look-through top companies, countries, and sectors across equity ETFs
- `performance` — TWR, IRR, benchmark comparison across periods and holdings
- `projection` — Theoretical trajectory, projection to goal, and Monte Carlo percentiles
- `simulation_rente` — Retirement / drawdown simulation with French tax rules & reserve bucket
- `repartir_versement` — Contribution allocator (no-sell rebalancing plan)
- `fiscalite_enveloppes` — Estimated sale tax per wrapper (PEA, PEA-PME, AV, CTO, PEE, SCPI, Crypto)
- `exposition_reelle` — Leveraged equity exposure & market crash stress-test (`-10%` to `-50%`)
- `indicateurs` — Financial health indicators (pyramid, safety net months, savings rate)
- `budget_synthese`, `budget_flux`, `budget_transactions`, `budget_categories`, `budget_marchands`, `budget_abonnements` — Complete budget inspection
- `historique`, `mouvements`, `objectifs`, `suivi`, `alertes`, `banques` — History, ledger, goals, tasks/notes, alerts, and bank sync status

### Write Tools (Double-Lock Protected)

- **Budget (`budget:write`):** `modifier_transactions`, `creer_regle_budget`, `gerer_categorie_budget`, `gerer_enveloppe_budget`, `gerer_abonnement`, `ajouter_transaction_budget`
- **Tracking (`suivi:write`):** `gerer_taches`, `gerer_notes`, `gerer_objectifs`
- **Portfolio (`portefeuille:write`):** `enregistrer_mouvement`, `modifier_positions`
- **Sync (`sync:trigger`):** `rafraichir_cours`, `synchroniser_banques`
