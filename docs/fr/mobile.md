[🇬🇧 English](../mobile.md) | [🇫🇷 Français](./mobile.md)

# Guide Application Mobile (Android, PWA iOS & iOS Natif Expérimental)

Wealth Lens propose une interface pensée pour le téléphone sur `/app`, avec mise en cache hors ligne (Service Worker), courbes tactiles, panneaux du bas et un **widget d’écran d’accueil « Aujourd’hui »** affichant la variation du jour en % de vos lignes cotées (ETF & cryptos), sans jamais afficher de montant en euros.

---

## 1. Application Android (APK + Widget « Aujourd’hui »)

Le projet Android se trouve dans [`android/`](../../android/). Il encapsule `https://<APP_HOST>/app` dans une **Android System WebView** intégrée (cookies Cloudflare Access conservés, aucune dépendance à Chrome) et inclut un **AppWidget natif « Aujourd’hui »** (`TodayWidget.java`).

### Option A — Compiler avec GitHub Actions (sans SDK local)

1. **Forkez** ce dépôt sur GitHub.
2. Ouvrez **Settings → Secrets and variables → Actions** :
   - **Variables :**
     - `APP_HOST` — votre nom de domaine Wealth Lens, ex. `patrimoine.exemple.fr`
     - `ANDROID_APP_ID` — identifiant unique de l’application, ex. `fr.exemple.wealthlens` (défaut : `app.wealthlens`)
     - `ANDROID_KEY_ALIAS` *(optionnel)* — alias de la clé de signature (défaut : `wealthlens`)
   - **Secrets** *(optionnel, requis pour obtenir un APK signé installable directement)* :
     - `ANDROID_KEYSTORE_BASE64` — votre keystore `.jks` encodé en base64 (voir ci-dessous)
     - `ANDROID_KEYSTORE_PASSWORD` — mot de passe du keystore
3. Lancez **Actions → Android APK → Run workflow**.
4. Téléchargez l’artefact `wealth-lens-android-apk`, copiez le `.apk` sur votre téléphone Android et installez-le.

#### Générer le keystore de signature et l’empreinte SHA-256

```bash
# 1. Créer une clé de signature personnelle (à conserver précieusement)
keytool -genkeypair -v \
  -keystore wealth-lens.jks \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -alias wealthlens

# 2. Encoder en base64 pour le secret GitHub ANDROID_KEYSTORE_BASE64
base64 -w 0 wealth-lens.jks

# 3. Extraire l'empreinte SHA-256 (pour ANDROID_CERT_SHA256)
keytool -list -v -keystore wealth-lens.jks -alias wealthlens | grep SHA256
```

Renseignez `ANDROID_PACKAGE` (identique à `ANDROID_APP_ID`) et `ANDROID_CERT_SHA256` dans le `.env` du serveur : `/.well-known/assetlinks.json` sera servi automatiquement pour les liens Android vérifiés.

### Option B — Compiler en local avec Gradle

#### Prérequis
- **JDK 17+** (Temurin / OpenJDK)
- **Android SDK** avec Platform 34 & Build-Tools 34 (`ANDROID_HOME` configuré)
- **Gradle 8+**

#### Commande de compilation

```bash
cd android
APP_HOST=patrimoine.exemple.fr \
ANDROID_APP_ID=fr.exemple.wealthlens \
KEYSTORE_FILE=/chemin/vers/wealth-lens.jks \
KEYSTORE_PASSWORD=votre-mot-de-passe \
KEY_ALIAS=wealthlens \
gradle --no-daemon assembleRelease
```

L’APK généré se trouve dans `android/app/build/outputs/apk/release/app-release.apk`.

### Relier le widget Android « Aujourd’hui »

