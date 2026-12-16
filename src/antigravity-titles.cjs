'use strict';
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { homedir } = require('node:os');

const SERVICE = '/product.v1.ConversationService/';
const OFFLINE = '未找到存活的反重力回环端点。';

// 在 URL 规范化前检查字面地址，拒绝 127.1、十六进制 IP、认证段和任意路径。
function loopbackAddress(value) {
  const hit = typeof value === 'string' && /^(?:http:\/\/)?(127\.0\.0\.1|localhost|\[::1\]|::1):(\d{1,5})\/?$/i.exec(value.trim());
  const port = Number(hit?.[2]);
  if (!port || port > 65535) return null;
  return { host:hit[1].toLowerCase().replace(/[\[\]]/g,''), port };
}
function endpoint(lsAddress, csrfToken) {
  const address = loopbackAddress(lsAddress);
  // 令牌只作为请求头使用；拒绝空值、控制字符及多行值。
  return address && typeof csrfToken === 'string' && /^[!-~]{1,4096}$/.test(csrfToken)
    ? {...address, csrfToken} : null;
}
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (err) { return err.code === 'EPERM'; }
}
async function discover(dir) {
  const files = await fs.readdir(dir, {withFileTypes:true}).catch(() => []);
  const rows = await Promise.all(files.filter(f => f.isFile() && f.name.endsWith('.json')).map(async f => {
    const file = path.join(dir,f.name);
    try {
      const {mtimeMs, size} = await fs.stat(file);
      if (size > 65536) return null;
      const row = JSON.parse(await fs.readFile(file,'utf8'));
      if (!pidAlive(row.pid)) return null;
      const address = row.lsAddress ?? row.address ?? `${row.host ?? '127.0.0.1'}:${row.httpPort ?? row.port}`;
      const value = endpoint(address,row.csrfToken);
      return value && {value, mtimeMs, hub:f.name.startsWith('hub_')};
    } catch { return null; } // 文件可能正被宿主替换；不把原始内容或错误交给 HUD。
  }));
  return rows.filter(Boolean).sort((a,b) => Number(b.hub)-Number(a.hub) || b.mtimeMs-a.mtimeMs).map(r => r.value);
}

function post(target, method, body) {
  const data = JSON.stringify(body);
  return new Promise((resolve,reject) => {
    const req = http.request({hostname:target.host, port:target.port, method:'POST', path:SERVICE+method,
      agent:false, signal:AbortSignal.timeout(2500), autoSelectFamily:true,
      // localhost 不经用户 DNS/hosts 配置扩展；两个候选都是真正回环地址。
      lookup(_host, opts, cb) {
        const entries = [{address:'::1',family:6},{address:'127.0.0.1',family:4}];
        const only = entries.find(e => !opts.family || opts.family === e.family);
        if (opts.all) cb(null, opts.family ? [only] : entries);
        else cb(null, only.address, only.family);
      }, headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data),
        'Connect-Protocol-Version':'1','x-antigravity-csrf-token':target.csrfToken,'x-codeium-csrf-token':target.csrfToken},
    }, res => {
      // 不跟随重定向，不转发任意响应体或 URL 到异常日志。
      if (res.statusCode !== 200) {
        reject(new Error(`反重力标题接口返回 HTTP ${res.statusCode}。`));
        res.destroy();
        return;
      }
      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        buffer += chunk;
        if (buffer.length > 4194304) req.destroy(new Error('响应过大'));
      });
      res.on('error', () => reject(new Error('反重力标题响应中断。')));
      res.on('end', () => {
        try { resolve(JSON.parse(buffer)); }
        catch { reject(new Error('反重力标题接口返回了无效数据。')); }
      });
    });
    req.on('error', err => reject(new Error(err.name === 'AbortError'
      ? '反重力标题接口请求超时。' : '无法连接反重力标题接口。')));
    req.end(data);
  });
}

