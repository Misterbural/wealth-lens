import SwiftUI
import UIKit
import WidgetKit

/// Experimental universal Wealth Lens iOS shell (SwiftUI + WKWebView).
/// - On first launch (when no server URL is stored and no build-time APP_HOST was baked in),
///   prompts the user for their self-hosted Wealth Lens URL, checks /healthz, and saves it
///   in the shared App Group so the WidgetKit Today widget uses the same server.
/// - Handles `wealth-lens://server` to switch servers anytime, and `wealth-lens-widget://link?k=...&s=...`
///   deep links to pair the Today home-screen widget.
@main
struct WealthLensApp: App {
    var body: some Scene {
        WindowGroup {
            RootContentView()
                .preferredColorScheme(.dark)
        }
    }
}

struct RootContentView: View {
    @State private var serverBase: String? = WealthLensConfig.serverUrl
    @State private var targetURL: URL? = WealthLensConfig.serverUrl.flatMap { WealthLensConfig.appURL(serverBase: $0) }
    @State private var showingSetup: Bool = (WealthLensConfig.serverUrl == nil)
    @State private var webError: String?
    @State private var reloadToken: UUID = UUID()
    @State private var toastMessage: String?
    @State private var pendingLink: PendingLink?

    /// Pairing link that points to another server: applied only once the user approves it.
    private struct PendingLink {
        let server: String
        let key: String
    }

    private let bg = Color(red: 12 / 255, green: 11 / 255, blue: 21 / 255)
    private let cardBg = Color(red: 21 / 255, green: 20 / 255, blue: 36 / 255)
    private let border = Color(red: 46 / 255, green: 45 / 255, blue: 69 / 255)
    private let muted = Color(red: 154 / 255, green: 158 / 255, blue: 184 / 255)
    private var isFrench: Bool { Locale.preferredLanguages.first?.lowercased().hasPrefix("fr") == true }

    var body: some View {
        ZStack(alignment: .bottom) {
            bg.ignoresSafeArea()

            if showingSetup || serverBase == nil || targetURL == nil {
                ServerSetupView(
                    initialURL: serverBase ?? "",
                    canCancel: serverBase != nil,
                    onConnect: { normalized in
                        WealthLensConfig.saveServerUrl(normalized)
                        serverBase = normalized
                        targetURL = WealthLensConfig.appURL(serverBase: normalized)
                        webError = nil
                        showingSetup = false
                        reloadToken = UUID()
                        WidgetCenter.shared.reloadAllTimelines()
                    },
                    onCancel: {
                        showingSetup = false
                    }
                )
            } else if let url = targetURL, let base = serverBase {
                ZStack {
                    WealthLensWebView(
                        url: url,
                        allowedHost: WealthLensConfig.host(of: base),
                        reloadToken: reloadToken,
                        onExternalURL: { externalURL in
                            handleIncomingURL(externalURL)
                        },
                        onLoadError: { err in
                            webError = err
                        },
                        onLoadSuccess: {
                            webError = nil
                        }
                    )
                    .ignoresSafeArea(edges: .bottom)

                    if let err = webError {
                        offlineOverlay(server: base, reason: err)
                    }
                }
            }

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
        .onOpenURL { url in
            handleIncomingURL(url)
        }
        .alert(
            isFrench ? "Utiliser ce serveur ?" : "Use this server?",
            isPresented: Binding(get: { pendingLink != nil }, set: { if !$0 { pendingLink = nil } }),
            presenting: pendingLink
        ) { link in
            Button(isFrench ? "Utiliser ce serveur" : "Use this server") {
                switchServer(to: link.server)
                pairWidget(key: link.key)
            }
            Button(isFrench ? "Annuler" : "Cancel", role: .cancel) {}
        } message: { link in
            Text(isFrench
                ? "Ce lien connecte Wealth Lens à \(link.server). Continuez seulement si c’est votre propre serveur."
                : "This link connects Wealth Lens to \(link.server). Continue only if this is your own server.")
        }
    }

    private func offlineOverlay(server: String, reason: String) -> some View {
        ZStack {
            bg.ignoresSafeArea()
            VStack(alignment: .leading, spacing: 14) {
                Text("Wealth Lens")
                    .font(.title3.weight(.bold))
                    .foregroundColor(.white)
                Text(server)
                    .font(.subheadline)
                    .foregroundColor(muted)
                    .lineLimit(2)
                Text(reason)
                    .font(.caption)
                    .foregroundColor(Color(red: 252 / 255, green: 165 / 255, blue: 165 / 255))

                Button(action: {
                    webError = nil
                    if let base = serverBase {
                        targetURL = WealthLensConfig.appURL(serverBase: base)
                    }
                    reloadToken = UUID()
                }) {
                    Text(isFrench ? "Réessayer" : "Retry")
                        .font(.subheadline.weight(.semibold))
                        .foregroundColor(Color(red: 17 / 255, green: 16 / 255, blue: 28 / 255))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(
                            LinearGradient(
                                colors: [Color(red: 129 / 255, green: 140 / 255, blue: 248 / 255), Color(red: 241 / 255, green: 192 / 255, blue: 134 / 255)],
                                startPoint: .leading,
                                endPoint: .trailing
                            )
                        )
                        .cornerRadius(10)
                }

                Button(action: {
                    webError = nil
                    showingSetup = true
                }) {
                    Text(isFrench ? "Changer l’URL du serveur" : "Change server URL")
                        .font(.subheadline.weight(.medium))
                        .foregroundColor(Color(red: 229 / 255, green: 231 / 255, blue: 242 / 255))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 11)
                        .overlay(
                            RoundedRectangle(cornerRadius: 10)
                                .stroke(border, lineWidth: 1)
                        )
                }
            }
            .padding(22)
            .frame(maxWidth: 380)
            .background(cardBg)
            .overlay(RoundedRectangle(cornerRadius: 16).stroke(border, lineWidth: 1))
            .cornerRadius(16)
            .padding(24)
        }
    }

