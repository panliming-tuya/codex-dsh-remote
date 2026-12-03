package com.obcc.dshremote;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.content.DialogInterface;
import android.text.InputType;
import android.webkit.HttpAuthHandler;
import android.webkit.WebResourceResponse;
import android.view.View;
import java.io.ByteArrayInputStream;
import java.util.Collections;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Toast;
import java.net.URI;
import java.util.ArrayList;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Local credentials for the selected Mac. Each app keeps its own connection list. */
public final class Connections {
    public static final class Profile {
        public final String label;
        public final String url;
        public final String user;
        private final String password;
        private final URI origin;

        Profile(String label, String url, String user, String password) {
            this.label = label;
            this.url = url;
            this.user = user;
            this.password = password;
            this.origin = URI.create(url);
        }

        private static int port(URI address) {
            return address.getPort() != -1 ? address.getPort() : "https".equals(address.getScheme()) ? 443 : 80;
        }

        public boolean contains(String address) {
            try {
                URI other = URI.create(address);
                return other.getUserInfo() == null && origin.getScheme().equals(other.getScheme())
                        && origin.getHost().equalsIgnoreCase(other.getHost()) && port(origin) == port(other);
            } catch (IllegalArgumentException | NullPointerException ex) {
                return false;
            }
        }

        public WebResourceResponse rejectForeignRequest(String address) {
            if (contains(address)) return null;
            return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
                    Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
        }

        boolean matchesChallenge(String host, String realm) {
            return origin.getHost().equalsIgnoreCase(host) && ("DSH Remote " + port(origin)).equals(realm);
        }

        public boolean authenticate(HttpAuthHandler handler, String host, String realm) {
            if (!matchesChallenge(host, realm)) return false;
            if (handler.useHttpAuthUsernamePassword()) handler.proceed(user, password);
            else handler.cancel();
            return true;
        }
    }

    private final Activity activity;
    private final SharedPreferences prefs;
    private final URI builtIn;
    private final String path;
    private final Profile defaultProfile;
    private final ArrayList<Profile> profiles = new ArrayList<>();
    private int selected;

    public Connections(Activity activity, String builtInUrl, boolean codex, String instance, String user, String password) {
        this.activity = activity;
        this.builtIn = URI.create(builtInUrl);
        this.path = codex ? "/codex/" : "/";
        this.defaultProfile = instance.isEmpty() ? null : new Profile(instance, builtInUrl, user, password);
        prefs = activity.getSharedPreferences("connections", Activity.MODE_PRIVATE);
        try {
            JSONArray data = new JSONArray(prefs.getString("profiles", "[]"));
            for (int i = 0; i < data.length(); i++) {
                JSONObject entry = data.getJSONObject(i);
                profiles.add(new Profile(entry.getString("label"), entry.getString("url"),
                        entry.getString("user"), entry.getString("password")));
            }
        } catch (JSONException | IllegalArgumentException ex) {
            profiles.clear();
        }
        int saved = prefs.getInt("selected", -1);
        selected = saved >= 0 && saved < profiles.size() ? saved : -1;
    }

    public Profile active() {
        return selected < 0 ? defaultProfile : profiles.get(selected);
    }

    public void show() {
        String[] labels = new String[profiles.size() + 1];
        labels[0] = defaultProfile == null ? "默认连接" : defaultProfile.label + "（默认）";
        for (int i = 0; i < profiles.size(); i++) labels[i + 1] = profiles.get(i).label;
        AlertDialog.Builder dialog = new AlertDialog.Builder(activity).setTitle("连接到 Mac")
                .setSingleChoiceItems(labels, selected + 1, new DialogInterface.OnClickListener() {
                    @Override public void onClick(DialogInterface choice, int which) {
                        choice.dismiss();
                        if (selected != which - 1) select(which - 1);
                    }
                })
                .setPositiveButton("添加连接", new DialogInterface.OnClickListener() {
                    @Override public void onClick(DialogInterface choice, int which) { edit(-1); }
                })
                .setNegativeButton("取消", null);
        if (selected >= 0) dialog.setNeutralButton("编辑当前连接", new DialogInterface.OnClickListener() {
            @Override public void onClick(DialogInterface choice, int which) { edit(selected); }
        });
        dialog.show();
    }

