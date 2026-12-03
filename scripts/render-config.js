#!/usr/bin/env node
'use strict';

// 从 config.env 生成需要落到磁盘的配置：
//   app/res/values/config.xml           App 内置地址与证书指纹
//   app/res/xml/network_security_config.xml  明文放行的域名
//   deploy/*.plist                       launchd 启动项
// 每次改完 config.env 重跑一次即可。

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const { loadConfig } = require('./config');

function requireFields(config, fields) {
  const missing = fields.filter(name => !config[name]);
  if (missing.length) throw new Error(`config.env 缺少必填项: ${missing.join(', ')}`);
}

function escapeXml(value) {
  return String(value).replace(/[<>&"']/g, char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[char]));
}

function renderTemplates(config) {
  const dir = path.join(ROOT, 'deploy');
  const replacements = {
    ...config,
    HOME_DIR: process.env.HOME,
    PROJECT_DIR: ROOT,
    NODE_BIN: process.execPath,
  };
  for (const key of ['TUNNEL_QUIET_START', 'TUNNEL_QUIET_END']) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(config[key]);
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
      throw new Error(key + ' 需要有效的 HH:MM 时间');
    }
    replacements[key + '_HOUR'] = Number(match[1]);
    replacements[key + '_MINUTE'] = Number(match[2]);
  }
  // Named cookie uploads use the tunnel proxy, so refresh shortly after it wakes.
  const cookieMinute = config.INSTANCE_ID
    ? (replacements.TUNNEL_QUIET_END_HOUR * 60 + replacements.TUNNEL_QUIET_END_MINUTE + 1) % 1440
    : 4 * 60 + 17;
  replacements.DSH_COOKIE_REFRESH_HOUR = Math.floor(cookieMinute / 60);
  replacements.DSH_COOKIE_REFRESH_MINUTE = cookieMinute % 60;
  const rendered = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.template')) continue;
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    const output = source.replace(/\{\{([A-Z_]+)\}\}/g, (whole, key) => {
      if (!(key in replacements)) throw new Error(`${name} 使用了未知占位符 ${whole}`);
      return escapeXml(replacements[key]);
    });
    const target = path.join(dir, name.replace(/\.template$/, ''));
    fs.writeFileSync(target, output);
    rendered.push(path.relative(ROOT, target));
  }
  return rendered;
}

function readTermCredentials(projectRoot) {
  const file = path.join(projectRoot, '.term-credentials');
  const out = { user: 'dsh', pass: '' };
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const at = t.indexOf('=');
    if (at < 0) continue;
    const k = t.slice(0, at).trim();
    const v = t.slice(at + 1).trim();
    if (k === 'user') out.user = v;
    if (k === 'pass') out.pass = v;
  }
  return out;
}

