package io.github.novatv;

import android.content.Context;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** window.NovaAndroid: network, storage and native tab views for the NOVA host. */
final class NovaBridge {
    private static final int MAX_BODY = 6 * 1024 * 1024;
    private static String userAgent;

    private final MainActivity activity;
    private final ExecutorService network = Executors.newFixedThreadPool(6);
    private final File dataDir;

    NovaBridge(MainActivity activity) {
        this.activity = activity;
        this.dataDir = new File(activity.getFilesDir(), "nova");
        //noinspection ResultOfMethodCallIgnored
        dataDir.mkdirs();
    }

    /** Chrome-like user agent without the WebView ("wv") marker. */
    static synchronized String browserUserAgent(Context context) {
        if (userAgent == null) {
            String ua;
            try { ua = WebSettings.getDefaultUserAgent(context); } catch (Exception e) { ua = System.getProperty("http.agent", "Mozilla/5.0"); }
            userAgent = ua.replace("; wv)", ")").replaceAll("Version/\\d+\\.\\d+ ", "");
        }
        return userAgent;
    }

    @JavascriptInterface
    public void http(String id, String requestJson) {
        network.execute(() -> {
            MainActivity.Json result = new MainActivity.Json();
            HttpURLConnection connection = null;
            try {
                JSONObject request = new JSONObject(requestJson);
                URL url = new URL(request.getString("url"));
                String protocol = url.getProtocol();
                if (!"https".equals(protocol) && !"http".equals(protocol)) throw new IllegalArgumentException("Unsupported URL");
                int timeout = request.optInt("timeout", 25000);
                connection = (HttpURLConnection) url.openConnection();
                connection.setInstanceFollowRedirects(true);
                connection.setConnectTimeout(Math.min(timeout, 15000));
                connection.setReadTimeout(timeout);
                connection.setRequestMethod(request.optString("method", "GET"));
                connection.setRequestProperty("User-Agent", browserUserAgent(activity));
                connection.setRequestProperty("Accept-Language", "ru-RU,ru;q=0.9,en;q=0.8");
                JSONObject headers = request.optJSONObject("headers");
                if (headers != null) {
                    for (Iterator<String> it = headers.keys(); it.hasNext(); ) {
                        String name = it.next();
                        connection.setRequestProperty(name, headers.optString(name));
                    }
                }
                String body = request.has("body") ? request.optString("body", null) : null;
                if (body != null) {
                    connection.setDoOutput(true);
                    connection.getOutputStream().write(body.getBytes(StandardCharsets.UTF_8));
                }
                int status = connection.getResponseCode();
                InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
                byte[] bytes = stream == null ? new byte[0] : readAll(stream);
                result.putOpt("status", status).putOpt("url", connection.getURL().toString());
                if (request.optBoolean("binary")) {
                    result.putOpt("base64", true).putOpt("body", Base64.encodeToString(bytes, Base64.NO_WRAP));
                } else {
                    result.putOpt("body", new String(bytes, StandardCharsets.UTF_8));
                }
            } catch (Exception error) {
                result.putOpt("error", "net::" + error.getClass().getSimpleName() + " " + error.getMessage());
            } finally {
                if (connection != null) connection.disconnect();
            }
            activity.toPage("window.__nova&&window.__nova.httpDone(" + JSONObject.quote(id) + "," + JSONObject.quote(result.toString()) + ")");
        });
    }

    private static byte[] readAll(InputStream stream) throws Exception {
        try (InputStream in = stream; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[16384];
            int read, total = 0;
            while ((read = in.read(buffer)) > 0) {
                total += read;
                if (total > MAX_BODY) throw new IllegalStateException("Response too large");
                out.write(buffer, 0, read);
            }
            return out.toByteArray();
        }
    }

    private File file(String name) {
        if (name == null || !name.matches("[A-Za-z0-9._-]{1,64}")) throw new IllegalArgumentException("Bad file name");
        return new File(dataDir, name);
    }

    @JavascriptInterface
    public String readFile(String name) {
        try {
            File f = file(name);
            if (!f.exists()) return null;
            try (FileInputStream in = new FileInputStream(f)) {
                return new String(readAll(in), StandardCharsets.UTF_8);
            }
        } catch (Exception e) {
            return null;
        }
    }

    @JavascriptInterface
    public synchronized boolean writeFile(String name, String content) {
        try {
            File target = file(name);
            File temp = new File(dataDir, name + ".tmp");
            try (FileOutputStream out = new FileOutputStream(temp)) {
                out.write(content.getBytes(StandardCharsets.UTF_8));
                out.getFD().sync();
            }
            return temp.renameTo(target) || (target.delete() && temp.renameTo(target));
        } catch (Exception e) {
            return false;
        }
    }

    @JavascriptInterface
    public String player(String commandJson) {
        final JSONObject command;
        try { command = new JSONObject(commandJson); } catch (Exception e) { return null; }
        activity.main.post(() -> run(command));
        return null;
    }

    private void run(JSONObject c) {
        TabManager tabs = activity.tabs;
        String op = c.optString("op");
        String id = c.optString("id");
        switch (op) {
            case "init":
                tabs.init(c.optString("probe"));
                break;
            case "create":
                tabs.create(id, c.optString("kind", "site"));
                break;
            case "load":
                tabs.load(id, c.optString("url"), c.optString("hostUrl"), c.optString("targetUrl"), c.optString("referer"));
                break;
            case "layout": {
                JSONObject rect = c.optJSONObject("rect");
                String active = c.isNull("active") ? null : c.optString("active", null);
                tabs.layout(active,
                        rect == null ? 0 : (float) rect.optDouble("x"), rect == null ? 0 : (float) rect.optDouble("y"),
                        rect == null ? 1 : (float) rect.optDouble("width"), rect == null ? 1 : (float) rect.optDouble("height"),
                        c.optBoolean("fullscreen"));
                break;
            }
            case "back":
            case "forward":
            case "reload":
                tabs.navigate(id, op);
                break;
            case "destroy":
                tabs.destroy(id);
                break;
            default:
                break;
        }
    }

    @JavascriptInterface
    public void exitApp() {
        activity.main.post(activity::finish);
    }

    @JavascriptInterface
    public void openExternal(String url) {
        if (url != null && (url.startsWith("https://") || url.startsWith("http://"))) activity.main.post(() -> activity.openExternal(url));
    }
}
