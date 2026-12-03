package com.obcc.dshterm;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.speech.RecognizerIntent;
import android.webkit.ValueCallback;
import android.webkit.WebResourceRequest;
import java.util.ArrayList;
import org.json.JSONObject;
import com.obcc.dshremote.Connections;
import android.graphics.Insets;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.webkit.WebResourceError;
import android.webkit.WebResourceResponse;
import android.widget.Button;
import android.widget.TextView;
import android.view.View;
import android.view.WindowInsets;
import android.view.MenuItem;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.HttpAuthHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.Toolbar;

/**
 * Codex Web UI（服务器 /codex/）的壳。
 * basic auth 由 onReceivedHttpAuthRequest 直接应答，不弹系统对话框。
 */
public class TermActivity extends Activity {

    private static final int PICK_IMAGES = 21;
    private static final int DICTATE = 22;
    private ValueCallback<Uri[]> pendingImages;
    private String speechToken;
    private WebView web;
    private Connections connections;
    private Connections.Profile profile;
    private LinearLayout errorPanel;
    private TextView errorDetail;
    private TextView conversationTitle;
    private String retryUrl;
    private boolean pageReady;
    private int navigation;
    private boolean pendingSidebarToggle;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        connections = new Connections(this, getString(R.string.term_home), true,
                getString(R.string.instance_id), getString(R.string.term_user), getString(R.string.term_pass));
        profile = connections.active();