function main() {
  const mode = process.argv[2];
  const configDir = mode === '--preview-android' && process.argv[4] ? path.resolve(process.argv[4]) : ROOT;
  const config = loadConfig(configDir);
  if (mode === '--get') {
    const key = process.argv[3];
    if (!Object.hasOwn(config, key)) throw new Error('未知配置项');
    process.stdout.write(config[key]);
    return;
  }
  if (mode === '--render-site' || mode === '--deploy-site') {
    if (config.INSTANCE_ID) throw new Error('命名实例请使用 scripts/render-instances.js 生成 VPS 配置');
    if (!config.SERVER_IP) throw new Error('请在 config.local.env 设置 SERVER_IP');
    const site = { DSH_PORT: config.TUNNEL_PUBLIC_PORT, SSH_PORT: config.SERVER_SSH_PORT,
      PUBLIC_ORIGIN: new URL(config.DSH_PUBLIC_URL).origin };
    for (const key of ['SERVER_IP','DSH_AUTHORITY','TERM_REMOTE_PORT','TUNNEL_REMOTE_PORT','CODEX_WEB_REMOTE_PORT','CODEX_WEB_PATH']) site[key] = config[key];
    const script = Object.entries(site).map(([k, v]) => k + '=' + v).join('\n') + '\n' +
      fs.readFileSync(path.join(ROOT, 'deploy/server-site.sh'), 'utf8');
    if (mode === '--render-site') process.stdout.write(script);
    else {
      const { spawnSync } = require('node:child_process');
      const result = spawnSync('ssh', ['-p', config.SERVER_SSH_PORT, config.SERVER_USER + '@' + config.SERVER_HOST, 'bash -s'],
        { input: script, stdio: ['pipe', 'inherit', 'inherit'] });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error('服务器站点部署失败');
    }
    return;
  }
  if (mode && mode !== '--preview-android') throw new Error('未知配置命令');
  if (mode === '--preview-android' && !process.argv[3]) throw new Error('缺少 Android 资源输出目录');
  const resources = mode ? path.resolve(process.argv[3]) : ROOT;
  if (mode && fs.existsSync(resources)) throw new Error('预览目录必须不存在');
  requireFields(config, ['APP_NAME', 'DSH_PUBLIC_URL', 'SERVER_HOST', 'SERVER_USER', 'TUNNEL_PUBLIC_PORT', 'DSH_LOCAL_PORT']);

  const url = new URL(config.DSH_PUBLIC_URL);
  const host = url.hostname;
  const tokenUrl = config.DSH_TOKEN_URL || '';
  const pin = (config.CERT_PIN || '').toLowerCase();
  const term = readTermCredentials(configDir);

  if (tokenUrl && new URL(tokenUrl).hostname !== host) throw new Error('DSH_TOKEN_URL 与 DSH_PUBLIC_URL 的主机不一致');
  if (pin && !/^[0-9a-f]{64}$/.test(pin)) throw new Error('CERT_PIN 必须是 64 位十六进制 SHA-256');

  const strings = `<?xml version="1.0" encoding="utf-8"?>
<!-- 由 scripts/render-config.js 从 config.env 生成，不要手改。 -->
<resources>
    <string name="app_name">${escapeXml(config.APP_NAME)}</string>
    <string name="instance_id">${escapeXml(config.INSTANCE_ID)}</string>
    <string name="dsh_user">${escapeXml(config.INSTANCE_ID ? term.user : '')}</string>
    <string name="dsh_pass">${escapeXml(config.INSTANCE_ID ? term.pass : '')}</string>
    <string name="dsh_home">${escapeXml(config.DSH_PUBLIC_URL)}</string>
    <string name="dsh_token_url">${escapeXml(tokenUrl)}</string>
    <string name="dsh_host">${escapeXml(host)}</string>
    <string name="dsh_cert_pin">${escapeXml(pin)}</string>
</resources>
`;
  fs.mkdirSync(path.join(resources, 'app/res/values'), { recursive: true });
  fs.writeFileSync(path.join(resources, 'app/res/values/config.xml'), strings);

  const security = `<?xml version="1.0" encoding="utf-8"?>
<!-- 由 scripts/render-config.js 生成：只对 DSH 主机放行明文流量。 -->
<network-security-config>
    <domain-config cleartextTrafficPermitted="${url.protocol === 'http:' ? 'true' : 'false'}">
        <domain includeSubdomains="false">${escapeXml(host)}</domain>
    </domain-config>
    <base-config cleartextTrafficPermitted="false" />
</network-security-config>
`;
  fs.mkdirSync(path.join(resources, 'app/res/xml'), { recursive: true });
  fs.writeFileSync(path.join(resources, 'app/res/xml/network_security_config.xml'), security);

  // 手机壳与 nginx 使用同一入口路径。
  const termUrl = new URL(config.CODEX_WEB_PATH, config.DSH_PUBLIC_URL).toString();
  const termStrings = `<?xml version="1.0" encoding="utf-8"?>
<!-- 由 scripts/render-config.js 生成，不要手改。 -->
<resources>
    <string name="app_name">Codex</string>
    <string name="instance_id">${escapeXml(config.INSTANCE_ID)}</string>
    <string name="term_home">${escapeXml(termUrl)}</string>
    <string name="term_user">${escapeXml(term.user)}</string>
    <string name="term_pass">${escapeXml(term.pass)}</string>
</resources>
`;
  const termResDir = path.join(resources, 'app-term/res/values');
  fs.mkdirSync(termResDir, { recursive: true });
  fs.writeFileSync(path.join(termResDir, 'config.xml'), termStrings);

  const termSecurity = `<?xml version="1.0" encoding="utf-8"?>
<!-- 由 scripts/render-config.js 生成：仅对终端主机放行明文。 -->
<network-security-config>
    <domain-config cleartextTrafficPermitted="${url.protocol === 'http:' ? 'true' : 'false'}">
        <domain includeSubdomains="false">${escapeXml(host)}</domain>
    </domain-config>
    <base-config cleartextTrafficPermitted="false" />
</network-security-config>
`;
  const termXmlDir = path.join(resources, 'app-term/res/xml');
  fs.mkdirSync(termXmlDir, { recursive: true });
  fs.writeFileSync(path.join(termXmlDir, 'network_security_config.xml'), termSecurity);

  const rendered = mode ? [] : renderTemplates(config);
  console.log(`已生成 app/res/values/config.xml、app/res/xml/network_security_config.xml`);
  for (const file of rendered) console.log(`已生成 ${file}`);
}

try {
  main();
} catch (error) {
  console.error(`render-config: ${error.message}`);
  process.exit(1);
}
