# DSH-webview

把 DeepSeek Harness（DSH）桌面端的会话搬到手机上：一个自带地址的 WebView App，
加一套让手机连回 Mac 上那个 DSH 进程的部署脚本。

手机和 Mac 看到的是**同一条实时流**——手机能看着 Mac 上的回答逐字输出，也能直接在
这个会话里继续对话，不需要重开。

```
手机 (需开代理/VPN)
  └─ Hysteria2 (UDP) ─> VPS
        └─ OUTPUT DNAT ─> 127.0.0.1:28443 (nginx 注入会话 cookie)
             └─ 127.0.0.1:8765
                  └─ SSH 反向隧道（经本机 hysteria 出站）─> Mac:51682
                                                   │ 端口自动发现
                                                   ▼
                                      DSH 桌面 host（端口每次启动随机）
```

DSH 的公网入口**不监听任何端口**：nginx 只绑 `127.0.0.1`，外部扫描看不到；手机必须
开代理才能把流量送进服务器。

## 为什么需要服务器

DSH 桌面 App 只监听 `127.0.0.1`，手机在公网直接连不到。这里用一台有公网 IP 的
VPS 做纯转发：Mac 主动 `ssh -R` 把端口顶上去，服务器不跑任何 DSH 组件、不存数据。

## 快速开始

### 1. 配置

编辑 `config.env`（唯一的配置源）：

```ini
DSH_PUBLIC_URL=http://192.0.2.21:28443/  # 公网 IP 字面量，不需要 DNS
TUNNEL_PUBLIC_PORT=28443                   # nginx 在服务器回环上的端口
TUNNEL_REMOTE_PORT=8765                    # ssh -R 绑定的回环端口
SERVER_HOST=192.0.2.21
SERVER_USER=root
DSH_LOCAL_PORT=51682
DSH_AUTHORITY=127.0.0.1:61784              # nginx 改写后的 Host；cookie 绑定它（只是个 loopback 标签，与真实端口无关）
DSH_COOKIE_DAYS=30                         # 会话 cookie 有效期
APP_NAME=DSH
```

### 2. 服务器

```sh
ssh root@<服务器地址> 'bash -s' < deploy/server-bootstrap.sh
```

再部署入口站点（nginx 回环反代 + cookie 注入位 + OUTPUT DNAT，幂等可重跑）：

```sh
ssh root@<服务器地址> 'bash -s' < deploy/server-site.sh
```

可覆盖的变量：`DSH_PORT`(28443)、`TUNNEL_REMOTE_PORT`(8765)、
`DSH_AUTHORITY`(127.0.0.1:61784)、`SERVER_IP`(自动探测)。
加 `PREFIX=/tmp/dry` 只渲染不改线上，便于 diff。

### 3. Mac

先配隧道自己的出站代理（凭据不入库，写到 `~/Library/Application Support/dsh-webview/`）：

```sh
ssh-copy-id root@<服务器地址>      # 一次性

HY2_SERVER=<服务器IP> HY2_PASSWORD=<hysteria 密码> \
HY2_OBFS=<salamander 密码> HY2_SNI=<伪装域名> \
./deploy/setup-tunnel-proxy.sh

./deploy/install-macos.sh
```

装上六个 launchd 启动项：

| 启动项 | 作用 |
| :--- | :--- |
| `com.obcc.dsh-tunnel-proxy` | 本机 sing-box → 服务器 Hysteria2，给隧道提供出站 |
| `com.obcc.dsh-phone-tunnel` | 反向隧道，断线自动重连 + 指数退避 |
| `com.obcc.dsh-desktop-forward` | 固定入口 → 自动发现桌面 host 当前端口 |
| `com.obcc.dsh-cookie` | 每天 04:17 重新签发会话 cookie 并推到服务器 |
| `com.obcc.dsh-schedule` | 每 5 分钟核对静默时段，按需启停隧道与其出站 |
| `com.obcc.dsh-term` | ttyd 终端入口（`codex resume`），仅绑 127.0.0.1 |

日志在 `/tmp/dsh-webview-{tunnel,forward,cookie}.log`。
卸载用 `./deploy/uninstall-macos.sh`。

### 4. App

```sh
./app/build.sh          # 生成 dsh-webview.apk
adb install -r dsh-webview.apk
```

不依赖 Gradle，用 SDK 自带的 aapt2 / d8 / apksigner 直接出包。

