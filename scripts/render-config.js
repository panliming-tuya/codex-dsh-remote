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

function readConfig(file) {
  const values = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const at = trimmed.indexOf('=');
    if (at < 0) continue;
    values[trimmed.slice(0, at).trim()] = trimmed.slice(at + 1).trim();
  }
  return values;
}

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
    APP_NAME: config.APP_NAME,
    SERVER_HOST: config.SERVER_HOST,
    SERVER_SSH_PORT: config.SERVER_SSH_PORT,
    SERVER_USER: config.SERVER_USER,
    TUNNEL_PUBLIC_PORT: config.TUNNEL_PUBLIC_PORT,
    TUNNEL_REMOTE_PORT: config.TUNNEL_REMOTE_PORT,
    TUNNEL_PROXY_PORT: config.TUNNEL_PROXY_PORT,
    TERM_LOCAL_PORT: config.TERM_LOCAL_PORT,
    TERM_REMOTE_PORT: config.TERM_REMOTE_PORT,
    HOME_DIR: process.env.HOME,
    TUNNEL_QUIET_START: config.TUNNEL_QUIET_START,
    TUNNEL_QUIET_END: config.TUNNEL_QUIET_END,
    DSH_LOCAL_PORT: config.DSH_LOCAL_PORT,
    PROJECT_DIR: ROOT,
    NODE_BIN: process.execPath,
    DSH_AUTHORITY: config.DSH_AUTHORITY,
    DSH_COOKIE_DAYS: config.DSH_COOKIE_DAYS,
  };
  const rendered = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.template')) continue;
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    const output = source.replace(/\{\{([A-Z_]+)\}\}/g, (whole, key) => {
      if (!(key in replacements)) throw new Error(`${name} 使用了未知占位符 ${whole}`);
      return replacements[key];
    });
    const target = path.join(dir, name.replace(/\.template$/, ''));
    fs.writeFileSync(target, output);
    rendered.push(path.relative(ROOT, target));
  }
  return rendered;
}

function main() {
  const config = readConfig(path.join(ROOT, 'config.env'));
  requireFields(config, ['APP_NAME', 'DSH_PUBLIC_URL', 'SERVER_HOST', 'SERVER_USER', 'TUNNEL_PUBLIC_PORT', 'DSH_LOCAL_PORT']);

  const url = new URL(config.DSH_PUBLIC_URL);
  const host = url.hostname;
  const tokenUrl = config.DSH_TOKEN_URL || '';
  const pin = (config.CERT_PIN || '').toLowerCase();

  if (tokenUrl && new URL(tokenUrl).hostname !== host) throw new Error('DSH_TOKEN_URL 与 DSH_PUBLIC_URL 的主机不一致');
  if (pin && !/^[0-9a-f]{64}$/.test(pin)) throw new Error('CERT_PIN 必须是 64 位十六进制 SHA-256');

  const strings = `<?xml version="1.0" encoding="utf-8"?>
<!-- 由 scripts/render-config.js 从 config.env 生成，不要手改。 -->
<resources>
    <string name="app_name">${escapeXml(config.APP_NAME)}</string>
    <string name="dsh_home">${escapeXml(config.DSH_PUBLIC_URL)}</string>
    <string name="dsh_token_url">${escapeXml(tokenUrl)}</string>
    <string name="dsh_host">${escapeXml(host)}</string>
    <string name="dsh_cert_pin">${escapeXml(pin)}</string>
</resources>
`;
  fs.writeFileSync(path.join(ROOT, 'app/res/values/config.xml'), strings);

  const security = `<?xml version="1.0" encoding="utf-8"?>
<!-- 由 scripts/render-config.js 生成：只对 DSH 主机放行明文流量。 -->
<network-security-config>
    <domain-config cleartextTrafficPermitted="${url.protocol === 'http:' ? 'true' : 'false'}">
        <domain includeSubdomains="false">${escapeXml(host)}</domain>
    </domain-config>
    <base-config cleartextTrafficPermitted="false" />
</network-security-config>
`;
  fs.writeFileSync(path.join(ROOT, 'app/res/xml/network_security_config.xml'), security);

  const rendered = renderTemplates(config);
  console.log(`已生成 app/res/values/config.xml、app/res/xml/network_security_config.xml`);
  for (const file of rendered) console.log(`已生成 ${file}`);
}

try {
  main();
} catch (error) {
  console.error(`render-config: ${error.message}`);
  process.exit(1);
}
