[🇬🇧 English](./mobile.md) | [🇫🇷 Français](./fr/mobile.md)

# Mobile App Guide (Android, iOS PWA & Experimental Native iOS)

Wealth Lens serves a dedicated phone-first interface at `/app` with offline Service Worker caching, touch-scrubbed charts, bottom-sheet editors, and a **Home-Screen "Today" Widget** showing daily % changes of quoted holdings (ETFs & crypto) without displaying any euro amounts.

---

## 1. Android App (APK + Home-Screen Today Widget)

The Android project lives in [`android/`](../android/). It wraps `https://<APP_HOST>/app` in an embedded **Android System WebView** (persistent Cloudflare Access cookies, zero Chrome dependency) and ships a native **Today AppWidget** (`TodayWidget.java`).

### Option A — Build with GitHub Actions (No Local SDK Needed)

1. **Fork** this repository on GitHub.
2. Go to **Settings → Secrets and variables → Actions**:
   - **Variables:**
     - `APP_HOST` — your public Wealth Lens hostname, e.g. `wealth.example.com`
     - `ANDROID_APP_ID` — your unique Android package ID, e.g. `com.example.wealthlens` (default: `app.wealthlens`)
     - `ANDROID_KEY_ALIAS` *(optional)* — keystore alias (default: `wealthlens`)
   - **Secrets** *(optional, required if you want a signed release APK you can install directly without re-signing)*:
     - `ANDROID_KEYSTORE_BASE64` — base64-encoded `.jks` keystore (see below)
     - `ANDROID_KEYSTORE_PASSWORD` — keystore password
3. Open **Actions → Android APK → Run workflow**.
4. Download the `wealth-lens-android-apk` artifact, transfer the `.apk` to your Android phone, and install it.

#### Generating a Signing Keystore & SHA-256 Fingerprint

```bash
# 1. Generate a personal signing keystore once (keep it safe!)
keytool -genkeypair -v \
  -keystore wealth-lens.jks \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -alias wealthlens

# 2. Base64-encode it for the ANDROID_KEYSTORE_BASE64 GitHub secret
base64 -w 0 wealth-lens.jks

# 3. Extract the SHA-256 certificate fingerprint (for ANDROID_CERT_SHA256)
keytool -list -v -keystore wealth-lens.jks -alias wealthlens | grep SHA256
```

Set `ANDROID_PACKAGE` (matching `ANDROID_APP_ID`) and `ANDROID_CERT_SHA256` in your server's `.env` so `/.well-known/assetlinks.json` is served automatically for verified Android App Links.

### Option B — Build Locally with Gradle

#### Prerequisites
- **JDK 17+** (Temurin / OpenJDK)
- **Android SDK** with Platform 34 & Build-Tools 34 (`ANDROID_HOME` configured)
- **Gradle 8+**

#### Build command

```bash
cd android
APP_HOST=wealth.example.com \
ANDROID_APP_ID=com.example.wealthlens \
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
4. Android opens `wealth-lens-widget://link?k=...`, stores the key locally, and displays **"Widget paired"**.

---

## 2. iOS — Option 1: Safari PWA (Recommended & Tested)

The simplest and most reliable way to use Wealth Lens on iPhone/iPad is installing `/app` as a Progressive Web App:

1. Open `https://<your-domain>/app` in **Safari**.
2. Tap the **Share** button → **Add to Home Screen**.
3. Launch Wealth Lens from your Home Screen: full-screen standalone UI, offline caching via Service Worker, and native **Web Push Notifications** on iOS 16.4+ (configure VAPID keys on your server and toggle notifications in **Settings → Notifications**).

---

## 3. iOS — Option 2: Native SwiftUI App + WidgetKit Today Widget (Experimental)

> [!WARNING]
> **Experimental & Untested:** The native iOS SwiftUI shell and WidgetKit "Today" widget in [`ios/`](../ios/) were created to mirror the Android experience, but **have not been tested on a physical iPhone or signed through Xcode**. Use the Safari PWA above if you want a zero-friction setup, or treat this native iOS target as a community-testable starting point.

### What is included in `ios/`

- `ios/project.yml` — [XcodeGen](https://github.com/yonaskolb/XcodeGen) specification generating `WealthLens.xcodeproj` with two targets: `WealthLens` (SwiftUI + `WKWebView` using persistent `WKWebsiteDataStore.default()` for Cloudflare Access cookies) and `WealthLensWidget` (`WidgetKit` small & medium Today widget).
- Deep link handler for `wealth-lens-widget://link?k=...` storing the widget key into the shared App Group `UserDefaults` and reloading `WidgetCenter.shared.reloadAllTimelines()`.
- `.github/workflows/ios.yml` — GitHub Actions workflow on `macos-14` that runs `xcodegen generate` and produces an **unsigned `.ipa`** artifact (`wealth-lens-ios-unsigned-ipa`).

### Building via GitHub Actions (Unsigned `.ipa` for AltStore / SideStore)

1. In your fork, go to **Actions → iOS IPA (Experimental) → Run workflow**.
2. Pass your `app_host` (e.g. `wealth.example.com`), `ios_bundle_id`, and `app_group_id`.
3. Download `wealth-lens-ios-unsigned-ipa` and sign/sideload it using **AltStore**, **SideStore**, or **Sideloadly**.
   *(Note: Free Apple IDs require re-signing every 7 days and may rewrite the App Group ID — make sure `WealthLensAppGroup` in both `Info.plist` files matches the signed App Group for the Today widget to share the paired key.)*

### Building Locally on macOS with Xcode

```bash
brew install xcodegen
cd ios
xcodegen generate
open WealthLens.xcodeproj
```

In Xcode:
1. Select your **Apple Development Team** under **Signing & Capabilities** for both the `WealthLens` and `WealthLensWidget` targets.
2. Verify both targets share the same **App Group** (`group.<your-bundle-id>`) and set `APP_HOST` + `APP_GROUP_ID` in **Build Settings**.
3. Connect your iPhone and click **Run (⌘R)**.
4. Once installed, add the **Wealth Lens Today** widget to your Home Screen, then open **Settings → Mobile widget → Pair widget** inside the app.
