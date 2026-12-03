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
HY2_PORTS="${HY2_PORTS-$(get_setting HY2_PORTS)}"
HY2_SNI="${HY2_SNI:-$(get_setting HY2_SNI)}"
: "${HY2_SNI:?需要设置 HY2_SNI}"
PROXY_PORT="${PROXY_PORT:-$(get_setting TUNNEL_PROXY_PORT)}"

DIR="$HOME/Library/Application Support/dsh-webview"
mkdir -p "$DIR"

INSTANCE_ID="$(get_setting INSTANCE_ID)" HY2_SERVER="$HY2_SERVER" HY2_PORT="$HY2_PORT" \
HY2_PORTS="$HY2_PORTS" HY2_SNI="$HY2_SNI" PROXY_PORT="$PROXY_PORT" \
HY2_PASSWORD="$HY2_PASSWORD" HY2_OBFS="$HY2_OBFS" \
node - "$DIR/tunnel-proxy.json" <<'NODE'
const fs = require('node:fs');
const env = process.env;
const target = process.argv[2];
function port(name) {
  const value = Number(env[name]);
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw Error(name + ' 端口无效');
  return value;
}
if (env.INSTANCE_ID && !env.HY2_PASSWORD.startsWith('tunnel-' + env.INSTANCE_ID + ':')) {
  throw Error('命名实例需要 tunnel-<INSTANCE_ID>:<密码> 作为 HY2_PASSWORD');
}
const outbound = {
  type: 'hysteria2', tag: 'hy2', server: env.HY2_SERVER, server_port: port('HY2_PORT'),
  password: env.HY2_PASSWORD, obfs: { type: 'salamander', password: env.HY2_OBFS },
  tls: { enabled: true, insecure: !env.INSTANCE_ID, server_name: env.HY2_SNI, alpn: ['h3'] },
};
if (env.HY2_PORTS) {
  outbound.server_ports = [env.HY2_PORTS];
  outbound.hop_interval = '10s';
}
const data = {
  log: { level: 'warn', timestamp: true },
  inbounds: [{ type: 'mixed', tag: 'proxy-in', listen: '127.0.0.1', listen_port: port('PROXY_PORT') }],
  outbounds: [outbound], route: { final: 'hy2' },
};
const temporary = target + '.' + process.pid;
fs.writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
fs.renameSync(temporary, target);
NODE
echo "已写入 $DIR/tunnel-proxy.json"