1. Si vous utilisez **Cloudflare Access**, ajoutez une règle **Bypass** sur `/api/widget` (voir le [Guide d’installation](./installation.md#option-c--cloudflare-access-alternative-sso-zero-trust-ou-double-sécurité-optionnelle)). Si vous utilisez l’**authentification intégrée par mot de passe**, `/api/widget` fonctionne directement sans règle supplémentaire — la route est protégée par sa propre clé 256 bits (`X-Widget-Key`) et ne renvoie jamais de montants en euros.
2. Appui long sur l’écran d’accueil Android → **Widgets → Wealth Lens → Aujourd’hui**.
3. Ouvrez Wealth Lens sur votre téléphone → **Réglages → Widget mobile → Relier le widget**.
4. Android ouvre `wealth-lens-widget://link?k=...`, enregistre la clé localement et affiche **« Widget relié »**.

---

## 2. iOS — Option 1 : PWA Safari (Recommandé et testé)

Le moyen le plus simple et le plus fiable sur iPhone/iPad consiste à installer `/app` en PWA :

1. Ouvrez `https://<votre-domaine>/app` dans **Safari**.
2. Touchez **Partager** → **Sur l’écran d’accueil**.
3. Lancez Wealth Lens depuis l’écran d’accueil : mode plein écran, cache hors ligne via Service Worker et **notifications Push Web** natives sur iOS 16.4+ (configurez les clés VAPID côté serveur puis activez dans **Réglages → Notifications**).

---

## 3. iOS — Option 2 : App Native SwiftUI + WidgetKit « Aujourd’hui » (Expérimental)

> [!WARNING]
> **Expérimental et non testé :** L’enveloppe native iOS (SwiftUI + `WKWebView`) et l’extension WidgetKit présentes dans [`ios/`](../../ios/) reproduisent l’architecture de l’application Android, mais **n’ont pas pu être testées sur un iPhone physique ni signées via Xcode**. Privilégiez la PWA Safari ci-dessus pour un usage immédiat sans friction, ou considérez le dossier `ios/` comme une base expérimentale ouverte aux retours de la communauté.

### Contenu du dossier `ios/`

- `ios/project.yml` — Spécification [XcodeGen](https://github.com/yonaskolb/XcodeGen) générant `WealthLens.xcodeproj` avec deux cibles : `WealthLens` (SwiftUI + `WKWebView` avec `WKWebsiteDataStore.default()` persistant pour les cookies Cloudflare Access) et `WealthLensWidget` (widget WidgetKit petit et moyen format).
- Gestionnaire de lien `wealth-lens-widget://link?k=...` enregistrant la clé dans le `UserDefaults` partagé (App Group) puis rafraîchissant `WidgetCenter.shared.reloadAllTimelines()`.
- `.github/workflows/ios.yml` — Workflow GitHub Actions sur `macos-14` exécutant `xcodegen generate` et produisant un artefact **`.ipa` non signé** (`wealth-lens-ios-unsigned-ipa`).

### Compiler via GitHub Actions (`.ipa` non signé pour AltStore / SideStore)

1. Dans votre fork, lancez **Actions → iOS IPA (Experimental) → Run workflow**.
2. Renseignez `app_host` (ex. `patrimoine.exemple.fr`), `ios_bundle_id` et `app_group_id`.
3. Téléchargez `wealth-lens-ios-unsigned-ipa` puis signez/installez-le via **AltStore**, **SideStore** ou **Sideloadly**.
   *(Remarque : un compte Apple gratuit impose une re-signature tous les 7 jours et peut réécrire l’identifiant App Group — vérifiez que `WealthLensAppGroup` dans les deux `Info.plist` correspond bien à l’App Group signé pour que le widget lise la clé.)*

### Compiler en local sur macOS avec Xcode

```bash
brew install xcodegen
cd ios
xcodegen generate
open WealthLens.xcodeproj
```

Dans Xcode :
1. Sélectionnez votre **Apple Development Team** dans **Signing & Capabilities** pour les deux cibles (`WealthLens` et `WealthLensWidget`).
2. Vérifiez que les deux cibles partagent le même **App Group** (`group.<votre-bundle-id>`) et renseignez `APP_HOST` + `APP_GROUP_ID` dans **Build Settings**.
3. Branchez votre iPhone et cliquez sur **Run (⌘R)**.
4. Ajoutez le widget **Wealth Lens Today** sur l’écran d’accueil puis ouvrez **Réglages → Widget mobile → Relier le widget**.
