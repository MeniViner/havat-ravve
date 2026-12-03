package com.menis10tec.havatravve;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.util.Log;
import com.getcapacitor.ServerPath;
import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** The candidate is persisted before the first WebView instruction runs. Only a rendered app can promote it. */
final class OtaStore {
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private static OtaStore instance;
    private final SharedPreferences state;
    private final File root;
    private boolean checking;
    private long lastCheck = -1;
    static final long NONE = -1;

    static synchronized OtaStore get(Context context) {
        if (instance == null) instance = new OtaStore(context.getApplicationContext());
        return instance;
    }

    private OtaStore(Context context) {
        String id = "farm-ota-" + BuildConfig.VERSION_CODE;
        state = context.getSharedPreferences(id, Context.MODE_PRIVATE);
        root = new File(context.getNoBackupFilesDir(), id);
        if (!root.isDirectory()) root.mkdirs();
    }

    private long read(String key, long fallback) { return state.getLong(key, fallback); }
    private static void save(SharedPreferences.Editor edit) {
        if (!edit.commit()) throw new IllegalStateException("Cannot persist OTA state");
    }
    synchronized long boot() {
        long confirmed = read("confirmed", 0);
        if (confirmed != 0 && !valid(confirmed)) confirmed = 0;
        long pending = pending();
        SharedPreferences.Editor edit = state.edit().remove("trial").remove("pending").putLong("confirmed", confirmed);
        if (pending == 0) confirmed = 0;
        if (pending > 0 && valid(pending)) {
            save(edit.putLong("trial", pending));
            return pending;
        }
        // A surviving trial marker means its previous process died before the ready signal.
        save(edit.putLong("confirmed", confirmed));
        return confirmed;
    }

    private boolean valid(long revision) { return new File(root, "web-" + revision + "/index.html").isFile(); }
    synchronized long pending() { return read("pending", NONE); }
    synchronized boolean trial(long revision) { return revision > 0 && read("trial", NONE) == revision; }
    synchronized void ready(long revision) {
        if (trial(revision)) save(state.edit().putLong("confirmed", revision).remove("trial"));
        IO.execute(this::tidyBundles);
    }
    private synchronized void tidyBundles() {
        File[] versions = root.listFiles((dir, name) -> name.matches("web-[0-9]+"));
        if (versions == null) return;
        for (File dir : versions) {
            long n = Long.parseLong(dir.getName().substring(4));
            if (n != read("confirmed", 0) && n != pending() && !trial(n)) OtaDownload.delete(dir);
        }
    }
    ServerPath path(long revision) {
        return revision == 0 ? new ServerPath(ServerPath.PathType.ASSET_PATH, "public")
            : new ServerPath(ServerPath.PathType.BASE_PATH, new File(root, "web-" + revision).getAbsolutePath());
    }

    synchronized void check(Runnable finished) {
        long now = SystemClock.elapsedRealtime();
        if (checking || (lastCheck >= 0 && now - lastCheck < (BuildConfig.OTA_FIXTURE ? 0 : 300000))) return;
        checking = true;
        lastCheck = now;
        IO.execute(() -> {
            try {
                String base = OtaDownload.channel(OtaManifest.CHANNEL);
                OtaManifest update = OtaDownload.manifest(base, true);
                if (update == null) {
                    base = OtaDownload.channel("android-ota-" + BuildConfig.VERSION_CODE);
                    update = OtaDownload.manifest(base, false);
                }
                if (update == null || update.revision <= read("seen", 0)) return;
                if (!update.reset) {
                    File[] stale = root.listFiles((dir, name) -> name.endsWith(".part"));
                    if (stale != null) for (File part : stale) {
                        if (!part.getName().equals(update.digest + ".part")) OtaDownload.delete(part);
                    }
                    OtaDownload.stage(base, update, root);
                }
                synchronized (this) {
                    SharedPreferences.Editor edit = state.edit().putLong("seen", update.revision);
                    if (update.reset && read("confirmed", 0) == 0 && read("trial", NONE) == NONE) edit.remove("pending");
                    else edit.putLong("pending", update.reset ? 0 : update.revision);
                    save(edit);
                }
                tidyBundles();
            } catch (Exception e) {
                // Keep the active assets and a resumable partial on transient failures.
                Log.w("FarmUpdates", "Update unavailable: " + e.getClass().getSimpleName());
            } finally {
                synchronized (this) { checking = false; }
                finished.run();
            }
        });
    }
}
