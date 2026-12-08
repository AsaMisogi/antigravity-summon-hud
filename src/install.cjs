'use strict';
// 本地安装和 Git 更新共享装配、验包、停机与同卷提交。数据目录不进运行包；
// 旧目录完整移为备份，安装目录从不逐文件混装两个版本。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {wrap} = require('node:module');
const {Script} = require('node:vm');
const {marker,format,readJson,readInstalled,publicRemote} = require('./install-meta.cjs');
const {withMaintenance} = require('./maintenance.cjs');
const {stopDaemon} = require('./client.cjs');

const sourceRoot = path.resolve(__dirname,'..');
const destFor = (config = path.join(os.homedir(),'.gemini','config')) => path.resolve(config,'plugins','summon-hud');
const hostFiles = ['server','binding','hook','resource','ui-actions','wait'].map(n => 'host/' + n + '.cjs');
const launcherFile = 'host/launcher.html';
const srcRequired = ['antigravity-conversations','antigravity-titles','client','codex','context','daemon','desk','install','install-meta',
  'ipc','maintenance','paths','projects','store','ui-prefs','updater'].map(n => 'src/' + n + '.cjs');
const uiFiles = ['index.html','style.css','components.js','app.js','assets/wechat-reward.jpg'].map(n => 'ui/' + n);
const sidecarFiles = ['main.mjs','sidecar-bridge.js','sidecar.json'];
const distFiles = ['bridge.js','bridge.js.licenses.txt','sdk.cjs','sdk.cjs.licenses.txt'].map(n => 'host/dist/' + n);
const pluginFiles = ['plugin.json','hooks.json','mcp_config.json','assets/summon.svg','skills/summon-codex/SKILL.md'];
const show = (value,file) => fs.writeFileSync(file, JSON.stringify(value,null,2) + '\n');
const ownDir = dir => fs.lstatSync(dir,{throwIfNoEntry:false});

function assertOwned(dest, required = false) {
  const entry = ownDir(dest);
  if (!entry && !required) return false;
  if (!entry) throw Error('请先安装 agy召唤符，再使用增量更新。');
  if (!entry.isDirectory()) throw Error('安装目录不能是链接或普通文件：' + dest);
  const file = path.join(dest,'.installation');
  if (!ownDir(file)?.isFile() || fs.readFileSync(file,'utf8') !== marker)
    throw Error('目标目录属于另一份安装，不会覆盖：' + dest);
  // 备份会保留整个旧目录；不接管其中指向其他地方的链接或特殊文件。
  for (const e of fs.readdirSync(dest,{recursive:true,withFileTypes:true}))
    if (!e.isDirectory() && !e.isFile()) throw Error('安装目录含非普通文件：' + e.name);
  return true;
}
function copyFile(source, stage, from, to = from) {
  const src = path.join(source,from), target = path.join(stage,to);
  // checkout 及本地工作树都只接受普通运行文件，不跟随文件或父目录的链接。
  for (let dir = path.dirname(src); dir !== source; dir = path.dirname(dir))
    if (!ownDir(dir)?.isDirectory()) throw Error('安装目录缺失或不是普通目录：' + dir);
  if (!ownDir(src)?.isFile()) throw Error('安装缺少普通运行文件：' + from);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.copyFileSync(src,target);
}
function assemble(source, stage, dest, identity) {
  source = path.resolve(source);
  const {version} = readJson(path.join(source,'package.json'));
  if (readJson(path.join(source,'host/package.json')).version !== version ||
      readJson(path.join(source,'host/plugin/plugin.json')).version !== version)
    throw Error('发布包的版本号不一致。');
  const srcFiles = fs.readdirSync(path.join(source,'src'),{withFileTypes:true})
    .filter(e => e.name.endsWith('.cjs')).map(e => 'src/' + e.name);
  for (const file of [...new Set([...srcFiles,...srcRequired]),...hostFiles,launcherFile,...distFiles,...uiFiles,'package.json','LICENSE'])
    copyFile(source,stage,file);
  for (const file of pluginFiles) copyFile(source,stage,'host/plugin/' + file,file);
  for (const file of sidecarFiles) copyFile(source,stage,'host/sidecar/' + file,'sidecars/panel/' + file);
  const hooksPath = path.join(stage,'hooks.json'), hooks = readJson(hooksPath);
  const installedHook = path.join(dest,'host','hook.cjs').replaceAll('\\','/');
  function bind(o) {
    if (!o || typeof o !== 'object') return;
    if (o.type === 'command') o.command = 'node "' + installedHook + '"';
    Object.values(o).forEach(bind);
  }
  bind(hooks);
  show(hooks,hooksPath);
  const mcpPath = path.join(stage,'mcp_config.json'), mcp = readJson(mcpPath);
  mcp.mcpServers.desk.command = process.execPath;
  show(mcp,mcpPath);
  const sidecarPath = path.join(stage,'sidecars/panel/sidecar.json');
  show({...readJson(sidecarPath),command:process.execPath},sidecarPath);
  fs.writeFileSync(path.join(stage,'.installation'),marker);
  show({format,version,commit:identity.commit ?? null,ref:identity.ref ?? null,remote:publicRemote(identity.remote),
    installedAt:new Date().toISOString(),dirty:identity.dirty === true},path.join(stage,'.install-meta.json'));
}

