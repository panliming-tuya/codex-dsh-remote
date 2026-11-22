#!/bin/bash
# 备用隧道：把同样的三条 -R 开到备用服务器上，供主站不可达时切过去。
#
# 与默认链路的区别只是目标服务器不同；出站同样经本机 sing-box 走该服务器的
# Hysteria2，所以公网侧仍然只有混淆 UDP。
#
# 用法：
#   ./deploy/backup-tunnel.sh start     # 后台起（推荐）
#   ./deploy/backup-tunnel.sh run       # 前台跑，Ctrl-C 结束
#   ./deploy/backup-tunnel.sh status
#   ./deploy/backup-tunnel.sh stop
set -uo pipefail

export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin

HOST="${BACKUP_HOST:-}"
PROXY_PORT="${BACKUP_PROXY_PORT:-7892}"
DSH_LOCAL_PORT="${DSH_LOCAL_PORT:-51682}"
TUNNEL_REMOTE_PORT="${TUNNEL_REMOTE_PORT:-8765}"
TERM_REMOTE_PORT="${TERM_REMOTE_PORT:-8766}"
TERM_LOCAL_PORT="${TERM_LOCAL_PORT:-7681}"
CODEX_WEB_REMOTE_PORT="${CODEX_WEB_REMOTE_PORT:-8767}"
CODEX_WEB_LOCAL_PORT="${CODEX_WEB_LOCAL_PORT:-7682}"
SING_BOX="${SING_BOX:-$HOME/.local/bin/sing-box}"
CFG="${CFG:-$HOME/Library/Application Support/dsh-webview/backup-proxy.json}"
PIDFILE="$HOME/Library/Application Support/dsh-webview/backup.pid"

status() {
    if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
        echo "备用隧道运行中 (pid $(cat "$PIDFILE")) -> $HOST"
        return 0
    fi
    echo "备用隧道未运行"
    return 1
}

stop() {
    if [ -f "$PIDFILE" ]; then
        kill "$(cat "$PIDFILE")" 2>/dev/null || true
        rm -f "$PIDFILE"
        echo "已停止"
    else
        echo "未在运行"
    fi
    pkill -f "sing-box run -c $CFG" 2>/dev/null || true
}

run() {
    [ -n "$HOST" ] || { echo "Set BACKUP_HOST first" >&2; exit 1; }
    [ -x "$SING_BOX" ] || { echo "缺少 sing-box: $SING_BOX" >&2; exit 1; }
    [ -f "$CFG" ] || { echo "缺少 $CFG（先按 Hysteria2 凭据生成）" >&2; exit 1; }

    "$SING_BOX" run -c "$CFG" >/tmp/dsh-backup-proxy.log 2>&1 &
    local sp=$!
    sleep 3

    ssh -N \
        -o "ProxyCommand=nc -X connect -x 127.0.0.1:${PROXY_PORT} %h %p" \
        -o BatchMode=yes \
        -o ExitOnForwardFailure=yes \
        -o ServerAliveInterval=30 \
        -o ServerAliveCountMax=3 \
        -o StrictHostKeyChecking=accept-new \
        -R "127.0.0.1:${TUNNEL_REMOTE_PORT}:127.0.0.1:${DSH_LOCAL_PORT}" \
        -R "127.0.0.1:${TERM_REMOTE_PORT}:127.0.0.1:${TERM_LOCAL_PORT}" \
        -R "127.0.0.1:${CODEX_WEB_REMOTE_PORT}:127.0.0.1:${CODEX_WEB_LOCAL_PORT}" \
        "root@${HOST}" >>/tmp/dsh-backup-tunnel.log 2>&1 &
    local tp=$!
    echo "$tp" > "$PIDFILE"
    sleep 4

    if kill -0 "$tp" 2>/dev/null; then
        echo "备用隧道已建立 -> ${HOST}"
        echo "DSH    http://${HOST}:28443/"
        echo "Codex  http://${HOST}:28443/codex/"
        echo "停止：$0 stop"
    else
        echo "隧道建立失败，见 /tmp/dsh-backup-tunnel.log" >&2
        kill "$sp" 2>/dev/null
        rm -f "$PIDFILE"
        exit 1
    fi
}

case "${1:-start}" in
    start) if status >/dev/null; then status; else run; fi ;;
    run) run ;;
    stop) stop ;;
    status) status ;;
    *) echo "用法: $0 {start|run|stop|status}" >&2; exit 2 ;;
esac
