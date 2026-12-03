package com.menis10tec.havatravve;

import android.util.Base64;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;

/** Signed WebView assets. The Play binary owns the issuer, channel and native contract. */
final class OtaManifest {
    static final String CHANNEL = "android-ota-stable";
    static final int MAX_ZIP = 16 * 1024 * 1024;
    final long revision, size;
    final boolean reset;
    final String digest;

    private OtaManifest(long revision, long size, String digest, boolean reset) {
        this.revision = revision;
        this.size = size;
        this.digest = digest;
        this.reset = reset;
    }

    static OtaManifest verify(String envelope, boolean shared) throws Exception {
        JSONObject wrapper = new JSONObject(envelope);
        String payload = wrapper.getString("payload");
        require(payload.length() <= 4096);
        JSONObject signed = new JSONObject(payload);
        require(BuildConfig.APPLICATION_ID.equals(signed.getString("app")));
        long revision = integer(signed, "revision");
        String delegate = null;
        if (wrapper.has("delegation")) {
            require(shared);
            JSONObject delegation = wrapper.getJSONObject("delegation");
            String certificate = delegation.getString("payload");
            require(trusted(certificate, delegation.getString("signature"), true));
            JSONObject cert = new JSONObject(certificate);
            require("ota-signing-key".equals(cert.getString("purpose"))
                && BuildConfig.APPLICATION_ID.equals(cert.getString("app"))
                && CHANNEL.equals(cert.getString("channel"))
                && integer(cert, "fromRevision") <= revision && revision <= integer(cert, "toRevision"));
            delegate = cert.getString("publicKey");
        }
        String signature = wrapper.getString("signature");
        require(delegate == null ? trusted(payload, signature, shared) : verifySignature(payload, signature, delegate));
        if (shared) {
            require(integer(signed, "schema") == 2 && CHANNEL.equals(signed.getString("channel"))
                && BuildConfig.OTA_CONTRACT.equals(signed.getString("contract"))
                && integer(signed, "minNativeBuild") <= BuildConfig.VERSION_CODE
                && (!signed.has("maxNativeBuild") || BuildConfig.VERSION_CODE <= integer(signed, "maxNativeBuild")));
            String action = signed.getString("action");
            if (action.equals("reset")) return new OtaManifest(revision, 0, "", true);
            require(action.equals("install"));
        } else {
            require(!signed.has("schema") && Integer.toString(BuildConfig.VERSION_CODE).equals(signed.get("nativeBuild")));
        }
        String digest = signed.getString("sha256");
        require(digest.matches("[0-9a-f]{64}"));
        long size = shared ? integer(signed, "size") : -1;
        require(size <= MAX_ZIP);
        return new OtaManifest(revision, size, digest, false);
    }

    private static long integer(JSONObject object, String name) throws Exception {
        Object value = object.get(name);
        require(value instanceof Integer || value instanceof Long);
        long number = ((Number) value).longValue();
        require(number >= 1 && number <= 9007199254740991L);
        return number;
    }

    private static boolean trusted(String payload, String signature, boolean allowRecovery) throws Exception {
        return verifySignature(payload, signature, BuildConfig.OTA_ROOT)
            || (allowRecovery && verifySignature(payload, signature, BuildConfig.OTA_RECOVERY));
    }

    private static boolean verifySignature(String payload, String signature, String key) throws Exception {
        Signature rsa = Signature.getInstance("SHA256withRSA");
        rsa.initVerify(KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(Base64.decode(key, Base64.DEFAULT))));
        rsa.update(payload.getBytes(StandardCharsets.UTF_8));
        try { return rsa.verify(Base64.decode(signature, Base64.DEFAULT)); }
        catch (java.security.SignatureException invalidLength) { return false; }
    }

    private static void require(boolean condition) throws GeneralSecurityException {
        if (!condition) throw new GeneralSecurityException("Invalid OTA metadata");
    }
}