## 认证：为什么不走 token

DSH 的浏览器会话靠一次性 launch token 交换 cookie。但这个 token **每次启动随机生成、
只存在进程内存**（不落日志、不落 cookie 库、stdout 是 unix socket），外部拿不到。

而 cookie 本身是 HMAC 签名的：

```
名称: dsh-auth- + base64url(sha256(authority))
值:   v1.{base64url(payload)}.{base64url(HMAC-SHA256(secret, payload))}
payload: {version:1, authority, issuedAt, expiresAt}
```

`secret` 就在 `~/.dsh/.credentials.yaml` 的 `client-connection/browser-session` 里，
所以 Mac 侧可以离线签发，等效于完成 token 交换，且可无限续期：

- `deploy/mint-cookie.sh` 签发 → 推到服务器 `/etc/nginx/snippets/dsh-cookie.conf`
- nginx 对该 location 注入 `Cookie` 头
- `com.obcc.dsh-cookie` 每天重签一次

## 手机端 Codex Web UI（进行中）

在手机上以聊天界面使用 Mac 上的 Codex。**当前进度、未完成项、协议速查与调试命令全部在
[`docs/HANDOFF-codex-web.md`](docs/HANDOFF-codex-web.md)**，接手前先读它。

访问入口：`http://<服务器IP>:28443/codex/`（basic auth，与 `/term/` 同一份口令）

## 手机终端（已否决，保留代码）

除了 DSH 的 WebView，还挂了一个网页终端，用来在手机上 `codex resume`：

```
https://<服务器IP>:28443/term/     ← 端口与 DSH 相同，走同一条隧道
用户名 dsh，口令在服务器 /root/dsh-term-password.txt
```

- 本机 `ttyd` 只绑 `127.0.0.1:7681`，经隧道第二路 `-R 127.0.0.1:8766` 暴露
- 服务器 nginx 做 basic auth，口令不随仓库分发
- **注意**：这是新起一个 `codex` 进程读同一份 rollout 文件，只能看到已落盘的历史并继续对话；
  看不到另一个进程里正在流式输出的那一轮，也不要和桌面 App 同时写同一个会话

## 静默时段

Mac 出站的长连接不需要 24 小时挂着。默认 **23:00 关、08:00 开**：

```sh
./deploy/tunnel-schedule.sh --check        # 只打印判定
NOW_OVERRIDE=23:30 ./deploy/tunnel-schedule.sh --check   # 按指定时刻试算
./deploy/tunnel-schedule.sh                # 立即按当前时间执行一次
```

`com.obcc.dsh-schedule` 每 5 分钟跑一次，兼顾睡眠/唤醒后补跑；只在状态变化时写日志
（`/tmp/dsh-webview-schedule.log`）。改时段只需要动 `config.env` 后重跑
`./deploy/install-macos.sh`。

## 目录

| 路径 | 内容 |
| :--- | :--- |
| `config.env` | 唯一配置源 |
| `scripts/render-config.js` | 生成 App 资源与 launchd 配置 |
| `app/` | Android 客户端（单 Activity + WebView） |
| `deploy/server-bootstrap.sh` | 服务器 sshd 准备 |
| `deploy/desktop-forward.js` | 桌面端口自动发现转发 |
| `deploy/mint-cookie.sh` | 签发会话 cookie 并下发 |
| `deploy/install-macos.sh` | 安装 launchd 启动项 |
| `docs/design.md` | 设计取舍与踩过的坑 |

## 已知限制

- **手机必须开代理**才能访问，否则流量到不了服务器（公网端口不监听）
- 隧道经**本机 sing-box → 服务器 Hysteria2** 出站，墙侧只看到与手机同类的 UDP 流量。
  服务器需要 `OUTPUT` 上对 22 与入口端口各一条 DNAT，否则 hysteria 自连自己会失败
  （该机 hairpin 不可用）
- cookie 格式取自 DSH 内部实现，DSH 升级后若鉴权改动需要重新核对
- `forward.plist` 里写的是 node 的**绝对路径**，升级 node 后要重跑 `./deploy/install-macos.sh`
- 只有 **DSH 桌面 App 作为宿主**时才能实时流；另起 `dsh --profile web` 是第二个进程，
  读同一份会话日志会把正在进行的轮次判成「任务已停止」
- 桌面 App 每次启动端口都会变，转发器按连接实时发现，不需要手工同步
