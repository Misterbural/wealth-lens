[🇬🇧 English](../mobile.md) | [🇫🇷 Français](./mobile.md)

# Guide Application Mobile (Android, PWA iOS & iOS Natif Expérimental)

Wealth Lens propose une interface pensée pour le téléphone sur `/app`, avec mise en cache hors ligne (Service Worker), courbes tactiles, panneaux du bas et un **widget d’écran d’accueil « Aujourd’hui »** affichant la variation du jour en % de vos lignes cotées (ETF & cryptos), sans jamais afficher de montant en euros.

L’application Android (`android/`) et l’application iOS expérimentale (`ios/`) sont désormais des **applications universelles** (sur le modèle de Home Assistant, Immich ou Jellyfin) : vous n’avez **plus besoin de forker le dépôt ni de compiler quoi que ce soit** pour vous connecter à votre serveur auto-hébergé.

Lorsque vous ouvrez Wealth Lens dans un navigateur mobile (Android ou iOS/iPadOS — hors application native et hors PWA déjà installée), un bandeau discret et masquable propose automatiquement un lien direct vers GitHub Releases pour télécharger l’APK Android universel ou ouvrir le guide d’installation iOS (PWA Safari recommandée + `.ipa` non signé expérimental). Ce guide reste accessible à tout moment dans **Réglages → Mises à jour & Version**.

---

## 1. Application Android (APK universel + Widget « Aujourd’hui »)

Le projet Android se trouve dans [`android/`](../../android/). Il encapsule `<votre-serveur>/app` dans une **Android System WebView** intégrée (cookies de session conservés aussi bien pour le mot de passe intégré que pour Cloudflare Access, aucune dépendance à Chrome) et inclut un **AppWidget natif « Aujourd’hui »** (`TodayWidget.java`).

### Option A — Télécharger l’APK universel depuis GitHub Releases (Recommandé)

Aucun fork, aucun SDK Android, aucune compilation :

