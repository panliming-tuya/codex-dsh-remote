# 交接文档：手机端 Codex Web UI

> 写于 2026-11-21。目标：在手机上以**聊天界面**（不是终端）使用 Mac 上的 Codex。
> 本文只覆盖 Codex 这条线。DSH 那条线是另一套（见 README / docs/design.md），已稳定，不要混改。

## 1. 背景与已否决的方案

| 方案 | 结论 |
| --- | --- |
| 官方 `codex remote-control` + 配对码 | **不可用**。实测 403 `codex_workspace_access_denied`，企业 workspace 未开通 |
| `ttyd` + `codex resume`（终端形态） | **已实现但被否决**：手机上没有 Ctrl/Esc/方向键，完全不具备可用性。代码保留未删（`deploy/term.sh`、`deploy/term.plist.template`、nginx `location /term/`） |
| Web UI + JSON-RPC 桥 | **当前方案**，已完成到"能读会话、能连手机"的程度 |

## 2. 架构

```
手机 App (com.obcc.dshterm / 或浏览器)
  └─ http://192.0.2.21:28443/codex/   [basic auth]
       └─ hysteria2 隧道 (手机开代理时)
            └─ .65 nginx 127.0.0.1:28443  location /codex/
                 └─ 127.0.0.1:8767  (ssh -R)
                      └─ Mac 127.0.0.1:7682  node deploy/codex-web/server.js
                           └─ spawn `codex app-server` (stdio JSON-RPC)
                                └─ 读写 ~/.codex/sessions 与登录态
```

隧道共三路 `-R`，都由 `com.obcc.dsh-phone-tunnel` 建立：

| 服务器端口 | Mac 端口 | 用途 |
| --- | --- | --- |
| 127.0.0.1:8765 | 51682 | DSH Web UI（另一条线） |
| 127.0.0.1:8766 | 7681 | ttyd 终端（已否决，保留） |
| 127.0.0.1:8767 | 7682 | **Codex Web UI** |

## 3. 已完成并验证

- `deploy/codex-web/server.js`：起 `codex app-server`，把 JSON-RPC 暴露成 `POST /rpc` + `GET /events`（SSE）
- `deploy/codex-web/index.html`：会话列表 / 打开会话 / 消息渲染 / 输入框，移动端优先，深色
- `com.obcc.dsh-codexweb`：launchd 常驻，`KeepAlive`，日志 `/tmp/dsh-webview-codexweb.log`
- nginx `location /codex/`：basic auth 复用 `/term/` 那份 htpasswd，`proxy_buffering off` 以支持 SSE
- Android App `com.obcc.dshterm`：纯 WebView 壳，内置 basic auth，指向 `/codex/`

已验证（经 hysteria 代理，从 Mac 模拟手机）：

```
GET  /codex/            -> 200
GET  /codex/health      -> {"ok":true,"running":true}
POST /codex/rpc thread/list      -> 200，返回真实会话
POST /codex/rpc thread/turns/list -> 200，569KB 条目
无口令                   -> 401
```

`thread/turns/list` 是拿消息正文的正确接口；`thread/read` 只返回元数据（`turns` 恒为空）。

## 4. 未完成 / 待验证（接手先看这里）

1. **手机实机未验证**：两机已装 App，但测试时手机上代理（tun）是关的，请求到不了服务器。
   需要：打开 SagerNet/VPN → 开 App → 确认会话列表出现。
2. **`turn/start` 未实测**：后端已白名单放行，前端已接发送逻辑，但没有真正发过消息。
   验证方法：`adb` 或浏览器发一条，观察 `/tmp/dsh-webview-codexweb.log` 与 nginx 日志。
3. **流式增量未验证**：前端监听 `item/agentMessage/delta` 追加文本，未确认字段名与结构
   （`params.delta` 是猜测，需按实际通知核对）。
4. **审批交互缺失**：Codex 的命令执行需要审批，当前 UI 没有任何 approve/deny 入口，
   带工具调用的轮次会卡住。
5. **新建会话未实现**：`thread/start` 在接口里但前端没有入口，只能看/继续已有会话。
6. **中断未接**：`turn/interrupt` 已在白名单，UI 无按钮。

## 5. 协议速查

帧格式：**换行分隔的 JSON**（不是 LSP 的 Content-Length）。握手必须先 `initialize`，
否则后续方法不可用。

