# DSH-webview

这个项目有两个 Android 入口。**Codex** 用来从手机接续 Mac 网页发起的任务，支持实时输出、审批、停止和继续对话。**DSH** 用来访问 Mac 上已有的 DeepSeek Harness 桌面会话。两个入口共用服务器和 SSH 隧道。

## 使用 Codex

1. Mac 浏览器打开本机网页，默认是 `http://127.0.0.1:7682/`。选工作目录，发出第一条消息。
2. 手机连上已配置的代理，打开 **Codex**。点菜单栏的侧边栏按钮，按目录找到同一条对话。可以中途加入，也可以在审批等待时关闭页面，稍后回来处理。
3. 对话行右侧的 `⋯` 提供重命名和永久删除。删除也会影响派生的子会话，页面会再次确认。

[方案、能力边界和运维说明](docs/HANDOFF-codex-web.md) · [架构取舍与历史记录](docs/design.md)

## 配置自己的服务器

[config.env](config.env) 列出公共默认值。机器专用值放在仓库根目录的 `config.local.env`，同名项覆盖默认值。采用逐行 `KEY=value`，使用绝对路径，不使用 shell 引号、变量展开或行尾注释。

```ini
# config.local.env 示例。以下地址仅用于说明。
SERVER_HOST=203.0.113.10
SERVER_USER=root
SERVER_SSH_PORT=2222
TUNNEL_PUBLIC_PORT=28443
CODEX_WEB_PATH=/codex/
```

| 配置项 | 影响范围 |
| --- | --- |
| `SERVER_HOST`、`SERVER_USER`、`SERVER_SSH_PORT` | 服务器部署、Mac 隧道和 SSH 连接 |
| `SERVER_IP` | 服务器 DNAT 使用的公网 IPv4。SSH 主机为 IPv4 时自动沿用，使用域名时单独填写 |
| `DSH_PUBLIC_URL`、`TUNNEL_PUBLIC_PORT` | 手机访问的源地址与服务器 nginx 回环监听端口。未指定 URL 时按 HTTP、服务器主机及入口端口组合 |
| `CODEX_WEB_PATH` | Codex 手机入口路径，APK 和 nginx 共用，默认 `/codex/` |
| `CODEX_WEB_LOCAL_PORT`、`CODEX_WEB_REMOTE_PORT` | Mac 网页监听端口和服务器上的 SSH 回环转发端口 |
| `CODEX_WEB_CWD`、`CODEX_WEB_SOCKET` | 新对话的默认工作目录，以及 Mac 本机 daemon 的 Unix socket |
| `HY2_SERVER`、`HY2_PORT`、`HY2_PORTS`、`HY2_SNI`、`TUNNEL_PROXY_PORT` | Mac 出站代理的服务地址、端口、TLS 主机名和本机监听端口 |
| `TUNNEL_QUIET_START`、`TUNNEL_QUIET_END` | 隧道静默时段。默认 23:00 到次日 08:00，本机网页仍可使用 |

手机 Basic Auth 账号和口令单独保存在本机 `.term-credentials`（`user=…` 和 `pass=…` 两行）。构建会把它们写入 Codex APK，APK 应只交给该账号的使用者。出站代理密码单独交给安装脚本。覆盖文件、凭据和生成的 App 资源均由 Git 忽略。

## 部署与更新

**服务器**需要 nginx、OpenSSH、iptables 和 systemd。用配置的 SSH 用户和端口完成服务器准备，首次安装可参考 `deploy/server-bootstrap.sh`。从 Mac 应用站点配置，SSH 账号需有管理 nginx 和 systemd 的权限。

```sh
node scripts/render-config.js --deploy-site
```

只想查看生成的 nginx 文件时，可在 Mac 临时目录预览。此命令不连接服务器。

```sh
preview="$(mktemp -d)"
node scripts/render-config.js --render-site | PREFIX="$preview" bash
cat "$preview/etc/nginx/sites-available/dsh"
rm -r "$preview"
```

**Mac** 需要正在运行的 Codex 共享 daemon。首次部署先用 `deploy/setup-tunnel-proxy.sh` 准备出站代理，在环境中提供 `HY2_PASSWORD` 和 `HY2_OBFS`。随后运行：

```sh
./deploy/install-macos.sh
```

安装器生成 Android 资源和 launchd 配置，并加载网页桥接、隧道、代理、调度与原有 DSH 服务。Codex 网页只监听本机回环地址。服务器 nginx 在配置的路径验证 Basic Auth，再经 SSH 隧道转到 Mac。

**Android** 使用本地 Android SDK 和 JDK 17 构建。Codex 与 DSH 的包可以同时安装。

```sh
./app-term/build.sh && adb install -r codex-term.apk
# 如需 DSH 桌面入口
./app/build.sh && adb install -r dsh-webview.apk
```

仅改聊天页面时刷新即可。改手机入口地址、路径、凭据或原生界面时重新构建并覆盖安装。改 SSH、端口或路由时，按[配置生效范围](docs/HANDOFF-codex-web.md#配置变更如何生效)更新对应服务。

## 其他入口

- DSH 桌面转发器根据监听进程发现桌面端的动态端口。DSH 的主机设置、会话认证和协议限制见[设计记录](docs/design.md)。
- `/term/` 保留旧的 ttyd 终端。它可以恢复已落盘的 Codex 历史。需要中途查看网页任务或审批时使用 Codex 网页入口。
