#!/usr/bin/env bash
# 用本机 DSH 的 browser-session 密钥签发会话 cookie，推到服务器由 nginx 注入。
#
# 为什么不用 launch token：DSH 每次启动生成**随机** token 且只存在进程内存里
# （不落日志、不落 cookie 库），无法从外部读取。而会话 cookie 是
# HMAC-SHA256(secret, payload) 签的，secret 存在 ~/.dsh/.credentials.yaml，
# 所以本机可以离线签发，等效于完成 token 交换。
set -euo pipefail

export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin

AUTHORITY="${DSH_AUTHORITY:-127.0.0.1:51682}"
DAYS="${DSH_COOKIE_DAYS:-30}"
SERVER="${DSH_SERVER:?需要在本机配置服务器并重新渲染启动项}"
SNIPPET="/etc/nginx/snippets/dsh-cookie.conf"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

COOKIE=$(python3 - "$AUTHORITY" "$DAYS" <<'PY'
import base64, hashlib, hmac, json, os, sys, time
import yaml

authority, days = sys.argv[1], int(sys.argv[2])
rec = yaml.safe_load(open(os.path.expanduser('~/.dsh/.credentials.yaml')))
secret_b64 = rec['records']['client-connection/browser-session']['payload']['secret']
secret = base64.urlsafe_b64decode(secret_b64 + '=' * (-len(secret_b64) % 4))

b64u = lambda b: base64.urlsafe_b64encode(b).decode().rstrip('=')
now = int(time.time() * 1000)
payload = {"version": 1, "authority": authority, "issuedAt": now, "expiresAt": now + days * 86400 * 1000}
body = b64u(json.dumps(payload, separators=(',', ':')).encode())
sig = b64u(hmac.new(secret, body.encode(), hashlib.sha256).digest())
name = "dsh-auth-" + b64u(hashlib.sha256(authority.encode()).digest())
print(f"{name}=v1.{body}.{sig}")
PY
)

if [ -n "${INSTANCE_ID:-}" ]; then
    for attempt in 1 2 3 4 5; do
        if printf '%s\n' "$COOKIE" | ssh -T -p "${SERVER_SSH_PORT:-22}" \
            -o "ProxyCommand=nc -X connect -x 127.0.0.1:${TUNNEL_PROXY_PORT:-7891} %h %p" \
            -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ConnectTimeout=7 "$SERVER"; then
            exit 0
        fi
        if [ "$attempt" -lt 5 ]; then sleep 2; fi
    done
    exit 1
fi

printf 'proxy_set_header Cookie "%s";\n' "$COOKIE" > "$TMP/snippet.conf"
scp -P "${SERVER_SSH_PORT:-22}" -q -o StrictHostKeyChecking=accept-new -o BatchMode=yes "$TMP/snippet.conf" "$SERVER:$SNIPPET"
ssh -p "${SERVER_SSH_PORT:-22}" -o StrictHostKeyChecking=accept-new -o BatchMode=yes "$SERVER" \
    'nginx -t >/dev/null 2>&1 && systemctl reload nginx && echo "cookie refreshed: $(date -Is)"'
