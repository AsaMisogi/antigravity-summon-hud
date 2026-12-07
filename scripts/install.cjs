'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { call } = require('../src/client.cjs');
const root = path.join(__dirname, '..');
const name = 'summon-hud';
const marker = 'antigravity-summon-hud/local-install-v1';

// 只遍历安装器管理的普通文件和目录；遇到链接便停下，避免升级写到安装目录之外。
// Map 中父目录先于子项，反向遍历就能先移除子项，再移除已空的父目录。
function inventory(dir) {
  const entries = new Map();
  function visit(rel) {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const key = path.join(rel, entry.name);
      if (!entry.isDirectory() && !entry.isFile()) throw Error('安装目录含非普通文件：' + key);
      entries.set(key, entry.isDirectory() ? 'dir' : 'file');
      if (entry.isDirectory()) visit(key);
    }
  }
  visit('');
  return entries;
}

// Windows 宿主可能锁住插件根目录，不能把它整体换名。先在同卷备齐新版，
// 完整备份旧版，然后按项提交；安装归属标记原地保留，插件清单最后替换。
function updateInPlace(stage, dest, backup) {
  const old = inventory(dest), next = inventory(stage);
  fs.cpSync(dest, backup, { recursive: true, errorOnExist: true, force: false });
  const undo = [];
  try {
    for (const [rel, kind] of [...old].reverse()) {
      if (rel === '.installation' || next.get(rel) === kind) continue;
      const target = path.join(dest, rel);
      if (kind === 'dir') {
        fs.rmdirSync(target);
        undo.push(() => fs.mkdirSync(target));
      } else {
        fs.unlinkSync(target);
        undo.push(() => fs.copyFileSync(path.join(backup, rel), target));
      }
    }
    // 先建立目录，也支持旧文件变目录、旧目录变文件。
    for (const [rel, kind] of next) {
      if (kind !== 'dir' || old.get(rel) === 'dir') continue;
      const target = path.join(dest, rel);
      fs.mkdirSync(target);
      undo.push(() => fs.rmdirSync(target));
    }
    const files = [...next.keys()].filter(rel => next.get(rel) === 'file' && rel !== '.installation');
    files.sort((a, b) => Number(a === 'plugin.json') - Number(b === 'plugin.json'));
    for (const rel of files) {
      const target = path.join(dest, rel);
      fs.renameSync(path.join(stage, rel), target);
      undo.push(old.get(rel) === 'file'
        ? () => fs.copyFileSync(path.join(backup, rel), target)
        : () => fs.unlinkSync(target));
    }
  } catch (err) {
    // 逆序只撤销已成功的动作；某项仍被锁住时继续恢复其它项，并保留人工恢复入口。
    const errors = [];
    for (const restore of undo.reverse()) {
      try { restore(); } catch (e) { errors.push(e); }
    }
    if (errors.length) throw new AggregateError([err, ...errors], '升级失败且未完全回滚；旧版备份：' + backup, {cause:err});
    throw err;
  }
}

