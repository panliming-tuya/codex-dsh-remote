# DSH-webview

把 DeepSeek Harness（DSH）桌面端的会话搬到手机上：一个自带地址的 WebView App，
加一套让手机连回 Mac 上那个 DSH 进程的部署脚本。

手机和 Mac 看到的是**同一条实时流**——手机能看着 Mac 上的回答逐字输出，也能直接在
这个会话里继续对话，不需要重开。

```
手机 App ──http──> <服务器>:8765 ──ssh -R──> Mac 127.0.0.1:51682
                                                  │ 端口自动发现
                                                  ▼
                                     DSH 桌面 host（端口每次启动随机）
```

## 为什么需要服务器

DSH 桌面 App 只监听 `127.0.0.1`，手机在公网直接连不到。这里用一台有公网 IP 的
VPS 做纯转发：Mac 主动 `ssh -R` 把端口顶上去，服务器不跑任何 DSH 组件、不存数据。

## 快速开始

### 1. 配置

编辑 `config.env`（唯一的配置源）：

```ini
DSH_PUBLIC_URL=http://<服务器地址>:8765/
TUNNEL_PUBLIC_PORT=8765
SERVER_HOST=<服务器地址>
SERVER_USER=root
DSH_LOCAL_PORT=51682
APP_NAME=DSH
```

### 2. 服务器

```sh
ssh root@<服务器地址> 'bash -s' < deploy/server-bootstrap.sh
```

它会打开 `GatewayPorts clientspecified`（让 `-R` 能绑定公网）和客户端保活
（Mac 休眠后服务器约 90 秒回收死会话，避免端口被占住）。确认防火墙/安全组放行
SSH 端口和 `TUNNEL_PUBLIC_PORT`。

### 3. Mac

```sh
ssh-copy-id root@<服务器地址>      # 一次性，后续隧道免密
./deploy/install-macos.sh
```

装上两个 launchd 启动项：

| 启动项 | 作用 |
| --- | --- |
| `com.obcc.dsh-phone-tunnel` | 反向隧道，断线自动重连 |
| `com.obcc.dsh-desktop-forward` | 固定入口 → 自动发现桌面 host 当前端口 |

日志在 `/tmp/dsh-webview-tunnel.log`、`/tmp/dsh-webview-forward.log`。
卸载用 `./deploy/uninstall-macos.sh`。

### 4. App

```sh
./app/build.sh          # 生成 dsh-webview.apk
adb install -r dsh-webview.apk
```

不依赖 Gradle，用 SDK 自带的 aapt2 / d8 / apksigner 直接出包。

## 首次登录

DSH 的浏览器认证要求先做一次 token 交换：从 DSH 启动时打印的 URL 里拿 `?token=…`。

```sh
grep -o 'http://[^ ]*token=[A-Za-z0-9_-]*' ~/.dsh/logs/startup-*.log | tail -1
```

把整条链接填进 `config.env` 的 `DSH_TOKEN_URL`，重跑 `./app/build.sh` 装上。首次打开后
App 用这个 token 换 cookie（默认 30 天），之后直接打开 `DSH_PUBLIC_URL` 即可。

## 目录

| 路径 | 内容 |
| --- | --- |
| `config.env` | 唯一配置源 |
| `scripts/render-config.js` | 生成 App 资源与 launchd 配置 |
| `app/` | Android 客户端（单 Activity + WebView） |
| `deploy/server-bootstrap.sh` | 服务器 sshd 准备 |
| `deploy/desktop-forward.js` | 桌面端口自动发现转发 |
| `deploy/install-macos.sh` | 安装 launchd 启动项 |
| `docs/design.md` | 设计取舍与踩过的坑 |

## 已知限制

- 只有 **DSH 桌面 App 作为宿主**时才能实时流；另起 `dsh --profile web` 是第二个进程，
  读同一份会话日志会把正在进行的轮次判成「任务已停止」。
- 链路是**明文 HTTP**（token 和 cookie 不加密）。只在可信网络使用，或按
  `docs/design.md#https` 自己加 TLS 并填 `CERT_PIN`。
- 桌面 App 每次启动端口都会变，转发器按连接实时发现，不需要手工同步。
