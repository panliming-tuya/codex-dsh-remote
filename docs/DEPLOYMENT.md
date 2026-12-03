# Codex & DSH Remote · AI 部署手册

VPS 提供 Hysteria2 节点和只监听回环的 nginx 入口。Mac 的常驻 SSH 反向隧道先接入本机 sing-box，再通过 Hysteria2（UDP）连接 VPS。手机连上该节点后，打开 Codex 或 DSH 入口。SSH 部署命令、起隧道前清理旧转发及 DSH Cookie 刷新仍可能短时直连。端口和两段流量见 [系统设计](design.md#两段网络连接)。

本手册描述旧版单实例部署。共享 VPS 上需要多个独立 Mac 时，按 [多实例部署手册](MULTI-INSTANCE.md) 配置命名实例。

## 0. 预检与执行顺序

先从用户请求、本机配置和已有服务确定目标与范围。明确需要 Codex、DSH 或两个入口，是新建部署、迁移还是排障。示例地址与 TLS 名称仅用于说明，执行前解析实际值。若无法确定目标主机或当前账号无权限，先报告缺项，再执行独立可验证的步骤。

| 位置 | 只读预检 | 下一步 |
| --- | --- | --- |
| Mac | 检查本机是否已有 `config.local.env`、Node.js、npm、sing-box 和所需桌面 App。用 `launchctl` 查现有服务，迁移时记录当前入口 | 复用有效的用户配置，从具体变动的阶段开始 |
| Linux VPS | 用目标 SSH 账号验证公钥登录，查 nginx、Hysteria2、监听端口与当前 DNAT | 空白机先走第 1 步，已有节点从第 2 步开始 |
| Android | 用 `adb devices -l` 核对目标手机，检查它实际使用的节点 | 在网页入口和 Mac 服务健康后构建并装相应 APK |

所有针对仓库的命令在 Mac 的仓库根目录运行。SSH 命令内的操作发生在 VPS。下载部署脚本后，核对版本、语法和预期副作用。订阅链接、令牌、证书私钥和真实口令仅在授权的机器间转移。

## 1. 空白 VPS 安装 Hysteria2

使用带 systemd 的 Debian 或 Ubuntu、公网 IPv4，并准备 root SSH 公钥登录。已有节点可核对 Hysteria2 的端口和凭据后直接进入第 2 步。

在 Mac 上从 [Hysteria2 部署 Gist](https://gist.github.com/panliming-tuya/70e6f35c9db83863f1ed35923d912aa4) 下载脚本。下方命令使用已核对的脚本版本。运行前将服务器地址和 SSH 端口换成实际值。先确认目标是新 VPS，Gist 会安装服务并修改系统网络配置。

```bash
SERVER_HOST=203.0.113.10
SERVER_SSH_PORT=22
work_dir="$(mktemp -d)"
(
  set -e
  curl -fsSL "https://gist.githubusercontent.com/panliming-tuya/70e6f35c9db83863f1ed35923d912aa4/raw/a59fa82dd8deaa48b8729fb5972204dcedb69333/hy2-deploy.sh" -o "$work_dir/hy2-deploy.sh"
  bash -n "$work_dir/hy2-deploy.sh"
  scp -P "$SERVER_SSH_PORT" "$work_dir/hy2-deploy.sh" "root@$SERVER_HOST:/root/hy2-deploy.sh"
  ssh -p "$SERVER_SSH_PORT" "root@$SERVER_HOST" 'bash /root/hy2-deploy.sh'
)
deploy_result=$?
rm -r "$work_dir"
test "$deploy_result" -eq 0
```

该脚本用于空白服务器，会安装 Hysteria2（UDP 443）和 VLESS Reality（TCP 443），默认启用 UDP 20000–50000 跳转到 443，并配置独立订阅服务。安全组放行所用的 UDP 端口。使用 Gist 的 HTTPS 订阅时，再按其说明放行分配的订阅 TCP 端口和 ACME 所需的 TCP 80。VLESS Reality 使用的 TCP 443 按需放行。

脚本会输出客户端配置的位置，例如 `/root/singbox_client.json` 和 `/root/clash_client.yaml`。在相应的 Hysteria2 节点里读取 `password`、`obfs.password` 和 `tls.server_name`。配置文件、分享链接、订阅 URL 和服务端凭据保留在自己的设备上。

也可以使用 Hysteria2 官方安装器。为本项目配置与客户端一致的认证密码、Salamander 密码和 TLS 名称。当前 Mac 出站配置使用端口跳跃，服务端需提供对应的 UDP 范围。现有 VPS 也可以复用已配置的节点。[官方安装脚本](https://v2.hysteria.network/docs/getting-started/Server-Installation-Script/) · [服务端配置](https://v2.hysteria.network/docs/advanced/Full-Server-Config/) · [sing-box Hysteria2 出站](https://sing-box.sagernet.org/configuration/outbound/hysteria2/)

## 2. 安装网页入口

在 VPS 上准备 OpenSSH、nginx、iptables 和 OpenSSL。管理用 SSH 端口只需对管理端可达。nginx 的 DSH/Codex 端口（默认 TCP 28443）和 SSH 反向转发端口（默认 TCP 8765–8767）使用服务器回环地址。

在 Mac 的仓库根目录创建 `config.local.env`。以下地址和 TLS 名称是示例。Gist 默认监听 UDP 443，并保留端口跳跃，因此示例显式覆盖了 `HY2_PORT`。

```ini
SERVER_HOST=203.0.113.10
SERVER_USER=root
SERVER_SSH_PORT=22
TUNNEL_PUBLIC_PORT=28443
HY2_PORT=443
HY2_PORTS=20000:50000
HY2_SNI=hy2.example.com
TUNNEL_QUIET_START=00:00
TUNNEL_QUIET_END=08:00
```

`SERVER_HOST` 使用域名时，额外设置 `SERVER_IP` 为 VPS 公网 IPv4。手机入口的 URL 应指向同一台 VPS 的公网 IPv4 和 `TUNNEL_PUBLIC_PORT`，这样服务器内的 OUTPUT DNAT 能把连接送到 nginx 回环监听。默认路径是 `/codex/`。

| 覆盖项 | 作用 |
| --- | --- |
| `DSH_PUBLIC_URL`、`TUNNEL_PUBLIC_PORT`、`CODEX_WEB_PATH` | 手机入口、nginx 的回环端口和 Codex 路径。若 SSH 用域名而手机按公网 IPv4 进站，显式覆盖 `DSH_PUBLIC_URL`。 |
| `CODEX_WEB_CWD`、`CODEX_WEB_SOCKET` | Mac 本地默认工作目录和共享 daemon socket。 |
| `CODEX_WEB_LOCAL_PORT`、`CODEX_WEB_REMOTE_PORT` | Mac 上的 Codex Web 端口和 VPS 回环上的反向转发端口。 |
| `HY2_SERVER`、`HY2_PORT`、`HY2_PORTS`、`HY2_SNI`、`TUNNEL_PROXY_PORT` | Mac 的 Hysteria2 出站节点、跳跃端口、TLS 名称和本地代理端口。`HY2_SERVER` 留空时沿用 `SERVER_HOST`。 |
| `TUNNEL_KEEP_AWAKE` | 默认 `1`。隧道守护运行期间防空闲休眠，屏幕可照常熄灭。设为 `0` 后使用系统原有的休眠策略。 |
| `TUNNEL_QUIET_START`、`TUNNEL_QUIET_END` | Mac 的远程隧道关闭与恢复时间。仓库默认 23:00 关闭、08:00 恢复。本节示例覆盖为零点关闭。launchd 按 Mac 本地时间触发，睡眠错过的触发在唤醒后按当时的时间对齐状态。 |

`config.env` 提供公共默认值。`config.local.env` 使用逐行 `KEY=value`，路径使用绝对路径，值不做 Shell 展开。

```bash
server="$(node scripts/render-config.js --get SERVER_HOST)"
port="$(node scripts/render-config.js --get SERVER_SSH_PORT)"
account="$(node scripts/render-config.js --get SERVER_USER)"
ssh -p "$port" -o BatchMode=yes "$account@$server" 'bash -s' < deploy/server-bootstrap.sh
node scripts/render-config.js --deploy-site
```

`server-bootstrap.sh` 会备份并校验 sshd 配置。`--deploy-site` 启用 nginx 站点与 `dsh-dnat.service`。首次运行会建立 Basic Auth 账号 `dsh`，口令写在服务器上的 `/root/dsh-term-password.txt`。通过 SSH 读取后，填入 Mac 本地的 `.term-credentials`，格式为两行 `user=dsh` 和 `pass=实际口令`。Android 构建会嵌入口令，安装包仅交给该账号的使用者。

如果想预览 nginx 配置，使用临时目录运行渲染器。

```bash
preview="$(mktemp -d)"
node scripts/render-config.js --render-site | PREFIX="$preview" bash
cat "$preview/etc/nginx/sites-available/dsh"
rm -r "$preview"
```

`deploy/harden-sub.sh` 面向仍使用旧版 nginx `sites-available/sub` 订阅站点的独立维护场景。当前 Gist 已自带订阅服务与加固，无需在新机上额外执行这份脚本。

## 3. 启用 Mac 与手机

Mac 准备 Node.js、npm 和支持端口跳跃的 sing-box。启动脚本默认使用 `~/.local/bin/sing-box`。使用 Codex 时，确认 Codex App 及共享 daemon 正在运行。使用 DSH 时，先启动桌面 App，并确认 Mac 上供启动项调用的 `python3` 能导入 `yaml`（PyYAML），供 Cookie 签发使用。仅旧 `/term/` 入口需要 ttyd，模板指向 `/opt/homebrew/bin/ttyd`。安装器会短时直连 SSH，检查当前 Mac 用户的公钥登录。

在 Bash 中输入第 1 步取得的 Hysteria2 密码与 Salamander 密码。代理配置写到用户目录，权限为 `0600`。Mac 出站配置兼容 Gist 的自签证书，当前生成器将 sing-box 的 `tls.insecure` 设为 `true`。

```bash
(
  set -e
  read -r -s -p 'Hysteria2 password: ' HY2_PASSWORD
  printf '\n'
  read -r -s -p 'Salamander password: ' HY2_OBFS
  printf '\n'
  HY2_PASSWORD="$HY2_PASSWORD" HY2_OBFS="$HY2_OBFS" ./deploy/setup-tunnel-proxy.sh
  unset HY2_PASSWORD HY2_OBFS
  mkdir -p "$HOME/Library/LaunchAgents"
  ./deploy/install-macos.sh
)
```

检查电源保活时，用 `pmset -g assertions` 核对 `caffeinate` 的 `PreventUserIdleSystemSleep`，并确认该进程的 `-w` 参数对应隧道守护的 PID。静默时段卸载隧道守护后，它会自动释放这份断言。其他 App 或手动启动的保活进程各自管理，盖合屏幕和主动选择睡眠也由系统处理。

### Android 构建与安装

在 Mac 上确认 Android SDK Platform 36、Build Tools 36.0.0、JDK 17 和目标设备。按范围构建 Codex、DSH 或两者。下方示例的 `ANDROID_SERIAL` 需设为 `adb devices -l` 查到的目标序列号。

```bash
# Codex 入口
./app-term/build.sh && adb -s "$ANDROID_SERIAL" install -r codex-term.apk
# DSH 入口
./app/build.sh && adb -s "$ANDROID_SERIAL" install -r dsh-webview.apk
```

手机代理选择这台 VPS 的 Hysteria2 节点，将应用访问流量路由到该节点。使用 DSH 入口时，在 Mac 上启动 DeepSeek Harness。只有网页前端改动时刷新页面即可。手机入口、凭据或原生界面有变动时按需重新构建并安装。

备用 VPS 使用相同的服务器准备步骤。Mac 上另准备支持备用节点的 sing-box 配置文件，再通过 `BACKUP_HOST` 和必要的 `CFG`、`BACKUP_PROXY_PORT` 参数启动 `deploy/backup-tunnel.sh`。代理配置的监听端口要与 `BACKUP_PROXY_PORT` 一致。

## 4. 验收与定位

| 检查点 | 验证方式 |
| --- | --- |
| Mac 上的 Codex 服务 | 用配置的 `CODEX_WEB_LOCAL_PORT` 请求 `/health`（默认 `http://127.0.0.1:7682/health`），再在 Mac 网页打开会话列表。 |
| Mac 上的 DSH 转发 | 确认桌面 App 运行，核对 `com.obcc.dsh-desktop-forward` 及动态端口发现日志 `/tmp/dsh-webview-forward.log`。查 `/tmp/dsh-webview-cookie.log` 确认签发和 nginx 重载。 |
| VPS 上的 Hysteria2 | `systemctl is-active hysteria-server` 与 `ss -lun` 检查服务和 UDP 监听。 |
| VPS 上的站点与转发 | `nginx -t`、`systemctl is-active dsh-dnat`、`ss -lnt` 核对 nginx 和反向转发仅监听回环。 |
| Mac 上的常驻隧道 | `launchctl print "gui/$(id -u)/com.obcc.dsh-phone-tunnel"` 核对任务状态。确认运行中的 SSH 参数含本地 `ProxyCommand`，用 `lsof` 核对代理端口上的本地 TCP 和 sing-box 的对外 UDP。失败时看 `/tmp/dsh-webview-tunnel.log`。 |
| 手机端到端 | 选择对应的 Hysteria2 节点。Codex 打开列表后进入 Mac 网页发起的测试会话并核对实时输出。启用 DSH 时，核对手机能打开 Mac 正在使用的会话。 |

手机打不开时，依次检查节点、静默时段、VPS nginx 与 DNAT、VPS 回环转发端口，以及 Mac 本机服务。Codex 页面能打开但列表报错时，检查 daemon 查询。列表正常但进会话重连时，检查 SSE 的首帧和实时增量。详细见 [Codex 分段排查](HANDOFF-codex-web.md#分段排查) 和 [配置生效范围](HANDOFF-codex-web.md#配置变更如何生效)。

### 验收报告

逐项记录 Mac 服务、VPS 回环入口、SSH 隧道、Android 安装和手机端到端验证。每项给出执行位置、实际观察结果及通过或阻塞状态。不可用的设备、账号或连接保留为未验证，并说明具体原因。清理此次生成的临时目录，保留用户实际要用的安装包。
