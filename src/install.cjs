'use strict';
// 本地安装和 Git 更新共享装配、验包、停机与同卷提交；数据目录不进运行包。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {wrap} = require('node:module');
const {Script} = require('node:vm');
const {marker,format,readJson,readInstalled,publicRemote} = require('./install-meta.cjs');
const {withMaintenance} = require('./maintenance.cjs');
const {stopDaemon} = require('./client.cjs');

const sourceRoot = path.resolve(__dirname,'..');
const destFor = (config = path.join(os.homedir(),'.gemini','config')) => path.resolve(config,'plugins','summon-hud');
const hostFiles = ['server','binding','hook','ui-actions','wait'].map(n => 'host/' + n + '.cjs');
const srcRequired = ['antigravity-conversations','antigravity-titles','client','codex','context','daemon','desk','install','install-meta',
  'ipc','maintenance','media','paths','projects','scope','store','ui-prefs','updater'].map(n => 'src/' + n + '.cjs');
const uiFiles = ['index.html','style.css','components.js','app.js','assets/wechat-reward.jpg'].map(n => 'ui/' + n);
const sidecarFiles = ['main.mjs','sidecar-bridge.js','sidecar.json'];
const distFiles = ['sdk.cjs','sdk.cjs.licenses.txt'].map(n => 'host/dist/' + n);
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
function listUiFiles(dir,relative = 'ui') {
  return fs.readdirSync(dir).flatMap(name => {
    const file = path.join(dir,name), target = relative + '/' + name;
    // Windows 的目录联接可能被枚举为目录；先 lstat，再决定是否进入。
    const entry = fs.lstatSync(file);
    return entry.isDirectory() ? listUiFiles(file,target) : entry.isFile() ? [target] : [];
  });
}
function assemble(source, stage, dest, identity) {
  source = path.resolve(source);
  const {version} = readJson(path.join(source,'package.json'));
  if (readJson(path.join(source,'host/package.json')).version !== version ||
      readJson(path.join(source,'host/plugin/plugin.json')).version !== version)
    throw Error('发布包的版本号不一致。');
  const srcFiles = fs.readdirSync(path.join(source,'src'),{withFileTypes:true})
    .filter(e => e.name.endsWith('.cjs')).map(e => 'src/' + e.name);
  // 只扫描普通 UI 文件；核心清单仍由 copyFile 检查是否缺失。
  const ui = path.join(source,'ui');
  if (!ownDir(ui)?.isDirectory()) throw Error('安装目录缺失或不是普通目录：' + ui);
  for (const file of [...new Set([...srcFiles,...srcRequired]),...hostFiles,...distFiles,
    ...new Set([...uiFiles,...listUiFiles(ui)]),'package.json','LICENSE'])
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

// 验证候选自己的 MCP 工具表、唯一右栏视图和运行资源，不加载当前版本的同名模块。
function verifyStage(stage) {
  const read = file => fs.readFileSync(path.join(stage,file),'utf8');
  for (const file of [...srcRequired,...hostFiles,...distFiles,...uiFiles.filter(f => !f.endsWith('.jpg')),
    ...pluginFiles,...sidecarFiles.map(n => 'sidecars/panel/' + n),'LICENSE'])
    if (!read(file).trim()) throw Error('安装文件为空：' + file);
  for (const file of [...srcRequired,...hostFiles,'host/dist/sdk.cjs',
    'sidecars/panel/sidecar-bridge.js']) {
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
  if (sidecar.command !== process.execPath || sidecar.args?.length !== 1 || sidecar.args[0] !== 'main.mjs' ||
      sidecar.has_web_ui !== true || !Array.isArray(views) || views.length !== 1 ||
      views[0]?.path !== '/' || views[0].entrypoint !== 'SIDECAR_UI_ENTRYPOINT_AUX_PANE' || views[0].title !== 'agy召唤符')
    throw Error('Sidecar 必须只注册一个 agy召唤符 AUX_PANE 右栏 /。');
  const html = read('ui/index.html');
  const scripts = Array.from(html.matchAll(/<script(?=[\s>])(?:[^"'<>]|"[^"]*"|'[^']*')*?\s+src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi),
    ([, double, single, bare]) => double ?? single ?? bare);
  // 核心脚本保持启动顺序；新增脚本可以插在其中。
  let next = 0;
  const core = ['/bridge.js','/components.js','/app.js'];
  for (const src of scripts) if (src === core[next]) next++;
  if (next !== core.length || !/<link\b[^>]*href=["']\/style\.css["']/i.test(html) ||
      !/<\/head>/i.test(html)) throw Error('Sidecar 面板资源不完整。');
  const origin = 'http://localhost';
  for (const src of scripts) {
    const url = new URL(src,origin);
    if (!src.startsWith('/') || src.startsWith('//') || url.origin !== origin)
      throw Error('Sidecar 面板只能引用本地脚本：' + src);
    const name = decodeURIComponent(url.pathname);
    if (!name.endsWith('.js') || name === '/bridge.js' || name === '/preload.js') continue;
    if (name.includes('\\') || name.split('/').includes('..')) throw Error('Sidecar 脚本路径无效：' + src);
    const file = 'ui' + name, source = read(file);
    if (!source.trim()) throw Error('安装文件为空：' + file);
    new Script(source,{filename:file});
  }
  if (typeof require(path.join(stage,'host/wait.cjs')).runWait !== 'function')
    throw Error('安装缺少后台等待入口。');
  const {toolDefs} = require(path.join(stage,'host/server.cjs'));
  if (toolDefs.filter(t => t.name === 'open_summon_panel').length !== 1 ||
      /"(?:resourceUri|com\.google\.antigravity\/ui)":/.test(JSON.stringify(toolDefs)))
    throw Error('MCP 必须提供 open_summon_panel，且不得声明界面资源或入口。');
}

const byPath = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const metadataOrder = file => file === '.install-meta.json' ? 2 : file === 'package.json' ? 1 : 0;
function installEntries(root) {
  return new Map(fs.readdirSync(root,{recursive:true,withFileTypes:true}).map(entry => {
    const relative = path.relative(root,path.join(entry.parentPath,entry.name));
    // Windows 名字大小写不同也可能是同一个文件，不能在写入后把它当作旧文件删掉。
    const key = process.platform === 'win32' ? relative.toLowerCase() : relative;
    return [key,{relative,directory:entry.isDirectory()}];
  }));
}

function commitInPlace(stage,dest,backup) {
  const old = installEntries(backup ?? dest), next = installEntries(stage);
  const obsolete = [...old].filter(([key,e]) => next.get(key)?.directory !== e.directory)
    .sort(([a],[b]) => byPath(b,a)); // 子项先于其父目录删除。
  const blocksNewPath = key => {
    for (let p = key; p !== '.'; p = path.dirname(p))
      if (next.has(p) && old.has(p) && next.get(p).directory !== old.get(p).directory) return true;
    return false;
  };
  const undo = [], temporary = new Set();
  function replaceFile(from,to) {
    const tmp = path.join(path.dirname(to),'.summon-tmp-'+randomUUID());
    temporary.add(tmp);
    fs.copyFileSync(from,tmp,fs.constants.COPYFILE_EXCL);
    fs.renameSync(tmp,to);
    temporary.delete(tmp);
  }
  const restoreFile = relative => replaceFile(path.join(backup,relative),path.join(dest,relative));
  function remove({relative,directory}) {
    const target = path.join(dest,relative);
    if (directory) {
      fs.rmdirSync(target);
      undo.push(() => fs.mkdirSync(target));
    } else {
      fs.unlinkSync(target);
      undo.push(() => restoreFile(relative));
    }
  }
  try {
    // 只有文件和目录互换位置时，必须先移开挡路的旧项。
    const blockers = new Set(obsolete.filter(([key]) => blocksNewPath(key)).map(([key]) => key));
    for (const [key,entry] of obsolete) if (blockers.has(key)) remove(entry);
    const entries = [...next].sort(([,a],[,b]) => byPath(a.relative,b.relative));
    for (const [key,{relative,directory}] of entries) {
      if (!directory || old.get(key)?.directory) continue;
      const target = path.join(dest,relative);
      fs.mkdirSync(target);
      undo.push(() => fs.rmdirSync(target));
    }
    const files = entries.filter(([,e]) => !e.directory)
      .sort(([,a],[,b]) => metadataOrder(a.relative) - metadataOrder(b.relative));
    for (const [key,{relative}] of files) {
      const target = path.join(dest,relative), previous = old.get(key);
      replaceFile(path.join(stage,relative),target);
      undo.push(previous && !previous.directory ? () => restoreFile(previous.relative) : () => fs.unlinkSync(target));
    }
    for (const [key,entry] of obsolete) if (!blockers.has(key)) remove(entry);
  } catch (err) {
    const failures = [];
    const attempt = action => { try { action(); } catch (failure) { failures.push(failure); } };
    const cleanTemps = () => {
      for (const tmp of temporary) attempt(() => { fs.rmSync(tmp,{force:true}); temporary.delete(tmp); });
    };
    cleanTemps();
    // 恢复时原备份仍完整；中途再失败，下一次从同一份备份重做。
    if (!backup) throw err;
    // 只撤销成功过的操作，不碰导致失败、但还没有改变的文件。
    for (const restore of undo.reverse()) attempt(restore);
    cleanTemps();
    if (failures.length)
      throw new AggregateError([err,...failures],'原位换版失败，未能完整回滚；请从此目录恢复旧版：'+backup,{cause:err});
    throw err;
  }
}

// 已完成的安装/卸载只保留 previous。整目录切换中断还留着 stage，
// 原位替换则在动文件前留下标记，保证不会把部分复制的备份误当成完整旧版。
async function recoverInstall(dir,dest,stop) {
  const exists = assertOwned(dest);
  const pending = fs.readdirSync(dir,{withFileTypes:true})
    .filter(e => e.isDirectory() && e.name.startsWith('install-'))
    .map(e => {
      const work = path.join(dir,e.name);
      return {work,backup:path.join(work,'previous'),stage:path.join(work,'stage'),journal:path.join(work,'in-place')};
    }).filter(({backup,stage,journal}) => ownDir(backup)?.isDirectory() &&
      (exists ? ownDir(journal)?.isFile() : ownDir(stage)?.isDirectory()));
  if (!pending.length) return false;
  if (pending.length > 1) throw Error('发现多份中断安装备份，请先确认要恢复的目录：'+dir);
  const {work,backup,stage,journal} = pending[0];
  assertOwned(backup,true);
  readInstalled(backup);
  if (exists) {
    await stop();
    commitInPlace(backup,dest);
    fs.unlinkSync(journal);
  } else {
    assertOwned(stage,true);
    fs.renameSync(backup,dest);
  }
  fs.rmSync(work,{recursive:true,force:true});
  return exists;
}

// 调用方持有维护锁时才可进入：先验包，再停服务，优先整目录换名。
async function commitInstall({source=sourceRoot,dest,identity={},uninstall=false,stop=stopDaemon}) {
  const registry = path.dirname(dest);
  const dir = path.join(path.dirname(registry),'.summon-hud-updates');
  const stopped = ownDir(dir)?.isDirectory() ? await recoverInstall(dir,dest,stop) : false;
  const exists = assertOwned(dest);
  if (uninstall && !exists) return {removed:false};
  fs.mkdirSync(registry,{recursive:true});
  fs.mkdirSync(dir,{recursive:true});
  const work = fs.mkdtempSync(path.join(dir,'install-'));
  const stage = path.join(work,'stage');
  const backup = exists ? path.join(work,'previous') : null;
  let keepBackup = false, keepStage = false;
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
      if (!stopped) await stop();
      try { fs.renameSync(dest,backup); keepBackup = true; }
      catch (err) {
        if (err.code !== 'EBUSY' && err.code !== 'EPERM') throw err;
        if (uninstall)
          throw new Error('插件安装目录正被占用，无法卸载。请先退出 Antigravity（或关闭占用该目录的窗口）后重试卸载。',{cause:err});
        // 宿主的 Windows 目录监听可能阻止换名，但不一定阻止替换目录里的文件。
        // 先完成整份备份；复制失败只清理临时工作区，不碰 dest。
        fs.cpSync(dest,backup,{recursive:true,preserveTimestamps:true});
        keepBackup = true;
        const journal = path.join(work,'in-place');
        fs.writeFileSync(journal,'');
        try { commitInPlace(stage,dest,backup); }
        catch (err) {
          // 已完整回滚不再恢复；若回滚也遇错，保留标记和备份。
          if (!(err instanceof AggregateError)) fs.unlinkSync(journal);
          throw err;
        }
        fs.unlinkSync(journal);
        return {installed:true,path:dest,backup,inPlace:true};
      }
    }
    try {
      if (!uninstall) fs.renameSync(stage,dest);
    } catch (err) {
      if (backup) {
        try { fs.renameSync(backup,dest); keepBackup = false; }
        catch (restore) {
          keepStage = true; // 留给下一次从 previous 恢复的中断凭据。
          throw new AggregateError([err,restore],'换版失败；请从此目录恢复旧版：'+backup,{cause:err});
        }
      }
      throw err;
    }
    return {installed:!uninstall,path:dest,backup};
  } finally {
    if (keepBackup) {
      if (!keepStage) fs.rmSync(stage,{recursive:true,force:true});
    }
    else fs.rmSync(work,{recursive:true,force:true});
  }
}

function install({config,source=sourceRoot,identity,uninstall=false,stop}={}) {
  const [major,minor] = process.versions.node.split('.').map(Number);
  if (!uninstall && (major < 22 || (major === 22 && minor < 13))) throw Error('需要 Node.js 22.13 或更新版本。');
  return withMaintenance(() => commitInstall({source,dest:destFor(config),identity,uninstall,stop}));
}
module.exports = {install,verifyStage,commitInstall,assertOwned,destFor};
