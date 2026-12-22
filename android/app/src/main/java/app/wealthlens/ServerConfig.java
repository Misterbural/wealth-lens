package app.wealthlens;

import android.content.Context;
import android.content.SharedPreferences;

import java.net.URI;
import java.util.Locale;

/**
 * Stores and resolves the user's self-hosted Wealth Lens server URL.
 *
 * Resolution order:
 * 1. Runtime URL saved by the user on the first-launch setup screen (universal APK mode).
 * 2. Build-time APP_HOST (when a custom APK was compiled with a fixed host).
 * 3. Empty -> triggers the native server URL setup screen on launch.
 */
public final class ServerConfig {
    private static final String PREFS = "wealth_lens_config";
    private static final String KEY_URL = "server_url";

    private ServerConfig() {}

    /** Normalize user input into a canonical origin (scheme://host[:port]), or null if invalid. */
    public static String normalize(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.isEmpty() || s.contains(" ") || s.contains("\n") || s.contains("\r")) return null;
        if (!s.contains("://")) {
            String lower = s.toLowerCase(Locale.US);
            boolean localHttp = lower.startsWith("localhost")
                    || lower.startsWith("127.")
                    || lower.startsWith("192.168.")
                    || lower.startsWith("10.")
                    || lower.matches("^172\\.(1[6-9]|2\\d|3[01])\\..*");
            s = (localHttp ? "http://" : "https://") + s;
        }
        URI uri;
        try {
            uri = URI.create(s);
        } catch (IllegalArgumentException e) {
            return null;
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.US);
        if (!scheme.equals("https") && !scheme.equals("http")) return null;
        String host = uri.getHost();
        if (host == null || host.trim().isEmpty()) return null;
        int port = uri.getPort();
        StringBuilder out = new StringBuilder();
        out.append(scheme).append("://").append(host.toLowerCase(Locale.US));
        if (port > 0 && !((scheme.equals("https") && port == 443) || (scheme.equals("http") && port == 80))) {
            out.append(':').append(port);
        }
        return out.toString();
    }

    /** Optional build-time host (empty in the universal GitHub Releases APK). */
    public static String buildTimeUrl(Context context) {
        String host = context.getString(R.string.site_host).trim();
        if (host.isEmpty() || host.equalsIgnoreCase("wealth.example.com")) return null;
        return normalize(host);
    }

    public static String savedUrl(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        return normalize(prefs.getString(KEY_URL, null));
    }

    public static String serverUrl(Context context) {
        String saved = savedUrl(context);
        if (saved != null) return saved;
        return buildTimeUrl(context);
    }

    public static boolean isConfigured(Context context) {
        return serverUrl(context) != null;
    }

    public static void save(Context context, String rawUrl) {
        String normalized = normalize(rawUrl);
        if (normalized == null) return;
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_URL, normalized)
                .apply();
    }

    /** True when a link's server (already normalized, null if absent) is not the one the app uses. */
    public static boolean changesServer(String current, String linked) {
        return linked != null && !linked.equals(current);
    }

    public static String hostOf(Context context) {
        String base = serverUrl(context);
        if (base == null) return "";
        try {
            String host = URI.create(base).getHost();
            return host == null ? "" : host.toLowerCase(Locale.US);
        } catch (IllegalArgumentException e) {
            return "";
        }
    }

    public static String appUrl(Context context, String suffix) {
        String base = serverUrl(context);
        if (base == null) return null;
        if (suffix == null || suffix.isEmpty()) return base + "/app";
        return base + (suffix.startsWith("/") ? suffix : "/" + suffix);
    }

    public static String widgetUrl(Context context) {
        String base = serverUrl(context);
        return base == null ? null : base + "/api/widget";
    }

    public static String healthUrl(String normalizedBase) {
        return normalizedBase + "/healthz";
    }
}
