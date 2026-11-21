#!/bin/bash
# 在 Mac 上安装三个 launchd 启动项：反向隧道 + 桌面端口转发 + 会话 cookie 续签。
# 前置：config.env 已填好、到服务器的 SSH 免密登录可用（公钥已加入 authorized_keys）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AGENTS="$HOME/Library/LaunchAgents"

node "$ROOT/scripts/render-config.js" >/dev/null

# 隧道出站代理需要先配好 Hysteria2 凭据（不入库）
PROXY_CFG="$HOME/Library/Application Support/dsh-webview/tunnel-proxy.json"
if [ ! -f "$PROXY_CFG" ]; then
  echo "缺少 $PROXY_CFG" >&2
  echo "先执行：HY2_SERVER=... HY2_PASSWORD=... HY2_OBFS=... HY2_SNI=... ./deploy/setup-tunnel-proxy.sh" >&2
  exit 1
fi

if ! ssh -o BatchMode=yes -o ConnectTimeout=8 \
      "$(grep '^SERVER_USER=' "$ROOT/config.env" | cut -d= -f2)@$(grep '^SERVER_HOST=' "$ROOT/config.env" | cut -d= -f2)" true 2>/dev/null; then
  echo "无法免密 SSH 到服务器。先执行：ssh-copy-id <user>@<host>" >&2
  exit 1
fi

for name in tunnel-proxy tunnel forward cookie schedule term codexweb; do
  label="com.obcc.dsh-${name}"
  launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
  cp "$ROOT/deploy/$name.plist" "$AGENTS/$label.plist"
  launchctl bootstrap "gui/$(id -u)" "$AGENTS/$label.plist"
  echo "已加载 $label"
done

sleep 3
echo "--- 状态 ---"
launchctl print "gui/$(id -u)/com.obcc.dsh-phone-tunnel" 2>/dev/null | grep -E "^\s+state" || true
launchctl print "gui/$(id -u)/com.obcc.dsh-desktop-forward" 2>/dev/null | grep -E "^\s+state" || true
echo "日志：/tmp/dsh-webview-tunnel.log、/tmp/dsh-webview-forward.log"
