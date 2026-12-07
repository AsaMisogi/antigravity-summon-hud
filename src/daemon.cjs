'use strict';
const net = require('node:net');
const fs = require('node:fs');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { endpoint, ticket, socketWaitMs } = require('./ipc.cjs');
const { dataDir } = require('./paths.cjs');
const { Store } = require('./store.cjs');
const { Desk } = require('./desk.cjs');
const { CodexClient } = require('./codex.cjs');
const { version } = require('../package.json');

let desk,
  key,
  idleTimer,
  ending = false;
let lastUse = Date.now();
// 已认证的长等也是活跃请求，期间不能被空闲回收计时器误杀。
const active = new Set();
async function shutdown() {
  if (ending) return;
  ending = true;
  clearInterval(idleTimer);
  // 同时等 IPC 回复送达、流式历史刷盘和子进程退出；超时才强制结束。
  const timer = setTimeout(() => process.exit(1), 4000);
  try {
    await Promise.all([new Promise(resolve => server.close(resolve)), desk?.close()]);
    clearTimeout(timer);
    process.exit(0);
  } catch (err) { console.error('关闭调度器失败：', err); process.exit(1); }
}
// 单条连接的认证、超时与取消集中在此；可用离线假 socket 验证断开路径。
function serveSocket(s, {desk,key,active,touch,stop,isEnding}) {
  s.setEncoding('utf8');
  s.setTimeout(65000, () => s.destroy());
  const controller = new AbortController();
  const detach = () => {
    if (active.delete(s)) touch();
    controller.abort();
  };
  s.once('close', detach);
  s.on('error', detach);
  s.write('SUMMON/1\n');
  let buf = '',
    received = false;
  s.on('data', async (chunk) => {
    if (received) return;
    buf += chunk;
    if (buf.length > 512000) {
      s.destroy();
      return;
    }
    const n = buf.indexOf('\n');
    if (n < 0) return;
    received = true;
    try {
      const { key: k, action, payload } = JSON.parse(buf.slice(0, n));
      const a = Buffer.from(typeof k === 'string' ? k : ''),
        b = Buffer.from(key);
      if (a.length !== b.length || !timingSafeEqual(a, b)) throw new Error('无法验证本机调度请求。');
      active.add(s);
      touch();
      if (action === 'wait') s.setTimeout(socketWaitMs(payload?.timeoutMs));
      let value;
      if (action === 'health')
        value = {
          version,
          active: desk.busy.size,
          queued: [...desk.tasks.values()].filter((x) => x.status === 'queued').length,
        };
      else if (action === 'stopIfIdle') {
        if (desk.busy.size || [...desk.tasks.values()].some((t) => t.status === 'queued'))
          throw new Error('仍有任务执行或排队，完成后才能更新插件。');
        value = true;
        void stop();
      } else if (isEnding()) throw new Error('调度服务正在关闭。');
      else value = await desk.call(action, payload || {}, { signal: controller.signal });
      if (!controller.signal.aborted) s.end(JSON.stringify({ ok: true, value }) + '\n');
    } catch (e) {
      if (!controller.signal.aborted) s.end(JSON.stringify({ ok: false, error: e.message }) + '\n');
    }
  });
}
// 只接受本机 IPC。密钥放在当前用户数据目录，绝不下发到面板或模型。
const server = net.createServer(s => serveSocket(s,{desk,key,active,touch:() => { lastUse = Date.now(); },
  stop:shutdown,isEnding:() => ending}));
if (require.main === module) {
  server.once('error', (err) => {
    // 两个会话同时唤醒调度器是正常情况：只有赢得管道的进程可以打开数据库。
    if (err.code !== 'EADDRINUSE') console.error(new Date().toISOString(), err.message);
    process.exit(err.code === 'EADDRINUSE' ? 0 : 1);
  });
  server.listen(endpoint, () => {
    fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
    key = randomBytes(32).toString('base64url');
    fs.writeFileSync(ticket, key, { mode: 0o600 });
    desk = new Desk(new Store(dataDir()), new CodexClient(), {
      clientsActive: () => active.size > 0 || Date.now() - lastUse < 45000,
    });
    idleTimer = setInterval(() => {
      if (!active.size && !desk.busy.size && Date.now() - lastUse > 180000) shutdown();
    }, 30000);
  });
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
module.exports = {serveSocket};
