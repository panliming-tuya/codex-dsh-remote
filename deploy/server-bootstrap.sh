#!/bin/bash
# 在服务器上执行：为反向隧道准备 sshd（GatewayPorts + 客户端保活）。
#
# 用法：ssh root@<host> 'bash -s' < deploy/server-bootstrap.sh
set -euo pipefail

CONFIG=/etc/ssh/sshd_config
BACKUP="${CONFIG}.bak-dsh-webview-$(date +%Y%m%d%H%M%S)"

[ "$(id -u)" = "0" ] || { echo "需要 root" >&2; exit 1; }
[ -f "$CONFIG" ] || { echo "找不到 $CONFIG" >&2; exit 1; }

cp -a "$CONFIG" "$BACKUP"
echo "已备份 $CONFIG -> $BACKUP"

# GatewayPorts clientspecified：允许 -R 绑定 0.0.0.0，而不是只绑 loopback。
if grep -qE '^[[:space:]]*GatewayPorts' "$CONFIG"; then
  sed -i -E 's|^[[:space:]]*GatewayPorts.*|GatewayPorts clientspecified|' "$CONFIG"
else
  printf '\nGatewayPorts clientspecified\n' >> "$CONFIG"
fi

# 客户端保活：Mac 休眠/换网后，服务器能在 ~90 秒内回收死会话，否则端口被占住新隧道连不上。
if ! grep -qE '^[[:space:]]*ClientAliveInterval' "$CONFIG"; then
  printf 'ClientAliveInterval 30\n' >> "$CONFIG"
fi
if ! grep -qE '^[[:space:]]*ClientAliveCountMax' "$CONFIG"; then
  printf 'ClientAliveCountMax 3\n' >> "$CONFIG"
fi

sshd -t || { echo "sshd 配置校验失败，已还原" >&2; cp -a "$BACKUP" "$CONFIG"; exit 1; }

if systemctl list-unit-files 2>/dev/null | grep -q '^sshd\?\.service'; then
  systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true
else
  pkill -HUP -f 'sshd -D' || true
fi

echo "--- 生效配置 ---"
grep -E '^[[:space:]]*(GatewayPorts|ClientAliveInterval|ClientAliveCountMax)' "$CONFIG"
echo
echo "完成。确认防火墙/安全组已放行：SSH 端口，以及隧道对外端口（config.env 里的 TUNNEL_PUBLIC_PORT）。"
