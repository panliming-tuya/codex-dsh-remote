'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

const root = path.resolve(__dirname, '..');
function loadConfig(dir = root) {
  const config = {};
  for (const file of ['config.env', 'config.local.env']) {
    const source = path.join(dir, file);
    if (file === 'config.local.env' && !fs.existsSync(source)) continue;
    for (const line of fs.readFileSync(source, 'utf8').split(/\r?\n/)) {
      const entry = line.trim();
      if (!entry || entry.startsWith('#')) continue;
      const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(entry);
      if (!match) throw new Error(file + ' 中需要 KEY=value 格式');
      config[match[1]] = match[2].trim();
    }
  }
  if (!config.SERVER_HOST || !/^[a-z\d][a-z\d.-]*$/i.test(config.SERVER_HOST)) {
    throw new Error('请在 config.local.env 填写 SERVER_HOST（IPv4 或主机名）');
  }
  if (!/^[a-z_][a-z\d_.-]*[$]?$/i.test(config.SERVER_USER)) throw new Error('SERVER_USER 无效');
  for (const key of Object.keys(config).filter(key => key.endsWith('_PORT'))) {
    if (!/^\d+$/.test(config[key]) || +config[key] < 1 || +config[key] > 65535) throw new Error(key + ' 应在 1–65535 之间');
  }
  config.SERVER_IP ||= net.isIPv4(config.SERVER_HOST) ? config.SERVER_HOST : '';
  if (config.SERVER_IP && !net.isIPv4(config.SERVER_IP)) throw new Error('SERVER_IP 需要 IPv4 地址');
  config.DSH_PUBLIC_URL ||= 'http://' + config.SERVER_HOST + ':' + config.TUNNEL_PUBLIC_PORT + '/';
  const url = new URL(config.DSH_PUBLIC_URL);
  if (!['http:', 'https:'].includes(url.protocol) || !/^[a-z0-9][a-z0-9.-]*$/i.test(url.hostname) || url.username || url.password || url.search || url.hash) throw new Error('DSH_PUBLIC_URL 需要 HTTP(S) 入口地址');
  if (config.INSTANCE_ID) {
    if (!/^[a-z][a-z0-9_]{0,19}$/.test(config.INSTANCE_ID)) throw new Error('INSTANCE_ID 无效');
    if (config.SERVER_USER !== 'dsh_' + config.INSTANCE_ID) throw new Error('命名实例需要使用 dsh_<INSTANCE_ID> SSH 账号');
    if (!net.isIPv4(config.SERVER_HOST) || config.SERVER_IP !== config.SERVER_HOST ||
        url.hostname !== config.SERVER_HOST || url.protocol !== 'http:' || url.pathname !== '/' ||
        url.port !== config.TUNNEL_PUBLIC_PORT || config.CODEX_WEB_PATH !== '/codex/' ||
        config.DSH_AUTHORITY !== '127.0.0.1:61784') throw new Error('命名实例需要使用清单中的 IPv4、入口端口、/codex/ 和默认 DSH authority');
  }
  if (!/^\/(?:[\w-]+\/)+$/.test(config.CODEX_WEB_PATH) || config.CODEX_WEB_PATH.startsWith('/term/')) throw new Error('CODEX_WEB_PATH 需要独立的目录路径，如 /codex/');
  if (!/^(?:localhost|127\.0\.0\.1):\d{1,5}$/.test(config.DSH_AUTHORITY)) throw new Error('DSH_AUTHORITY 需要回环主机和端口');
  for (const key of ['CODEX_WEB_CWD','CODEX_WEB_SOCKET']) {
    if (config[key] && !path.isAbsolute(config[key])) throw new Error(key + ' 需要绝对路径');
  }
  return config;
}
module.exports = { loadConfig };
