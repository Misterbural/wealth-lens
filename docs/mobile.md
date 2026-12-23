[🇬🇧 English](./mobile.md) | [🇫🇷 Français](./fr/mobile.md)

# Mobile App Guide (Android, iOS PWA & Experimental Native iOS)

Wealth Lens serves a dedicated phone-first interface at `/app` with offline Service Worker caching, touch-scrubbed charts, bottom-sheet editors, and a **Home-Screen "Today" Widget** showing daily % changes of quoted holdings (ETFs & crypto) without displaying any euro amounts.

Both the Android app (`android/`) and experimental iOS app (`ios/`) are **universal apps** (like Home Assistant, Immich, or Jellyfin): you do **not** need to fork the repository or compile anything to connect to your own self-hosted server.

When opening Wealth Lens from a mobile web browser (Android or iOS/iPadOS — outside the native app and standalone PWA), a discreet dismissible banner automatically offers a direct GitHub Releases link to download the universal Android APK or open the iOS install guide (Safari PWA recommended + experimental unsigned `.ipa`). You can also reopen this guide anytime under **Settings → Updates & Version**.

---

## 1. Android App (Universal APK + Home-Screen Today Widget)

The Android project lives in [`android/`](../android/). It wraps `<your-server>/app` in an embedded **Android System WebView** (persistent session cookies for both built-in Wealth Lens password auth and Cloudflare Access, zero Chrome dependency) and ships a native **Today AppWidget** (`TodayWidget.java`).

### Option A — Download Universal APK from GitHub Releases (Recommended)

No fork, no Android SDK, no compilation required:

