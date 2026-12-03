#!/bin/bash
# 反向隧道守护：断线自动重连，失败按指数退避。
#
# 单独跑一次 success 会把退避重置；端口被僵尸会话占住时会先清理再重试。
# launchd 只需 KeepAlive 兜底（本脚本本身很少退出）。
set -uo pipefail

export PATH=/usr/bin:/bin:/usr/sbin:/sbin

SERVER_USER="${SERVER_USER:?}"
SERVER_HOST="${SERVER_HOST:?}"
TUNNEL_REMOTE_PORT="${TUNNEL_REMOTE_PORT:?}"
DSH_LOCAL_PORT="${DSH_LOCAL_PORT:?}"
TUNNEL_PROXY_PORT="${TUNNEL_PROXY_PORT:-7891}"
TERM_LOCAL_PORT="${TERM_LOCAL_PORT:-7681}"
TERM_REMOTE_PORT="${TERM_REMOTE_PORT:-8766}"
CODEX_WEB_LOCAL_PORT="${CODEX_WEB_LOCAL_PORT:-7682}"
CODEX_WEB_REMOTE_PORT="${CODEX_WEB_REMOTE_PORT:-8767}"
LOG="${TUNNEL_LOG:-/tmp/dsh-webview-tunnel.log}"

BASE_DELAY=15
MAX_DELAY=300
delay=$BASE_DELAY
failures=0

log() { printf '%s %s\n' "$(date '+%Y-%m-%dT%H:%M:%S')" "$*" >>"$LOG"; }

# 清掉服务器上占着转发端口的僵尸会话（断线后 sshd 有时不回收）
reap_zombie() {
    ssh -p "${SERVER_SSH_PORT:-22}" -o BatchMode=yes -o ConnectTimeout=8 -o StrictHostKeyChecking=accept-new \
        "${SERVER_USER}@${SERVER_HOST}" \
        "for port in ${TUNNEL_REMOTE_PORT} ${TERM_REMOTE_PORT} ${CODEX_WEB_REMOTE_PORT}; do
           for p in \$(ss -lntp 2>/dev/null | grep \":\${port} \" | grep -o 'pid=[0-9]*' | cut -d= -f2); do
             kill \$p 2>/dev/null
           done
         done" >/dev/null 2>&1 || true
}

# 静默时段卸载守护进程，caffeinate 会随被观察的 PID 退出而释放断言。
if [ "${TUNNEL_KEEP_AWAKE:-1}" = "1" ]; then
    /usr/bin/caffeinate -i -w "$$" &
fi

forwarding=(
    -R "127.0.0.1:${TUNNEL_REMOTE_PORT}:127.0.0.1:${DSH_LOCAL_PORT}"
    -R "127.0.0.1:${CODEX_WEB_REMOTE_PORT}:127.0.0.1:${CODEX_WEB_LOCAL_PORT}"
)
if [ -z "${INSTANCE_ID:-}" ]; then
    forwarding+=(-R "127.0.0.1:${TERM_REMOTE_PORT}:127.0.0.1:${TERM_LOCAL_PORT}")
fi

while true; do
    if [ -z "${INSTANCE_ID:-}" ]; then reap_zombie; fi

    started=$(date +%s)
    log "tunnel connecting (attempt $((failures + 1)), backoff ${delay}s)"

    ssh -p "${SERVER_SSH_PORT:-22}" -N \
        -o "ProxyCommand=nc -X connect -x 127.0.0.1:${TUNNEL_PROXY_PORT} %h %p" \
        -o BatchMode=yes \
        -o ExitOnForwardFailure=yes \
        -o ServerAliveInterval=30 \
        -o ServerAliveCountMax=3 \
        -o ConnectTimeout=10 \
        -o StrictHostKeyChecking=accept-new \
        "${forwarding[@]}" \
        "${SERVER_USER}@${SERVER_HOST}" >>"$LOG" 2>&1

    rc=$?
    lived=$(( $(date +%s) - started ))

    # 撑过 60 秒视为一次有效运行，重置退避
    if [ "$lived" -ge 60 ]; then
        failures=0
        delay=$BASE_DELAY
    else
        failures=$((failures + 1))
        delay=$(( delay * 2 ))
        [ "$delay" -gt "$MAX_DELAY" ] && delay=$MAX_DELAY
    fi

    log "tunnel exited rc=${rc} after ${lived}s; next retry in ${delay}s"
    sleep "$delay"
done
