#!/bin/bash
# 在服务器上部署 DSH 的入口：nginx 回环反代 + cookie 注入位 + OUTPUT DNAT。
#
# 在 Mac 上用 node scripts/render-config.js --deploy-site 应用本机配置。
# 只渲染 nginx：node scripts/render-config.js --render-site | PREFIX="$目录" bash
set -euo pipefail
: "${DSH_PORT:?}" "${TUNNEL_REMOTE_PORT:?}" "${SSH_PORT:?}" "${TERM_REMOTE_PORT:?}"
: "${CODEX_WEB_REMOTE_PORT:?}" "${DSH_AUTHORITY:?}" "${SERVER_IP:?}" "${CODEX_WEB_PATH:?}" "${PUBLIC_ORIGIN:?}"
PREFIX="${PREFIX:-}"
if [ -z "$PREFIX" ] && [ "$(id -u)" != "0" ]; then echo "需要 root" >&2; exit 1; fi

echo "部署参数: DSH_PORT=$DSH_PORT TUNNEL=$TUNNEL_REMOTE_PORT AUTHORITY=$DSH_AUTHORITY SERVER_IP=$SERVER_IP PREFIX=${PREFIX:-/}"

mkdir -p "${PREFIX}/etc/nginx/snippets" "${PREFIX}/etc/nginx/conf.d" "${PREFIX}/etc/nginx/sites-available" "${PREFIX}/etc/nginx/sites-enabled"

# 1) Host / Origin / Connection 的改写映射
cat > "${PREFIX}/etc/nginx/conf.d/dsh-webview-map.conf" <<MAP
# 只在客户端带了 Origin 时才改写成 loopback，避免给 GET 强塞 Origin
map \$http_origin \$dsh_origin {
    "~."    http://${DSH_AUTHORITY};
    default "";
}

# WebSocket：有 Upgrade 才置 upgrade，否则 close
map \$http_upgrade \$dsh_connection_upgrade {
    default upgrade;
    ''      close;
}
MAP

# 2a) 终端入口的独立口令（只生成一次）
if [ -z "$PREFIX" ] && [ ! -f /etc/nginx/dsh-term.htpasswd ]; then
    umask 077
    TERM_PASS=$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | cut -c1-16)
    printf 'dsh:%s\n' "$(openssl passwd -apr1 "$TERM_PASS")" > "${PREFIX}/etc/nginx/dsh-term.htpasswd"
    printf '%s\n' "$TERM_PASS" > "${PREFIX}/root/dsh-term-password.txt" 2>/dev/null || true
    chmod 644 "${PREFIX}/etc/nginx/dsh-term.htpasswd"
    umask 022
    echo "终端口令已写入 /root/dsh-term-password.txt"
fi

# 2) 站点：只监听回环，公网不暴露
cat > "${PREFIX}/etc/nginx/sites-available/dsh" <<SITE
# DSH 入口：只监听回环，不对外暴露。
# 手机经 Hysteria2 -> 服务器 OUTPUT DNAT -> 127.0.0.1:${DSH_PORT} -> ssh 隧道 -> Mac
server {
    listen 127.0.0.1:${DSH_PORT};
    server_name _;

    client_max_body_size 50m;

    # Codex Web UI（SSE + JSON-RPC 桥）
    location ${CODEX_WEB_PATH} {
        auth_basic           "Codex";
        auth_basic_user_file ${PREFIX}/etc/nginx/dsh-term.htpasswd;

        proxy_pass http://127.0.0.1:${CODEX_WEB_REMOTE_PORT}/;
        proxy_http_version 1.1;
        proxy_set_header Host \$http_host;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        chunked_transfer_encoding on;
        proxy_read_timeout 3600s;
    }

    # 手机端终端（ttyd + codex resume），独立 basic auth
    location /term/ {
        auth_basic           "DSH terminal";
        auth_basic_user_file ${PREFIX}/etc/nginx/dsh-term.htpasswd;

        proxy_pass http://127.0.0.1:${TERM_REMOTE_PORT}/;
        proxy_http_version 1.1;
        proxy_set_header Host \$http_host;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$dsh_connection_upgrade;
        proxy_read_timeout 3600s;
        proxy_buffering off;
    }

    location / {
        proxy_pass http://127.0.0.1:${TUNNEL_REMOTE_PORT};
        proxy_http_version 1.1;

        # DSH 的 Host/Origin 栅栏只认 loopback
        proxy_set_header Host   ${DSH_AUTHORITY};
        proxy_set_header Origin \$dsh_origin;
        include ${PREFIX}/etc/nginx/snippets/dsh-cookie.conf;

        # WebSocket 升级（实时流必需，缺了会一直「重新连接中」）
        proxy_set_header Upgrade    \$http_upgrade;
        proxy_set_header Connection \$dsh_connection_upgrade;

        # SSE / 分块流
        proxy_buffering off;
        proxy_cache off;
        proxy_request_buffering off;
        chunked_transfer_encoding on;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;

        proxy_redirect http://${DSH_AUTHORITY}/ ${PUBLIC_ORIGIN}/;
    }
}
SITE

