package app.wealthlens;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * Wealth Lens Android app: loads https://<APP_HOST>/app in an embedded Android System WebView.
 *
 * - Cloudflare Access: authentication pages stay inside the WebView with persistent cookies.
 * - Offline mode: the web app's service worker caches the shell and latest data.
 * - External links open in the default browser; wealth-lens-widget:// pairs the Today widget.
 */
public class AppLauncherActivity extends Activity {
    private static final int FILE_PICKER_REQUEST = 1;

    private WebView web;
    private String site;
    private ValueCallback<Uri[]> pendingFileCallback;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        site = getString(R.string.site_host);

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

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, true);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return openExternally(request.getUrl());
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
        web.loadUrl(requestedUrl(getIntent()));
    }

    private String requestedUrl(Intent intent) {
        Uri data = intent != null ? intent.getData() : null;
        if (data != null && "https".equals(data.getScheme()) && site.equalsIgnoreCase(data.getHost())
                && data.getPath() != null && data.getPath().startsWith("/app")) {
            return data.toString();
        }
        return "https://" + site + "/app";
    }

    private boolean openExternally(Uri url) {
        String scheme = url.getScheme() == null ? "" : url.getScheme().toLowerCase();
        String host = url.getHost() == null ? "" : url.getHost().toLowerCase();
        if (scheme.equals("https") && (host.equals(site.toLowerCase()) || host.endsWith(".cloudflareaccess.com"))) {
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
        if (intent != null && intent.getData() != null) web.loadUrl(requestedUrl(intent));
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
        if (web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onPause() {
        web.onPause();
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.setVisibility(View.GONE);
            web.destroy();
        }
        super.onDestroy();
    }
}
