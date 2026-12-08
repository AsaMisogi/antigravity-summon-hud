'use strict';
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { endpoint, previousEndpoint, ticket, clientTimeoutMs } = require('./ipc.cjs');
const { dataDir } = require('./paths.cjs');
const { isMaintaining, maintenanceError } = require('./maintenance.cjs');

/** 每个请求一条连接。仅在确认尚未连接时启动服务；提交过的操作绝不盲目重发。 */
function connect(signal, address = endpoint) {
  return new Promise((resolve, reject) => {
    // 让 socket 持有取消信号，握手和等待回包都能立即关闭服务端连接。
    const s = net.connect({path:address, signal});
    const onError = e => { clearTimeout(timer); reject(e); };
    const timer = setTimeout(() => s.destroy(Object.assign(Error('连接调度服务超时。'), {code:'ETIMEDOUT'})), 1500);
    s.once('error', onError);
    s.once('connect', () => {
      clearTimeout(timer);
      s.off('error', onError);
      resolve(s);
    });
  });
}
async function request(address, action, payload, opts) {
  const {signal} = opts;
  signal?.throwIfAborted();
  if (opts.start !== false && isMaintaining()) throw maintenanceError();
  let s;
  try {
    s = await connect(signal,address);
  } catch (e) {
    if (!['ENOENT', 'ECONNREFUSED'].includes(e.code) || opts.start === false) throw e;
    signal?.throwIfAborted();
    if (isMaintaining()) throw maintenanceError();
    const home = dataDir();
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const log = fs.openSync(path.join(home, 'service.log'), 'a', 0o600);
    let spawnError;
    try {
      const child = spawn(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', path.join(__dirname, 'daemon.cjs')],
        // 换工作目录前固定数据路径，避免相对路径指向另一条 IPC 管道。
        { cwd: os.homedir(), env: {...process.env, SUMMON_HUD_HOME:home}, detached: true, windowsHide: true, stdio: ['ignore', log, log] },
      );
      child.once('error', e => { spawnError = e; });
      child.unref();
    } finally {
      fs.closeSync(log);
    }
    const deadline = Date.now() + 6000;
    while (!s && Date.now() < deadline) {
      await delay(75,undefined,{signal});
      if (isMaintaining()) throw maintenanceError();
      if (spawnError) throw spawnError;
      try {
        s = await connect(signal,address);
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
    s.setTimeout(opts.responseTimeoutMs ?? clientTimeoutMs(opts.timeoutMs), () => stop(new Error('调度服务未及时应答；请先在面板确认任务状态。')));
    s.on('error', reject);
    s.on('close', () => {
      if (!answered) reject(new Error('调度服务已断开；请查看任务状态。'));
    });
    s.on('data', (chunk) => {
      buffer += chunk;
      try {
        signal?.throwIfAborted();
        const n = buffer.indexOf('\n');
        if (n < 0) return;
        if (!sent) {
          if (opts.start !== false && isMaintaining()) throw maintenanceError();
          if (buffer.slice(0, n) !== 'SUMMON/1') throw new Error('调度服务协议不匹配。');
          buffer = buffer.slice(n + 1);
          sent = true;
          s.write(JSON.stringify({ key: fs.readFileSync(ticket, 'utf8'), action, payload }) + '\n');
          return;
        }
        const r = JSON.parse(buffer.slice(0, n));
        answered = true;
        s.end();
        if (!r.ok) throw Object.assign(new Error(r.error || '操作失败。'), {code:r.code});
        resolve(r.value);
      } catch (e) {
        stop(e);
      }
    });
  });
}
const call = (action,payload = {},opts = {}) => request(endpoint,action,payload,opts);

const noEndpoint = err => ['ENOENT','ECONNREFUSED'].includes(err.code);
const maintenanceEndpoints = new Set([endpoint,previousEndpoint]);
async function maintenanceCall(address,action) {
  try { return await request(address,action,{}, {start:false,responseTimeoutMs:6000}); }
  catch (err) {
    // v2.0 只回中文错误，没有结构化 BUSY；首次迁移也不能打断它的任务。
    if (noEndpoint(err)) return null;
    if (err.message === '仍有任务执行或排队，完成后才能更新插件。') err.code = 'BUSY';
    throw err;
  }
}
async function assertDaemonIdle() {
  for (const address of maintenanceEndpoints) {
    const health = await maintenanceCall(address,'health');
    if (health?.active || health?.queued) throw Object.assign(Error('仍有任务执行或排队，请等任务结束后再更新。'), {code:'BUSY'});
  }
}
async function stopAt(address) {
  if ((await maintenanceCall(address,'stopIfIdle')) === null) return;
  const deadline = Date.now() + 6500;
  while (Date.now() < deadline) {
    try { (await connect(undefined,address)).destroy(); }
    catch (err) { if (noEndpoint(err)) return; throw err; }
    await delay(75);
  }
  throw Error('旧调度服务的 IPC 管道尚未关闭，已取消换版。');
}
async function stopDaemon() {
  for (const address of maintenanceEndpoints) await stopAt(address);
}
module.exports = { call, assertDaemonIdle, stopDaemon };
