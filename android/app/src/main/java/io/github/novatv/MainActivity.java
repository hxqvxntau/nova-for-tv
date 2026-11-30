package io.github.novatv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

public class MainActivity extends Activity {
    static final String APP_ORIGIN = "https://appassets.androidplatform.net";
    static final String APP_URL = APP_ORIGIN + "/assets/www/index.html";
    /** CSS width of NOVA's layout; the page is scaled to fill the TV. */
    static final float CSS_WIDTH = 1280f;

    final Handler main = new Handler(Looper.getMainLooper());
    FrameLayout root;
    FrameLayout tabLayer;
    WebView app;
    TabManager tabs;
    NovaBridge bridge;
    final AdBlock adBlock = new AdBlock();

    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        hideSystemUi();
        new Thread(() -> adBlock.load(getAssets()), "nova-adblock").start();

        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0B0B0D"));
        app = new WebView(this);
        app.setBackgroundColor(Color.parseColor("#0B0B0D"));
        tabLayer = new FrameLayout(this);
        tabLayer.setClipChildren(true);
        root.addView(app, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(tabLayer, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        CookieManager.getInstance().setAcceptCookie(true);
        tabs = new TabManager(this);
        bridge = new NovaBridge(this);

        WebSettings settings = app.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setTextZoom(100);
        app.addJavascriptInterface(bridge, "NovaAndroid");
        app.setFocusable(true);
        app.setFocusableInTouchMode(true);

        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();
        app.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // The interface never navigates away; external links open outside.
                return !request.getUrl().toString().startsWith(APP_ORIGIN);
            }
        });
        app.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(android.webkit.ConsoleMessage message) {
                android.util.Log.i("NovaConsole", message.messageLevel() + " " + message.message() + " @" + message.sourceId() + ":" + message.lineNumber());
                return true;
            }
        });
        app.loadUrl(APP_URL);
        app.requestFocus();
    }

    float scale() {
        int width = app.getWidth() > 0 ? app.getWidth() : getResources().getDisplayMetrics().widthPixels;
        return width / CSS_WIDTH;
    }

    void toPage(String script) {
        main.post(() -> app.evaluateJavascript(script, null));
    }

    void playerEvent(JSONObject event) {
        toPage("window.__nova&&window.__nova.playerEvent(" + JSONObject.quote(event.toString()) + ")");
    }

    void showCustomView(View view, WebChromeClient.CustomViewCallback callback) {
        hideCustomView();
        customView = view;
        customViewCallback = callback;
        root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        view.setFocusable(true);
        view.requestFocus();
    }

    boolean hideCustomView() {
        if (customView == null) return false;
        root.removeView(customView);
        customView = null;
        if (customViewCallback != null) customViewCallback.onCustomViewHidden();
        customViewCallback = null;
        tabs.focusActive();
        return true;
    }

    void openExternal(String url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (Exception ignored) {
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        boolean down = event.getAction() == KeyEvent.ACTION_DOWN;
        if (code == KeyEvent.KEYCODE_BACK || code == KeyEvent.KEYCODE_ESCAPE) {
            if (down && event.getRepeatCount() == 0) onRemoteBack();
            return true;
        }
        // Remote media keys always control the current video.
        if (code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE || code == KeyEvent.KEYCODE_MEDIA_PLAY || code == KeyEvent.KEYCODE_MEDIA_PAUSE) {
            if (down) tabs.command("toggle");
            return true;
        }
        if (code == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD) { if (down) tabs.command("seek:30"); return true; }
        if (code == KeyEvent.KEYCODE_MEDIA_REWIND) { if (down) tabs.command("seek:-30"); return true; }
        if (code == KeyEvent.KEYCODE_MENU || code == KeyEvent.KEYCODE_GUIDE || code == KeyEvent.KEYCODE_INFO) {
            if (down && tabs.isFullscreen()) playerEvent(event("fullscreen").putOpt("value", false));
            return true;
        }
        if (code == KeyEvent.KEYCODE_SEARCH) {
            if (down) toPage("window.__nova&&window.__nova.focusSearch()");
            return true;
        }
        // Fullscreen video. Normal: OK pauses, left/right seek, Up opens the
        // provider's controls. Controls mode: arrows move, OK presses, Back leaves.
        if (tabs.isFullscreen() && customView == null && tabs.activeIsPlayer()) {
            boolean first = down && event.getRepeatCount() == 0;
            if (tabs.inControlsMode()) {
                switch (code) {
                    case KeyEvent.KEYCODE_DPAD_CENTER:
                    case KeyEvent.KEYCODE_ENTER:
                    case KeyEvent.KEYCODE_NUMPAD_ENTER:
                        if (first) tabs.command("nav:click");
                        return true;
                    case KeyEvent.KEYCODE_DPAD_UP: if (down) tabs.navigate("up"); return true;
                    case KeyEvent.KEYCODE_DPAD_DOWN: if (down) tabs.navigate("down"); return true;
                    case KeyEvent.KEYCODE_DPAD_LEFT: if (down) tabs.navigate("left"); return true;
                    case KeyEvent.KEYCODE_DPAD_RIGHT: if (down) tabs.navigate("right"); return true;
                    default: break;
                }
            } else {
                switch (code) {
                    case KeyEvent.KEYCODE_DPAD_CENTER:
                    case KeyEvent.KEYCODE_ENTER:
                    case KeyEvent.KEYCODE_NUMPAD_ENTER:
                        if (first) tabs.command("toggle");
                        return true;
                    case KeyEvent.KEYCODE_DPAD_LEFT:
                        if (down) tabs.command("seek:-10");
                        return true;
                    case KeyEvent.KEYCODE_DPAD_RIGHT:
                        if (down) tabs.command("seek:10");
                        return true;
                    case KeyEvent.KEYCODE_DPAD_UP:
                    case KeyEvent.KEYCODE_DPAD_DOWN:
                        if (first) tabs.enterControls();
                        return true;
                    default:
                        break;
                }
            }
        }
        return super.dispatchKeyEvent(event);
    }

    private void onRemoteBack() {
        if (hideCustomView()) return;
        if (tabs.inControlsMode()) {
            tabs.exitControls();
            return;
        }
        if (tabs.isFullscreen()) {
            playerEvent(event("fullscreen").putOpt("value", false));
            return;
        }
        toPage("window.__nova&&window.__nova.back&&window.__nova.back()");
    }

    static Json event(String type) {
        Json json = new Json();
        json.putOpt("type", type);
        return json;
    }

    /** JSONObject without checked exceptions for brevity. */
    static final class Json extends JSONObject {
        @Override
        public Json putOpt(String name, Object value) {
            try { super.putOpt(name, value); } catch (Exception ignored) { }
            return this;
        }
    }

    void hideSystemUi() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemUi();
    }

    @Override
    protected void onPause() {
        super.onPause();
        tabs.command("pause");
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onDestroy() {
        tabs.destroyAll();
        app.destroy();
        super.onDestroy();
    }
}
