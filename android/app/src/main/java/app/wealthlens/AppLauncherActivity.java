package app.wealthlens;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;

import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;

/**
 * Universal Wealth Lens Android app:
 * - On first launch (when no server URL is stored and no build-time APP_HOST was baked in),
 *   prompts the user for their self-hosted server URL, validates /healthz, and saves it locally.
 * - Opens <serverUrl>/app inside an embedded Android System WebView (persistent cookies for both
 *   built-in Wealth Lens password auth and Cloudflare Access, plus offline Service Worker support).
 * - Intercepts wealth-lens://server to switch server URL anytime, and wealth-lens-widget:// to pair
 *   the Today home-screen widget.
 */
public class AppLauncherActivity extends Activity {
    private static final int FILE_PICKER_REQUEST = 1;

    private WebView web;
    private ValueCallback<Uri[]> pendingFileCallback;
    private boolean showingSetup = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (isServerSettingsIntent(getIntent()) || !ServerConfig.isConfigured(this)) {
            showServerSetup(ServerConfig.isConfigured(this));
            return;
        }
        showWebView(savedInstanceState, requestedUrl(getIntent()));
    }

    private boolean isServerSettingsIntent(Intent intent) {
        Uri data = intent != null ? intent.getData() : null;
        return data != null && "wealth-lens".equalsIgnoreCase(data.getScheme()) && "server".equalsIgnoreCase(data.getHost());
    }

    private void showServerSetup(boolean allowCancel) {
        showingSetup = true;
        WebView oldWeb = web;
        web = null;
        setContentView(R.layout.activity_server_setup);
        if (oldWeb != null) {
            oldWeb.stopLoading();
            oldWeb.destroy();
        }

        final EditText input = findViewById(R.id.setup_url_input);
        final TextView errorView = findViewById(R.id.setup_error);
        final Button connectBtn = findViewById(R.id.setup_connect_btn);
        final Button forceBtn = findViewById(R.id.setup_force_btn);
        final Button cancelBtn = findViewById(R.id.setup_cancel_btn);

        String existing = ServerConfig.serverUrl(this);
        if (existing != null) input.setText(existing);

        if (allowCancel && existing != null) {
            cancelBtn.setVisibility(View.VISIBLE);
            cancelBtn.setOnClickListener(v -> showWebView(null, ServerConfig.appUrl(this, "/app")));
        }

        Runnable submit = () -> {
            String normalized = ServerConfig.normalize(input.getText().toString());
            if (normalized == null) {
                errorView.setText(R.string.setup_invalid_url);
                errorView.setVisibility(View.VISIBLE);
                forceBtn.setVisibility(View.GONE);
                return;
            }
            errorView.setVisibility(View.GONE);
            forceBtn.setVisibility(View.GONE);
            connectBtn.setEnabled(false);
            connectBtn.setText(R.string.setup_checking);

            probeServer(normalized, (ok, reason) -> runOnUiThread(() -> {
                if (isFinishing()) return;
                connectBtn.setEnabled(true);
                connectBtn.setText(R.string.setup_connect);
                if (ok) {
                    applyServerAndOpen(normalized);
                } else {
                    errorView.setText(getString(R.string.setup_unreachable, normalized, reason));
                    errorView.setVisibility(View.VISIBLE);
                    forceBtn.setVisibility(View.VISIBLE);
                    forceBtn.setOnClickListener(v -> applyServerAndOpen(normalized));
                }
            }));
        };

        connectBtn.setOnClickListener(v -> submit.run());
        input.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE
                    || (event != null && event.getKeyCode() == KeyEvent.KEYCODE_ENTER && event.getAction() == KeyEvent.ACTION_DOWN)) {
                submit.run();
                return true;
            }
            return false;
        });
    }

    private void applyServerAndOpen(String normalizedUrl) {
        ServerConfig.save(this, normalizedUrl);
        TodayWidget.requestUpdate(this);
        showWebView(null, ServerConfig.appUrl(this, "/app"));
    }

    private interface ProbeCallback {
        void done(boolean ok, String reason);
    }

    private static void probeServer(final String normalizedBase, final ProbeCallback cb) {
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(ServerConfig.healthUrl(normalizedBase)).openConnection();
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(6000);
                conn.setInstanceFollowRedirects(false);
                conn.setRequestProperty("Accept", "application/json");
                int code = conn.getResponseCode();
                String loc = String.valueOf(conn.getHeaderField("Location")).toLowerCase(Locale.US);
                // HTTP 200 on /healthz, or redirect to Cloudflare Access / SSO login -> server is reachable.
                if (code == 200 || ((code == 302 || code == 303 || code == 401 || code == 403)
                        && (loc.contains("cloudflareaccess.com") || loc.contains("/login")))) {
                    cb.done(true, "ok");
                } else {
                    cb.done(false, "HTTP " + code);
                }
            } catch (Exception e) {
                String msg = e.getMessage();
                cb.done(false, msg != null && !msg.isEmpty() ? msg : e.getClass().getSimpleName());
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void showWebView(Bundle savedInstanceState, String initialUrl) {
        showingSetup = false;
        web = new WebView(this);
        web.setBackgroundColor(0xFF0C0B15);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportMultipleWindows(false);
        String ua = s.getUserAgentString();
        if (ua != null && !ua.contains("WealthLensApp/")) {
            String appVer = "1.0.0";
            try {
                String vn = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                if (vn != null && !vn.trim().isEmpty()) appVer = vn.trim();
            } catch (Exception ignored) {
                // Keep default version string if PackageManager lookup fails.
            }
            s.setUserAgentString(ua + " WealthLensApp/" + appVer);
        }

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, true);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleNavigation(request.getUrl());
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (Build.VERSION.SDK_INT >= 23 && !request.isForMainFrame()) return;
                String failing = request.getUrl() != null ? request.getUrl().toString() : "";
                String desc = Build.VERSION.SDK_INT >= 23 && error != null && error.getDescription() != null
                        ? error.getDescription().toString() : "Network error";
                showOfflineError(view, failing, desc);
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingFileCallback != null) pendingFileCallback.onReceiveValue(null);
                pendingFileCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), FILE_PICKER_REQUEST);
                    return true;
                } catch (ActivityNotFoundException e) {
                    pendingFileCallback = null;
                    return false;
                }
            }
        });

        if (savedInstanceState != null && web.restoreState(savedInstanceState) != null) return;
        web.loadUrl(initialUrl != null ? initialUrl : ServerConfig.appUrl(this, "/app"));
    }

    private void showOfflineError(WebView view, String failingUrl, String reason) {
        String current = ServerConfig.serverUrl(this);
        String html = "<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0c0b15;color:#f1f2f8;font-family:system-ui,sans-serif;padding:24px;box-sizing:border-box}"
                + ".c{width:100%;max-width:380px;background:#151424;border:1px solid #2e2d45;border-radius:16px;padding:22px}"
                + "h1{margin:0 0 8px;font-size:19px}p{margin:0 0 16px;color:#9a9eb8;font-size:14px;line-height:1.45;word-break:break-word}"
                + "a{display:block;text-align:center;padding:12px;border-radius:10px;text-decoration:none;font-weight:600;margin-top:10px}"
                + ".p{background:linear-gradient(90deg,#818cf8,#f1c086);color:#11101c}.s{border:1px solid #3b3a57;color:#e5e7f2}</style></head><body>"
                + "<div class='c'><h1>Wealth Lens</h1><p>" + escapeHtml(current != null ? current : failingUrl)
                + "<br><small>" + escapeHtml(reason) + "</small></p>"
                + "<a class='p' href='" + escapeHtml(ServerConfig.appUrl(this, "/app")) + "'>" + escapeHtml(getString(R.string.error_retry)) + "</a>"
                + "<a class='s' href='wealth-lens://server'>" + escapeHtml(getString(R.string.error_change_server)) + "</a>"
                + "</div></body></html>";
        view.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    private static String escapeHtml(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("'", "&#39;").replace("\"", "&quot;");
    }

    private String requestedUrl(Intent intent) {
        String host = ServerConfig.hostOf(this);
        Uri data = intent != null ? intent.getData() : null;
        if (data != null && ("https".equalsIgnoreCase(data.getScheme()) || "http".equalsIgnoreCase(data.getScheme()))
                && host.equalsIgnoreCase(data.getHost())
                && data.getPath() != null && data.getPath().startsWith("/app")) {
            return data.toString();
        }
        return ServerConfig.appUrl(this, "/app");
    }

    private boolean handleNavigation(Uri url) {
        if (url == null) return false;
        String scheme = url.getScheme() == null ? "" : url.getScheme().toLowerCase(Locale.US);
        String host = url.getHost() == null ? "" : url.getHost().toLowerCase(Locale.US);
        String configuredHost = ServerConfig.hostOf(this);

        if (scheme.equals("wealth-lens") && host.equals("server")) {
            runOnUiThread(() -> showServerSetup(true));
            return true;
        }
        if ((scheme.equals("https") || scheme.equals("http"))
                && (host.equals(configuredHost) || host.endsWith(".cloudflareaccess.com"))) {
            return false;
        }
        if (scheme.equals("http") || scheme.equals("https")
                || scheme.equals("wealth-lens-widget") || scheme.equals("patrimoine-widget")
                || scheme.equals("mailto") || scheme.equals("tel") || scheme.equals("intent")) {
            try {
                Intent i;
                if (scheme.equals("intent")) {
                    i = Intent.parseUri(url.toString(), Intent.URI_INTENT_SCHEME);
                    i.addCategory(Intent.CATEGORY_BROWSABLE);
                    i.setComponent(null);
                    i.setSelector(null);
                } else {
                    i = new Intent(Intent.ACTION_VIEW, url);
                }
                startActivity(i);
            } catch (Exception ignored) {
                // No handler installed for this link.
            }
        }
        return true;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (isServerSettingsIntent(intent)) {
            showServerSetup(ServerConfig.isConfigured(this));
            return;
        }
        if (!ServerConfig.isConfigured(this)) {
            showServerSetup(false);
            return;
        }
        if (showingSetup || web == null) {
            showWebView(null, requestedUrl(intent));
        } else if (intent != null && intent.getData() != null) {
            web.loadUrl(requestedUrl(intent));
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != FILE_PICKER_REQUEST || pendingFileCallback == null) return;
        pendingFileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
        pendingFileCallback = null;
    }

    @Override
    public void onBackPressed() {
        if (showingSetup) {
            if (ServerConfig.isConfigured(this)) showWebView(null, ServerConfig.appUrl(this, "/app"));
            else moveTaskToBack(true);
            return;
        }
        if (web != null && web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override
    protected void onPause() {
        if (web != null) web.onPause();
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (web != null) web.saveState(outState);
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.setVisibility(View.GONE);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