    private void select(int index) {
        selected = index;
        save();
        activity.recreate();
    }

    private void save() {
        JSONArray array = new JSONArray();
        for (Profile p : profiles) {
            try {
                array.put(new JSONObject().put("label", p.label).put("url", p.url)
                        .put("user", p.user).put("password", p.password));
            } catch (JSONException e) {
                throw new IllegalStateException(e);
            }
        }
        prefs.edit().putString("profiles", array.toString()).putInt("selected", selected).apply();
    }

    private EditText field(LinearLayout form, String hint, String value, int type) {
        EditText input = new EditText(activity);
        input.setSingleLine(true);
        input.setInputType(type);
        input.setHint(hint);
        input.setContentDescription(hint);
        input.setText(value);
        form.addView(input);
        return input;
    }

    private void edit(int index) {
        Profile old = index < 0 ? null : profiles.get(index);
        LinearLayout form = new LinearLayout(activity);
        form.setOrientation(LinearLayout.VERTICAL);
        int padding = Math.round(24 * activity.getResources().getDisplayMetrics().density);
        form.setPadding(padding, 0, padding, 0);
        EditText label = field(form, "Mac 名称", old == null ? "" : old.label, InputType.TYPE_CLASS_TEXT);
        EditText url = field(form, "入口地址（含端口）", old == null ? "" : old.url,
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        EditText user = field(form, "网页用户名", old == null ? "" : old.user, InputType.TYPE_CLASS_TEXT);
        EditText password = field(form, "网页密码", old == null ? "" : old.password,
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        AlertDialog.Builder builder = new AlertDialog.Builder(activity)
                .setTitle(old == null ? "添加 Mac 连接" : "编辑 Mac 连接").setView(form)
                .setNegativeButton("取消", null).setPositiveButton("保存并连接", null);
        if (old != null) builder.setNeutralButton("移除", new DialogInterface.OnClickListener() {
            @Override public void onClick(DialogInterface removed, int which) {
                profiles.remove(index);
                select(-1);
            }
        });
        final AlertDialog dialog = builder.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View button) {
                try {
                    URI entered = URI.create(url.getText().toString().trim());
                    String name = label.getText().toString().trim();
                    String login = user.getText().toString().trim();
                    String secret = password.getText().toString();
                    String host = entered.getHost();
                    if (host == null || !host.equalsIgnoreCase(builtIn.getHost()) ||
                            entered.getPort() < 1024 || entered.getPort() > 65535 ||
                            !builtIn.getScheme().equals(entered.getScheme()) ||
                            entered.getFragment() != null || entered.getQuery() != null || entered.getUserInfo() != null) {
                        url.setError("使用默认 VPS 的协议和主机名，并填写实例端口");
                        return;
                    }
                    if (name.isEmpty() || login.isEmpty() || secret.isEmpty()) {
                        Toast.makeText(activity, "请填写名称、用户名和密码", Toast.LENGTH_SHORT).show();
                        return;
                    }
                    String normalized = entered.getScheme() + "://" + host + ":" + entered.getPort() + path;
                    for (int i = 0; i < profiles.size(); i++) {
                        if (i != index && profiles.get(i).contains(normalized)) {
                            url.setError("已保存这个实例入口");
                            return;
                        }
                    }
                    Profile chosen = new Profile(name, normalized, login, secret);
                    if (index < 0) profiles.add(chosen);
                    else profiles.set(index, chosen);
                    dialog.dismiss();
                    select(index < 0 ? profiles.size() - 1 : index);
                } catch (IllegalArgumentException ex) {
                    url.setError("请输入有效入口地址，例如 http://203.0.113.10:28444");
                }
            }
        });
    }
}
