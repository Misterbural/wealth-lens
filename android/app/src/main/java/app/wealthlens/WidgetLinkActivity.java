package app.wealthlens;

import android.app.Activity;
import android.app.AlertDialog;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Toast;

/**
 * Widget pairing activity: triggered by wealth-lens-widget://link?k=... (or legacy scheme)
 * from Settings -> Mobile widget. Saves the widget key, triggers an immediate refresh, and closes.
 * Any web page can open such a link, so moving the app to another server needs the user's approval.
 */
public class WidgetLinkActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Uri data = getIntent() != null ? getIntent().getData() : null;
        String key = data != null ? data.getQueryParameter("k") : null;
        String server = data != null ? data.getQueryParameter("s") : null;
        boolean hasServer = server != null && !server.trim().isEmpty();
        String newServer = hasServer ? ServerConfig.normalize(server) : null;
        if (key == null || !key.matches("[A-Za-z0-9_-]{16,128}") || (hasServer && newServer == null)) {
            Toast.makeText(this, R.string.widget_invalid_link_toast, Toast.LENGTH_SHORT).show();
            finish();
            return;
        }
        String current = ServerConfig.serverUrl(this);
        if (ServerConfig.changesServer(current, newServer)) {
            confirmServer(key, current, newServer);
        } else {
            pair(key);
        }
    }

    private void confirmServer(final String key, String current, final String newServer) {
        String message = current == null
                ? getString(R.string.link_server_new, newServer)
                : getString(R.string.link_server_change, current, newServer);
        new AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                .setTitle(R.string.link_server_title)
                .setMessage(message)
                .setPositiveButton(R.string.link_server_confirm, (dialog, which) -> {
                    ServerConfig.save(this, newServer);
                    pair(key);
                })
                .setNegativeButton(R.string.setup_cancel, (dialog, which) -> finish())
                .setOnCancelListener(dialog -> finish())
                .show();
    }

    private void pair(String key) {
        getSharedPreferences(TodayWidget.PREFS, MODE_PRIVATE)
                .edit()
                .putString(TodayWidget.KEY, key)
                .remove(TodayWidget.LAST)
                .apply();
        TodayWidget.schedule(this);
        TodayWidget.requestUpdate(this);
        Toast.makeText(this, R.string.widget_paired_toast, Toast.LENGTH_SHORT).show();
        finish();
    }
}
