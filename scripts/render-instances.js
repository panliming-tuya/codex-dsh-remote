#!/usr/bin/env node
'use strict';

// Render a named-instance VPS bundle without changing the host.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

const configDir = '/etc/dsh-instances';
const guardScript = '/usr/local/sbin/dsh-instance-network';
const cookieScript = '/usr/local/sbin/dsh-instance-cookie';

function render(input) {
  const { serverIp, sshPort = 22, nginxUser = 'www-data', instances } = input;
  if (!net.isIPv4(serverIp) || serverIp.startsWith('127.') || serverIp === '0.0.0.0') throw Error('serverIp 必须为 VPS 的入口 IPv4');
  if (typeof nginxUser !== 'string' || !/^[a-z_][a-z0-9_-]{0,30}$/.test(nginxUser) || nginxUser === 'root') throw Error('nginxUser 必须是 nginx worker 的非 root 账号');
  if (!Array.isArray(instances) || !instances.length) throw Error('需要至少一个实例');
  const ports = new Set();
  // Keep the old deployment's default listeners available.
  const reserved = new Set([28443, 8765, 8766, 8767]);
  function addPort(port) {
    if (!Number.isInteger(port) || port < 1 || port > 65535 || ports.has(port)) throw Error('端口无效或重复：' + port);
    ports.add(port);
  }
  addPort(sshPort);
  const names = new Set();
  for (const { id, entryPort, codexPort, dshPort, phoneUser } of instances) {
    if (typeof id !== 'string' || !/^[a-z][a-z0-9_]{0,19}$/.test(id) || names.has(id)) throw Error('实例 ID 无效或重复：' + id);
    if (phoneUser !== undefined && (typeof phoneUser !== 'string' || !/^phone-[a-z][a-z0-9_]{0,19}$/.test(phoneUser))) {
      throw Error('共享手机账号需要使用 phone-<name> 格式');
    }
    names.add(id);
    for (const port of [entryPort, codexPort, dshPort]) {
      if (port < 1024 || reserved.has(port)) throw Error('实例端口与保留端口冲突：' + port);
      addPort(port);
    }
  }

  const escapedIp = serverIp.replaceAll('.', '\\.');
  const sites = instances.map(({ id, entryPort, codexPort, dshPort }) => `
server {
    listen 127.0.0.1:${entryPort};
    server_name _;
    auth_basic "DSH Remote ${entryPort}";
    auth_basic_user_file ${configDir}/${id}/web.htpasswd;
    client_max_body_size 50m;
    if ($http_host != "${serverIp}:${entryPort}") { return 403; }
    if ($http_origin !~ "^$|^http://${escapedIp}:${entryPort}$") { return 403; }

    location /codex/ {
        proxy_pass http://127.0.0.1:${codexPort}/;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Authorization "";
        proxy_hide_header WWW-Authenticate;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_read_timeout 3600s;
    }

    location ^~ /term/ { return 404; }

    location / {
        proxy_pass http://127.0.0.1:${dshPort};
        proxy_http_version 1.1;
        proxy_set_header Host 127.0.0.1:61784;
        proxy_set_header Origin $dsh_instances_origin;
        proxy_set_header Authorization "";
        proxy_hide_header WWW-Authenticate;
        set $dsh_instance_cookie "";
        include ${configDir}/${id}/*.cookie;
        proxy_set_header Cookie $dsh_instance_cookie;
        proxy_hide_header Set-Cookie;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $dsh_instances_upgrade;
        proxy_buffering off;
        proxy_read_timeout 3600s;
        proxy_request_buffering off;
        proxy_send_timeout 3600s;
        proxy_redirect http://127.0.0.1:61784/ http://${serverIp}:${entryPort}/;
    }
}
`).join('');
  const maps = `map $http_origin $dsh_instances_origin {
    "" "";
    default http://127.0.0.1:61784;
}
map $http_upgrade $dsh_instances_upgrade {
    "" close;
    default upgrade;
}
`;

  const ssh = instances.map(({ id, codexPort, dshPort }) => `Match User dsh_${id}
    AuthenticationMethods publickey
    ClientAliveInterval 30
    ClientAliveCountMax 3
    AllowTcpForwarding remote
    AllowStreamLocalForwarding no
    GatewayPorts no
    PermitListen 127.0.0.1:${codexPort} 127.0.0.1:${dshPort}
    PermitOpen none
    PermitTTY no
    PermitTunnel no
    PermitUserRC no
    X11Forwarding no
    AllowAgentForwarding no
    ForceCommand /usr/bin/sudo -n ${cookieScript}
Match all
`).join('\n');

  const network = ['#!/bin/sh', 'set -eu', `id "${nginxUser}" >/dev/null`, 'ip=/sbin/iptables', ''];
  for (const { codexPort, dshPort } of instances) {
    for (const port of [codexPort, dshPort]) {
      const rule = `-p tcp -d 127.0.0.0/8 --dport ${port} -m owner ! --uid-owner ${nginxUser} -j REJECT`;
      network.push(`"$ip" -w -C OUTPUT ${rule} 2>/dev/null || "$ip" -w -I OUTPUT 1 ${rule}`);
    }
  }
  for (const port of [sshPort, ...instances.map(x => x.entryPort)]) {
    const rule = `-p tcp -d ${serverIp} --dport ${port} -j DNAT --to-destination 127.0.0.1:${port}`;
    network.push(`"$ip" -w -t nat -C OUTPUT ${rule} 2>/dev/null || "$ip" -w -t nat -A OUTPUT ${rule}`);
  }

  const acl = instances.flatMap(({ id, entryPort, phoneUser = 'phone-' + id }) => [
    { outbound: 'direct', match: `auth.id == "${phoneUser}" && proto == "tcp" && dst.host == "${serverIp}" && dst.port == ${entryPort}` },
    { outbound: 'direct', match: `auth.id == "tunnel-${id}" && proto == "tcp" && dst.host == "${serverIp}" && dst.port == ${sshPort}` },
  ]).concat({ outbound: 'reject' });

  // Only root creates these directories. SSH users can send a cookie value for
  // their own instance; they never write a file that nginx reads as configuration.
  const cookie = [
    '#!/bin/bash', 'set -eu', 'export PATH=/usr/sbin:/usr/bin:/sbin:/bin', 'umask 077',
    'case "${SUDO_USER:-}" in',
    ...instances.map(({ id }) => `dsh_${id}) dir=${configDir}/${id} ;;`),
    '*) exit 1 ;;',
    'esac',
    '[ "$#" -eq 0 ] && [ -d "$dir" ] || exit 1',
    'IFS= read -r -n 2049 cookie || exit 1',
    '[ "${#cookie}" -le 2048 ] || exit 1',
    'printf "%s\\n" "$cookie" | LC_ALL=C grep -Eq \'^dsh-auth-[A-Za-z0-9_-]+=v1\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$\' || exit 1',
    'exec 9>/run/dsh-instance-cookie.lock',
    'flock -x 9',
    'tmp=$(mktemp "$dir/.pending.XXXXXX")',
    'backup=$(mktemp "$dir/.previous.XXXXXX")',
    'trap \'rm -f "$tmp" "$backup"\' EXIT',
    'if [ -f "$dir/session.cookie" ]; then cp "$dir/session.cookie" "$backup"; fi',
    'printf \'set $dsh_instance_cookie "%s";\\n\' "$cookie" > "$tmp"',
    'mv "$tmp" "$dir/session.cookie"',
    'if ! nginx -t || ! systemctl reload nginx; then',
    '    if [ -s "$backup" ]; then mv "$backup" "$dir/session.cookie"; else rm -f "$dir/session.cookie"; fi',
    '    exit 1',
    'fi',
  ].join('\n') + '\n';

  return {
    'nginx.conf': [maps + sites, 0o644],
    'sshd.conf': ['# Include before any existing Match blocks.\n' + ssh, 0o644],
    'hysteria-acl.json': [JSON.stringify(acl, null, 2) + '\n', 0o644],
    'dsh-instance-cookie': [cookie, 0o755],
    'sudoers': [instances.map(({ id }) => `dsh_${id} ALL=(root) NOPASSWD: ${cookieScript} ""`).join('\n') + '\n', 0o440],
    'dsh-instance-network': [network.join('\n') + '\n', 0o755],
    'hysteria-instances.service': [`[Unit]
Description=Hysteria2 for named Mac instances
Requires=dsh-instance-network.service
After=network-online.target dsh-instance-network.service

[Service]
User=dsh_hy2
Group=dsh_hy2
ExecStart=/usr/local/bin/hysteria server -c /etc/hysteria/instances.yaml
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
Restart=on-failure

[Install]
WantedBy=multi-user.target
`, 0o644],
    'dsh-instance-network.service': [`[Unit]
Description=DSH named instance forwarding guards
After=network.target
Before=nginx.service ssh.service sshd.service hysteria-instances.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=${guardScript}

[Install]
WantedBy=multi-user.target
`, 0o644],
  };
}

if (require.main === module) {
  try {
    const [manifest, output] = process.argv.slice(2);
    if (!manifest || !output) throw Error('用法：node scripts/render-instances.js instances.json <新目录>');
    const files = render(JSON.parse(fs.readFileSync(manifest, 'utf8')));
    fs.mkdirSync(output, { mode: 0o700 });
    for (const [name, [body, mode]] of Object.entries(files)) fs.writeFileSync(path.join(output, name), body, { mode });
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
module.exports = { render };
