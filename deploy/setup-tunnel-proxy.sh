#!/bin/bash
# 生成隧道专用出站代理配置（本机 sing-box -> 服务器 Hysteria2）。
# 凭据不入库，由本脚本按参数写到用户目录（600）。
#
# 用法：
#   HY2_SERVER=<host> HY2_PASSWORD=... HY2_OBFS=... HY2_SNI=... ./deploy/setup-tunnel-proxy.sh
# 可选：HY2_PORT（默认 20000）、HY2_PORTS（默认 20000:50000）、PROXY_PORT（默认 7891）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
get_setting() { node "$ROOT/scripts/render-config.js" --get "$1"; }
HY2_SERVER="${HY2_SERVER:-$(get_setting HY2_SERVER)}"
HY2_SERVER="${HY2_SERVER:-$(get_setting SERVER_HOST)}"
: "${HY2_PASSWORD:?需要 HY2_PASSWORD}"
: "${HY2_OBFS:?需要 HY2_OBFS}"
HY2_PORT="${HY2_PORT:-$(get_setting HY2_PORT)}"
HY2_PORTS="${HY2_PORTS:-$(get_setting HY2_PORTS)}"
HY2_SNI="${HY2_SNI:-$(get_setting HY2_SNI)}"
: "${HY2_SNI:?需要设置 HY2_SNI}"
PROXY_PORT="${PROXY_PORT:-$(get_setting TUNNEL_PROXY_PORT)}"

DIR="$HOME/Library/Application Support/dsh-webview"
mkdir -p "$DIR"

cat > "$DIR/tunnel-proxy.json" <<JSON
{
  "log": { "level": "warn", "timestamp": true },
  "inbounds": [
    { "type": "mixed", "tag": "proxy-in", "listen": "127.0.0.1", "listen_port": ${PROXY_PORT} }
  ],
  "outbounds": [
    {
      "type": "hysteria2",
      "tag": "hy2",
      "server": "${HY2_SERVER}",
      "server_port": ${HY2_PORT},
      "server_ports": ["${HY2_PORTS}"],
      "hop_interval": "10s",
      "password": "${HY2_PASSWORD}",
      "obfs": { "type": "salamander", "password": "${HY2_OBFS}" },
      "tls": { "enabled": true, "insecure": true, "server_name": "${HY2_SNI}", "alpn": ["h3"] }
    }
  ],
  "route": { "final": "hy2" }
}
JSON
chmod 600 "$DIR/tunnel-proxy.json"
echo "已写入 $DIR/tunnel-proxy.json"
