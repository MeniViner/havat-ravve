package com.menis10tec.havatravve;

import android.content.Intent;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "FarmShare")
public class FarmSharePlugin extends Plugin {
    @PluginMethod
    public void share(PluginCall call) {
        String text = call.getString("text", "");
        String url = call.getString("url", "");
        String body = text.isEmpty() ? url : url.isEmpty() ? text : text + "\n" + url;
        if (body.isEmpty()) { call.reject("Missing share text"); return; }
        Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT, body).putExtra(Intent.EXTRA_SUBJECT, call.getString("title", ""));
        try { getActivity().startActivity(Intent.createChooser(send, null)); call.resolve(); }
        catch (android.content.ActivityNotFoundException e) { call.reject("Sharing unavailable"); }
    }
}
