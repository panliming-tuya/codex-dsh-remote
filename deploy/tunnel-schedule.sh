#!/bin/bash
# 按静默时段启停两个常驻出站服务（隧道 + 其 hysteria 出站）。
#
# 默认 23:00–08:00 不收发任何出站长连接；其余时间保持常驻。
# 由 launchd 在静默时段起止和任务加载时运行，睡眠错过的触发在唤醒后补跑。
#
# 用法：
#   ./deploy/tunnel-schedule.sh           按当前时间执行
#   ./deploy/tunnel-schedule.sh --check   只打印判定，不改状态
#   NOW_OVERRIDE=23:30 ./deploy/tunnel-schedule.sh --check   指定时刻试算
set -uo pipefail

export PATH=/usr/bin:/bin:/usr/sbin:/sbin

QUIET_START="${TUNNEL_QUIET_START:-23:00}"
QUIET_END="${TUNNEL_QUIET_END:-08:00}"
STATE_FILE="$HOME/Library/Application Support/dsh-webview/schedule.state"
LOG="${SCHEDULE_LOG:-/tmp/dsh-webview-schedule.log}"
AGENTS_DIR="$HOME/Library/LaunchAgents"
LABELS="com.obcc.dsh-tunnel-proxy com.obcc.dsh-phone-tunnel"

CHECK_ONLY=0
[ "${1:-}" = "--check" ] && CHECK_ONLY=1

log() { printf '%s %s\n' "$(date '+%Y-%m-%dT%H:%M:%S')" "$*" >>"$LOG"; }

to_minutes() {
    # "23:00" -> 1380；非法输入返回空
    local t="$1" h m
    [[ "$t" =~ ^([0-9]{1,2}):([0-9]{2})$ ]] || return 1
    h=$((10#${BASH_REMATCH[1]})) m=$((10#${BASH_REMATCH[2]}))
    [ "$h" -lt 24 ] && [ "$m" -lt 60 ] || return 1
    echo $((h * 60 + m))
}

now_minutes() {
    if [ -n "${NOW_OVERRIDE:-}" ]; then
        to_minutes "$NOW_OVERRIDE" || return 1
    else
        local hh mm
        hh=$(date +%H) mm=$(date +%M)
        echo $((10#${hh} * 60 + 10#${mm}))
    fi
}

start_min=$(to_minutes "$QUIET_START") || { log "非法 TUNNEL_QUIET_START=$QUIET_START，跳过"; exit 0; }
end_min=$(to_minutes "$QUIET_END") || { log "非法 TUNNEL_QUIET_END=$QUIET_END，跳过"; exit 0; }
now_min=$(now_minutes) || { log "无法确定当前时间，跳过"; exit 0; }

if [ "$start_min" -eq "$end_min" ]; then
    in_quiet=0
elif [ "$start_min" -lt "$end_min" ]; then
    [ "$now_min" -ge "$start_min" ] && [ "$now_min" -lt "$end_min" ] && in_quiet=1 || in_quiet=0
else
    # 跨零点，例如 23:00 -> 08:00
    { [ "$now_min" -ge "$start_min" ] || [ "$now_min" -lt "$end_min" ]; } && in_quiet=1 || in_quiet=0
fi

desired=$([ "$in_quiet" -eq 1 ] && echo down || echo up)
current=$(cat "$STATE_FILE" 2>/dev/null || echo unknown)

if [ "$CHECK_ONLY" -eq 1 ]; then
    printf 'window=%s-%s now=%02d:%02d quiet=%s desired=%s current=%s\n' \
        "$QUIET_START" "$QUIET_END" $((now_min / 60)) $((now_min % 60)) "$in_quiet" "$desired" "$current"
    exit 0
fi

is_loaded() { launchctl print "gui/$(id -u)/$1" >/dev/null 2>&1; }

if [ "$desired" = "down" ]; then
    for label in $LABELS; do
        if is_loaded "$label"; then
            launchctl bootout "gui/$(id -u)/$label" 2>/dev/null && log "stopped $label"
        fi
    done
else
    # 出站代理要先于隧道起来
    for label in $LABELS; do
        if ! is_loaded "$label"; then
            plist="$AGENTS_DIR/$label.plist"
            if [ -f "$plist" ]; then
                launchctl bootstrap "gui/$(id -u)" "$plist" 2>/dev/null && log "started $label"
            else
                log "缺少 $plist"
            fi
        fi
    done
fi

printf '%s\n' "$desired" > "$STATE_FILE"
