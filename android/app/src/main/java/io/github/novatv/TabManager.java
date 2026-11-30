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

    /** Script injected into every frame of a player tab: reports video facts and obeys remote commands. */
    private static String buildFrameScript(String probe) {
        return "(function(){if(window.__novaFrame)return;window.__novaFrame=1;" +
                "var id=Math.random().toString(36).slice(2);" +
                "function probe(){try{return " + probe + ";}catch(e){return [];}}" +
                "function best(){var v=[].slice.call(document.querySelectorAll('video'));" +
                "v.sort(function(a,b){return (b.videoWidth*b.videoHeight)-(a.videoWidth*a.videoHeight)||(b.duration||0)-(a.duration||0);});return v[0];}" +
                "function send(m){try{window.novaBridge&&novaBridge.postMessage(JSON.stringify(m));}catch(e){}}" +
                "setInterval(function(){if(!document.querySelector('video'))return;var v=probe();if(v&&v.length)send({type:'facts',frame:id,videos:v});},2000);" +
                "if(window.novaBridge){send({type:'hello',frame:id});novaBridge.onmessage=function(e){var c=String(e.data||'');var v=best();if(!v)return;" +
                "if(c==='toggle'){if(v.paused){var p=v.play();if(p&&p.catch)p.catch(function(){});}else v.pause();}" +
                "else if(c==='pause'){v.pause();}" +
                "else if(c.indexOf('seek:')===0){var t=v.currentTime+Number(c.slice(5));if(isFinite(v.duration))t=Math.min(t,v.duration-1);v.currentTime=Math.max(0,t);}" +
                "};}" +
                "})();";
    }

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
        activeId = active;
        fullscreen = full && active != null;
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
