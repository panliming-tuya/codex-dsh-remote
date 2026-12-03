package com.obcc.dshweb;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.KeyEvent;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.HttpAuthHandler;
import com.obcc.dshremote.Connections;
import android.webkit.DownloadListener;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.Toast;

/**
 * A single WebView around one DSH Web UI.
 *
 * The DSH host authenticates browsers with a signed cookie minted from a
 * per-process token. The cookie outlives the process, so the app opens the bare
 * origin and only falls back to the embedded token URL when the WebView reports
 * 401. If both fail (the host restarted and the cookie expired) the user can
 * paste a fresh tokenized URL, which is stored in SharedPreferences.
 */
public class MainActivity extends Activity {

    private static final int FILE_CHOOSER = 1;
    private static final String PREFS = "dsh";
    private static final String KEY_URL = "url";

    private WebView web;
    private Connections connections;
    private Connections.Profile profile;
    private ValueCallback<Uri[]> pendingFiles;
    private boolean tokenAttempted;

    private String home() { return getString(R.string.dsh_home); }
    private String builtInTokenUrl() { return getString(R.string.dsh_token_url); }

    private String startUrl() {
        String saved = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_URL, null);
        return saved != null && saved.length() > 0 ? saved : home();
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        connections = new Connections(this, home(), false, getString(R.string.instance_id),
                getString(R.string.dsh_user), getString(R.string.dsh_pass));
        profile = connections.active();
        CookieManager.getInstance().setAcceptCookie(true);
        WebView.setWebContentsDebuggingEnabled(true);
        CookieManager.getInstance().setAcceptCookie(true);

        FrameLayout root = new FrameLayout(this);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(root);

        // MIUI ignores statusBarColor, so ask for dark status/navigation icons instead:
        // the bars keep the light theme's background and the clock stays readable.
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            android.view.WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.setSystemBarsAppearance(
                        android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                                | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
                        android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                                | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        }

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportZoom(false);

        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);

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
                if (profile != null) return !profile.contains(uri.toString());
                String host = uri.getHost();
                if (host != null && host.equals(getString(R.string.dsh_host))) return false;
                openExternally(uri);
                return true;
            }

            @Override
            public void onReceivedSslError(WebView view, android.webkit.SslErrorHandler handler,
                                           android.net.http.SslError error) {
                // Self-signed deployment: accept only the pinned leaf certificate.
                String pin = getString(R.string.dsh_cert_pin);
                String offered = fingerprint(error.getCertificate());
                if (profile == null && offered != null && offered.equalsIgnoreCase(pin)) handler.proceed();
                else handler.cancel();
            }

            @Override
            public void onReceivedHttpAuthRequest(WebView view, HttpAuthHandler handler,
                                                  String host, String realm) {
                if (profile == null || !profile.authenticate(handler, host, realm)) handler.cancel();
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request,
                                            android.webkit.WebResourceResponse response) {
                if (profile != null || !request.isForMainFrame() || response == null) return;
                if (response.getStatusCode() != 401) return;
                if (!tokenAttempted) {
                    tokenAttempted = true;
                    view.loadUrl(builtInTokenUrl());
                    return;
                }
                askForUrl();
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(android.webkit.ConsoleMessage message) {
                android.util.Log.i("DSHWeb", "console[" + message.messageLevel() + "] " + message.message()
                        + " @" + message.sourceId() + ":" + message.lineNumber());
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (pendingFiles != null) pendingFiles.onReceiveValue(null);
                pendingFiles = callback;
                try {
                    startActivityForResult(params.createIntent(), FILE_CHOOSER);
                    return true;
                } catch (ActivityNotFoundException error) {
                    pendingFiles = null;
                    return false;
                }
            }
        });

        web.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String agent, String disposition,
                                        String mime, long length) {
                openExternally(Uri.parse(url));
            }
        });

        if (profile != null) {
            web.loadUrl(profile.url);
        } else if (state != null && !state.getBoolean("namedConnection")) {
            web.restoreState(state);
        } else {
            web.loadUrl(startUrl());
        }
    }

    /** Lower-case hex SHA-256 of one certificate, for pin comparison. */
    private static String fingerprint(android.net.http.SslCertificate certificate) {
        if (certificate == null) return null;
        java.security.cert.X509Certificate leaf = certificate.getX509Certificate();
        if (leaf == null) return null;
        try {
            byte[] encoded = leaf.getEncoded();
            if (encoded == null) return null;
            byte[] digest = java.security.MessageDigest.getInstance("SHA-256").digest(encoded);
            StringBuilder text = new StringBuilder(digest.length * 2);
            for (byte value : digest) text.append(String.format("%02x", value));
            return text.toString();
        } catch (java.security.NoSuchAlgorithmException | java.security.cert.CertificateEncodingException error) {
            return null;
        }
    }

    private void openExternally(Uri uri) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException error) {
            Toast.makeText(this, "没有可打开该链接的应用", Toast.LENGTH_SHORT).show();
        }
    }

    /** Last resort: the token changed, so let the user paste the current URL once. */
    private void askForUrl() {
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint(home());
        input.setText(startUrl());
        new AlertDialog.Builder(this)
                .setTitle("需要新的访问链接")
                .setMessage("DSH 重启后 token 会变化。把电脑上 ~/.dsh-remote/phone-url.txt 里的完整链接粘贴进来。")
                .setView(input)
                .setPositiveButton("打开", new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface dialog, int which) {
                        String value = input.getText().toString().trim();
                        if (!value.startsWith("http://") && !value.startsWith("https://")) {
                            Toast.makeText(MainActivity.this, "链接需要以 http:// 或 https:// 开头",
                                    Toast.LENGTH_LONG).show();
                            return;
                        }
                        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_URL, value).apply();
                        tokenAttempted = false;
                        web.loadUrl(value);
                    }
                })
                .setNeutralButton("改用内嵌链接", new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface dialog, int which) {
                        getSharedPreferences(PREFS, MODE_PRIVATE).edit().remove(KEY_URL).apply();
                        tokenAttempted = true;
                        web.loadUrl(builtInTokenUrl());
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER) {
            if (pendingFiles == null) return;
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    result = new Uri[count];
                    for (int i = 0; i < count; i++) result[i] = data.getClipData().getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    result = new Uri[]{data.getData()};
                }
            }
            pendingFiles.onReceiveValue(result);
            pendingFiles = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public boolean onCreateOptionsMenu(android.view.Menu menu) {
        getMenuInflater().inflate(R.menu.app_menu, menu);
        return true;
    }

    @Override
    public boolean onOptionsItemSelected(android.view.MenuItem item) {
        if (item.getItemId() == R.id.action_connections) {
            connections.show();
            return true;
        }
        if (item.getItemId() == R.id.action_sidebar) {
            // The page folds its sidebar away on phone widths and scrolls its own
            // toggle off-screen, so the app bar carries a permanent one.
            if (web != null) {
                web.evaluateJavascript(
                        "(function(){try{var b=[].slice.call(document.querySelectorAll('button,[role=button]'))"
                      + ".filter(function(x){var l=x.getAttribute('aria-label')||'';"
                      + "return l==='\u6253\u5f00\u4fa7\u8fb9\u680f'||l==='\u5173\u95ed\u4fa7\u8fb9\u680f';})[0];"
                      + "if(b)b.click();}catch(e){}})();", null);
            }
            return true;
        }
        return super.onOptionsItemSelected(item);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && web != null && web.canGoBack()) {
            web.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putBoolean("namedConnection", profile != null);
        web.saveState(out);
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
        web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.loadUrl("about:blank");
            web.destroy();
        }
        super.onDestroy();
    }
}
