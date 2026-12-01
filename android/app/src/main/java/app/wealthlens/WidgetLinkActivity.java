package app.wealthlens;

import android.app.Activity;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Toast;

/**
 * Widget pairing activity: triggered by wealth-lens-widget://link?k=... (or legacy scheme)
 * from Settings -> Mobile widget. Saves the widget key, triggers an immediate refresh, and closes.
 */
public class WidgetLinkActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Uri data = getIntent() != null ? getIntent().getData() : null;
        String key = data != null ? data.getQueryParameter("k") : null;
        String server = data != null ? data.getQueryParameter("s") : null;
        if (server != null && !server.trim().isEmpty()) {
            ServerConfig.save(this, server);
        }
        if (key != null && key.matches("[A-Za-z0-9_-]{16,128}")) {
            getSharedPreferences(TodayWidget.PREFS, MODE_PRIVATE)
                    .edit()
                    .putString(TodayWidget.KEY, key)
                    .remove(TodayWidget.LAST)
                    .apply();
            TodayWidget.schedule(this);
            TodayWidget.requestUpdate(this);
            Toast.makeText(this, R.string.widget_paired_toast, Toast.LENGTH_SHORT).show();
        } else {
            Toast.makeText(this, R.string.widget_invalid_link_toast, Toast.LENGTH_SHORT).show();
        }
        finish();
    }
}
