package io.github.novatv;

import android.annotation.SuppressLint;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Message;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Native WebViews for NOVA's tabs (player, trailer, saved sites). They float
 * above the interface at the rectangle NOVA reserves (".remote-slot"), or
 * fill the screen in fullscreen mode — like WebContentsView on desktop.
 */
final class TabManager {
    private final MainActivity activity;
    private final Map<String, Tab> tabs = new LinkedHashMap<>();
    private String activeId;
    private boolean fullscreen;
    private String probeScript = "";

    static final class Tab {
        String id, kind, hostUrl = "", targetUrl = "";
        WebView view;
        int blockedPending;
        final Map<String, JavaScriptReplyProxy> frames = new HashMap<>();
    }

    TabManager(MainActivity activity) {
        this.activity = activity;
    }

    void init(String probe) {
        probeScript = buildFrameScript(probe);
    }

    boolean isFullscreen() { return fullscreen && activeId != null && tabs.containsKey(activeId); }

    boolean activeIsPlayer() {
        Tab tab = tabs.get(activeId);
        return tab != null && ("player".equals(tab.kind) || "trailer".equals(tab.kind));
    }

    /** Script injected into every frame of a player tab: video facts + remote navigation (assets/frame-nav.js). */
    private String buildFrameScript(String probe) {
        try (java.io.InputStream in = activity.getAssets().open("frame-nav.js")) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
            return out.toString("UTF-8").replace("__NOVA_PROBE__", probe);
        } catch (Exception e) {
            return "";
        }
    }

    /** Remote drives the provider's own controls (entered with Up in fullscreen). */
    private boolean controlsMode;

    boolean inControlsMode() { return controlsMode && isFullscreen(); }

    void enterControls() {
        controlsMode = true;
        Tab tab = tabs.get(activeId);
        if (tab != null) hover(tab);
        activity.main.postDelayed(() -> { if (controlsMode) command("nav:enter"); }, 250);
    }

    void navigate(String direction) {
        Tab tab = tabs.get(activeId);
        if (tab != null) hover(tab);
        command("nav:" + direction);
    }

    private int hoverStep;

    /** A real mouse move over the video: providers show their auto-hidden controls. */
    private void hover(Tab tab) {
        WebView v = tab.view;
        if (v == null || v.getWidth() == 0) return;
        float x = v.getWidth() * 0.5f + (hoverStep++ % 2 == 0 ? 3 : -3);
        float y = v.getHeight() * 0.55f;
        long now = android.os.SystemClock.uptimeMillis();
        android.view.MotionEvent.PointerProperties[] props = { new android.view.MotionEvent.PointerProperties() };
        props[0].id = 0;
        props[0].toolType = android.view.MotionEvent.TOOL_TYPE_MOUSE;
        android.view.MotionEvent.PointerCoords[] coords = { new android.view.MotionEvent.PointerCoords() };
        coords[0].x = x;
        coords[0].y = y;
        for (int action : new int[]{android.view.MotionEvent.ACTION_HOVER_ENTER, android.view.MotionEvent.ACTION_HOVER_MOVE}) {
            android.view.MotionEvent event = android.view.MotionEvent.obtain(now, now, action, 1, props, coords,
                    0, 0, 1f, 1f, 0, 0, android.view.InputDevice.SOURCE_MOUSE, 0);
            v.dispatchGenericMotionEvent(event);
            event.recycle();
        }
    }

    /** A real tap at page CSS coordinates (x, y) of a page whose viewport is `width` CSS px wide. */
    private void tap(Tab tab, double x, double y, double width) {
        WebView v = tab.view;
        if (v == null || v.getWidth() == 0 || !(width > 0)) return;
        float scale = (float) (v.getWidth() / width);
        float px = (float) (x * scale), py = (float) (y * scale);
        long now = android.os.SystemClock.uptimeMillis();
        android.view.MotionEvent downEvent = android.view.MotionEvent.obtain(now, now, android.view.MotionEvent.ACTION_DOWN, px, py, 0);
        downEvent.setSource(android.view.InputDevice.SOURCE_TOUCHSCREEN);
        v.dispatchTouchEvent(downEvent);
        downEvent.recycle();
        android.view.MotionEvent upEvent = android.view.MotionEvent.obtain(now, now + 60, android.view.MotionEvent.ACTION_UP, px, py, 0);
        upEvent.setSource(android.view.InputDevice.SOURCE_TOUCHSCREEN);
        v.dispatchTouchEvent(upEvent);
        upEvent.recycle();
    }

    void exitControls() { if (controlsMode) { controlsMode = false; command("nav:exit"); } }

    @SuppressLint({"SetJavaScriptEnabled", "RequiresFeature"})
    void create(String id, String kind) {
        destroy(id);
        Tab tab = new Tab();
        tab.id = id;
        tab.kind = kind;
        WebView view = new WebView(activity);
        tab.view = view;
        view.setBackgroundColor(Color.parseColor("#0B0B0D"));
        view.setVisibility(View.GONE);
        view.setFocusable(false);
        WebSettings s = view.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportMultipleWindows(true);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setAllowFileAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // Some providers refuse WebView user agents; look like regular Chrome.
        s.setUserAgentString(NovaBridge.browserUserAgent(activity));
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, true);

        boolean player = "player".equals(kind) || "trailer".equals(kind);
        if (player && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(view, "novaBridge", Collections.singleton("*"),
                    (webView, message, sourceOrigin, isMainFrame, replyProxy) -> onFrameMessage(tab, message, replyProxy));
        }
        if (player && !probeScript.isEmpty() && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(view, probeScript, Collections.singleton("*"));
        }

        view.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                if (activity.adBlock.shouldBlock(request.getUrl(), request.isForMainFrame())) {
                    synchronized (tab) { tab.blockedPending++; }
                    return new WebResourceResponse("text/plain", "utf-8", 204, "Blocked", null, new ByteArrayInputStream(new byte[0]));
                }
                return null;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                Uri url = request.getUrl();
                String scheme = url.getScheme();
                // Never leave for app-store, intent:// or other non-web links.
                return !"http".equals(scheme) && !"https".equals(scheme);
            }

            @Override
            public void onPageStarted(WebView v, String url, Bitmap favicon) {
                synchronized (tab) { tab.frames.clear(); }
                activity.playerEvent(MainActivity.event("loading").putOpt("tab", tab.id).putOpt("mainFrame", true));
                if (!probeScript.isEmpty() && player && !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                    v.evaluateJavascript(probeScript, null);
                }
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                if (!tab.hostUrl.isEmpty() && tab.hostUrl.equals(url)) mountHostedEmbed(tab);
                flushBlocked(tab);
                activity.playerEvent(MainActivity.event("loaded").putOpt("tab", tab.id));
                reportNavigation(tab);
            }

            @Override
            public void doUpdateVisitedHistory(WebView v, String url, boolean isReload) {
                reportNavigation(tab);
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    activity.playerEvent(MainActivity.event("error").putOpt("tab", tab.id).putOpt("description", String.valueOf(error.getDescription())));
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                activity.playerEvent(MainActivity.event("crashed").putOpt("tab", tab.id));
                activity.main.post(() -> {
                    String kindCopy = tab.kind;
                    destroy(tab.id);
                    create(tab.id, kindCopy);
                    layoutNow();
                });
                return true;
            }
        });

        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onReceivedTitle(WebView v, String title) {
                activity.playerEvent(MainActivity.event("title").putOpt("tab", tab.id).putOpt("title", title));
            }

            @Override
            public boolean onCreateWindow(WebView v, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                // Popups: player popups are ads; site links become NOVA tabs.
                if (player || !isUserGesture) return false;
                WebView.HitTestResult hit = v.getHitTestResult();
                String url = hit != null ? hit.getExtra() : null;
                if (url != null && url.startsWith("http") && !activity.adBlock.shouldBlock(Uri.parse(url), false)) {
                    activity.playerEvent(MainActivity.event("popup").putOpt("tab", tab.id).putOpt("url", url));
                }
                return false;
            }

            @Override
            public void onShowCustomView(View customView, CustomViewCallback callback) {
                // The provider's own fullscreen button.
                if (!fullscreen) activity.playerEvent(MainActivity.event("fullscreen").putOpt("value", true));
                activity.showCustomView(customView, callback);
            }

            @Override
            public void onHideCustomView() {
                activity.hideCustomView();
            }

            @Override
            public Bitmap getDefaultVideoPoster() {
                return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
            }
        });

        tabs.put(id, tab);
        activity.tabLayer.addView(view, new FrameLayout.LayoutParams(1, 1));
    }

    private void onFrameMessage(Tab tab, WebMessageCompat message, JavaScriptReplyProxy reply) {
        try {
            JSONObject data = new JSONObject(message.getData());
            String frame = data.optString("frame");
            synchronized (tab) { tab.frames.put(frame, reply); }
            if ("tap".equals(data.optString("type"))) {
                double x = data.optDouble("x"), y = data.optDouble("y"), width = data.optDouble("width");
                activity.main.post(() -> tap(tab, x, y, width));
                return;
            }
            if ("wake".equals(data.optString("type"))) {
                activity.main.post(() -> hover(tab));
                return;
            }
            if ("nav-exit".equals(data.optString("type"))) {
                activity.main.post(() -> controlsMode = false);
                return;
            }
            if ("facts".equals(data.optString("type"))) {
                JSONArray videos = data.optJSONArray("videos");
                activity.playerEvent(MainActivity.event("facts").putOpt("tab", tab.id).putOpt("frame", frame).putOpt("videos", videos));
                flushBlocked(tab);
            }
        } catch (Exception ignored) {
        }
    }

    private void flushBlocked(Tab tab) {
        int count;
        synchronized (tab) { count = tab.blockedPending; tab.blockedPending = 0; }
        if (count > 0) activity.playerEvent(MainActivity.event("blocked").putOpt("tab", tab.id).putOpt("count", count));
    }

    private void reportNavigation(Tab tab) {
        WebView v = tab.view;
        if (v == null) return;
        activity.playerEvent(MainActivity.event("navigate").putOpt("tab", tab.id).putOpt("url", v.getUrl())
                .putOpt("canBack", v.canGoBack()).putOpt("canForward", v.canGoForward()));
    }

    /** Providers such as Alloha need the source homepage as iframe origin (see main.cjs mountHostedEmbed). */
    private void mountHostedEmbed(Tab tab) {
        String url = JSONObject.quote(tab.targetUrl);
        String host = JSONObject.quote(tab.hostUrl);
        tab.view.evaluateJavascript("(function(){if(location.href!==" + host + ")return;var url=" + url + ";" +
                "var f=document.getElementById('kadr-player-frame');if(f){if(f.src!==url)f.src=url;return;}" +
                "f=document.createElement('iframe');f.id='kadr-player-frame';f.allow='autoplay; fullscreen; encrypted-media; picture-in-picture';f.allowFullscreen=true;" +
                "f.referrerPolicy='strict-origin-when-cross-origin';f.src=url;var s=document.createElement('style');" +
                "s.textContent='html,body{margin:0!important;padding:0!important;overflow:hidden!important;background:#000!important;width:100%!important;height:100%!important}#kadr-player-frame{position:fixed!important;inset:0!important;width:100%!important;height:100%!important;border:0!important;z-index:2147483647!important;display:block!important}';" +
                "document.head.appendChild(s);document.body.replaceChildren(f);})()", null);
    }

    void load(String id, String url, String hostUrl, String targetUrl, String referer) {
        Tab tab = tabs.get(id);
        if (tab == null) return;
        tab.hostUrl = hostUrl == null ? "" : hostUrl;
        tab.targetUrl = targetUrl == null ? "" : targetUrl;
        if (!tab.hostUrl.isEmpty() && tab.hostUrl.equals(tab.view.getUrl()) && tab.view.getProgress() >= 100) {
            mountHostedEmbed(tab);
            return;
        }
        Map<String, String> headers = new HashMap<>();
        if (referer != null && !referer.isEmpty()) headers.put("Referer", referer);
        tab.view.loadUrl(url, headers);
    }

    private float lastX, lastY, lastW, lastH;

    void layout(String active, float x, float y, float w, float h, boolean full) {
        boolean wasFullscreen = fullscreen;
        activeId = active;
        fullscreen = full && active != null;
        if (wasFullscreen && !fullscreen) exitControls();
        lastX = x; lastY = y; lastW = w; lastH = h;
        layoutNow();
    }

    void layoutNow() {
        float scale = activity.scale();
        for (Tab tab : tabs.values()) {
            boolean visible = tab.id.equals(activeId);
            if (!visible) {
                tab.view.setVisibility(View.GONE);
                tab.view.setFocusable(false);
                continue;
            }
            FrameLayout.LayoutParams params;
            if (fullscreen) {
                params = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            } else {
                params = new FrameLayout.LayoutParams(Math.max(1, Math.round(lastW * scale)), Math.max(1, Math.round(lastH * scale)));
                params.leftMargin = Math.round(lastX * scale);
                params.topMargin = Math.round(lastY * scale);
            }
            tab.view.setLayoutParams(params);
            tab.view.setVisibility(View.VISIBLE);
            tab.view.setFocusable(fullscreen);
            tab.view.setFocusableInTouchMode(fullscreen);
        }
        focusActive();
    }

    void focusActive() {
        Tab tab = tabs.get(activeId);
        if (fullscreen && tab != null) tab.view.requestFocus();
        else activity.app.requestFocus();
    }

    void command(String command) {
        Tab tab = tabs.get(activeId);
        if (tab == null) {
            // Pause everything when the app goes to background.
            if ("pause".equals(command)) for (Tab t : tabs.values()) send(t, command);
            return;
        }
        send(tab, command);
    }

    @SuppressLint("RequiresFeature")
    private void send(Tab tab, String command) {
        Map<String, JavaScriptReplyProxy> frames;
        synchronized (tab) { frames = new HashMap<>(tab.frames); }
        for (JavaScriptReplyProxy proxy : frames.values()) {
            try { proxy.postMessage(command); } catch (Exception ignored) { }
        }
    }

    void navigate(String id, String action) {
        Tab tab = tabs.get(id);
        if (tab == null) return;
        if ("back".equals(action) && tab.view.canGoBack()) tab.view.goBack();
        if ("forward".equals(action) && tab.view.canGoForward()) tab.view.goForward();
        if ("reload".equals(action)) tab.view.reload();
    }

    void destroy(String id) {
        Tab tab = tabs.remove(id);
        if (tab == null) return;
        if (id.equals(activeId)) activity.hideCustomView();
        activity.tabLayer.removeView(tab.view);
        tab.view.stopLoading();
        tab.view.loadUrl("about:blank");
        tab.view.destroy();
    }

    void destroyAll() {
        for (String id : tabs.keySet().toArray(new String[0])) destroy(id);
    }
}
