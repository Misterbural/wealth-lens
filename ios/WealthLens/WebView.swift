import SwiftUI
import WebKit

/// Embedded WKWebView using WKWebsiteDataStore.default() so Cloudflare Access
/// cookies and local storage persist across launches.
struct WealthLensWebView: UIViewRepresentable {
    let url: URL
    let allowedHost: String
    let onExternalURL: (URL) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(allowedHost: allowedHost, onExternalURL: onExternalURL)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 12 / 255, green: 11 / 255, blue: 21 / 255, alpha: 1)
        webView.scrollView.backgroundColor = webView.backgroundColor
        webView.load(URLRequest(url: url))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        if webView.url == nil {
            webView.load(URLRequest(url: url))
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        let allowedHost: String
        let onExternalURL: (URL) -> Void

        init(allowedHost: String, onExternalURL: @escaping (URL) -> Void) {
            self.allowedHost = allowedHost.lowercased()
            self.onExternalURL = onExternalURL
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

            if scheme == "https" && (host == allowedHost || host.hasSuffix(".cloudflareaccess.com")) {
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
    }
}
