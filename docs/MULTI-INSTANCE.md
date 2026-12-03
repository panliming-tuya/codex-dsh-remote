# 一台 VPS 上的多个 Mac 实例

命名实例按 Mac 隔离。每个实例有独立的入口端口、网页账号、SSH 用户和两个回环转发端口。Mac 上仍由各自的 Codex daemon 或 DSH 进程管理会话。旧单实例部署继续使用原配置；新部署使用额外的 Hysteria2 监听端口和新的站点文件。

## 1. 由 VPS 管理员分配实例

在本地编写一份包含全部命名实例的 JSON 清单。清单只含地址、端口和名称，密码与密钥通过各自的配置或凭据文件设置。以下地址和端口是示例。

```json
{
  "serverIp": "203.0.113.10",
  "sshPort": 22,
  "nginxUser": "www-data",
  "instances": [
    { "id": "alpha", "entryPort": 28444, "codexPort": 8768, "dshPort": 8769 },
    { "id": "beta", "entryPort": 28445, "codexPort": 8770, "dshPort": 8771 }
  ]
}
```

核对端口未被 VPS 上的已有部署占用，并确认 `nginxUser` 是该机 nginx worker 的账号。脚本拒绝清单内的重复端口和旧版默认端口。下列命令只生成文件，不连接或改动 VPS。

```bash
node scripts/render-instances.js instances.json instance-bundle
```

| 文件 | VPS 安装位置 |
| --- | --- |
| `nginx.conf` | `/etc/nginx/conf.d/dsh-instances.conf` |
| `sshd.conf` | Debian/Ubuntu 默认的 `/etc/ssh/sshd_config.d/41-dsh-instances.conf`，确认 Include 在已有 Match 块之前 |
| `sudoers` | `/etc/sudoers.d/dsh-instances`，root 所有，权限 `0440` |
| `dsh-instance-cookie` 与 `dsh-instance-network` | `/usr/local/sbin/`，root 所有，权限 `0755` |
| `dsh-instance-network.service`、`hysteria-instances.service` | `/etc/systemd/system/` |
| `hysteria-acl.json` | `/etc/hysteria/instances-acl.json` |

在 VPS 上准备 OpenSSH、nginx、iptables、sudo、util-linux（flock）和 htpasswd。为每台 Mac 创建独立的系统登录账号，例如 `dsh_alpha`、`dsh_beta`，并把各自的公钥写入对应账号的 `authorized_keys`。账号需要可执行服务器强制命令的 Shell（例如 `/bin/sh`），配置中只允许远程 TCP 转发和给本实例更新 DSH Cookie 的强制命令。每个实例还需要一个 root 所有且 nginx worker 组可读的 `/etc/dsh-instances/<id>/` 目录（建议 `0750`），以及单独创建的 `web.htpasswd`（例如用 `htpasswd -c` 初始化，root 所有、nginx worker 组可读，权限 `0640`）。网页账号与密码各实例独立。

先运行 `visudo -cf /etc/sudoers.d/dsh-instances`、`sshd -t` 和 `nginx -t`。用 `sshd -T -C user=dsh_alpha,host=localhost,addr=127.0.0.1` 检查每个用户最终只获分配的 `PermitListen` 端口。先启用 `dsh-instance-network.service` 再重载 sshd、nginx 和启动命名实例代理。网络服务配置入口 DNAT，并在 OUTPUT 链拦截非 nginx worker 对后端转发端口的本机连接；这样已有节点也无法跳过网页认证。更新清单时重新运行网络服务，再重载入口。退役实例时先停用站点和 SSH 账号，再由 VPS 管理员清理该实例的旧防火墙规则。

## 2. 为命名实例开启独立 Hysteria2 监听

使用 Hysteria2 2.14 或更高版本。服务模板运行 `/usr/local/bin/hysteria`，使用专用无登录账号 `dsh_hy2`，读取 `/etc/hysteria/instances.yaml`。给该账号读取配置与证书的权限，包含密码的配置保持 root 和服务组可读，避免给其他用户开放权限。使用一个与现有节点不冲突的 UDP 端口（例如 2443）。若旧节点使用跳跃端口，选择其重定向范围之外的端口。为独立节点准备能通过客户端校验的 TLS 证书。示例里的密码仅作占位，启动前逐个换成独立、强随机密码。