1. Open the [**GitHub Releases**](https://github.com/Misterbural/wealth-lens/releases) page of this repository and download **`wealth-lens-android.apk`** from the latest release.
2. Open the `.apk` on your Android phone and allow installing from this source if prompted.
3. **First launch — Connect to your server:**
   - Enter your self-hosted Wealth Lens URL (e.g. `https://wealth.example.com` or local LAN `http://192.168.1.50:3000`).
   - The app checks `/healthz` to confirm your server is reachable (supports reverse proxies, built-in auth, and Cloudflare Access redirects, with an **"Open anyway"** fallback).
   - Once saved, the app loads `/app` and prompts for your Wealth Lens password (or Cloudflare Access SSO). Your session cookie persists across restarts.
4. **Switching servers later:**
   - Inside the app: **Settings → Server URL** (opens the native server setup screen via `wealth-lens://server`).
   - Before signing in: tap **Change server URL** at the bottom of the `/login` screen, or from the native offline error screen.

> [!NOTE]
> **Release signing & updates (for maintainers / forks):** When the repository defines `ANDROID_KEYSTORE_BASE64` + `ANDROID_KEYSTORE_PASSWORD` secrets, `.github/workflows/release.yml` automatically signs `wealth-lens-android.apk` with that persistent release key so users can upgrade seamlessly in place. Without those secrets, Gradle falls back to a debug key so the APK stays directly installable (though upgrading across builds requires reinstalling).
>
> **Official releases** of this repository are signed from v1.4.1 with the certificate below. An app installed from an earlier release must be uninstalled once. To check a download: `apksigner verify --print-certs wealth-lens-android.apk`.
>
> `SHA-256 BB:11:8F:C0:67:E8:CF:18:9A:BD:0E:52:56:FE:04:6F:F0:5F:FB:B2:87:08:0B:59:CA:F5:F2:3B:F1:FB:C0:0B`

### Option B — Custom Build with GitHub Actions (Optional Fixed Host / App Links)

If you prefer an APK pre-bound to your own domain (skipping the first-launch URL screen) or want verified Android App Links (`/.well-known/assetlinks.json`):

1. **Fork** this repository on GitHub.
2. Go to **Settings → Secrets and variables → Actions**:
   - **Variables:**
     - `APP_HOST` *(optional)* — pre-fill your Wealth Lens hostname, e.g. `wealth.example.com` (leave empty for a universal APK)
     - `ANDROID_APP_ID` *(optional)* — custom Android package ID, e.g. `com.example.wealthlens` (default: `app.wealthlens`)
     - `ANDROID_KEY_ALIAS` *(optional)* — keystore alias (default: `wealthlens`)
   - **Secrets** *(recommended for persistent in-place upgrades)*:
     - `ANDROID_KEYSTORE_BASE64` — base64-encoded `.jks` keystore (see below)
     - `ANDROID_KEYSTORE_PASSWORD` — keystore password
3. Open **Actions → Android APK → Run workflow** (a GitHub Release is published by `.github/workflows/release.yml` after each merge to `main` that bumps `version` in `package.json`, or when a `v*` tag is pushed).
4. Download `wealth-lens-android.apk`, transfer it to your phone, and install it.

#### Generating a Signing Keystore & SHA-256 Fingerprint

```bash
# 1. Generate a personal signing keystore once (keep it safe!)
keytool -genkeypair -v \
  -keystore wealth-lens.jks \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -alias wealthlens

# 2. Base64-encode it for the ANDROID_KEYSTORE_BASE64 GitHub secret
base64 -w 0 wealth-lens.jks

# 3. Extract the SHA-256 certificate fingerprint (optional, for ANDROID_CERT_SHA256)
keytool -list -v -keystore wealth-lens.jks -alias wealthlens | grep SHA256
```

Set `ANDROID_PACKAGE` (matching `ANDROID_APP_ID`) and `ANDROID_CERT_SHA256` in your server's `.env` so `/.well-known/assetlinks.json` is served automatically for verified Android App Links.

### Option C — Build Locally with Gradle

#### Prerequisites
- **JDK 17+** (Temurin / OpenJDK)
- **Android SDK** with Platform 34 & Build-Tools 34 (`ANDROID_HOME` configured)
- **Gradle 8.7+**

#### Build command

```bash
cd android
# Leave APP_HOST empty for a universal APK, or set APP_HOST=wealth.example.com to lock it to your server:
KEYSTORE_FILE=/path/to/wealth-lens.jks \
KEYSTORE_PASSWORD=your-password \
KEY_ALIAS=wealthlens \
gradle --no-daemon assembleRelease
```

The built APK will be at `android/app/build/outputs/apk/release/app-release.apk`.

### Pairing the Android "Today" Widget

1. If you use **Cloudflare Access**, ensure `/api/widget` has a Bypass policy (see [Installation Guide](./installation.md#option-c--cloudflare-access-optional-zero-trust-sso-alternative-or-second-layer)). If you use Wealth Lens's **built-in password authentication**, `/api/widget` works out of the box with no extra rule — it authenticates independently via its 256-bit `X-Widget-Key` header and returns percentages only.
2. Long-press your Android home screen → **Widgets → Wealth Lens → Today**.
3. Open Wealth Lens on your phone → **Settings → Mobile widget → Pair widget**.
4. Android opens `wealth-lens-widget://link?k=...&s=...`, asks for confirmation if the link points to another server than the one in use, stores the widget key and server URL locally, refreshes the widget immediately, and displays **"Widget paired"**.

---

## 2. iOS — Option 1: Safari PWA (Recommended & Tested)

The simplest and most reliable way to use Wealth Lens on iPhone/iPad is installing `/app` as a Progressive Web App:

1. Open `https://<your-domain>/app` in **Safari**.
2. Tap the **Share** button → **Add to Home Screen**.
3. Launch Wealth Lens from your Home Screen: full-screen standalone UI, offline caching via Service Worker, persistent 30-day built-in auth session cookie, and native **Web Push Notifications** on iOS 16.4+ (configure VAPID keys on your server and toggle notifications in **Settings → Notifications**).

---

## 3. iOS — Option 2: Universal Native SwiftUI App + WidgetKit Today Widget (Experimental)

> [!WARNING]
> **Experimental & Untested:** The native iOS SwiftUI shell and WidgetKit "Today" widget in [`ios/`](../ios/) were created to mirror the universal Android experience, but **have not been tested on a physical iPhone or signed through Xcode**. Use the Safari PWA above if you want a zero-friction setup, or treat this native iOS target as a community-testable starting point.

### What is included in `ios/`

- `ios/project.yml` — [XcodeGen](https://github.com/yonaskolb/XcodeGen) specification generating `WealthLens.xcodeproj` with two targets: `WealthLens` (universal SwiftUI server setup screen + `WKWebView` using persistent `WKWebsiteDataStore.default()`) and `WealthLensWidget` (`WidgetKit` small & medium Today widget).
- First-launch server URL setup (`ServerSetupView`) + `wealth-lens://server` runtime server switcher, storing the server URL in the shared App Group `UserDefaults` so both the app and WidgetKit Today widget share it.
- Deep link handler for `wealth-lens-widget://link?k=...&s=...` storing the widget key + server URL (after confirmation if the server changes) into the shared App Group and reloading `WidgetCenter.shared.reloadAllTimelines()`.
- `.github/workflows/ios.yml` — GitHub Actions workflow on `macos-latest` that runs `xcodegen generate` and produces a universal **unsigned `.ipa`** (`wealth-lens-ios-experimental-unsigned.ipa`), also attached automatically to `v*` GitHub Releases (added once built: a release never waits for the macOS runner, so the file can appear a little later).

### Sideloading the Universal Unsigned `.ipa` (AltStore / SideStore / Sideloadly)

1. Download **`wealth-lens-ios-experimental-unsigned.ipa`** from the latest [**GitHub Release**](https://github.com/Misterbural/wealth-lens/releases) (or run **Actions → iOS IPA (Experimental) → Run workflow** in your fork).
2. Sign and sideload it using **AltStore**, **SideStore**, or **Sideloadly**.
3. On first launch, enter your Wealth Lens server URL (e.g. `https://wealth.example.com`) and sign in.
   *(Note: Free Apple IDs require re-signing every 7 days and may rewrite the App Group ID — make sure `WealthLensAppGroup` in both `Info.plist` files matches the signed App Group for the Today widget to share the server URL and paired key.)*

### Building Locally on macOS with Xcode

```bash
brew install xcodegen
cd ios
xcodegen generate
open WealthLens.xcodeproj
```

In Xcode:
1. Select your **Apple Development Team** under **Signing & Capabilities** for both the `WealthLens` and `WealthLensWidget` targets.
2. Verify both targets share the same **App Group** (`group.<your-bundle-id>`) and set `APP_GROUP_ID` in **Build Settings** (leave `APP_HOST` empty for universal first-launch setup, or set it to lock to your domain).
3. Connect your iPhone and click **Run (⌘R)**.
4. Once installed, enter your server URL, sign in, add the **Wealth Lens Today** widget to your Home Screen, and tap **Settings → Mobile widget → Pair widget**.
