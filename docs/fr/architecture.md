[🇬🇧 English](../architecture.md) | [🇫🇷 Français](./architecture.md)

# Architecture, sécurité & développement

- **Exécution :** Node.js >= 22.13 pur ESM (`node:http`, `node:sqlite`), aucun bundler frontend, aucun serveur de base de données externe.
- **Authentification intégrée, 2FA TOTP & sécurité par défaut :** mot de passe maître optionnel (`scrypt`, extraction IP proxy anti-usurpation, backoff exponentiel par IP + coupe-circuit global anti-botnet, sessions persistantes `HttpOnly` 30 jours en SQLite avec révocation multi-appareils), **double authentification 2FA TOTP (RFC 6238)** sans dépendance avec QR code SVG intégré, 8 codes de secours à usage unique et commande d’urgence `node src/cli.js reset-2fa`, serveur OAuth 2.1 + PKCE + DCR intégré pour `/mcp`, écoute `127.0.0.1` par défaut sauf `ALLOW_NON_LOOPBACK=true`, protection anti-DNS rebinding (`PUBLIC_HOSTS`), vérifications CSRF même origine, vérification JWT Cloudflare Access optionnelle (`CF_ACCESS_*`), assainissement des logos SVG personnalisés et stockage des données hors du dépôt Git.
- **Planificateur intégré :** gère automatiquement les cours de clôture, les instantanés quotidiens de la courbe, les alertes de seuils, les récompenses de staking lues à partir d’une adresse publique (lecture toutes les 3 heures, un mouvement chaque 1er du mois), les changements de cible programmés (appliqués à leur date ou à leur âge, avec une alerte), les bilans mensuels par email, la synchronisation bancaire DSP2, le téléchargement quotidien des indices (10 h, heure de Paris) avec détection des rebalancements, le préchargement nocturne des fiches d’indices et des cartes d’ETF (5 h), la mise à jour hebdomadaire des séries de backtest, la mise à jour quotidienne des fonds actifs et la veille quotidienne de nouvelles versions (avec notification Push Web).
- **Organisation du frontend :** modules ES servis tels quels depuis `public/`. L’app Desktop (`/`) a un module par onglet : `patrimoine.js` garde le câblage, la navigation, le mode discret et le démarrage, avec `patrimoine-core`, `-charts`, `-overview`, `-positions`, `-allocation`, `-goals-ui`, `-projection`, `-lens` et `-events` à côté des modules budget, backtest, indices et réglages. L’app mobile (`/app`) suit le même découpage avec `mobile-*.js`.
- **Dépendances :** dix paquets d’exécution, listés dans `package.json` ; `npm audit` ne remonte aucune faille, avec des `overrides` dans `package.json` pour les correctifs transitifs pas encore publiés en amont.
- **Mises à jour en 1 clic, bandeau mobile & Changelog :** détecte les mises à jour serveur, interface web/PWA et application mobile avec bandeau discret et aperçu du changelog — mise à jour 1 clic en bare-metal (`git` + `systemd`), 1 clic en Docker via webhook (Watchtower / Portainer + images GHCR multi-arch), rechargement PWA 1 clic, téléchargement APK Android 1 clic et bandeau automatique sur navigateur mobile pointant vers GitHub Releases (APK Android direct ou guide PWA Safari iOS + `.ipa` expérimental).
- **Aucune donnée propriétaire embarquée dans Git :** les jeux de données tiers (séries quotidiennes du backtest, référence pays/secteurs issue des ETF, rapports mensuels des fonds actifs) ne sont **pas** redistribués dans le dépôt — votre instance auto-hébergée les importe et les met en cache localement dans `WEALTH_LENS_DATA_DIR` dès le premier démarrage (désactivable via `WEALTH_LENS_AUTO_HYDRATE=false`).
- **Rétrocompatibilité :** les bases SQLite existantes, sauvegardes JSON, variables d’environnement `PATRIMOINE_*` et clés MCP `pdm_` issues d’anciennes installations restent lues sans migration manuelle.

## Développement & Tests

```bash
# Lancer les tests unitaires et d'intégration (442 tests)
npm test

# Lancer les tests navigateur E2E Desktop & Mobile (28 tests)
CHROME_PATH=/usr/bin/google-chrome npm run test:app

# Générer un hash scrypt pour WEALTH_LENS_PASSWORD_HASH
node src/cli.js hash-password "votre-mot-de-passe-solide"

# Réinitialisation 2FA d'urgence (désactive le TOTP en gardant le mot de passe actif)
node src/cli.js reset-2fa

# Regénérer les captures d'écran en mode sombre et demo.gif dans docs/screenshots/ (le GIF nécessite ffmpeg)
CHROME_PATH=/usr/bin/google-chrome npm run screenshots
```

Consultez [`CONTRIBUTING.md`](../../CONTRIBUTING.md) pour contribuer et [`SECURITY.md`](../../SECURITY.md) pour signaler une vulnérabilité en privé.