```yaml
listen: :2443
tls:
  cert: /etc/hysteria/instances-fullchain.pem
  key: /etc/hysteria/instances-key.pem
obfs:
  type: salamander
  salamander:
    password: REPLACE_WITH_RANDOM_OBFS_PASSWORD
auth:
  type: userpass
  userpass:
    phone-alpha: REPLACE_WITH_RANDOM_PASSWORD_A
    tunnel-alpha: REPLACE_WITH_RANDOM_PASSWORD_B
    phone-beta: REPLACE_WITH_RANDOM_PASSWORD_C
    tunnel-beta: REPLACE_WITH_RANDOM_PASSWORD_D
acl:
  rulesFile: /etc/hysteria/instances-acl.json
```

生成的 ACL 只允许 `phone-<id>` 访问自己的网页入口，`tunnel-<id>` 访问 VPS 的 SSH 端口。其余目的地被拒绝，包括回环上的原始转发端口。若**同一位用户**拥有多台 Mac，可以在这些实例上都设置相同的 `"phoneUser": "phone-owner"`，让一个手机代理账号访问本人名下的多个入口。不同用户分开。保留每台 Mac 的独立网页凭据与 SSH 密钥。确认生成的配置后开启 `hysteria-instances.service` 并放行这个新 UDP 端口。[Hysteria2 ACL](https://v2.hysteria.network/docs/advanced/ACL/)

## 3. 配置每台 Mac

初始化一个新实例的 Mac 时，将清单给它分配的值写到自己的 `config.local.env`。以 alpha 为例：

```ini
INSTANCE_ID=alpha
SERVER_HOST=203.0.113.10
SERVER_USER=dsh_alpha
SERVER_SSH_PORT=22
TUNNEL_PUBLIC_PORT=28444
CODEX_WEB_REMOTE_PORT=8768
TUNNEL_REMOTE_PORT=8769
HY2_PORT=2443
HY2_PORTS=
HY2_SNI=hy2.example.com
```

所有命名实例使用 `http://VPS_IPV4:入口端口/`，Codex 路径为 `/codex/`。Mac 代理的 `HY2_PASSWORD` 用 `tunnel-alpha:该账号密码` 格式，和节点的混淆密码一起交给已有的 [Mac 安装步骤](DEPLOYMENT.md#3-启用-mac-与手机)。命名实例的代理会验证 Hysteria2 服务端的 TLS 证书。各 Mac 自己使用本机 daemon 和 DSH 会话。命名实例仅建立 Codex 和 DSH 两条转发，旧 `/term/` 入口仅保留在旧版单实例部署中。

DSH Cookie 更新会通过本机代理走受限 SSH 命令，写入自己的 nginx 配置片段。Mac 运行 DSH 并签发过会话密钥后，可用 `launchctl kickstart "gui/$(id -u)/com.obcc.dsh-cookie"` 再刷新一次。若从旧实例迁移，安排单独维护窗口再安装新配置，因为 Mac 的这些 launchd 标签按每台机器一个实例使用。

## 4. 在手机上切换

Android 安装使用同一台 VPS 地址生成的 APK。菜单里选择「切换 Mac」，输入 Mac 名称、带端口的入口地址和该实例的**网页**用户名与密码，两款 App 分别保存连接列表。网页凭据在手机应用私有存储中。APK 构建用的 `.term-credentials` 可为用户预配默认连接。

手机代理使用该用户的 Hysteria2 账号，例如 `phone-alpha:该账号密码`。在同一账号允许的几台 Mac 之间，可以直接在 App 内切换。如果换到另一用户的连接，要先在外部代理里切到同一用户的 Hysteria2 节点，App 的菜单只切换网页入口。本机代理路由需涵盖所选实例的入口地址和端口。

## 5. 验收

- 用 alpha、beta 各自的连接核对两个 Codex 标题和 DSH 会话能区分。在错误实例上使用对方网页账号应收到 HTTP 401。
- 用 `hysteria acl test` 验证手机身份只能到所属入口，访问其他入口或回环转发端口会被拒绝；隧道身份只可到 SSH 端口。
- 关闭 alpha 的 Mac 隧道，验证 beta 保持可用。alpha 恢复后重新打开同一会话。
- 在手机同一 App 中保存两条获准连接并往返切换，验证两个端口分别触发自己的 HTTP 认证，历史和会话从各自 Mac 读取。