1. Ouvrez la page [**GitHub Releases**](https://github.com/Misterbural/wealth-lens/releases) de ce dépôt et téléchargez **`wealth-lens-android.apk`** depuis la dernière version.
2. Ouvrez le fichier `.apk` sur votre téléphone Android et autorisez l’installation depuis cette source si demandé.
3. **Premier lancement — Connexion à votre serveur :**
   - Saisissez l’URL de votre instance Wealth Lens auto-hébergée (ex. `https://patrimoine.exemple.fr` ou en réseau local `http://192.168.1.50:3000`).
   - L’application teste `/healthz` pour confirmer que le serveur répond (compatible reverse proxy, auth intégrée et redirections Cloudflare Access, avec bouton **« Ouvrir quand même »** en secours).
   - Une fois enregistrée, l’application ouvre `/app` et vous demande votre mot de passe Wealth Lens (ou SSO Cloudflare Access). Votre session persiste d’un lancement à l’autre.
4. **Changer de serveur plus tard :**
   - Dans l’application : **Réglages → URL du serveur** (ouvre l’écran natif via `wealth-lens://server`).
   - Avant connexion : touchez **Changer l’URL du serveur** en bas de la page `/login`, ou depuis l’écran natif hors ligne.

> [!NOTE]
> **Signature des releases et mises à jour (pour mainteneurs / forks) :** Lorsque les secrets `ANDROID_KEYSTORE_BASE64` et `ANDROID_KEYSTORE_PASSWORD` sont configurés sur le dépôt, `.github/workflows/release.yml` signe automatiquement `wealth-lens-android.apk` avec cette clé persistante afin que les utilisateurs puissent mettre à jour l’application sans désinstaller. Sans ces secrets, Gradle signe avec une clé de secours pour que l’APK reste directement installable (les mises à jour nécessiteront simplement de réinstaller).
>
> **Les releases officielles** de ce dépôt sont signées à partir de la v1.4.1 avec le certificat ci-dessous. Une application installée depuis une version antérieure doit être désinstallée une fois. Pour vérifier un téléchargement : `apksigner verify --print-certs wealth-lens-android.apk`.
>
> `SHA-256 BB:11:8F:C0:67:E8:CF:18:9A:BD:0E:52:56:FE:04:6F:F0:5F:FB:B2:87:08:0B:59:CA:F5:F2:3B:F1:FB:C0:0B`

### Option B — Compiler sur mesure avec GitHub Actions (domaine fixe / App Links optionnels)

Si vous souhaitez un APK pré-configuré sur votre propre domaine (sans écran d’URL au premier lancement) ou des Android App Links vérifiés (`/.well-known/assetlinks.json`) :

1. **Forkez** ce dépôt sur GitHub.
2. Ouvrez **Settings → Secrets and variables → Actions** :
   - **Variables :**
     - `APP_HOST` *(optionnel)* — pré-remplit votre nom de domaine, ex. `patrimoine.exemple.fr` (laissez vide pour un APK universel)
     - `ANDROID_APP_ID` *(optionnel)* — identifiant d’application personnalisé, ex. `fr.exemple.wealthlens` (défaut : `app.wealthlens`)
     - `ANDROID_KEY_ALIAS` *(optionnel)* — alias de la clé de signature (défaut : `wealthlens`)
   - **Secrets** *(recommandé pour les mises à jour sur place)* :
     - `ANDROID_KEYSTORE_BASE64` — votre keystore `.jks` encodé en base64 (voir ci-dessous)
     - `ANDROID_KEYSTORE_PASSWORD` — mot de passe du keystore
3. Lancez **Actions → Android APK → Run workflow** (ou poussez un tag `v*` pour publier automatiquement une GitHub Release via `.github/workflows/release.yml`).
4. Téléchargez `wealth-lens-android.apk`, copiez-le sur votre téléphone Android et installez-le.

#### Générer le keystore de signature et l’empreinte SHA-256

```bash
# 1. Créer une clé de signature personnelle (à conserver précieusement)
keytool -genkeypair -v \
  -keystore wealth-lens.jks \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -alias wealthlens

# 2. Encoder en base64 pour le secret GitHub ANDROID_KEYSTORE_BASE64
base64 -w 0 wealth-lens.jks

# 3. Extraire l'empreinte SHA-256 (optionnel, pour ANDROID_CERT_SHA256)
keytool -list -v -keystore wealth-lens.jks -alias wealthlens | grep SHA256
```

Renseignez `ANDROID_PACKAGE` (identique à `ANDROID_APP_ID`) et `ANDROID_CERT_SHA256` dans le `.env` du serveur : `/.well-known/assetlinks.json` sera servi automatiquement pour les liens Android vérifiés.

### Option C — Compiler en local avec Gradle

#### Prérequis
- **JDK 17+** (Temurin / OpenJDK)
- **Android SDK** avec Platform 34 & Build-Tools 34 (`ANDROID_HOME` configuré)
- **Gradle 8.7+**

#### Commande de compilation

```bash
cd android
# Laissez APP_HOST vide pour un APK universel, ou définissez APP_HOST=patrimoine.exemple.fr pour le figer :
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
4. Android ouvre `wealth-lens-widget://link?k=...&s=...`, demande confirmation si le lien vise un autre serveur que le vôtre, enregistre la clé et l’URL du serveur localement, rafraîchit immédiatement le widget et affiche **« Widget relié »**.

---

## 2. iOS — Option 1 : PWA Safari (Recommandé et testé)

Le moyen le plus simple et le plus fiable sur iPhone/iPad consiste à installer `/app` en PWA :

1. Ouvrez `https://<votre-domaine>/app` dans **Safari**.
2. Touchez **Partager** → **Sur l’écran d’accueil**.
3. Lancez Wealth Lens depuis l’écran d’accueil : mode plein écran, cache hors ligne via Service Worker, session intégrée persistante de 30 jours et **notifications Push Web** natives sur iOS 16.4+ (configurez les clés VAPID côté serveur puis activez dans **Réglages → Notifications**).

---

## 3. iOS — Option 2 : App Native Universelle SwiftUI + WidgetKit « Aujourd’hui » (Expérimental)

> [!WARNING]
> **Expérimental et non testé :** L’enveloppe native iOS (SwiftUI + `WKWebView`) et l’extension WidgetKit présentes dans [`ios/`](../../ios/) reproduisent l’architecture universelle de l’application Android, mais **n’ont pas pu être testées sur un iPhone physique ni signées via Xcode**. Privilégiez la PWA Safari ci-dessus pour un usage immédiat sans friction, ou considérez le dossier `ios/` comme une base expérimentale ouverte aux retours de la communauté.

### Contenu du dossier `ios/`

- `ios/project.yml` — Spécification [XcodeGen](https://github.com/yonaskolb/XcodeGen) générant `WealthLens.xcodeproj` avec deux cibles : `WealthLens` (écran universel de configuration serveur SwiftUI + `WKWebView` avec `WKWebsiteDataStore.default()` persistant) et `WealthLensWidget` (widget WidgetKit petit et moyen format).
- Écran de saisie d’URL au premier lancement (`ServerSetupView`) + changement de serveur à chaud via `wealth-lens://server`, stocké dans le `UserDefaults` partagé (App Group) afin que l’application et le widget partagent la même instance.
- Gestionnaire de lien `wealth-lens-widget://link?k=...&s=...` enregistrant la clé et l’URL serveur (après confirmation si le serveur change) dans l’App Group partagé puis rafraîchissant `WidgetCenter.shared.reloadAllTimelines()`.
- `.github/workflows/ios.yml` — Workflow GitHub Actions sur `macos-latest` exécutant `xcodegen generate` et produisant un **`.ipa` universel non signé** (`wealth-lens-ios-experimental-unsigned.ipa`), également joint automatiquement aux GitHub Releases sur tag `v*` (ajouté une fois compilé : une release n’attend jamais la machine macOS, le fichier peut donc arriver un peu plus tard).

### Installer le `.ipa` universel non signé (AltStore / SideStore / Sideloadly)

1. Téléchargez **`wealth-lens-ios-experimental-unsigned.ipa`** depuis la dernière [**GitHub Release**](https://github.com/Misterbural/wealth-lens/releases) (ou lancez **Actions → iOS IPA (Experimental) → Run workflow** sur votre fork).
2. Signez et installez-le via **AltStore**, **SideStore** ou **Sideloadly**.
3. Au premier lancement, saisissez l’URL de votre serveur Wealth Lens (ex. `https://patrimoine.exemple.fr`) puis connectez-vous.
   *(Remarque : un compte Apple gratuit impose une re-signature tous les 7 jours et peut réécrire l’identifiant App Group — vérifiez que `WealthLensAppGroup` dans les deux `Info.plist` correspond bien à l’App Group signé pour que le widget partage l’URL serveur et la clé.)*

### Compiler en local sur macOS avec Xcode

```bash
brew install xcodegen
cd ios
xcodegen generate
open WealthLens.xcodeproj
```

Dans Xcode :
1. Sélectionnez votre **Apple Development Team** dans **Signing & Capabilities** pour les deux cibles (`WealthLens` et `WealthLensWidget`).
2. Vérifiez que les deux cibles partagent le même **App Group** (`group.<votre-bundle-id>`) et renseignez `APP_GROUP_ID` dans **Build Settings** (laissez `APP_HOST` vide pour l’écran universel au premier lancement, ou renseignez-le pour figer votre domaine).
3. Branchez votre iPhone et cliquez sur **Run (⌘R)**.
4. Saisissez l’URL de votre serveur, connectez-vous, ajoutez le widget **Wealth Lens Today** sur l’écran d’accueil puis ouvrez **Réglages → Widget mobile → Relier le widget**.