    private func switchServer(to normalized: String) {
        WealthLensConfig.saveServerUrl(normalized)
        serverBase = normalized
        targetURL = WealthLensConfig.appURL(serverBase: normalized)
        webError = nil
        showingSetup = false
        reloadToken = UUID()
    }

    private func pairWidget(key: String) {
        let defaults = WealthLensConfig.sharedDefaults
        defaults.set(key, forKey: WealthLensConfig.widgetKeyPref)
        defaults.removeObject(forKey: WealthLensConfig.widgetCachePref)
        WidgetCenter.shared.reloadAllTimelines()
        showToast(isFrench ? "Widget relié" : "Widget paired")
    }

    private func handleIncomingURL(_ url: URL) {
        let scheme = (url.scheme ?? "").lowercased()
        let host = (url.host ?? "").lowercased()

        if scheme == "wealth-lens" && host == "server" {
            webError = nil
            showingSetup = true
            return
        }

        if scheme == "wealth-lens-widget" || scheme == "patrimoine-widget" {
            let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
            guard let key = comps?.queryItems?.first(where: { $0.name == "k" })?.value,
                  key.count >= 16, key.count <= 128 else {
                showToast(isFrench ? "Lien du widget invalide" : "Invalid widget link")
                return
            }
            // Any web page can open such a link: moving to another server needs the user's approval.
            if let rawServer = comps?.queryItems?.first(where: { $0.name == "s" })?.value,
               let normalized = WealthLensConfig.normalize(rawServer),
               normalized != serverBase {
                pendingLink = PendingLink(server: normalized, key: key)
                return
            }
            pairWidget(key: key)
            return
        }

        if (scheme == "https" || scheme == "http"),
           let base = serverBase,
           host == WealthLensConfig.host(of: base),
           url.path.hasPrefix("/app") {
            targetURL = url
            webError = nil
            showingSetup = false
            reloadToken = UUID()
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

struct ServerSetupView: View {
    let initialURL: String
    let canCancel: Bool
    let onConnect: (String) -> Void
    let onCancel: () -> Void

    @State private var input: String
    @State private var checking: Bool = false
    @State private var errorMessage: String?
    @State private var failedNormalizedURL: String?

    private let bg = Color(red: 12 / 255, green: 11 / 255, blue: 21 / 255)
    private let cardBg = Color(red: 21 / 255, green: 20 / 255, blue: 36 / 255)
    private let fieldBg = Color(red: 12 / 255, green: 11 / 255, blue: 21 / 255)
    private let border = Color(red: 46 / 255, green: 45 / 255, blue: 69 / 255)
    private let muted = Color(red: 154 / 255, green: 158 / 255, blue: 184 / 255)
    private var isFrench: Bool { Locale.preferredLanguages.first?.lowercased().hasPrefix("fr") == true }

    init(initialURL: String, canCancel: Bool, onConnect: @escaping (String) -> Void, onCancel: @escaping () -> Void) {
        self.initialURL = initialURL
        self.canCancel = canCancel
        self.onConnect = onConnect
        self.onCancel = onCancel
        _input = State(initialValue: initialURL)
    }

    var body: some View {
        ScrollView {
            VStack {
                Spacer(minLength: 48)
                VStack(alignment: .leading, spacing: 14) {
                    HStack(spacing: 10) {
                        RoundedRectangle(cornerRadius: 8)
                            .fill(
                                LinearGradient(
                                    colors: [Color(red: 43 / 255, green: 39 / 255, blue: 98 / 255), Color(red: 74 / 255, green: 51 / 255, blue: 28 / 255)],
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                )
                            )
                            .frame(width: 32, height: 32)
                            .overlay(
                                Image(systemName: "chart.bar.fill")
                                    .font(.system(size: 15, weight: .bold))
                                    .foregroundColor(Color(red: 241 / 255, green: 192 / 255, blue: 134 / 255))
                            )
                        Text("Wealth Lens")
                            .font(.headline.weight(.bold))
                            .foregroundColor(.white)
                    }

                    Text(isFrench ? "Connexion à votre serveur" : "Connect to your server")
                        .font(.title3.weight(.bold))
                        .foregroundColor(.white)

                    Text(isFrench
                         ? "Saisissez l’adresse de votre instance Wealth Lens auto-hébergée. Vous vous connecterez à l’étape suivante."
                         : "Enter the URL of your self-hosted Wealth Lens instance. You will sign in on the next step.")
                        .font(.footnote)
                        .foregroundColor(muted)

                    VStack(alignment: .leading, spacing: 6) {
                        Text(isFrench ? "URL du serveur" : "Server URL")
                            .font(.caption.weight(.medium))
                            .foregroundColor(Color(red: 196 / 255, green: 199 / 255, blue: 220 / 255))

                        TextField(isFrench ? "https://patrimoine.exemple.fr" : "https://wealth.example.com", text: $input)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled(true)
                            .submitLabel(.go)
                            .onSubmit { submit() }
                            .foregroundColor(.white)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 12)
                            .background(fieldBg)
                            .overlay(RoundedRectangle(cornerRadius: 10).stroke(border, lineWidth: 1))
                            .cornerRadius(10)
                    }

                    if let err = errorMessage {
                        Text(err)
                            .font(.caption)
                            .foregroundColor(Color(red: 252 / 255, green: 165 / 255, blue: 165 / 255))
                    }

                    Button(action: submit) {
                        HStack(spacing: 8) {
                            if checking {
                                ProgressView()
                                    .tint(Color(red: 17 / 255, green: 16 / 255, blue: 28 / 255))
                            }
                            Text(checking
                                 ? (isFrench ? "Vérification du serveur…" : "Checking server…")
                                 : (isFrench ? "Se connecter" : "Connect"))
                                .font(.subheadline.weight(.bold))
                                .foregroundColor(Color(red: 17 / 255, green: 16 / 255, blue: 28 / 255))
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(
                            LinearGradient(
                                colors: [Color(red: 129 / 255, green: 140 / 255, blue: 248 / 255), Color(red: 241 / 255, green: 192 / 255, blue: 134 / 255)],
                                startPoint: .leading,
                                endPoint: .trailing
                            )
                        )
                        .cornerRadius(10)
                    }
                    .disabled(checking)

                    if let forced = failedNormalizedURL {
                        Button(action: { onConnect(forced) }) {
                            Text(isFrench ? "Ouvrir quand même" : "Open anyway")
                                .font(.subheadline.weight(.medium))
                                .foregroundColor(Color(red: 209 / 255, green: 213 / 255, blue: 235 / 255))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 10)
                                .background(fieldBg)
                                .overlay(RoundedRectangle(cornerRadius: 10).stroke(border, lineWidth: 1))
                                .cornerRadius(10)
                        }
                    }

                    if canCancel {
                        Button(action: onCancel) {
                            Text(isFrench ? "Annuler" : "Cancel")
                                .font(.subheadline)
                                .foregroundColor(muted)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 8)
                        }
                    }

                    Text(isFrench
                         ? "Auto-hébergé · Enregistré localement sur cet appareil"
                         : "Self-hosted · Stored locally on this device")
                        .font(.caption2)
                        .foregroundColor(Color(red: 104 / 255, green: 108 / 255, blue: 135 / 255))
                        .frame(maxWidth: .infinity, alignment: .center)
                        .padding(.top, 4)
                }
                .padding(24)
                .frame(maxWidth: 420)
                .background(cardBg)
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(border, lineWidth: 1))
                .cornerRadius(16)
                .padding(.horizontal, 20)
                Spacer(minLength: 48)
            }
            .frame(maxWidth: .infinity)
        }
        .background(bg.ignoresSafeArea())
    }

