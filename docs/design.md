# 设计与踩坑记录

这份文档记录的是"为什么这样做"，不是"怎么做"（做法看 README）。每条都来自实际
调试，改动前先读，避免重复踩。

## 1. 为什么必须是单一 host

DSH 的会话状态分两层：

- **磁盘上的会话日志**（`~/.dsh/sessions/<cwd>/session-*.jsonl`）：多个进程共享，
  谁都能读。
- **进程内的实时状态**：模型流、工具调度、轮次归属，只属于正在跑这一轮的进程。

一开始的做法是另起一个 `dsh --profile web` 专门给手机用。结果是手机能看到历史，
但正在进行的轮次在它看来"有开始没结束"，于是显示 **「任务已停止 / DSH 进程在本轮
完成前退出」**——因为这一轮不是它驱动的。

要让手机看到实时输出，手机必须连**同一个进程**。所以方案改成：隧道指回桌面 App
自己的监听端口。

## 2. 为什么需要端口转发器

桌面 App 的启动参数里写死了 `--port 0`，由系统分配端口，每次启动都不一样
（`dsh-desktop-host` 的 `main()` 里那串 args）。隧道是静态配置，指向不了变化的端口。

`deploy/desktop-forward.js` 因此监听一个固定端口，在每次连接时用 `lsof` 找出
「进程名包含 DeepSeek 且监听 127.0.0.1」的端口并转发。缓存 2 秒，避免每条连接都扫。

## 3. 为什么不能简单给桌面 App 加 TLS/固定端口

试过在桌面 profile 的 `cordis.patch.yml` 里替换 `webserver` 行（固定端口 + 证书），
结果整个 harness 起不来：桌面 App 依赖 `webStartup` 上报自己的 URL，行配置被整体
替换后上报的地址和实际监听不一致。

结论：**不要替换桌面 profile 的 `webserver` 行**。如果确实需要 TLS，只能在外层加
（nginx / stunnel 之类），不要动 DSH 自己的监听配置。

## 4. 认证 cookie 的 scheme 绑定

DSH 的认证 cookie 把 `http:` / `https:` 写进签名 audience，且按**监听器自己的协议**
判定。所以：

- 手机拿到的是 `https:` cookie 时，无法通过明文 http 的桌面 host；
- 桌面 host 只讲 http，因此手机也必须用 http，并在**同一 authority** 上完成一次
  token 交换拿到 http cookie。

cookie 的签名密钥在共享的 `~/.dsh/.credentials.yaml`
（`client-connection/browser-session`）。这解释了为什么"先在 A 主机换 cookie、再连
B 主机"能成立：只要 scheme + host + port 一致，密钥是同一把。

## 5. Host 栅栏与 trustedHosts

DSH 的 `/api` 有 Host/Origin 栅栏：只接受 loopback、监听地址本身，或 `trustedHosts`
里的 authority。手机带的是 `Host: <公网IP>:8765`，所以要给桌面 profile 加一行：

```yaml
- id: connection
  name: '@deepseek-ai/dsh-client-connection'
  config:
    trustedHosts: ['<公网IP>:8765']
```

这一行只影响栅栏白名单：`connection` 的另外三个字段（`recovery`、`cookieMaxAgeDays`、
`maxRequestBodyBytes`）都有默认值，而 bundle 本身也只设置了 `trustedHosts`，所以替换
不会重置任何东西。**这是安全的最小改动，不要顺手改 `webserver`。**

## 6. Android 侧的三个坑

| 现象 | 原因 | 解法 |
| --- | --- | --- |
| 内容压住状态栏，看不到时间 | targetSdk 35+ 强制 edge-to-edge | 根布局 `setFitsSystemWindows(true)` |
| 浅色主题下状态栏白底白字 | MIUI 忽略 `statusBarColor` | `APPEARANCE_LIGHT_STATUS_BARS` 让图标变深色 |
| 网页的侧栏按钮会消失 | 它在会话标题栏里，跟着内容滚动 | 用原生 ActionBar 菜单项常驻（`res/menu/app_menu.xml`） |

另外：`onShowFileChooser` 必须实现，否则网页里的附件上传按钮点了没反应。

## 7. 不占公网端口的访问路径

DSH 的入口**不监听任何公网端口**，公网扫不到：

```
手机 (VPN) --hysteria2--> VPS --OUTPUT DNAT--> 127.0.0.1:28443 (nginx)
                              --ssh -R--> Mac:51682 --> DSH
```

三处关键实现：

1. **nginx 只绑 127.0.0.1**，公网侧完全无监听。
2. **OUTPUT DNAT**：手机虽然连的是公网 IP，但连接由服务器上的 hysteria 进程发起，
   所以用 `iptables -t nat -A OUTPUT -d <公网IP> --dport 28443 -j DNAT --to-destination 127.0.0.1:28443`
   把它导到回环。这台机器 **hairpin NAT 不可用**（实测自己连自己公网 IP 超时），
   只能走 OUTPUT 链。
