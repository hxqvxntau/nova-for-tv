package io.github.novatv;

import android.content.res.AssetManager;
import android.net.Uri;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Lightweight network ad blocker for the player views.
 * The desktop app runs the full Adblock Plus engine; here we use the host
 * rules ("||domain^") from the same EasyList / RuAdList / NOVA lists, which
 * cover ad networks, plus NOVA's own VAST path rules.
 */
final class AdBlock {
    private static final String[] LISTS = {"kadr.txt", "ruadlist.txt", "easylist.txt", "easyprivacy.txt"};
    private static final Set<String> SAFE_OPTIONS = new HashSet<>();
    static {
        for (String option : new String[]{"third-party", "3p", "script", "subdocument", "popup", "xmlhttprequest", "image", "ping", "important", "all"}) SAFE_OPTIONS.add(option);
    }

    private final Set<String> blocked = new HashSet<>();
    private final Set<String> allowed = new HashSet<>();
    private final List<String> paths = new ArrayList<>();
    private volatile boolean ready = false;

    void load(AssetManager assets) {
        for (String list : LISTS) {
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(assets.open("filters/" + list), StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) parse(line.trim(), list.equals("kadr.txt"));
            } catch (Exception ignored) {
            }
        }
        blocked.removeAll(allowed);
        ready = true;
    }

    private void parse(String line, boolean own) {
        if (line.isEmpty() || line.startsWith("!") || line.startsWith("[") || line.contains("#")) return;
        boolean exception = line.startsWith("@@");
        if (exception) line = line.substring(2);
        if (own && line.startsWith("/vast")) {
            int options = line.indexOf('$');
            paths.add(options > 0 ? line.substring(0, options) : line);
            return;
        }
        if (!line.startsWith("||")) return;
        String rule = line.substring(2);
        String options = "";
        int dollar = rule.indexOf('$');
        if (dollar >= 0) { options = rule.substring(dollar + 1); rule = rule.substring(0, dollar); }
        if (!rule.endsWith("^") && !rule.endsWith("^|")) return;
        rule = rule.replace("^|", "").replace("^", "");
        if (rule.isEmpty() || rule.contains("*") || rule.contains("/") || !rule.contains(".")) return;
        if (!options.isEmpty()) {
            for (String option : options.split(",")) {
                if (!SAFE_OPTIONS.contains(option.trim().toLowerCase())) return;
            }
        }
        (exception ? allowed : blocked).add(rule.toLowerCase());
    }

    boolean shouldBlock(Uri url, boolean mainFrame) {
        if (!ready || mainFrame || url == null) return false;
        String scheme = url.getScheme();
        if (!"http".equals(scheme) && !"https".equals(scheme)) return false;
        String host = url.getHost();
        if (host == null) return false;
        host = host.toLowerCase();
        while (true) {
            if (allowed.contains(host)) return false;
            if (blocked.contains(host)) return true;
            int dot = host.indexOf('.');
            if (dot < 0 || host.indexOf('.', dot + 1) < 0) break;
            host = host.substring(dot + 1);
        }
        String path = url.getPath();
        if (path != null) for (String rule : paths) if (path.contains(rule)) return true;
        return false;
    }
}