    private func submit() {
        guard !checking else { return }
        guard let normalized = WealthLensConfig.normalize(input) else {
            errorMessage = isFrench
                ? "Veuillez saisir une URL valide (ex. https://patrimoine.exemple.fr)."
                : "Please enter a valid server URL (e.g. https://wealth.example.com)."
            failedNormalizedURL = nil
            return
        }
        errorMessage = nil
        failedNormalizedURL = nil
        checking = true

        Task {
            let result = await WealthLensConfig.probeServer(normalized)
            await MainActor.run {
                checking = false
                if result.ok {
                    onConnect(normalized)
                } else {
                    errorMessage = isFrench
                        ? "Impossible de joindre \(normalized) (\(result.reason)). Vérifiez l’adresse ou votre connexion."
                        : "Could not reach \(normalized) (\(result.reason)). Check the URL or your network."
                    failedNormalizedURL = normalized
                }
            }
        }
    }
}

final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

enum WealthLensConfig {
    static let serverUrlPref = "wealth_lens_server_url"
    static let widgetKeyPref = "wealth_lens_widget_key"
    static let widgetCachePref = "wealth_lens_widget_cache"

    static var appGroupId: String {
        let v = (Bundle.main.object(forInfoDictionaryKey: "WealthLensAppGroup") as? String ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return v.isEmpty ? "group.app.wealthlens" : v
    }

    static var sharedDefaults: UserDefaults {
        UserDefaults(suiteName: appGroupId) ?? .standard
    }

    static func normalize(_ raw: String?) -> String? {
        guard var s = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else {
            return nil
        }
        if !s.contains("://") {
            let lower = s.lowercased()
            let localHttp = lower.hasPrefix("localhost")
                || lower.hasPrefix("127.")
                || lower.hasPrefix("192.168.")
                || lower.hasPrefix("10.")
                || lower.range(of: #"^172\.(1[6-9]|2\d|3[01])\."#, options: .regularExpression) != nil
            s = (localHttp ? "http://" : "https://") + s
        }
        guard let comps = URLComponents(string: s),
              let scheme = comps.scheme?.lowercased(),
              (scheme == "https" || scheme == "http"),
              let host = comps.host?.trimmingCharacters(in: .whitespacesAndNewlines),
              !host.isEmpty else {
            return nil
        }
        var out = "\(scheme)://\(host.lowercased())"
        if let port = comps.port, !((scheme == "https" && port == 443) || (scheme == "http" && port == 80)) {
            out += ":\(port)"
        }
        return out
    }

    static var buildTimeUrl: String? {
        let v = (Bundle.main.object(forInfoDictionaryKey: "WealthLensHost") as? String ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if v.isEmpty || v.lowercased() == "wealth.example.com" { return nil }
        return normalize(v)
    }

    static var savedUrl: String? {
        normalize(sharedDefaults.string(forKey: serverUrlPref))
    }

    static var serverUrl: String? {
        savedUrl ?? buildTimeUrl
    }

    static func saveServerUrl(_ raw: String) {
        if let normalized = normalize(raw) {
            sharedDefaults.set(normalized, forKey: serverUrlPref)
        }
    }

    static func host(of serverBase: String) -> String {
        URLComponents(string: serverBase)?.host?.lowercased() ?? ""
    }

    static func appURL(serverBase: String, suffix: String = "/app") -> URL? {
        let path = suffix.hasPrefix("/") ? suffix : "/\(suffix)"
        return URL(string: "\(serverBase)\(path)")
    }

    static func probeServer(_ normalizedBase: String) async -> (ok: Bool, reason: String) {
        guard let url = URL(string: "\(normalizedBase)/healthz") else {
            return (false, "Invalid URL")
        }
        var req = URLRequest(url: url, timeoutInterval: 6)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        let delegate = NoRedirectDelegate()
        let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        do {
            let (_, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse else {
                return (false, "No HTTP response")
            }
            let code = http.statusCode
            let loc = (http.value(forHTTPHeaderField: "Location") ?? "").lowercased()
            if code == 200 || ((code == 302 || code == 303 || code == 401 || code == 403)
                && (loc.contains("cloudflareaccess.com") || loc.contains("/login"))) {
                return (true, "ok")
            }
            return (false, "HTTP \(code)")
        } catch {
            return (false, error.localizedDescription)
        }
    }
}