const conversationId = row => row?.id ?? row?.conversationId;
function extractTitle(row, target) {
  for (const value of [row?.annotations?.title, row?.state?.summary]) {
    if (typeof value === 'string' && value.trim() && !value.includes(target.csrfToken)) return value.trim().slice(0,160);
  }
  return null;
}
async function fetchFrom(target, ids) {
  const titles = new Map();
  let getWorked = false;
  if (ids.length === 1) {
    try {
      const raw = await post(target,'GetConversation',{conversationId:ids[0]});
      getWorked = true;
      const row = raw?.conversation ?? raw;
      const title = conversationId(row) == null || conversationId(row) === ids[0] ? extractTitle(row,target) : null;
      if (title) return titles.set(ids[0],title);
    } catch { /* 不同宿主版本的单条路由可能尚不可用，继续查列表。 */ }
  }
  const wanted = new Set(ids);
  let pageToken;
  // 批量只扫少量元数据页，按目标 ID 提取；很久以前的会话可用单条同步。
  for (let page = 0; page < 3; page++) {
    let raw;
    try { raw = await post(target,'ListConversations',{pageSize:50,includeArchived:true,pageToken}); }
    catch (err) { if (getWorked || page) return titles; throw err; }
    const rows = raw?.conversations ?? [];
    for (const [key, row] of Array.isArray(rows) ? rows.map(row => [undefined,row]) : Object.entries(rows)) {
      const id = conversationId(row) ?? key;
      if (!wanted.delete(id)) continue;
      const title = extractTitle(row,target);
      if (title) titles.set(id,title);
    }
    if (!wanted.size || !raw?.nextPageToken || raw.nextPageToken === pageToken) break;
    pageToken = raw.nextPageToken;
  }
  return titles;
}

/** 提示按父会话留在内存。自动发现只读 PID/端口/令牌，从不导出连接凭据。 */
class AntigravityTitles {
  #hints = new Map();
  constructor(dir = path.join(process.env.USERPROFILE || homedir(),'.gemini','antigravity','daemon')) {
    this.dir = dir;
  }
  setHint(id, hint) {
    const target = endpoint(hint?.lsAddress,hint?.csrfToken);
    if (!target) throw new Error('反重力端点必须使用严格回环地址，并提供有效的 CSRF 令牌。');
    const previous = this.#hints.get(id);
    if (previous?.host === target.host && previous.port === target.port && previous.csrfToken === target.csrfToken) return false;
    this.#hints.set(id,target);
    return true;
  }
  async fetch(ids) {
    const groups = new Map();
    for (const id of ids) {
      const target = this.#hints.get(id);
      // 同一端点的父会话共用一次批量请求；键和令牌只在本次调用内使用。
      const key = target ? JSON.stringify(target) : '';
      if (!groups.has(key)) groups.set(key,{target,ids:[]});
      groups.get(key).ids.push(id);
    }
    let discovered;
    const titles = new Map();
    let endpointReady = false, ok = false, lastError = null;
    await Promise.all([...groups.values()].map(async ({target,ids}) => {
      const use = async candidate => {
        endpointReady = true;
        try {
          // 一个进程可能只管理本批中的部分会话。HTTP 成功不代表标题命中，
          // 后续端点只查缺项，避免较旧的列表覆盖已从指定端点取到的标题。
          const result = await fetchFrom(candidate,ids.filter(id => !titles.has(id)));
          for (const [id,title] of result) titles.set(id,title);
          if (result.size) ok = true;
          else lastError = '未找到目标会话标题。';
          return ids.every(id => titles.has(id));
        } catch (err) { lastError = err.message; return false; }
      };
      if (target && await use(target)) return;
      for (const candidate of await (discovered ??= discover(this.dir))) {
        if (target?.host === candidate.host && target.port === candidate.port && target.csrfToken === candidate.csrfToken) continue;
        if (await use(candidate)) return;
      }
    }));
    return { titles, endpointReady, ok, lastError:ok ? null : lastError || OFFLINE };
  }
}

module.exports = {AntigravityTitles, loopbackAddress};