        CookieManager.getInstance().setAcceptCookie(true);
        WebView.setWebContentsDebuggingEnabled(true);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.WHITE);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View view, WindowInsets insets) {
                    Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                            | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                    view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                    return WindowInsets.CONSUMED;
                }
            });
        } else {
            root.setFitsSystemWindows(true);
        }

        Toolbar toolbar = (Toolbar) getLayoutInflater().inflate(R.layout.conversation_bar, root, false);
        conversationTitle = toolbar.findViewById(R.id.conversation_title);
        toolbar.setNavigationOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { toggleSidebar(); }
        });
        toolbar.inflateMenu(R.menu.app_menu);
        toolbar.setOnMenuItemClickListener(new Toolbar.OnMenuItemClickListener() {
            @Override public boolean onMenuItemClick(MenuItem item) {
                if (item.getItemId() == R.id.action_connections) {
                    connections.show();
                    return true;
                }
                if (item.getItemId() != R.id.action_refresh) return false;
                reconnect();
                return true;
            }
        });
        root.addView(toolbar);
        View divider = new View(this);
        divider.setBackgroundColor(0xffebebed);
        root.addView(divider, ViewGroup.LayoutParams.MATCH_PARENT, 1);
        web = new WebView(this);
        root.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        errorPanel = new LinearLayout(this);
        errorPanel.setOrientation(LinearLayout.VERTICAL);
        errorPanel.setGravity(Gravity.CENTER);
        int padding = Math.round(24 * getResources().getDisplayMetrics().density);
        errorPanel.setPadding(padding, padding, padding, padding);
        TextView heading = new TextView(this);
        heading.setText("暂时连不上 Mac");
        heading.setTextSize(22);
        heading.setTextColor(Color.rgb(35, 35, 38));
        errorPanel.addView(heading);
        errorDetail = new TextView(this);
        errorDetail.setTextSize(14);
        errorDetail.setGravity(Gravity.CENTER);
        errorDetail.setPadding(0, padding / 2, 0, padding);
        errorPanel.addView(errorDetail);
        Button retry = new Button(this);
        retry.setText("重新连接");
        retry.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { reconnect(); }
        });
        errorPanel.addView(retry);
        errorPanel.setVisibility(View.GONE);
        root.addView(errorPanel, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, new android.window.OnBackInvokedCallback() {
                        @Override public void onBackInvoked() { handleBack(); }
                    });
        }

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setUseWideViewPort(false);
        s.setLoadWithOverviewMode(false);
        s.setSupportZoom(false);
        s.setMediaPlaybackRequiresUserGesture(false);

        s.setUserAgentString(s.getUserAgentString() + " DSHCodex/2");
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingImages != null) pendingImages.onReceiveValue(null);
                pendingImages = callback;
                if (!isChatPage()) { finishImages(null); return true; }
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("image/*");
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try { startActivityForResult(intent, PICK_IMAGES); }
                catch (ActivityNotFoundException e) { finishImages(null); }
                return true;
            }

            @Override
            public void onReceivedTitle(WebView view, String title) {
                if (title == null || errorPanel.getVisibility() == View.VISIBLE) return;
                conversationTitle.setText(title);
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public android.webkit.WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String scheme = request.getUrl().getScheme();
                if (profile == null || (!"http".equals(scheme) && !"https".equals(scheme))) return null;
                return profile.rejectForeignRequest(request.getUrl().toString());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!"dsh-input".equals(uri.getScheme())) {
                    return profile != null && !profile.contains(uri.toString());
                }
                String token = uri.getLastPathSegment();
                if (request.isForMainFrame() && request.hasGesture() && isChatPage()
                        && "dictate".equals(uri.getHost()) && token != null && token.matches("[0-9]{1,20}")) {
                    speechToken = token;
                    Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                    intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                    intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
                    try { startActivityForResult(intent, DICTATE); }
                    catch (ActivityNotFoundException e) { finishSpeech("", "系统未提供语音识别，可使用输入法听写。"); }
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                navigation++;
                pageReady = false;
                speechToken = null;
                finishImages(null);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!chatUrl(Uri.parse(url))) return;
                final int current = navigation;
                view.evaluateJavascript("typeof refreshConnection === 'function' && !!document.getElementById('app')",
                        new ValueCallback<String>() {
                            @Override public void onReceiveValue(String loaded) {
                                if (web == null || current != navigation) return;
                                if (!"true".equals(loaded)) {
                                    if (errorPanel.getVisibility() != View.VISIBLE) {
                                        String title = web.getTitle();
                                        showFailure(Uri.parse(url), title != null && title.matches("[45][0-9]{2} .+")
                                                ? "HTTP " + title : "页面加载不完整");
                                    }
                                    return;
                                }
                                errorPanel.setVisibility(View.GONE);
                                web.setVisibility(View.VISIBLE);
                                if (web.getTitle() != null) conversationTitle.setText(web.getTitle());
                                pageReady = true;
                                if (pendingSidebarToggle) {
                                    pendingSidebarToggle = false;
                                    toggleSidebar();
                                }
                            }
                        });
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showFailure(request.getUrl(), error.getDescription().toString());
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame()) showFailure(request.getUrl(), "HTTP " + response.getStatusCode());
            }

            @Override
            public void onReceivedHttpAuthRequest(WebView view, HttpAuthHandler handler,
                                                  String host, String realm) {
                if (profile != null) {
                    if (!profile.authenticate(handler, host, realm)) handler.cancel();
                    return;
                }
                String configuredHost = Uri.parse(home()).getHost();
                if (configuredHost == null || !configuredHost.equalsIgnoreCase(host) || !"Codex".equals(realm)) {
                    handler.cancel();
                    return;
                }
                handler.proceed(getString(R.string.term_user), getString(R.string.term_pass));
            }
        });

        web.loadUrl(home());
    }

    private String home() {
        return profile == null ? getString(R.string.term_home) : profile.url;
    }

    private boolean chatUrl(Uri uri) {
        return uri != null && uri.buildUpon().fragment(null).build().equals(Uri.parse(home()));
    }

    private boolean isChatPage() {
        return web.getUrl() != null && chatUrl(Uri.parse(web.getUrl()));
    }

    private void showFailure(Uri failedUrl, String reason) {
        pageReady = false;
        retryUrl = isChatPage() ? web.getUrl() : chatUrl(failedUrl) ? failedUrl.toString() : home();
        conversationTitle.setText(R.string.app_name);
        String help = reason.startsWith("HTTP 5") ? "服务器暂时无法提供 Codex 页面，请稍后重新连接。"
                : "请检查手机网络，再重新连接。";
        errorDetail.setText(help + "\n" + reason);
        web.setVisibility(View.GONE);
        errorPanel.setVisibility(View.VISIBLE);
    }

    private void reconnect() {
        if (errorPanel.getVisibility() == View.VISIBLE) {
            if (retryUrl.equals(web.getUrl())) web.reload();
            else web.loadUrl(retryUrl);
        } else if (pageReady && isChatPage()) {
            web.evaluateJavascript("typeof refreshConnection === 'function' && (refreshConnection(), true)",
                    new ValueCallback<String>() {
                        @Override public void onReceiveValue(String handled) {
                            if (web != null && !"true".equals(handled)) web.reload();
                        }
                    });
        } else {
            web.reload();
        }
    }

    private void finishImages(Uri[] images) {
        if (pendingImages != null) pendingImages.onReceiveValue(images);
        pendingImages = null;
    }

    private void finishSpeech(String text, String error) {
        String token = speechToken;
        speechToken = null;
        if (token == null || !isChatPage()) return;
        web.evaluateJavascript("document.dispatchEvent(new CustomEvent('codex:dictation',{detail:{token:"
                + JSONObject.quote(token) + ",text:" + JSONObject.quote(text) + ",error:"
                + JSONObject.quote(error) + "}}))", null);
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == DICTATE) {
            ArrayList<String> words = result == RESULT_OK && data != null
                    ? data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS) : null;
            finishSpeech(words == null || words.isEmpty() ? "" : words.get(0), "");
        } else if (request == PICK_IMAGES) {
            ArrayList<Uri> selected = new ArrayList<>();
            if (result == RESULT_OK && data != null && isChatPage()) {
                if (data.getClipData() != null) {
                    for (int i = 0; i < data.getClipData().getItemCount(); i++) {
                        Uri uri = data.getClipData().getItemAt(i).getUri();
                        if (uri != null && "content".equals(uri.getScheme())) selected.add(uri);
                    }
                } else if (data.getData() != null && "content".equals(data.getData().getScheme())) {
                    selected.add(data.getData());
                }
            }
            finishImages(selected.isEmpty() ? null : selected.toArray(new Uri[0]));
        }
    }

    private void toggleSidebar() {
        if (pageReady) {
            web.evaluateJavascript("document.dispatchEvent(new Event('codex:toggle-sidebar'))", null);
        } else {
            pendingSidebarToggle = !pendingSidebarToggle;
        }
    }

    @Override
    public void onBackPressed() {
        handleBack();
    }

    private void handleBack() {
        if (Build.VERSION.SDK_INT >= 30 && web.getRootWindowInsets() != null
                && web.getRootWindowInsets().isVisible(WindowInsets.Type.ime())
                && web.getWindowInsetsController() != null) {
            web.getWindowInsetsController().hide(WindowInsets.Type.ime());
            return;
        }
        if (!pageReady || !isChatPage()) {
            if (pageReady && web.canGoBack()) web.goBack();
            else moveTaskToBack(true);
            return;
        }
        web.evaluateJavascript("typeof handleAppBack === 'function' && handleAppBack()", new ValueCallback<String>() {
            @Override public void onReceiveValue(String handled) {
                if (web != null && !"true".equals(handled)) moveTaskToBack(true);
            }
        });
    }

    @Override
    protected void onDestroy() {
        if (web != null) { web.destroy(); web = null; }
        super.onDestroy();
    }
}
