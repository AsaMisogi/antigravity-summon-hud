'use strict';
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { endpoint, ticket, clientTimeoutMs } = require('./ipc.cjs');
const { dataDir } = require('./paths.cjs');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/** 每个请求一条连接。仅在确认尚未连接时启动服务；提交过的操作绝不盲目重发。 */
function connect() {
  return new Promise((resolve, reject) => {
    const s = net.connect(endpoint);
    const onError = (e) => reject(e);
    s.once('error', onError);
    s.once('connect', () => {
      s.off('error', onError);
      resolve(s);
    });
  });
}
async function call(action, payload = {}, opts = {}) {
  let s;
  try {
    s = await connect();
  } catch (e) {
    if (!['ENOENT', 'ECONNREFUSED'].includes(e.code) || opts.start === false) throw e;
    fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
    const log = fs.openSync(path.join(dataDir(), 'service.log'), 'a', 0o600);
    try {
      const child = spawn(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', path.join(__dirname, 'daemon.cjs')],
        { detached: true, windowsHide: true, stdio: ['ignore', log, log] },
      );
      child.once('error', () => {});
      child.unref();
    } finally {
      fs.closeSync(log);
    }
    const deadline = Date.now() + 6000;
    while (!s && Date.now() < deadline) {
      await delay(75);
      try {
        s = await connect();
      } catch (err) {
        if (!['ENOENT', 'ECONNREFUSED'].includes(err.code)) throw err;
      }
    }
    if (!s) throw new Error('调度服务未能启动。请查看 ' + path.join(dataDir(), 'service.log'));
  }
  return new Promise((resolve, reject) => {
    let buffer = '',
      sent = false,
      answered = false;
    s.setEncoding('utf8');
    const stop = (err) => {
      s.destroy();
      reject(err);
    };
    // 调用方只需填业务等待时长；给握手、调度和回包额外留 15 秒。
    s.setTimeout(clientTimeoutMs(opts.timeoutMs), () => stop(new Error('调度服务未及时应答；请先在面板确认任务状态。')));
    s.on('error', reject);
    s.on('close', () => {
      if (!answered) reject(new Error('调度服务已断开；请查看任务状态。'));
    });
    s.on('data', (chunk) => {
      buffer += chunk;
      try {
        const n = buffer.indexOf('\n');
        if (n < 0) return;
        if (!sent) {
          if (buffer.slice(0, n) !== 'SUMMON/1') throw new Error('调度服务协议不匹配。');
          buffer = buffer.slice(n + 1);
          sent = true;
          s.write(JSON.stringify({ key: fs.readFileSync(ticket, 'utf8'), action, payload }) + '\n');
          return;
        }
        const r = JSON.parse(buffer.slice(0, n));
        answered = true;
        s.end();
        if (!r.ok) throw new Error(r.error || '操作失败。');
        resolve(r.value);
      } catch (e) {
        stop(e);
      }
    });
  });
}
module.exports = { call };