请求：`{"jsonrpc":"2.0","id":N,"method":"...","params":{...}}`
响应：`{"id":N,"result":{...}}`
通知：`{"method":"...","params":{...},"emittedAtMs":...}`

已确认可用的方法：

| 方法 | 说明 |
| --- | --- |
| `initialize` | `{clientInfo:{name,title,version},capabilities:null}` |
| `thread/list` | 返回 `{data:[{id,name,preview,updatedAt,...}]}` |
| `thread/read` | `{threadId}`，**只有元数据** |
| `thread/turns/list` | `{threadId,limit,sortDirection:'desc',itemsView:'full'}`，返回 `{data:[{items:[...]}]}` |
| `turn/start` | `{threadId,input:[{type:'text',text}],model?,approvalPolicy?,sandboxPolicy?}` |
| `turn/interrupt` | `{threadId,...}` |

条目类型（`items[].type`）：`userMessage` / `agentMessage` / `commandExecution` /
`fileChange` / `reasoning` / `mcpToolCall` / `plan` 等。

通知里已见的名字：`item/agentMessage/delta`、`item/completed`、`item/started`、
`item/commandExecution/outputDelta`、`thread/name/updated`、`account/updated`、
`configWarning`、`remoteControl/status/changed`。

**协议类型可以自取**（不要靠猜）：

```sh
codex app-server generate-ts --out /tmp/codex-ts     # 98 个 .ts 文件，3.2MB
codex app-server generate-json-schema --out /tmp/x   # JSON Schema
```

`codex` 可执行文件在 `/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`。

## 6. 常用操作

```sh
# 后端
launchctl kickstart -k gui/$(id -u)/com.obcc.dsh-codexweb
tail -f /tmp/dsh-webview-codexweb.log
curl -s localhost:7682/health

# 直连后端（跳过 nginx/tunnel）
curl -s -X POST -H 'content-type: application/json' \
  -d '{"method":"thread/list","params":{}}' localhost:7682/rpc | head -c 300

# 经隧道（模拟手机）
curl -s -x http://127.0.0.1:7891 -u dsh:<口令> \
  http://192.0.2.21:28443/codex/health
# 口令位置：服务器 /root/dsh-term-password.txt（也渲染进 App，见 .term-credentials）

# 服务器配置（幂等，可 PREFIX=/tmp/dry 干跑）
ssh root@192.0.2.21 'bash -s' < deploy/server-site.sh

# 隧道（改动后必须重装 plist）
launchctl kickout gui/$(id -u)/com.obcc.dsh-phone-tunnel

# App
./app-term/build.sh                      # 产出 codex-term.apk
adb -s 75980ed0 install -r codex-term.apk  # 小米；华为是 2KE0219A13025548
```

## 7. 已知坑

- **`-source 8` 不能用 lambda**：`app-term/build.sh` 用 `-source 8 -target 8 -bootclasspath`，
  改成 11 会和 `-bootclasspath` 冲突报 `--boot-class-path` 不允许。写匿名内部类。
- **htpasswd 权限必须 644**：600 时 nginx worker 读不到，返回 500。
- **App 明文放行只对 `192.0.2.21`**，由 `render-config.js` 生成，别手改。
- **手机必须开代理**：公网 `28443` 不监听，靠服务器 `OUTPUT` DNAT 到回环，只有经隧道可达。
- **静默时段**：23:00–08:00 隧道与出站代理会被 `com.obcc.dsh-schedule` 停掉，期间整条链不可用。
- **`thread/read` 的 `turns` 恒为空**，消息要用 `thread/turns/list`。
- **不要用通配符批量删除**（`~/AGENTS.md` 顶部有硬规则）。

## 8. 建议的后续顺序

1. 开手机代理，实机确认会话列表能出来（当前最大不确定性）
2. 修正 SSE 增量字段，让回答能逐字显示
3. 补审批 UI（`item/approval/*` 或 `applyPatchApproval` 相关通知）
4. 补"新建会话"入口（`thread/start`）
5. 补中断按钮（`turn/interrupt`）
6. 决定 `/term/` 与 `com.obcc.dsh-term` 是否下线（已被否决，留着占端口）

## 9. 安全边界

- `/codex/` 只有 basic auth + 隧道可达，口令存服务器 `/root/dsh-term-password.txt`
- 口令同时被渲染进 APK（`app-term` 的 `term_pass`），换口令后要重装 App
- 后端方法白名单在 `server.js` 的 `ALLOWED`，新增方法务必逐个确认真实需要
