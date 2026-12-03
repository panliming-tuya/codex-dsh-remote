#!/bin/bash
# 加固订阅端点与 Hysteria2 的回落目标（应对机房"开放代理/异常回源"告警）。
#
# 两件事：
#   1. masquerade 从外部 CDN 改成本地静态页 —— 未认证探测不再触发对 CDN 的回源
#   2. 订阅端点独立记日志 + fail2ban：连续 5 次 400/401/403/404 封 1 小时
#
# 用法（在服务器上以 root 执行）：
#   ssh root@<host> 'bash -s' < deploy/harden-sub.sh
# 可选环境变量：
#   SUB_LOG_PORT  订阅站点端口（仅用于提示，脚本按现有 nginx 站点自动定位）
#   BAN_TIME / MAX_RETRY / FIND_TIME  fail2ban 参数
set -euo pipefail

BAN_TIME="${BAN_TIME:-1h}"
MAX_RETRY="${MAX_RETRY:-5}"
FIND_TIME="${FIND_TIME:-10m}"
MASQ_DIR="${MASQ_DIR:-/var/www/masq}"
SUB_LOG="/var/log/nginx/sub-access.log"

[ "$(id -u)" = "0" ] || { echo "需要 root" >&2; exit 1; }
command -v nginx >/dev/null || { echo "需要 nginx" >&2; exit 1; }
command -v hysteria >/dev/null || echo "警告：未找到 hysteria，跳过 masquerade 改动" >&2

SERVER_IP="${SERVER_IP:-$(curl -s4 --max-time 5 https://api.ipify.org || true)}"

# ---------- 1. masquerade -> 本地静态页 ----------
mkdir -p "$MASQ_DIR"
cat > "$MASQ_DIR/index.html" <<'HTML'
<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Status</title></head>
<body style="font:16px/1.6 system-ui,sans-serif;max-width:640px;margin:80px auto;padding:0 20px;color:#333">
<h1 style="font-size:22px">Service status</h1>
<p>This endpoint is not publicly browsable.</p>
<p style="color:#888;font-size:14px">If you reached this page by mistake, please go back.</p>
</body></html>
HTML

if [ -f /etc/hysteria/config.yaml ]; then
    cp -a /etc/hysteria/config.yaml "/root/hysteria.yaml.bak-$(date +%s)"
    python3 - <<PY
import re
p = "/etc/hysteria/config.yaml"
s = open(p).read()
new = "masquerade:\n  type: file\n  file:\n    dir: ${MASQ_DIR}\n"
s2, n = re.subn(r"masquerade:\n(?:.*\n)*?(?=\n\S|\Z)", new, s, count=1)
if n == 0:
    s2 = s.rstrip("\n") + "\n\n" + new
open(p, "w").write(s2)
print("masquerade -> file:", ${MASQ_DIR@Q})
PY
    systemctl restart hysteria-server
    sleep 2
    systemctl is-active hysteria-server
fi

# ---------- 2. 订阅站点独立日志 ----------
python3 - <<PY
p = "/etc/nginx/sites-available/sub"
s = open(p).read()
if "sub-access.log" not in s:
    s = s.replace("server {", "server {\n    access_log ${SUB_LOG};", 1)
    open(p, "w").write(s)
    print("已加独立 access_log")
else:
    print("access_log 已存在")
PY
nginx -t
systemctl reload nginx
touch "$SUB_LOG"

# ---------- 3. fail2ban ----------
export DEBIAN_FRONTEND=noninteractive
if ! command -v fail2ban-client >/dev/null; then
    if command -v apt-get >/dev/null; then apt-get install -y -qq fail2ban >/dev/null
    elif command -v dnf >/dev/null; then dnf install -y -q fail2ban >/dev/null
    else echo "未知包管理器，请手动安装 fail2ban" >&2; exit 1
    fi
fi

cat > /etc/fail2ban/filter.d/dsh-sub.conf <<'FILTER'
[Definition]
failregex = ^<HOST> - \S+ \[[^\]]*\] "(?:GET|POST|HEAD) [^"]*" (?:400|401|403|404) 
ignoreregex =
FILTER

cat > /etc/fail2ban/jail.d/dsh-sub.local <<JAIL
[DEFAULT]
ignoreip = 127.0.0.1/8 ::1 ${SERVER_IP}

[dsh-sub]
enabled  = true
filter   = dsh-sub
logpath  = ${SUB_LOG}
backend  = auto
maxretry = ${MAX_RETRY}
findtime = ${FIND_TIME}
bantime  = ${BAN_TIME}
JAIL

systemctl enable fail2ban >/dev/null 2>&1 || true
systemctl restart fail2ban
sleep 2
fail2ban-client status | tail -1

echo "--- 自检 ---"
fail2ban-regex "$SUB_LOG" /etc/fail2ban/filter.d/dsh-sub.conf 2>&1 | grep -E "Lines|matched" | head -1 || true
echo "完成。masquerade 已指向 ${MASQ_DIR}，订阅端点失败 5 次封 1 小时。"
