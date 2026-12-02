# Contributing to Wealth Lens

Thank you for your interest in contributing to **Wealth Lens**!

## Development Setup

Wealth Lens is pure ESM **Node.js `>= 22.13`** (`node:http`, `node:sqlite`) with **zero frontend build step** and **zero external database server**.

```bash
git clone https://github.com/Misterbural/wealth-lens.git
cd wealth-lens
npm install
npm start
```

Open `http://localhost:3000` (Desktop) or `http://localhost:3000/app` (Mobile).

## Running Tests

Always run tests before opening a Pull Request:

```bash
# Unit & HTTP API integration tests (0 external network calls)
npm test

# End-to-end Playwright browser tests (Desktop 1440×900 & Mobile 390×844)
npm run test:app
# (or with system Chrome on Linux: CHROME_PATH=/usr/bin/google-chrome npm run test:app)
```

## Contribution Guidelines

1. **Keep English and French in sync**
   - Default UI language is English with a live EN/FR toggle in [`src/i18n.js`](./src/i18n.js) and [`public/i18n-client.js`](./public/i18n-client.js).
   - Keep `README.md` / `README.fr.md` and `docs/` / `docs/fr/` aligned whenever documenting a feature or configuration option.
2. **Desktop & Mobile parity**
   - Verify UI changes on both Desktop (`1440×900`) and Mobile (`390×844`), in both **dark** and **light** themes, with `0px` horizontal overflow.
3. **Never commit proprietary datasets or personal data**
   - Do **not** commit third-party market datasets (backtest historical series, iShares country/sector reference snapshots, active-fund monthly reports) or any personal accounts, credentials, `.env` files, or `.pem` keys.
   - Runtime datasets auto-hydrate outside Git into `WEALTH_LENS_DATA_DIR` via [`src/hydrate.js`](./src/hydrate.js).
   - Use synthetic in-memory or temporary fixtures in tests.
4. **Native apps (`android/` & `ios/`)**
   - Keep `ios/` explicitly labeled as **experimental / untested on physical Apple hardware** until verified by contributors on real Apple devices.
   - Pull requests verifying or improving `ios/` on physical iOS devices are very welcome!
5. **Security**
   - Never expose port `3000` publicly in deployment templates, never log plaintext passwords/tokens, and report vulnerabilities privately via [SECURITY.md](./SECURITY.md).

## Pull Request Checklist

- [ ] `npm test` passes with 0 failures.
- [ ] `npm run test:app` passes (or relevant E2E coverage added for UI changes).
- [ ] EN & FR strings and docs updated if user-facing.
- [ ] No personal data, secrets, or proprietary market data files committed.
