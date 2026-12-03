# 系统设计

Codex & DSH Remote 把 Mac 上已经运行的会话接到 Android。VPS 提供网络入口，Codex daemon 和 DeepSeek Harness 的会话仍在 Mac 上。部署和迁移按 [AI 部署手册](DEPLOYMENT.md) 执行，Codex 的功能边界见 [Codex 运维说明](HANDOFF-codex-web.md)。

## 两段网络连接

```text
Android ── Hysteria2 / UDP ──> VPS Hysteria2 ── OUTPUT DNAT ──> VPS nginx
                                                                   │
                                                          VPS 回环转发端口
                                                                   │
                                                              Mac 本机服务

Mac ssh -N -R ── 本地 CONNECT ──> Mac sing-box ── Hysteria2 / UDP ──> VPS Hysteria2
                                                                      │
                                                      OUTPUT DNAT ──> VPS sshd
```

Android 的代理把目标为 VPS 公网 IPv4 和 `TUNNEL_PUBLIC_PORT` 的请求交给 VPS 上的 Hysteria2。服务器的 OUTPUT DNAT 将这段 TCP 连接送到 nginx 的回环监听。nginx 根据路径选择 VPS 上的 SSH 转发端口，转发通道最终由 Mac 连接本机服务。

Mac 主动用 `ssh -N -R` 建立并维持反向转发。VPS 的 sshd 在回环地址监听这些转发端口。SSH 的 `ProxyCommand` 先接入本机 sing-box（默认 `127.0.0.1:7891`），跨网流量由 Hysteria2 经 UDP 承载。VPS 的另一条 OUTPUT DNAT 把代理发给本机公网地址和 `SERVER_SSH_PORT` 的 TCP 请求送回本机 sshd。

需要区分两段流量：常驻反向隧道走 Hysteria2。SSH 预检、应用服务器配置、每次起隧道前清理旧转发和 DSH Cookie 刷新仍可能短时直连 VPS 的 SSH 端口。隧道断开后，Mac 的监督脚本按退避策略重连。

### 默认端口与入口

| nginx 路径 | VPS 回环转发 | Mac 回环服务 | 认证及用途 |
| --- | --- | --- | --- |
| `/codex/` | `8767` | `7682` | nginx Basic Auth，Mac 的 Codex Web 桥接 |
| `/` | `8765` | `51682` | nginx 注入桌面会话 Cookie，Mac 的 DSH 动态端口转发 |
| `/term/` | `8766` | `7681` | nginx Basic Auth，旧 ttyd 终端入口，依赖 Mac 上的 ttyd |

nginx 默认监听 VPS 的 `127.0.0.1:28443`。这些网页入口和 SSH 反向转发监听均在回环地址。Mac 本地 Codex 浏览器直接访问 `http://127.0.0.1:7682/`。

## Codex 入口

Android 的 `app-term/` 是 WebView 壳。网页界面与 HTTP 桥接在 `deploy/codex-web/`，Mac 浏览器和 Android 共用。网页从服务读取 HTML、JS 和 CSS，通过 SSE 订阅事件，用 HTTP RPC 提交消息、审批和停止请求。桥接以应用服务器协议连接 Mac 上的 Codex daemon Unix socket。

### 写入权与审批

- 网页发起或成功接续的会话由桥接建立订阅。当前运行轮次的实时事件和待审批请求会发到订阅同一会话的网页。
- Mac 原客户端持有写入权时，桥接读取已落盘的轮次和待接收消息。用户沿用现有模型和权限发送时，消息入原会话队列，由原客户端处理。该轮的审批和停止留在持有写入权的客户端。
- 桥接把已由网页创建或续聊的会话 ID 保存在 Mac 用户目录。会话历史由 daemon 保存。待审批请求只存在桥接进程的内存中，因此重启桥接会丢失这份审批记录。

### 列表、历史与重连

- 列表通过 daemon 的当前账号索引查询，每页最多 60 条。侧边栏支持按最近会话或工作目录查看。
- 打开会话首屏取最近 2 轮，并合并桥接收到的当前轮次内容。滚到顶部时用 daemon 游标向前补载，每页最多 5 轮，旧消息插到前面并保留阅读位置。
- 页面内存保留最近离开的 5 个会话及已加载的历史。切回先恢复内容和阅读位置，再重新订阅。若缺少一段新轮次，可在两段之间补载。
- 后端通过 SSE 发送首屏和变更。外部客户端的轮询在首帧写完后启动，限流单独计算实时推送的积压。这个顺序避免长历史尚在传输时被误判成慢连接。

## DeepSeek Harness 入口

Android 的 `app/` 访问 Mac 上正在运行的 DeepSeek Harness 桌面进程。桌面端启动时使用动态回环端口。 `deploy/desktop-forward.js` 用 `lsof` 发现该端口，把固定的 Mac 回环入口转到桌面进程，端口发现缓存 2 秒。

nginx 对 DSH 请求改写 Host，并在客户端发送 Origin 时将 Origin 改写为同一回环 authority。nginx 还透传 WebSocket 升级头并关闭响应缓冲。 `deploy/mint-cookie.sh` 在 Mac 读取 DSH 的浏览器会话签名密钥，签发 Cookie 后将配置片段传给 VPS nginx。签名密钥留在 Mac，nginx 注入的 Cookie 与改写后的 authority 一致。依赖 DSH 内部认证格式，升级桌面版后要复测。

旧方案曾尝试修改桌面 Web 监听和 `trustedHosts`，以及为手机启动独立 DSH 进程。当前实现通过 nginx 和端口转发适配桌面进程，手机直接读同一进程的实时状态。

## 运行、配置与产物

- `config.env` 提供公共默认值，`config.local.env` 覆盖机器配置。渲染脚本生成启动项、Android 资源和服务器站点参数。Basic Auth 口令通过本地 `.term-credentials` 写入 Codex APK。Mac sing-box 的认证和混淆密码写入用户目录中的代理配置。
- `com.obcc.dsh-schedule` 在静默的开始与结束时分别触发，按 Mac 本地时间启停常驻隧道和它专用的 sing-box。装载时也会按当前时间对齐。睡眠错过的事件在唤醒时补跑，脚本按当时的时间决定状态。
- `TUNNEL_KEEP_AWAKE` 默认开启。隧道守护用 `caffeinate -i -w` 绑定自己的进程生命周期，隧道开放和重连期间保持 Mac 可响应。守护退出时释放空闲休眠断言，系统的长期电源设置和屏幕休眠仍由 macOS 管理。
- `/term/` 保留从手机启动 Codex CLI 的兼容路径。CLI 进程恢复的是会话历史。网页入口通过共享 daemon 接续正在执行的任务。
- Git 忽略覆盖配置、生成的资源、签名密钥和 APK。部署入口与凭据使用本机文件，仓库内的脚本和样例使用占位值。
