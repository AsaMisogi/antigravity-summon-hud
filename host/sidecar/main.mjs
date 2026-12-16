// 右栏 Sidecar 使用固定白名单资源；业务请求只在真实 HTTP 入口认证一次。
// 更新动作在宿主进程内完成，静态图片和版本状态都不依赖 daemon。
import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { call as ipcCall } from '../../src/client.cjs';
import { createUpdater, UPDATE_ACTIONS, updateAction } from '../../src/updater.cjs';
import { panelMeta, panelScript } from '../../src/install-meta.cjs';
import { dataDir, leaveInstallCwd } from '../../src/paths.cjs';
import media from '../../src/media.cjs';
import actions from '../../host/ui-actions.cjs';
import { uuid } from '../../src/antigravity-conversations.cjs';

// 源码 host/sidecar 与安装后的 sidecars/panel 都离插件根两层。
const uiRoot = new URL('../../ui/', import.meta.url);
const pluginRoot = fileURLToPath(new URL('../../',import.meta.url));
const bridgeFile = new URL('./sidecar-bridge.js', import.meta.url);
const loopback = '(localhost|127\\.0\\.0\\.1|\\[::1\\])';
const hostPattern = new RegExp('^' + loopback + '(?::([0-9]{1,5}))?$', 'i');
const originPattern = new RegExp('^https?://' + loopback + '(?::[0-9]{1,5})?$', 'i');
const header = (req, name) => req?.headers?.get?.(name) ??
  Object.entries(req?.headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];

/** 既防外部域名指回回环地址，也隔开本机其他端口；无 Host 不放行。 */
export function isLocalHostRequest(req) {
  const host = header(req, 'host'), origin = header(req, 'origin'), site = header(req, 'sec-fetch-site');
  const match = typeof host === 'string' && hostPattern.exec(host);
  if (!match || (match[2] && (+match[2] < 1 || +match[2] > 65535))) return false;
  if (site != null && site !== 'same-origin' && site !== 'none') return false;
  if (origin == null) return true;
  if (typeof origin !== 'string' || !originPattern.test(origin)) return false;
  try {
    // SDK 在本机提供 HTTP；Fetch Request 则用自身的协议比较 Origin。
    const scheme = req.url?.startsWith('https://') ? 'https:' : 'http:';
    return new URL(origin).origin === new URL(scheme + '//' + host).origin;
  } catch { return false; }
}

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/bridge.js', [null, 'application/javascript']],
  ['/components.js', ['components.js', 'application/javascript']],
  ['/app.js', ['app.js', 'application/javascript']],
  ['/assets/wechat-reward.jpg', ['assets/wechat-reward.jpg', 'image/jpeg']]
]);
const apiMethods = new Map([['/api/snapshot','POST'], ['/api/action','POST'], ['/api/health','GET'],
  ['/api/attachments/upload','POST'],['/api/media','POST'],['/api/report','POST']]);
const result = (status, body, type) => ({status, body, contentType:Buffer.isBuffer(body) ? type : type + '; charset=utf-8',
  headers:{'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'}});
const json = (status, data) => result(status, JSON.stringify(data), 'application/json');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = value => typeof value === 'string' && value.trim().length > 0;
const validConversation = value => record(value) && Object.keys(value).every(k => ['id','workspaceUris'].includes(k)) &&
  (value.id === null || typeof value.id === 'string' && uuid.test(value.id)) &&
  (value.workspaceUris === undefined || Array.isArray(value.workspaceUris) && value.workspaceUris.length <= 16 &&
    value.workspaceUris.every(uri => typeof uri === 'string' && uri.length <= 8192));
const snapshotFields = new Map([
  ['taskId', validId], ['parentId', validId], ['panelOpened', value => typeof value === 'boolean'],
  ['since', value => Number.isSafeInteger(value) && value >= 0],
  ['conversation', validConversation], ['currentKey', value => typeof value === 'string' && value.length < 96]
]);
function validSnapshot(payload) {
  return record(payload) && Object.entries(payload).every(([key,value]) => snapshotFields.get(key)?.(value));
}

