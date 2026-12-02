import SwiftUI
import WebKit

/// Embedded WKWebView using WKWebsiteDataStore.default() so built-in Wealth Lens
/// session cookies, Cloudflare Access cookies, and local storage persist across launches.
struct WealthLensWebView: UIViewRepresentable {
    let url: URL
    let allowedHost: String
    let reloadToken: UUID
    let onExternalURL: (URL) -> Void
    let onLoadError: (String) -> Void
    let onLoadSuccess: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(
            allowedHost: allowedHost,
            onExternalURL: onExternalURL,
            onLoadError: onLoadError,
            onLoadSuccess: onLoadSuccess
        )
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        let appVer = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0.0")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        config.applicationNameForUserAgent = "WealthLensApp/\(appVer.isEmpty ? "1.0.0" : appVer)"

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 12 / 255, green: 11 / 255, blue: 21 / 255, alpha: 1)
        webView.scrollView.backgroundColor = webView.backgroundColor
        context.coordinator.lastLoadedURL = url
        context.coordinator.lastReloadToken = reloadToken
        webView.load(URLRequest(url: url))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.allowedHost = allowedHost.lowercased()
        context.coordinator.onExternalURL = onExternalURL
        context.coordinator.onLoadError = onLoadError
        context.coordinator.onLoadSuccess = onLoadSuccess

        if context.coordinator.lastLoadedURL != url || context.coordinator.lastReloadToken != reloadToken || webView.url == nil {
            context.coordinator.lastLoadedURL = url
            context.coordinator.lastReloadToken = reloadToken
            webView.load(URLRequest(url: url))
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var allowedHost: String
        var onExternalURL: (URL) -> Void
        var onLoadError: (String) -> Void
        var onLoadSuccess: () -> Void
        var lastLoadedURL: URL?
        var lastReloadToken: UUID?

        init(
            allowedHost: String,
            onExternalURL: @escaping (URL) -> Void,
            onLoadError: @escaping (String) -> Void,
            onLoadSuccess: @escaping () -> Void
        ) {
            self.allowedHost = allowedHost.lowercased()
            self.onExternalURL = onExternalURL
            self.onLoadError = onLoadError
            self.onLoadSuccess = onLoadSuccess
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let target = navigationAction.request.url else {
                decisionHandler(.allow)
                return
            }
            let scheme = (target.scheme ?? "").lowercased()
            let host = (target.host ?? "").lowercased()

            if scheme == "wealth-lens" && host == "server" {
                onExternalURL(target)
                decisionHandler(.cancel)
                return
            }
            if (scheme == "https" || scheme == "http") && (host == allowedHost || host.hasSuffix(".cloudflareaccess.com")) {
                decisionHandler(.allow)
                return
            }
            if scheme == "about" || scheme == "blob" || scheme == "data" {
                decisionHandler(.allow)
                return
            }
            onExternalURL(target)
            decisionHandler(.cancel)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            onLoadSuccess()
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            let nsErr = error as NSError
            if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled { return }
            onLoadError(error.localizedDescription)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            let nsErr = error as NSError
            if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled { return }
            onLoadError(error.localizedDescription)
        }
    }
}