# 3) cookie 注入位（由 Mac 侧 mint-cookie.sh 覆盖）
[ -f "${PREFIX}/etc/nginx/snippets/dsh-cookie.conf" ] || \
    echo "# 由 deploy/mint-cookie.sh 生成，勿手改" > "${PREFIX}/etc/nginx/snippets/dsh-cookie.conf"

if [ -n "$PREFIX" ]; then
    echo "干跑完成，配置已生成到 ${PREFIX}，未启用"
    exit 0
fi

ln -sf /etc/nginx/sites-available/dsh /etc/nginx/sites-enabled/dsh
nginx -t
systemctl reload nginx

# 4) OUTPUT DNAT：让服务器自己访问公网 IP 时落到回环
#    （这台机器 hairpin NAT 不可用，只能走 OUTPUT 链）
# 两条 DNAT：
#   ${DSH_PORT} —— Mac 的 SSH 反向隧道经 hysteria 进来后落到回环 nginx
#   22         —— 同上，隧道自身的入口（避免 hairpin 不可用导致自连失败）
# 先让已加载的旧单元按旧参数移除其规则，再启用新端口。
if systemctl is-active --quiet dsh-dnat.service; then systemctl stop dsh-dnat.service; fi
cat > /etc/systemd/system/dsh-dnat.service <<UNIT
[Unit]
Description=DSH 入口 DNAT (${SERVER_IP}:${DSH_PORT}/${SSH_PORT} -> 回环)
After=network.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c '/sbin/iptables -t nat -C OUTPUT -p tcp -d ${SERVER_IP} --dport ${DSH_PORT} -j DNAT --to-destination 127.0.0.1:${DSH_PORT} 2>/dev/null || /sbin/iptables -t nat -A OUTPUT -p tcp -d ${SERVER_IP} --dport ${DSH_PORT} -j DNAT --to-destination 127.0.0.1:${DSH_PORT}; /sbin/iptables -t nat -C OUTPUT -p tcp -d ${SERVER_IP} --dport ${SSH_PORT} -j DNAT --to-destination 127.0.0.1:${SSH_PORT} 2>/dev/null || /sbin/iptables -t nat -A OUTPUT -p tcp -d ${SERVER_IP} --dport ${SSH_PORT} -j DNAT --to-destination 127.0.0.1:${SSH_PORT}'
ExecStop=/bin/sh -c '/sbin/iptables -t nat -D OUTPUT -p tcp -d ${SERVER_IP} --dport ${DSH_PORT} -j DNAT --to-destination 127.0.0.1:${DSH_PORT} 2>/dev/null || true; /sbin/iptables -t nat -D OUTPUT -p tcp -d ${SERVER_IP} --dport ${SSH_PORT} -j DNAT --to-destination 127.0.0.1:${SSH_PORT} 2>/dev/null || true'

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now dsh-dnat.service

echo "--- 结果 ---"
ss -lnt | grep ":${DSH_PORT}" || true
iptables -t nat -S OUTPUT | grep ":${DSH_PORT}" || true
echo "完成。下一步在 Mac 上跑 ./deploy/install-macos.sh"