3. **隧道的出站也走 hysteria**：Mac 上常驻一个 sing-box，连服务器的 Hysteria2，
   SSH 通过它的本地端口出站（`ProxyCommand=nc -X connect -x 127.0.0.1:7891 %h %p`）。
   这样家宽到服务器只剩 UDP 的 hysteria 流量，与手机同构，不再有一条
   「家宽 → 海外 VPS:22」的裸 SSH 长连接。

   关键配套：服务器 `OUTPUT` 上要有 **22 和入口端口两条 DNAT**。
   hysteria 服务端收到「连 192.0.2.21:22」时会去拨自己的公网 IP，
   而该机 **hairpin 不可用**，不 DNAT 就会超时。

   > 走过两个弯路：先试过经 Clash 出站，但 Clash 的节点里就包含服务器自身，
   > 选中即自连；且实测它对该 CONNECT 直接关闭。后改为独立 sing-box，稳定。

### Host/Origin 栅栏

实测结论：

| 请求头 | 结果 |
| :--- | :--- |
| `Host: 127.0.0.1`、`localhost`、`127.0.0.1:任意端口` | 放行（401，进认证环节） |
| `Host: <公网IP>:<端口>` | 403 |
| loopback Host **但** `Origin: http://<公网IP>:<端口>` | **403** |

所以 nginx 必须同时改写两个头，缺一个都会 403：

```nginx
proxy_set_header Host   127.0.0.1:61784;
proxy_set_header Origin $dsh_origin;   # 仅当客户端带 Origin 时改写成 loopback
```

好处是**不需要动 `trustedHosts`，也不需要重启 DSH**——§5 那条改配置的思路被这里取代。

SSE 必须 `proxy_buffering off`，否则流式输出会被攒包。

### WebSocket 升级头（踩过的坑）

只配 buffering 不够。缺 `Upgrade`/`Connection` 时页面能打开、`POST /api/*` 也全 200，
但界面会一直停在「重新连接中」、工作区列不出会话——实时通道建不起来：

```nginx
proxy_set_header Upgrade    $http_upgrade;
proxy_set_header Connection $dsh_connection_upgrade;   # map: 有 upgrade 才 upgrade，否则 close
```

`authority` 只是个 loopback 标签，**不需要等于 DSH 的真实监听端口**（那个每次启动都变）。
但 nginx 的 `Host` 与 cookie 的 `authority` 必须**始终一致**，否则 403。

## 7.1 认证：用密钥直接签发 cookie，绕开 launch token

DSH 每个进程 mint 一个**随机** launch token，只存在内存里：不落日志、不进 cookie 库
（实测 Cookies 表 0 条）、stdout 指向 unix socket。所以外部无法读取，也就不可能"抓一次
token 存起来复用"。

但 cookie 是 HMAC 签名的，密钥可从 `~/.dsh/.credentials.yaml`
（`client-connection/browser-session`）读到：

```
名称: dsh-auth- + base64url(sha256(authority))
值:   v1.{base64url({version:1,authority,issuedAt,expiresAt})}.{base64url(HMAC-SHA256(secret, body))}
```

`authority` 取 nginx 改写后的 `127.0.0.1:61784`。Mac 侧离线签发后由 nginx 注入
`Cookie` 头，手机端零配置、自动续期（`com.obcc.dsh-cookie` 每天重签）。

代价：格式依赖 DSH 内部实现，升级后需重新核对。

## 7.2 静默时段

出站长连接不需要全天候。`tunnel-schedule.sh` 按 `TUNNEL_QUIET_START/END`
判定当前该 up 还是 down，再对两个 LaunchAgent 做 bootstrap/bootout。

为什么不用 launchd 的 `StartCalendarInterval` 定点启停：Mac 会睡眠，
定点任务在睡眠中不执行，醒来后也不保证补跑；而 `StartInterval=300` 的
轮询在唤醒后会立即补一次，状态最终一致。脚本自己记录 `schedule.state`，
只在状态翻转时写日志，平时无噪音。

## 7.3 手机终端：为什么只能 resume，不能实时

Codex 与 DSH 的关键差别：DSH 有自带 Web UI（HTTP），一个 WebView 就能共享同一进程；
Codex 只有 **unix socket 上的 JSON-RPC**（`~/.codex/ipc/ipc.sock`），没有 Web 界面。

所以走 `ttyd + codex resume`：能读同一份 rollout 文件、接着聊，但**是新进程**，
看不到另一个进程里正在流式输出的那一轮。若两边同时写同一个会话，还会互相干扰。

要真正做到实时，唯一办法是让 Codex 本身跑在 tmux 里，两端 attach 同一会话
（同一进程），否则无解。

官方 `remote-control` 本可解决，但需要 workspace 开通；实测返回
`codex_workspace_access_denied`（HTTP 403）。

## 8. LiveShare 与这套方案的关系

DSH 自带一个可选的 LiveShare 能力（`dsh-experimental-liveshare`），用于**把会话分享给
别人**，需要独立部署的 Relay 服务端（OAuth、数据库、路由都不随包发布）。它解决的是
"多人看同一个会话"，不是"自己的手机当第二块屏幕"。本项目的方案更轻，也更贴合单人
远程使用的场景。
