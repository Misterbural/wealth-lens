# AI Agent Instructions — Wealth Lens

This file guides AI coding and operations agents (**Claude Code**, **Codex**, **Cursor**, **Windsurf**, **Aider**, **Antigravity**, etc.) working with this repository.

## 1. Installing / Self-Hosting Wealth Lens on a VPS or Server

If the user asks you to **install, deploy, configure, secure, or update Wealth Lens on a VPS, Linux server, NAS, or Raspberry Pi**, follow the full deterministic runbook in:

- **English:** [`docs/agent-install.md`](./docs/agent-install.md)
- **Français:** [`docs/fr/agent-install.md`](./docs/fr/agent-install.md)

### Non-Negotiable Deployment Invariants

1. **Never expose port `3000` to the public internet.** Keep the app bound to `127.0.0.1:3000` on the host (or internal Docker network) behind an HTTPS reverse proxy (Caddy / Nginx / Traefik) or Cloudflare Tunnel.
2. **Never leave a publicly reachable instance without authentication.** Whenever `PUBLIC_HOSTS` is set, generate and set `WEALTH_LENS_PASSWORD_HASH` via stdin (`printf '%s' "$PW" | node src/cli.js hash-password` — never plaintext in `.env`, never echoed into shell history) unless the user explicitly uses Cloudflare Access (`CF_ACCESS_*`) or external SSO (`WEALTH_LENS_AUTH=none`).
3. **Always set `WEALTH_LENS_TRUST_PROXY` accurately** (`cloudflare`, `proxy`, or `none`) to match the ingress layer so brute-force rate limiting cannot be bypassed or misattributed.
4. **Keep mutable state outside the Git working tree.** Store `WEALTH_LENS_DB` and `WEALTH_LENS_DATA_DIR` in `/var/lib/wealth-lens` (bare-metal) or the Docker volume `/data` (never inside `/opt/wealth-lens`).
5. **Lock secret file permissions (`chmod 600`)** on `.env` and any Enable Banking `.pem` key, and never commit secrets or private data.
6. **Verify end-to-end before reporting success:** `/healthz` returns `200`, `https://<domain>/` redirects unauthenticated requests (`302 -> /login`), wrong `Host` header returns `403`, port `3000` is loopback-only, and auto-restart across reboots is verified.

---

## 2. Developing & Contributing to This Repository

- **Runtime:** Pure ESM Node.js `>= 22.13` (`node:http`, `node:sqlite`), zero frontend build step, zero external DB server.
- **Run unit & API integration tests (0 network calls):**
  ```bash
  npm test
  ```
- **Run Playwright Desktop & Mobile E2E tests:**
  ```bash
  CHROME_PATH=/usr/bin/google-chrome npm run test:app
  ```
- **Index data rules** (sources order, MSCI-first classification, name reconciliation, custom indices): see [`docs/indices.md`](./docs/indices.md) / [`docs/fr/indices.md`](./docs/fr/indices.md). Keep them in sync with the code and `test/index-sources.test.js`.
- **Releases:** merging to `main` a PR that bumps `version` in `package.json` (`npm version <x.y.z> --no-git-tag-version`) publishes the `v<x.y.z>` GitHub Release, Docker image and mobile apps (`.github/workflows/release.yml`). Self-hosted instances see it in the app's update check. Bump the version in any PR that should ship.
- **Data & Licensing Rules:**
  - Do **not** commit proprietary third-party market datasets (backtest historical series, iShares country/sector reference snapshots, active-fund monthly reports) into Git. Runtime datasets auto-hydrate into `WEALTH_LENS_DATA_DIR` via `src/hydrate.js`.
  - Keep native `ios/` explicitly labeled as **experimental / untested on physical Apple hardware** until verified by contributors on real Apple devices.
  - Keep `README.md` / `README.fr.md` and `docs/` / `docs/fr/` bilingual and in sync.
