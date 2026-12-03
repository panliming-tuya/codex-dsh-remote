# Codex & DSH Remote 部署手册

链路由三部分组成。VPS 提供 Hysteria2 节点和只监听回环的 nginx 入口。Mac 使用 sing-box 连接同一节点，建立 SSH 反向转发。手机连上该节点后，打开 Codex 或 DSH 入口。

## 1. 空白 VPS 安装 Hysteria2

使用带 systemd 的 Debian 或 Ubuntu、公网 IPv4，并准备 root SSH 公钥登录。已有节点可核对 Hysteria2 的端口和凭据后直接进入第 2 步。

**使用维护者的 Gist**。在已用 `gh` 登录的 Mac 上给 `HY2_GIST_ID` 赋值，填写 Gist 的 ID，不需要把它写入仓库。运行前将下方服务器地址和 SSH 端口换成实际值。

```bash
SERVER_HOST=203.0.113.10
SERVER_SSH_PORT=22
work_dir="$(mktemp -d)"
(
  set -e
  gh gist view "${HY2_GIST_ID:?请填写 Gist ID}" --filename hy2-deploy.sh --raw > "$work_dir/hy2-deploy.sh"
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

**没有 Gist 访问权限时**，可以使用 Hysteria2 官方安装器。为本项目配置与客户端一致的认证密码、Salamander 密码和 TLS 名称。当前 Mac 出站配置使用端口跳跃，服务端需提供对应的 UDP 范围。现有 VPS 也可以复用已配置的节点。[官方安装脚本](https://v2.hysteria.network/docs/getting-started/Server-Installation-Script/) · [服务端配置](https://v2.hysteria.network/docs/advanced/Full-Server-Config/) · [sing-box Hysteria2 出站](https://sing-box.sagernet.org/configuration/outbound/hysteria2/)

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

Mac 准备 Node.js、npm 和支持端口跳跃的 sing-box。启动脚本默认使用 `~/.local/bin/sing-box`。确认 Codex App 及共享 daemon 正在运行。安装器需要当前 Mac 用户能以公钥直接 SSH 登录 VPS 执行管理操作。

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

按 [README 的 Android 构建步骤](../README.md#部署与更新) 安装 Codex。手机代理选择这台 VPS 的 Hysteria2 节点，并把 Codex & DSH Remote 的访问流量路由到该节点。使用 DSH 入口时还需启动 Mac 上的 DeepSeek Harness。

备用 VPS 使用相同的服务器准备步骤。Mac 上另准备支持备用节点的 sing-box 配置文件，再通过 `BACKUP_HOST` 和必要的 `CFG`、`BACKUP_PROXY_PORT` 参数启动 `deploy/backup-tunnel.sh`。代理配置的监听端口要与 `BACKUP_PROXY_PORT` 一致。

## 4. 验收与定位

| 检查点 | 验证方式 |
| --- | --- |
| Mac 上的 Codex 服务 | `curl -fsS http://127.0.0.1:7682/health` 默认返回共享 daemon 的健康状态 |
| VPS 上的 Hysteria2 | `systemctl is-active hysteria-server` 与 `ss -lun` 检查服务和 UDP 监听 |
| VPS 上的站点与转发 | `nginx -t`、`systemctl is-active dsh-dnat`、`ss -lnt` 核对回环上的 nginx 与 SSH 转发端口 |
| Mac 上的隧道 | `launchctl print "gui/$(id -u)/com.obcc.dsh-phone-tunnel"` 查看状态，失败时查看 `/tmp/dsh-webview-tunnel.log` |
| 手机端到端 | 打开 Codex，确认列表可加载，再进入 Mac 网页发起的测试会话确认能收到实时输出 |

网页完全打不开时，先核对手机节点、静默时段和 DNAT。nginx 返回 502 时，先检查服务器上的 Codex 反向转发端口和 Mac 本地健康检查。网页已打开但列表失败时，检查共享 daemon 的会话查询。各项变更的生效范围见 [Codex 运维说明](HANDOFF-codex-web.md#配置变更如何生效)。
