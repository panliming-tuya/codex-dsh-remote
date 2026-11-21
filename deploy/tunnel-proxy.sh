#!/bin/bash
# 为 SSH 隧道提供一条独立的出站代理：本机 sing-box -> 服务器的 Hysteria2。
#
# 目的：让 Mac->服务器 这段也走 hysteria（UDP + salamander 混淆），
# 对墙而言和手机完全一样，不再是可识别的裸 SSH。
# 不依赖 Clash，避免受其节点选择/环路保护影响。
set -uo pipefail

SING_BOX="${SING_BOX:-$HOME/.local/bin/sing-box}"
CFG="${CFG:-$HOME/Library/Application Support/dsh-webview/tunnel-proxy.json}"
PROXY_PORT="${PROXY_PORT:-7891}"

[ -x "$SING_BOX" ] || { echo "缺少 sing-box: $SING_BOX" >&2; exit 1; }
[ -f "$CFG" ] || { echo "缺少配置: $CFG" >&2; exit 1; }

exec "$SING_BOX" run -c "$CFG"
