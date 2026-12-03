package com.menis10tec.havatravve;

import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebSettings;
import androidx.appcompat.app.AlertDialog;
import com.getcapacitor.BridgeActivity;

/** Keep the local WebView origin across native and web upgrades so Firebase and offline writes survive. */
public class MainActivity extends BridgeActivity {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private OtaStore updates;
    private long revision, offered = OtaStore.NONE;
    private boolean resumed, restarting, rendered;
    private AlertDialog prompt;
    private final Runnable rollback = () -> {
        if (updates.trial(revision)) restart();
    };

    @Override
    public void onCreate(Bundle state) {
        updates = OtaStore.get(this);
        revision = updates.boot();
        bridgeBuilder.setServerPath(updates.path(revision));
        registerPlugin(AndroidNotificationSettingsPlugin.class);
        registerPlugin(FarmSurveyPlugin.class);
        registerPlugin(FarmUpdatesPlugin.class);
        registerPlugin(FarmSharePlugin.class);
        super.onCreate(state);
        if (bridge != null) {
            WebSettings settings = bridge.getWebView().getSettings();
            settings.setUserAgentString(settings.getUserAgentString() + " HavatRavve/1.0 (+https://havat-ravve.web.app)");
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        resumed = true;
        if (updates.trial(revision)) handler.postDelayed(rollback, 20000);
        showReady();
        updates.check(() -> runOnUiThread(this::showReady));
    }

    @Override
    public void onPause() {
        resumed = false;
        handler.removeCallbacks(rollback);
        super.onPause();
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacks(rollback);
        if (prompt != null) prompt.dismiss();
        super.onDestroy();
    }

    void webReady() {
        if (restarting) return;
        updates.ready(revision);
        rendered = true;
        handler.removeCallbacks(rollback);
        showReady();
    }

    private void restart() {
        if (restarting || isDestroyed() || isFinishing()) return;
        restarting = true;
        recreate();
    }

    private void showReady() {
        long pending = updates.pending();
        if (!resumed || !rendered || restarting || isFinishing() || isDestroyed()) return;
        if (prompt != null && prompt.isShowing() && pending != offered) prompt.dismiss();
        if (pending == OtaStore.NONE || pending == offered) return;
        offered = pending;
        prompt = new AlertDialog.Builder(this)
            .setTitle(pending == 0 ? "שחזור גרסת האפליקציה" : "העדכון מוכן")
            .setMessage(pending == 0 ? "אפשר לחזור לגרסה שהגיעה מ־Google Play. האפליקציה תיפתח מחדש."
                : "אפשר לפתוח את העדכון עכשיו, או להמשיך בעבודה ולהפעיל אותו בפתיחה הבאה.")
            .setPositiveButton("הפעלה מחדש", (dialog, which) -> restart())
            .setNegativeButton("אחר כך", null).show();
    }
}
