import SwiftUI
import WidgetKit

/// Experimental Wealth Lens iOS shell (SwiftUI + WKWebView).
/// Loads https://<APP_HOST>/app and handles `wealth-lens-widget://link?k=...`
/// deep links to pair the WidgetKit Today home-screen widget.
@main
struct WealthLensApp: App {
    @State private var targetURL: URL = WealthLensConfig.defaultAppURL
    @State private var toastMessage: String?

    var body: some Scene {
        WindowGroup {
            ZStack(alignment: .bottom) {
                Color(red: 12 / 255, green: 11 / 255, blue: 21 / 255)
                    .ignoresSafeArea()
                WealthLensWebView(url: targetURL, allowedHost: WealthLensConfig.host) { externalURL in
                    handleIncomingURL(externalURL)
                }
                .ignoresSafeArea(edges: .bottom)

                if let msg = toastMessage {
                    Text(msg)
                        .font(.footnote.weight(.semibold))
                        .foregroundColor(.white)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 9)
                        .background(Color.black.opacity(0.85))
                        .clipShape(Capsule())
                        .padding(.bottom, 24)
                        .transition(.opacity)
                }
            }
            .preferredColorScheme(.dark)
            .onOpenURL { url in
                handleIncomingURL(url)
            }
        }
    }

    private func handleIncomingURL(_ url: URL) {
        let scheme = (url.scheme ?? "").lowercased()
        if scheme == "wealth-lens-widget" || scheme == "patrimoine-widget" {
            let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
            if let key = comps?.queryItems?.first(where: { $0.name == "k" })?.value,
               key.count >= 16, key.count <= 128 {
                let defaults = UserDefaults(suiteName: WealthLensConfig.appGroupId) ?? .standard
                defaults.set(key, forKey: WealthLensConfig.widgetKeyPref)
                defaults.removeObject(forKey: WealthLensConfig.widgetCachePref)
                WidgetCenter.shared.reloadAllTimelines()
                showToast("Widget paired")
            } else {
                showToast("Invalid widget link")
            }
            return
        }
        if scheme == "https",
           url.host?.lowercased() == WealthLensConfig.host.lowercased(),
           url.path.hasPrefix("/app") {
            targetURL = url
            return
        }
        UIApplication.shared.open(url)
    }

    private func showToast(_ text: String) {
        withAnimation { toastMessage = text }
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) {
            withAnimation { toastMessage = nil }
        }
    }
}

enum WealthLensConfig {
    static let widgetKeyPref = "wealth_lens_widget_key"
    static let widgetCachePref = "wealth_lens_widget_cache"

    static var host: String {
        let v = (Bundle.main.object(forInfoDictionaryKey: "WealthLensHost") as? String ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return v.isEmpty ? "wealth.example.com" : v
    }

    static var appGroupId: String {
        let v = (Bundle.main.object(forInfoDictionaryKey: "WealthLensAppGroup") as? String ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return v.isEmpty ? "group.app.wealthlens" : v
    }

    static var defaultAppURL: URL {
        URL(string: "https://\(host)/app")!
    }
}