// 原样读取 JSON，避免 SDK 将数组或数字并入对象后丢失根类型；长度留出 IPC 封包空间。
async function readBody(req) {
  const maxBytes = 480000;
  if (!/^application\/json(?:\s*;|$)/i.test(header(req, 'content-type') || ''))
    throw Error('请使用 application/json 请求。');
  if (req.text) {
    const text = await req.text();
    if (Buffer.byteLength(text) > maxBytes) throw Error('请求内容过长。');
    return JSON.parse(text);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw Error('请求内容过长。');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// 不接收路径、URL 或客户端给出的媒体类型作为读取依据。variant 是展示提示，
// 无需缩放/转码即可预览，浏览器自行按缩略或原图布局显示同一份字节。
function validFileRequest(data,report) {
  if (!record(data)) return false;
  const keys = report ? ['taskId','reportId'] : data.attachmentId !== undefined
    ? ['attachmentId'] : ['taskId','eventId','mediaId'];
  return keys.every(k => validId(data[k])) && Object.keys(data).every(k =>
    keys.includes(k) || (!report && k === 'variant' && validId(data.variant)));
}
async function uploadAttachment(req,home,call) {
  if (Number(header(req,'content-length')) > media.MAX_FILE) return json(413,{error:'文件超过 20 MiB。'});
  try {
    const read = key => decodeURIComponent(header(req,'x-'+key) || '') || undefined;
    const meta = {name:read('attachment-name'),mime:read('attachment-mime'),taskId:read('task-id'),parentId:read('parent-id')};
    if (!meta.taskId && !meta.parentId) throw Error('上传附件须指定任务或父会话。');
    const chunks = req.iterator ? req.iterator({destroyOnReturn:false}) : req.body || [];
    const file = await media.upload(home,chunks,meta,p => call('registerAttachment',p));
    return json(200,file);
  } catch (err) { return json(err.code === 'ETOOBIG' ? 413 : 400,{error:err.message}); }
}

function sidecarRoutes({call=ipcCall,home=dataDir(),uiDir=uiRoot,bridgePath=bridgeFile,pin=false,updater=createUpdater({root:pluginRoot})}={}) {
  const meta = panelScript(panelMeta(pluginRoot,'/assets/wechat-reward.jpg'));
  async function readAsset(pathname) {
    const [file,type] = assets.get(pathname);
    try {
      const filePath = !file ? bridgePath : uiDir instanceof URL ? new URL(file,uiDir) : resolve(uiDir,file);
      let body = await readFile(filePath,type === 'image/jpeg' ? undefined : 'utf8');
      if (file === 'index.html') body = body.replace(/<\/head>/i,()=>'<script>'+meta+'</script><script src="/preload.js"></script></head>');
      return result(200,body,type);
    } catch (err) { return json(err.code === 'ENOENT' ? 404 : 500,{error:'无法读取面板资源。'}); }
  }
  // 运行中的旧面板继续使用本进程启动时的 UI，避免换版后桥接和脚本跨版本混装。
  const pinned = pin ? new Map([...assets.keys()].map(key => [key,readAsset(key)])) : null;
  return async (req,pathname) => {
    if (assets.has(pathname)) {
      if (req.method !== 'GET') return json(405, {error:'不支持此请求方法。'});
      return pinned?.get(pathname) ?? readAsset(pathname);
    }
    if (!apiMethods.has(pathname)) return json(404, {error:'没有此面板接口。'});
    if (req.method !== apiMethods.get(pathname)) return json(405, {error:'不支持此请求方法。'});
    if (pathname === '/api/health') {
      try {
        // 只看守护进程基础状态；探测本身不启动守护进程或模型。
        return json(200, {sidecar:{ok:true}, daemon:{...await call('health', {}, {start:false}), ok:true}});
      } catch { return json(503, {sidecar:{ok:true}, daemon:{ok:false}}); }
    }
    if (pathname === '/api/attachments/upload') return uploadAttachment(req,home,call);
    let data;
    try { data = await readBody(req); }
    catch (err) { return json(400, {error:err instanceof SyntaxError ? '请求体不是有效 JSON。' : err.message}); }
    if (pathname === '/api/report' || pathname === '/api/media') {
      const report = pathname === '/api/report';
      if (!validFileRequest(data,report)) return json(400,{error:'请只提供已登记的文件标识。'});
      try {
        if (report) return json(200,await call('readReport',data));
        // IPC 仅传已核验的真实路径，不传大图；输出前对实际读到的字节再次验头。
        const file = await call('resolveMedia',data);
        const {bytes,mime} = await media.readImage(file.path);
        return result(200,bytes,mime);
      } catch { return json(404,{error:report ? '报告不存在或不可用。' : '图片不存在或不可预览。'}); }
    }
    let action = 'snapshot', payload = data;
    if (pathname === '/api/action') {
      if (!record(data) || Object.keys(data).some(key => key !== 'action' && key !== 'payload'))
        return json(400, {error:'请求须包含 action 和可选的对象 payload。'});
      action = data.action;
      if (!actions.includes(action)) return json(403, {error:'此操作不属于面板接口。'});
      payload = data.payload === undefined ? {} : data.payload;
    }
    if (!record(payload) || (action === 'snapshot' && !validSnapshot(payload)) ||
        (action === 'dispatch' && payload.conversation !== undefined && !validConversation(payload.conversation)))
      return json(400, {error:'面板请求参数无效。'});
    try { return json(200, await (UPDATE_ACTIONS.has(action) ? updateAction(updater,action,payload) : call(action,payload))); }
    catch (err) { return json(502, {error:err.message || '本机调度服务未应答。'}); }
  };
}

/** 无 SDK 的离线入口，测试也经过同一 Host 门禁和路由。 */
export function createSidecarHandlers(options) {
  const route = sidecarRoutes(options);
  return req => isLocalHostRequest(req) ? route(req,new URL(req.url,'http://localhost').pathname)
    : json(403,{error:'仅接受同源回环请求。'});
}

async function loadSdk() {
  try { return await import('sidecar_sdk'); }
  catch (err) {
    if (err.code !== 'ERR_MODULE_NOT_FOUND' || !err.message.includes("'sidecar_sdk'")) throw err;
    // 某些宿主只给清单的 "node" 注入加载器；使用绝对 Node 路径时仍可找到宿主安装的 SDK。
    const installed = resolve(homedir(), '.gemini/antigravity/lib/node_modules/sidecar_sdk/index.mjs');
    return import(pathToFileURL(installed).href);
  }
}

function validToken(req, url, token) {
  if (!token) return true; // 与宿主 SDK 一致：宿主未签发令牌时，仍要求同源回环。
  const supplied = header(req,'x-sidecar-token') || url.searchParams.get('token') || '';
  const expected = Buffer.from(token), actual = Buffer.from(typeof supplied === 'string' ? supplied : '');
  return actual.length === expected.length && timingSafeEqual(actual,expected);
}

export async function startSidecar({sdk,updater=createUpdater({root:pluginRoot}),...options} = {}) {
  const {SidecarApp, Response} = sdk ?? await loadSdk();
  const app = new SidecarApp();
  const server = await app.run();
  // SDK 的 API 回调在部分宿主只收到合并后的 data，没有原始请求。接管自有路由的
  // HTTP 入口，保留 SDK 的监听端口与预加载路由，并在读取业务正文前验证宿主令牌。
  const [sdkRequest] = server.listeners('request');
  if (!sdkRequest) throw Error('Sidecar SDK 未提供 HTTP 请求入口。');
  const handle = sidecarRoutes({...options,updater,pin:true});
  const token = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
  server.removeListener('request',sdkRequest);
  server.on('request', async (req,res) => {
    try {
      let reply;
      if (!isLocalHostRequest(req)) reply = json(403,{error:'仅接受同源回环请求。'});
      else {
        const url = new URL(req.url,'http://localhost');
        if (!assets.has(url.pathname) && !apiMethods.has(url.pathname)) {
          return await sdkRequest.call(server,req,res);
        }
        reply = req.method !== 'GET' && !validToken(req,url,token)
          ? json(401,{error:'无法验证宿主面板令牌。'}) : await handle(req,url.pathname);
      }
      const response = new Response(reply.body,reply);
      res.writeHead(response.status,{'Content-Type':response.contentType,...response.headers});
      res.end(response.body);
    } catch {
      if (!res.headersSent) res.writeHead(500,{'Content-Type':'text/plain; charset=utf-8'});
      res.end('面板服务未能处理请求。');
    }
  });
  updater.scheduleStartupCheck(5000);
  return app;
}

// 作为脚本运行才加载宿主 SDK；测试导入时不监听端口。
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  leaveInstallCwd(pluginRoot);
  startSidecar().catch(err => {
    console.error('agy召唤符 Sidecar 启动失败：' + err.message);
    process.exitCode = 1;
  });
}