// 在暂存目录加载真实模块、读取工具注册表和内联页面：校验失败时还没碰旧安装。
function verifyStage(stage) {
  const read = rel => fs.readFileSync(path.join(stage, rel), 'utf8');
  for (const [file, api] of [['projects', 'Projects'], ['ui-prefs', 'patchPrefs']]) {
    if (typeof require(path.join(stage, 'src', file + '.cjs'))[api] !== 'function')
      throw Error('安装模块不完整：' + file + '.cjs');
  }
  // 新版后端、等待入口和 Sidecar 都要随安装包走，不借用源码目录。
  for (const file of ['src/context.cjs','src/antigravity-titles.cjs','sidecars/panel/main.mjs','sidecars/panel/sidecar-bridge.js'])
    if (!read(file).trim()) throw Error('安装文件为空：' + file);
  if (typeof require(path.join(stage,'host/wait.cjs')).runWait !== 'function')
    throw Error('安装缺少后台等待入口。');
  const sidecar = JSON.parse(read('sidecars/panel/sidecar.json'));
  const views = sidecar.ui_config?.views;
  if (sidecar.command !== process.execPath || sidecar.args?.length !== 1 || sidecar.args[0] !== 'main.mjs' ||
      sidecar.has_web_ui !== true || views?.length !== 1 || views[0].path !== '/' ||
      views[0].entrypoint !== 'SIDECAR_UI_ENTRYPOINT_AUX_PANE')
    throw Error('Sidecar 必须使用当前 Node 并且只注册右侧栏入口。');
  const {toolDefs} = require(path.join(stage, 'host', 'server.cjs'));
  const {URI, MIME, componentsTag, renderResource} = require(path.join(stage, 'host', 'resource.cjs'));
  const entries = toolDefs.flatMap(tool => tool._meta?.['com.google.antigravity/ui']?.entrypoints || []);
  const panel = toolDefs.find(tool => tool.name === 'open_summon_panel');
  if (entries.length !== 1 || panel?._meta?.['com.google.antigravity/ui']?.entrypoints?.[0]?.type !== 'aux_pane' ||
      panel._meta.ui?.resourceUri !== URI) throw Error('面板必须仅注册右侧栏入口。');
  const key = 'installation-check';
  const {uri, mimeType, text} = renderResource(key, stage);
  const css = read('ui/style.css');
  const scripts = [read('host/dist/bridge.js')];
  if (componentsTag.test(read('ui/index.html'))) {
    scripts.push(fs.existsSync(path.join(stage, 'ui/components.js')) ? read('ui/components.js') : '/* components */');
  }
  scripts.push(read('ui/app.js'));
  // 确认 Vue 等外部脚本没有混进单页资源，且桥接、组件、应用按原顺序内联。
  const inline = s => s.replace(/<\/script/gi, '<\\/script');
  const block = [`window.__summonViewKey=${JSON.stringify(key)};`, ...scripts]
    .map(s => '<script>' + inline(s) + '</script>').join('');
  if (uri !== URI || mimeType !== MIME || !css.trim() || scripts.some(s => !s.trim()) ||
      !text.includes('<style>' + css + '</style>') || !text.includes(block + '</body>') ||
      /<script\b[^>]*\bsrc\s*=/i.test(text) || /<link\b[^>]*\brel\s*=\s*["']stylesheet["']/i.test(text))
    throw Error('面板资源不完整。');
}

/** 放进用户自己的插件目录，不向 Antigravity 程序或其他插件配置打补丁。 */
async function install({
  config = path.join(os.homedir(), '.gemini', 'config'),
  uninstall = false,
  stop = () => call('stopIfIdle', {}, { start: false }),
} = {}) {
  const registry = path.join(config, 'plugins'),
    dest = path.join(registry, name),
    maintenance = path.join(config, '.summon-hud-updates');
  if (fs.lstatSync(dest, {throwIfNoEntry:false})?.isSymbolicLink()) throw Error('安装目录不能是链接：' + dest);
  if (fs.existsSync(dest)) {
    let own = false;
    try {
      own = fs.readFileSync(path.join(dest, '.installation'), 'utf8') === marker;
    } catch {}
    if (!own) throw Error('目标目录属于另一份安装，不会覆盖：' + dest);
  } else if (uninstall) return { removed: false };
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (!uninstall && (major < 22 || (major === 22 && minor < 13)))
    throw Error('需要 Node.js 22.13 或更新版本。');
  fs.mkdirSync(registry, { recursive: true });
  fs.mkdirSync(maintenance, { recursive: true });
  const stage = fs.mkdtempSync(path.join(maintenance, 'stage-'));
  let backup;
  try {
    if (!uninstall) {
      // 按目录打包 src/context.cjs、src/antigravity-titles.cjs 和可选 ui/components.js。
      // docs、dist 同样完整复制，保留说明和随包许可证。
      const copy = (src, target) => fs.cpSync(src, target, { recursive: true });
      copy(path.join(root, 'host', 'plugin'), stage);
      for (const dir of ['src', 'ui', 'docs']) copy(path.join(root, dir), path.join(stage, dir));
      fs.mkdirSync(path.join(stage, 'host'), { recursive: true });
      for (const file of ['server', 'binding', 'hook', 'resource', 'ui-actions', 'wait'])
        copy(path.join(root, 'host', file + '.cjs'), path.join(stage, 'host', file + '.cjs'));
      copy(path.join(root, 'host', 'README.md'), path.join(stage, 'host', 'README.md'));
      copy(path.join(root, 'host', 'dist'), path.join(stage, 'host', 'dist'));
      for (const file of ['README.md', 'package.json'])
        copy(path.join(root, file), path.join(stage, file));
      // 原生 hook 的工作目录可以是用户项目；不要用相对路径寻找自己的脚本。
      const hooks = JSON.parse(fs.readFileSync(path.join(stage, 'hooks.json'), 'utf8'));
      const installedHook = path.join(dest, 'host', 'hook.cjs').replaceAll('\\', '/');
      function bind(o) {
        if (!o || typeof o !== 'object') return;
        if (o.type === 'command') o.command = 'node "' + installedHook + '"';
        Object.values(o).forEach(bind);
      }
      bind(hooks);
      fs.writeFileSync(path.join(stage, 'hooks.json'), JSON.stringify(hooks, null, 2) + '\n');
      const mcp = JSON.parse(fs.readFileSync(path.join(stage, 'mcp_config.json'), 'utf8'));
      mcp.mcpServers.desk.command = process.execPath;
      fs.writeFileSync(path.join(stage, 'mcp_config.json'), JSON.stringify(mcp, null, 2) + '\n');
      // 宿主自动发现 sidecars/panel；使用与 MCP 同一份 Node 22+，避免 PATH 选中旧版。
      const sidecarDir = path.join(stage, 'sidecars', 'panel');
      copy(path.join(root, 'host', 'sidecar'), sidecarDir);
      const sidecarFile = path.join(sidecarDir, 'sidecar.json');
      const sidecar = JSON.parse(fs.readFileSync(sidecarFile, 'utf8'));
      sidecar.command = process.execPath;
      fs.writeFileSync(sidecarFile, JSON.stringify(sidecar, null, 2) + '\n');
      fs.writeFileSync(path.join(stage, '.installation'), marker);
      verifyStage(stage);
    }
    if (fs.existsSync(dest)) {
      try {
        // 有任务运行时由调度器拒绝维护；只有服务本来就没启动才可跳过。
        await stop();
      } catch (e) {
        if (!['ENOENT', 'ECONNREFUSED'].includes(e.code)) throw e;
      }
      backup = path.join(maintenance, 'previous-' + path.basename(stage).slice('stage-'.length));
      if (!uninstall) {
        updateInPlace(stage, dest, backup);
        return { installed: true, path: dest, backup };
      }
      try {
        fs.renameSync(dest, backup);
      } catch (e) {
        if (e.code === 'EBUSY')
          throw Error('请先在反重力停用 agy召唤符，或退出反重力，再卸载。历史已保留。');
        throw e;
      }
    }
    // 首装只需一次同卷换名；卸载时旧目录已经整体移入 backup，历史库不在其中。
    if (!uninstall) fs.renameSync(stage, dest);
    return { installed: !uninstall, path: dest, backup: backup || null };
  } finally {
    // stage 由本函数 mkdtemp 创建；不会清理 registry 或用户的历史目录。
    if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
  }
}
if (require.main === module)
  install({ uninstall: process.argv.includes('--uninstall') })
    .then((r) => console.log(JSON.stringify(r, null, 2)))
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
module.exports = { install, verifyStage };
