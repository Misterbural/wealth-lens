[🇬🇧 English](./architecture.md) | [🇫🇷 Français](./fr/architecture.md)

# Architecture, Security & Development

- **Runtime:** Pure ESM Node.js >= 22.13 (`node:http`, `node:sqlite`), zero frontend build step, zero external database server.
- **Built-in Auth, 2FA TOTP & Security defaults:** Optional master password (`scrypt`, anti-spoof proxy IP extraction, per-IP exponential backoff + global anti-botnet circuit breaker, sliding 30-day `HttpOnly` SQLite sessions with multi-device revocation), built-in zero-dependency **2FA TOTP (RFC 6238)** with inline SVG QR enrollment, 8 single-use recovery codes, and emergency `node src/cli.js reset-2fa` CLI recovery, built-in OAuth 2.1 + PKCE + DCR for `/mcp`, strict `127.0.0.1` loopback bind unless `ALLOW_NON_LOOPBACK=true`, anti-DNS rebinding `Host` validation (`PUBLIC_HOSTS`), same-origin CSRF checks, optional Cloudflare Access JWT verification (`CF_ACCESS_*`), sanitized SVG logo uploads, and all private data stored outside the repository.
- **Built-in Scheduler:** Runs closing quote refreshes, weekday net-worth snapshots, threshold alerts, staking rewards read from a public address (checked every 3 hours, one transaction on the 1st of each month), planned target changes (applied on their date or age, with an alert), monthly email digests, PSD2 bank syncs, daily index downloads (10:00 Paris) with rebalance detection, a nightly warm-up of index pages and ETF tracking cards (05:00 Paris), weekly backtest dataset refreshes, daily active-fund refreshes, and daily GitHub release checks (with Web Push notification) automatically inside the Node process.
- **Frontend Layout:** Plain ES modules served as is from `public/`. The desktop app (`/`) has one module per tab: `patrimoine.js` keeps wiring, routing, privacy mode and startup, with `patrimoine-core`, `-charts`, `-overview`, `-positions`, `-allocation`, `-goals-ui`, `-projection`, `-lens` and `-events` beside the existing budget, backtest, indices and settings modules. The mobile app (`/app`) follows the same pattern with `mobile-*.js`.
- **Dependencies:** ten runtime packages, listed in `package.json`; `npm audit` reports 0 vulnerabilities, with `overrides` in `package.json` for transitive fixes not yet released upstream.
- **1-Click Updates, Mobile Install Banner & Changelog:** Detects server, web/PWA, and mobile app updates with a discreet in-app banner and changelog viewer — supporting 1-click bare-metal `git` updates, 1-click Docker webhook updates (Watchtower / Portainer + multi-arch GHCR images), 1-click PWA cache reloads, 1-click Android APK downloads, and an automatic mobile-browser banner pointing to GitHub Releases (direct Android APK or iOS Safari PWA + experimental `.ipa` guide).
- **No Bundled Proprietary Market Data:** Proprietary third-party datasets (daily backtest series, ETF country/sector reference snapshot, active-fund monthly reports) are **not** committed in Git — your self-hosted instance automatically fetches and caches them locally into `WEALTH_LENS_DATA_DIR` on first launch (disableable with `WEALTH_LENS_AUTO_HYDRATE=false`).
- **Backwards Compatibility:** Existing SQLite databases, JSON backups, `PATRIMOINE_*` environment variables, and `pdm_` MCP keys from legacy installations remain readable seamlessly.

## Development & Testing

```bash
# Run unit & integration tests (442 tests)
npm test

# Run headless Chromium desktop & mobile E2E suite (28 tests)
CHROME_PATH=/usr/bin/google-chrome npm run test:app

# Generate a scrypt password hash for WEALTH_LENS_PASSWORD_HASH
node src/cli.js hash-password "your-strong-password"

# Emergency 2FA reset (disables TOTP while keeping your master password active)
node src/cli.js reset-2fa

# Regenerate dark-mode README screenshots and demo.gif in docs/screenshots/ (the GIF needs ffmpeg)
CHROME_PATH=/usr/bin/google-chrome npm run screenshots
```

See [`CONTRIBUTING.md`](../CONTRIBUTING.md) for pull request guidelines and [`SECURITY.md`](../SECURITY.md) for private vulnerability disclosure.
