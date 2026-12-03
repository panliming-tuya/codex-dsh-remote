'use strict';
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const defaultSocket = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'app-server-control/app-server-control.sock');
const clientName = 'dsh_codex_web';

function connect(socketPath, onEvent, onClose) {
  let ready;
  let socket;
  let sequence = 0;
  const requests = new Map();

  function request(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        requests.delete(id);
        reject(new Error(method + ' 超时'));
      }, 30000);
      requests.set(id, (error, result) => {
        clearTimeout(timer);
        if (error) reject(new Error(error.message));
        else resolve(result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  function open() {
    if (ready) return ready;
    socket = new WebSocket('ws+unix://' + (socketPath || defaultSocket) + ':/');
    ready = new Promise((resolve, reject) => {
      socket.once('open', async () => {
        try {
          await request('initialize', { clientInfo: { name: clientName, version: '1' }, capabilities: { experimentalApi: true } });
          socket.send(JSON.stringify({ method: 'initialized' }));
          resolve();
        } catch (err) { reject(err); socket.terminate(); }
      });
      socket.on('message', data => {
        const msg = JSON.parse(data);
        if (msg.method) return onEvent(msg);
        requests.get(msg.id)?.(msg.error, msg.result);
        requests.delete(msg.id);
      });
      socket.on('error', reject);
      socket.once('close', () => {
        const err = new Error('共享 daemon 连接已断开');
        reject(err);
        ready = null;
        for (const finish of requests.values()) finish(err);
        requests.clear();
        onClose();
      });
    });
    return ready;
  }

  return {
    open,
    async call(method, params) { await open(); return request(method, params); },
    answer(id, result) {
      if (socket?.readyState !== WebSocket.OPEN) throw new Error('daemon 连接已断开');
      socket.send(JSON.stringify({ id, result }));
    },
  };
}
module.exports = { connect };
