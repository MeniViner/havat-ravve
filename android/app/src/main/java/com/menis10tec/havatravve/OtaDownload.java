package com.menis10tec.havatravve;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

final class OtaDownload {
    private static final String RELEASES = "https://github.com/MeniViner/havat-ravve/releases/download/";
    private static final Pattern RANGE = Pattern.compile("bytes (\\d+)-(\\d+)/(\\d+)");
    private static final int MAX_EXPANDED = 64 * 1024 * 1024;

    static String channel(String tag) {
        return (BuildConfig.OTA_FIXTURE ? "http://localhost:18764/" : RELEASES) + tag + "/";
    }

    // Only fixed GitHub release origins (and a debug-only local fixture) can supply bytes.
    private static HttpURLConnection open(String raw, long offset) throws IOException {
        URL url = new URL(raw);
        for (int hop = 0; hop <= 5; hop++) {
            String host = url.getHost();
            boolean local = BuildConfig.OTA_FIXTURE && "http".equals(url.getProtocol()) && "localhost".equals(host) && url.getPort() == 18764;
            boolean trusted = "https".equals(url.getProtocol()) && (url.getPort() == -1 || url.getPort() == 443)
                && (host.equals("github.com") || host.equals("release-assets.githubusercontent.com")
                || host.equals("objects.githubusercontent.com") || host.equals("github-releases.githubusercontent.com"));
            if ((!local && !trusted) || url.getUserInfo() != null) throw new IOException("Unexpected OTA origin");
            HttpURLConnection c = (HttpURLConnection) url.openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(8000);
            c.setReadTimeout(20000);
            c.setUseCaches(false);
            c.setRequestProperty("Accept-Encoding", "identity");
            if (offset > 0) c.setRequestProperty("Range", "bytes=" + offset + "-");
            try {
                int status = c.getResponseCode();
                if (status != 301 && status != 302 && status != 303 && status != 307 && status != 308) return c;
                String next = c.getHeaderField("Location");
                if (next == null) throw new IOException("Missing redirect");
                url = new URL(url, next);
            } catch (IOException e) { c.disconnect(); throw e; }
            c.disconnect();
        }
        throw new IOException("Too many release redirects");
    }

    static OtaManifest manifest(String base, boolean shared) throws Exception {
        HttpURLConnection c = open(base + "current.json", 0);
        try {
            if (c.getResponseCode() == 404) return null;
            if (c.getResponseCode() != 200) throw new IOException("Release metadata unavailable");
            try (InputStream in = c.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                copy(in, out, 16 * 1024);
                return OtaManifest.verify(out.toString("UTF-8"), shared);
            }
        } finally { c.disconnect(); }
    }

    static void stage(String base, OtaManifest update, File root) throws Exception {
        // A partial is reusable after a process restart only for this exact signed hash.
        File partial = new File(root, update.digest + ".part");
        String asset = base + "web-" + update.revision + ".zip";
        if (partial.length() != update.size || update.size < 1) download(asset, partial, update);
        if (!digest(partial).equals(update.digest)) {
            delete(partial);
            throw new IOException("OTA checksum mismatch");
        }
        File target = new File(root, "web-" + update.revision);
        File preparing = new File(root, "extracting");
        delete(preparing);
        if (!preparing.mkdir()) throw new IOException("Cannot stage bundle");
        try {
            extract(partial, preparing);
            // An orphan from a crash between rename and committing the pending revision is safe to replace.
            delete(target);
            if (!preparing.renameTo(target)) throw new IOException("Cannot install verified bundle");
            delete(partial);
        } finally { delete(preparing); }
    }

    private static void download(String asset, File partial, OtaManifest update) throws IOException {
        long limit = update.size > 0 ? update.size : OtaManifest.MAX_ZIP;
        if (partial.length() >= limit) delete(partial);
        long offset = partial.length();
        HttpURLConnection c = open(asset, offset);
        try {
            int status = c.getResponseCode();
            if (status == 416 && offset > 0) { delete(partial); throw new IOException("Expired partial download"); }
            if (status != 200 && status != 206) throw new IOException("Release asset unavailable");
            if (status == 200) offset = 0;
            long total = update.size;
            if (status == 206) {
                Matcher range = RANGE.matcher(String.valueOf(c.getHeaderField("Content-Range")));
                if (!range.matches() || Long.parseLong(range.group(1)) != offset) throw new IOException("Invalid resume offset");
                total = Long.parseLong(range.group(3));
                if (total > limit || total <= offset || Long.parseLong(range.group(2)) != total - 1 || (update.size > 0 && total != update.size))
                    throw new IOException("Invalid resume size");
            }
            long header = c.getContentLengthLong();
            if (header >= 0 && (header > limit - offset || (total >= 0 && header != total - offset)))
                throw new IOException("Invalid download size");
            try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(partial, offset > 0)) {
                long length = copy(in, out, limit - offset) + offset;
                if ((total > 0 && total != length) || (header >= 0 && length - offset != header)) throw new IOException("Incomplete download");
            }
        } finally { c.disconnect(); }
    }

    private static long copy(InputStream in, OutputStream out, long remaining) throws IOException {
        byte[] buffer = new byte[32768];
        long count = 0;
        int n;
        while ((n = in.read(buffer)) != -1) {
            if (n > remaining - count) throw new IOException("OTA size limit exceeded");
            out.write(buffer, 0, n);
            count += n;
        }
        return count;
    }

    private static String digest(File file) throws Exception {
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] bytes = new byte[32768];
            int n;
            while ((n = in.read(bytes)) != -1) sha.update(bytes, 0, n);
        }
        StringBuilder value = new StringBuilder(64);
        for (byte b : sha.digest()) value.append(String.format(java.util.Locale.ROOT, "%02x", b & 255));
        return value.toString();
    }

    private static void extract(File zip, File dir) throws IOException {
        long remaining = MAX_EXPANDED;
        Set<String> names = new HashSet<>();
        try (ZipInputStream in = new ZipInputStream(new BufferedInputStream(new FileInputStream(zip)), StandardCharsets.UTF_8)) {
            ZipEntry entry;
            while ((entry = in.getNextEntry()) != null) {
                String name = entry.getName();
                File file = new File(dir, name);
                if (name.length() > 240 || name.contains("\\") || name.startsWith("/") || !names.add(name) || names.size() > 512
                    || !file.getCanonicalPath().startsWith(dir.getCanonicalPath() + File.separator))
                    throw new IOException("Invalid asset path");
                File parent = entry.isDirectory() ? file : file.getParentFile();
                if (!parent.isDirectory() && !parent.mkdirs()) throw new IOException("Cannot create asset directory");
                if (entry.isDirectory()) continue;
                if (!name.matches("(?i).+\\.(?:html|js|mjs|css|json|txt|webmanifest|svg|png|jpe?g|webp|avif|gif|ico|woff2?|ttf|wasm|mp[34]|ogg)"))
                    throw new IOException("Unsupported web asset");
                if (!file.createNewFile()) throw new IOException("Duplicate asset");
                try (OutputStream out = new BufferedOutputStream(new FileOutputStream(file))) { remaining -= copy(in, out, remaining); }
            }
        }
        if (new File(dir, "index.html").length() == 0) throw new IOException("Missing entry page");
    }

    static void delete(File file) {
        File[] files = file.listFiles();
        if (files != null) for (File child : files) delete(child);
        if (file.exists() && !file.delete()) throw new IllegalStateException("Cannot remove OTA file");
    }
}
