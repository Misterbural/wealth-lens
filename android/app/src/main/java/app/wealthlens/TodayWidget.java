package app.wealthlens;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * "Today" home-screen widget: displays daily % changes for quoted holdings (ETFs, crypto),
 * never euro amounts. Fetches /api/widget with X-Widget-Key paired via WidgetLinkActivity.
 * Refreshes every 15 minutes (non-wakeup alarm) or on manual tap of ↻.
 */
public class TodayWidget extends AppWidgetProvider {
    static final String ACTION_REFRESH = "app.wealthlens.WIDGET_REFRESH";
    static final String PREFS = "widget";
    static final String KEY = "key";
    static final String LAST = "last";
    static final long PERIOD = 15 * 60 * 1000L;

    private static final int[] ROWS = {R.id.r1, R.id.r2, R.id.r3, R.id.r4};
    private static final int[] CELLS = {R.id.c1, R.id.c2, R.id.c3, R.id.c4, R.id.c5, R.id.c6, R.id.c7, R.id.c8};
    private static final int[] NAMES = {R.id.n1, R.id.n2, R.id.n3, R.id.n4, R.id.n5, R.id.n6, R.id.n7, R.id.n8};
    private static final int[] VALUES = {R.id.v1, R.id.v2, R.id.v3, R.id.v4, R.id.v5, R.id.v6, R.id.v7, R.id.v8};
    private static final int GREEN = Color.parseColor("#26C997");
    private static final int RED = Color.parseColor("#EF6368");
    private static final int GREY = Color.parseColor("#8387A3");
    private static final int WHITE = Color.parseColor("#F1F2F8");

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        schedule(context);
        refresh(context, goAsync());
    }

    @Override
    public void onEnabled(Context context) {
        schedule(context);
    }

    @Override
    public void onDisabled(Context context) {
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarms != null) alarms.cancel(refreshIntent(context));
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (ACTION_REFRESH.equals(intent.getAction())) {
            if (intent.getBooleanExtra("manual", false)) {
                showStatus(context, context.getString(R.string.widget_updating));
            }
            refresh(context, goAsync());
        }
    }

    static int flags() {
        return PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
    }

    static PendingIntent refreshIntent(Context context) {
        Intent i = new Intent(context, TodayWidget.class).setAction(ACTION_REFRESH);
        return PendingIntent.getBroadcast(context, 0, i, flags());
    }

    static void schedule(Context context) {
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarms == null) return;
        alarms.setInexactRepeating(AlarmManager.ELAPSED_REALTIME, SystemClock.elapsedRealtime() + PERIOD, PERIOD, refreshIntent(context));
    }

    static void requestUpdate(Context context) {
        context.sendBroadcast(new Intent(context, TodayWidget.class).setAction(ACTION_REFRESH));
    }

    static void refresh(final Context context, final PendingResult pending) {
        new Thread(() -> {
            try {
                update(context);
            } catch (Exception ignored) {
                // Keep last rendered values on unexpected error.
            } finally {
                if (pending != null) pending.finish();
            }
        }).start();
    }

    private static String readAll(InputStream in) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        return out.toString("UTF-8");
    }

    private static void update(Context context) {
        String widgetEndpoint = ServerConfig.widgetUrl(context);
        if (widgetEndpoint == null) {
            render(context, null, context.getString(R.string.widget_no_server));
            return;
        }
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String key = prefs.getString(KEY, null);
        if (key == null) {
            render(context, null, context.getString(R.string.widget_tap_to_pair));
            return;
        }
        String error = null;
        JSONObject data = null;
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(widgetEndpoint).openConnection();
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(9000);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("X-Widget-Key", key);
            conn.setRequestProperty("Accept", "application/json");
            int code = conn.getResponseCode();
            String type = String.valueOf(conn.getContentType());
            if (code == 401) error = context.getString(R.string.widget_key_rejected);
            else if ((code >= 300 && code < 400) || !type.contains("json")) error = context.getString(R.string.widget_auth_blocked);
            else if (code != 200) error = context.getString(R.string.widget_error_code, code);
            else {
                data = new JSONObject(readAll(conn.getInputStream()));
                prefs.edit().putString(LAST, data.toString()).apply();
            }
        } catch (Exception e) {
            error = context.getString(R.string.widget_offline);
        } finally {
            if (conn != null) conn.disconnect();
        }
        if (data == null) {
            try {
                String last = prefs.getString(LAST, null);
                if (last != null) data = new JSONObject(last);
            } catch (Exception ignored) {
                data = null;
            }
        }
        String time = new SimpleDateFormat("HH:mm", Locale.getDefault()).format(new Date());
        render(context, data, error == null ? context.getString(R.string.widget_updated_at, time) : error);
    }

    private static String signed(double v) {
        String s = String.format(Locale.getDefault(), "%.2f%%", Math.abs(v));
        return (v > 0.004 ? "+" : v < -0.004 ? "−" : "") + s;
    }

    private static int color(double v) {
        return v > 0.004 ? GREEN : v < -0.004 ? RED : WHITE;
    }

    private static void showStatus(Context context, String status) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_today);
        views.setTextViewText(R.id.time, status);
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        manager.partiallyUpdateAppWidget(manager.getAppWidgetIds(new ComponentName(context, TodayWidget.class)), views);
    }

    private static void render(Context context, JSONObject data, String status) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_today);
        views.setTextViewText(R.id.time, status);
        boolean linked = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) != null;
        JSONArray lines = data != null ? data.optJSONArray("lines") : null;
        int count = lines != null ? Math.min(lines.length(), CELLS.length) : 0;
        if (data != null && !data.isNull("total")) {
            double total = data.optDouble("total", 0);
            views.setTextViewText(R.id.total, signed(total));
            views.setTextColor(R.id.total, color(total));
            views.setTextViewText(R.id.caption, context.getString(R.string.widget_caption));
        } else {
            views.setTextViewText(R.id.total, "—");
            views.setTextColor(R.id.total, GREY);
            views.setTextViewText(R.id.caption, linked ? context.getString(R.string.widget_no_quoted) : context.getString(R.string.widget_settings_hint));
        }
        for (int i = 0; i < CELLS.length; i++) {
            JSONObject line = i < count ? lines.optJSONObject(i) : null;
            if (line == null) {
                views.setViewVisibility(CELLS[i], View.INVISIBLE);
                continue;
            }
            double change = line.optDouble("change", 0);
            views.setViewVisibility(CELLS[i], View.VISIBLE);
            views.setTextViewText(NAMES[i], line.optString("name", ""));
            views.setTextViewText(VALUES[i], signed(change));
            views.setTextColor(VALUES[i], color(change));
        }
        for (int r = 0; r < ROWS.length; r++) views.setViewVisibility(ROWS[r], r * 2 < count ? View.VISIBLE : View.GONE);

        String url = ServerConfig.appUrl(context, linked ? "/app#portefeuille/perf" : "/app#reglages");
        Intent open = url != null
                ? new Intent(Intent.ACTION_VIEW, Uri.parse(url)).setClass(context, AppLauncherActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                : new Intent(context, AppLauncherActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        views.setOnClickPendingIntent(R.id.root, PendingIntent.getActivity(context, 1, open, flags()));
        Intent manual = new Intent(context, TodayWidget.class).setAction(ACTION_REFRESH).putExtra("manual", true);
        views.setOnClickPendingIntent(R.id.refresh, PendingIntent.getBroadcast(context, 2, manual, flags()));

        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        manager.updateAppWidget(new ComponentName(context, TodayWidget.class), views);
    }
}
