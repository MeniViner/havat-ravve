package com.menis10tec.havatravve;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** JS can acknowledge its first render. Release URLs, trust and activation are owned by Android. */
@CapacitorPlugin(name = "FarmUpdates")
public class FarmUpdatesPlugin extends Plugin {
    @PluginMethod
    public void ready(PluginCall call) {
        MainActivity activity = (MainActivity) getActivity();
        activity.runOnUiThread(() -> {
            if (!activity.isDestroyed() && !activity.isFinishing()) activity.webReady();
            call.resolve();
        });
    }
}
