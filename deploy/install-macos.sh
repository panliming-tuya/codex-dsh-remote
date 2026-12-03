#!/bin/bash
# 按各 plist 声明的 Label 安装本机服务。
# 前置：config.env 已填好、到服务器的 SSH 免密登录可用（公钥已加入 authorized_keys）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AGENTS="$HOME/Library/LaunchAgents"

npm ci --prefix "$ROOT/deploy/codex-web" --omit=dev --ignore-scripts --no-audit --no-fund
node "$ROOT/scripts/render-config.js" >/dev/null

# 隧道出站代理需要先配好 Hysteria2 凭据（不入库）
PROXY_CFG="$HOME/Library/Application Support/dsh-webview/tunnel-proxy.json"
if [ ! -f "$PROXY_CFG" ]; then
  echo "缺少 $PROXY_CFG" >&2
  echo "先执行：HY2_SERVER=... HY2_PASSWORD=... HY2_OBFS=... HY2_SNI=... ./deploy/setup-tunnel-proxy.sh" >&2
  exit 1
fi

get_setting() { node "$ROOT/scripts/render-config.js" --get "$1"; }
instance="$(get_setting INSTANCE_ID)"
if [ -z "$instance" ] && ! ssh -p "$(get_setting SERVER_SSH_PORT)" -o BatchMode=yes -o ConnectTimeout=8 \
      "$(get_setting SERVER_USER)@$(get_setting SERVER_HOST)" true 2>/dev/null; then
  echo "无法免密 SSH 到配置的服务器，请检查地址、SSH 端口和公钥" >&2
  exit 1
fi

jobs=(tunnel-proxy tunnel forward cookie schedule codex-web)
if [ -z "$instance" ]; then jobs+=(term); fi
for name in "${jobs[@]}"; do
  plist="$name.plist"
  label=$(/usr/libexec/PlistBuddy -c 'Print :Label' "$ROOT/deploy/$plist")
  launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
  cp "$ROOT/deploy/$plist" "$AGENTS/$label.plist"
  # bootout 返回时旧 job 可能仍在注销。
  for attempt in 1 2 3 4 5; do
    if launchctl bootstrap "gui/$(id -u)" "$AGENTS/$label.plist"; then break; fi
    [ "$attempt" -lt 5 ] || exit 1
    sleep 1
  done
  echo "已加载 $label"
done

sleep 3
echo "--- 状态 ---"
launchctl print "gui/$(id -u)/com.obcc.dsh-phone-tunnel" 2>/dev/null | grep -E "^\s+state" || true
launchctl print "gui/$(id -u)/com.obcc.dsh-desktop-forward" 2>/dev/null | grep -E "^\s+state" || true
echo "日志：/tmp/dsh-webview-tunnel.log、/tmp/dsh-webview-forward.log"