// 验证候选自身的 MCP 注册表与单文件页面，不走工作区的同名模块。
function verifyStage(stage) {
  const read = file => fs.readFileSync(path.join(stage,file),'utf8');
  for (const file of [...srcRequired,...hostFiles,launcherFile,...distFiles,...uiFiles.filter(f => !f.endsWith('.jpg')),
    ...pluginFiles,...sidecarFiles.map(n => 'sidecars/panel/' + n),'LICENSE'])
    if (!read(file).trim()) throw Error('安装文件为空：' + file);
  for (const file of [...srcRequired,...hostFiles,'host/dist/sdk.cjs','host/dist/bridge.js',
    'sidecars/panel/sidecar-bridge.js','ui/components.js','ui/app.js']) {
    const source = read(file);
    new Script(file.endsWith('.cjs') ? wrap(source) : source,{filename:file});
  }
  const packageMeta = readInstalled(stage);
  const reward = fs.readFileSync(path.join(stage,'ui/assets/wechat-reward.jpg'));
  if (reward.length < 4 || reward.readUInt16BE(0) !== 0xffd8 || reward.readUInt16BE(reward.length-2) !== 0xffd9)
    throw Error('微信赞赏码必须是完整的 JPEG：ui/assets/wechat-reward.jpg');
  const plugin = readJson(path.join(stage,'plugin.json'));
  const mcp = readJson(path.join(stage,'mcp_config.json')).mcpServers.desk;
  if (plugin.name !== 'summon-hud' || plugin.version !== packageMeta.version || plugin.logo !== 'assets/summon.svg' || mcp.command !== process.execPath ||
      JSON.stringify(mcp.args) !== JSON.stringify(['${PLUGIN_ROOT}/host/server.cjs']))
    throw Error('宿主启动清单不完整。');
  const sidecar = readJson(path.join(stage,'sidecars/panel/sidecar.json'));
  const views = sidecar.ui_config?.views;
  const entries = [['/','AUX_PANE'],['/workspace','SIDEBAR']];
  if (sidecar.command !== process.execPath || sidecar.args?.length !== 1 || sidecar.args[0] !== 'main.mjs' ||
      sidecar.has_web_ui !== true || !Array.isArray(views) || views.length !== entries.length ||
      !entries.every(([url,entry]) => views.some(v => v?.path === url &&
        v.entrypoint === 'SIDECAR_UI_ENTRYPOINT_'+entry && v.title === 'agy召唤符')))
    throw Error('Sidecar 必须各注册一个 agy召唤符 右栏 / 和左栏 /workspace。');
  const html = read('ui/index.html');
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)].map(m=>m[1]);
  if (scripts.join(',') !== '/bridge.js,/components.js,/app.js' || !/<link\b[^>]*href=["']\/style\.css["']/i.test(html) ||
      !/<\/head>/i.test(html)) throw Error('Sidecar 面板资源不完整。');
  if (typeof require(path.join(stage,'host/wait.cjs')).runWait !== 'function')
    throw Error('安装缺少后台等待入口。');
  const {toolDefs} = require(path.join(stage,'host/server.cjs'));
  const {URI,MIME,SIDECAR_URI,renderResource} = require(path.join(stage,'host/resource.cjs'));
  const panels = toolDefs.filter(t => t.name === 'open_summon_panel');
  if (panels.length !== 1 || JSON.stringify(panels[0]._meta) !== JSON.stringify({ui:{resourceUri:URI}}) ||
      toolDefs.some(t => Object.hasOwn(t._meta?.['com.google.antigravity/ui'] || {},'entrypoints')))
    throw Error('MCP 只能提供聊天启动卡，不能注册左栏或右栏入口。');
  const {uri,mimeType,text} = renderResource(stage);
  const bridge = read('host/dist/bridge.js').replace(/<\/script/gi,'<\\/script');
  if (uri !== URI || mimeType !== MIME || !text.includes('<style>') || !text.includes('id="launcher-status"') ||
      !text.includes('window.__SUMMON_LAUNCHER__=') || !text.includes(SIDECAR_URI) || !text.includes(bridge+'</script>') ||
      !bridge.includes('com.google.antigravity/toggle-aux-pane') ||
      /<script\b[^>]*\bsrc\s*=/i.test(text) || /<link\b[^>]*\brel\s*=\s*["']stylesheet["']/i.test(text))
    throw Error('MCP 启动卡资源不完整。');
}

// 调用方持有维护锁时才可进入：先验包，再停服务。两次同卷换名之间
// 不会出现半套文件；若第二次失败，立即把完整旧目录移回原位。
async function commitInstall({source=sourceRoot,dest,identity={},uninstall=false,stop=stopDaemon}) {
  const exists = assertOwned(dest);
  if (uninstall && !exists) return {removed:false};
  const registry = path.dirname(dest);
  const dir = path.join(path.dirname(registry),'.summon-hud-updates');
  fs.mkdirSync(registry,{recursive:true});
  fs.mkdirSync(dir,{recursive:true});
  const work = fs.mkdtempSync(path.join(dir,'install-'));
  const stage = path.join(work,'stage');
  const backup = exists ? path.join(work,'previous') : null;
  try {
    if (!uninstall) {
      fs.mkdirSync(stage);
      assemble(source,stage,dest,identity);
      // 另起进程加载候选，避免候选目录的模块留在正在提供旧版界面的宿主缓存中。
      const verify = spawnSync(process.execPath,['-e',
        'require(process.argv[1]).verifyStage(process.argv[2]);'+
        'import(require("node:url").pathToFileURL(require("node:path").join(process.argv[2],"sidecars/panel/main.mjs"))).then(m=>{'+
        'if(typeof m.startSidecar!=="function") throw Error("缺少 Sidecar 启动入口。");});',
        __filename,stage],{encoding:'utf8',windowsHide:true,timeout:10000});
      if (verify.error) throw verify.error;
      if (verify.status !== 0) throw Error('候选验包失败：'+verify.stderr.trim());
    }
    if (exists) {
      await stop();
      try { fs.renameSync(dest,backup); }
      catch (err) {
        if (err.code === 'EBUSY' || err.code === 'EPERM')
          throw new Error('插件安装目录正被旧版进程或已打开的窗口占用，无法替换。请先退出 Antigravity（或关闭占用该目录的窗口）后重试。',{cause:err});
        throw err;
      }
    }
    try {
      if (!uninstall) fs.renameSync(stage,dest);
    } catch (err) {
      if (backup) {
        try { fs.renameSync(backup,dest); }
        catch (restore) { throw new AggregateError([err,restore],'换版失败；请从此目录恢复旧版：'+backup,{cause:err}); }
      }
      throw err;
    }
    return {installed:!uninstall,path:dest,backup};
  } finally {
    if (fs.existsSync(stage)) fs.rmSync(stage,{recursive:true,force:true});
    if (!backup || !fs.existsSync(backup)) fs.rmdirSync(work);
  }
}

function install({config,source=sourceRoot,identity,uninstall=false,stop}={}) {
  const [major,minor] = process.versions.node.split('.').map(Number);
  if (!uninstall && (major < 22 || (major === 22 && minor < 13))) throw Error('需要 Node.js 22.13 或更新版本。');
  return withMaintenance(() => commitInstall({source,dest:destFor(config),identity,uninstall,stop}));
}
module.exports = {install,verifyStage,commitInstall,assertOwned,destFor};
