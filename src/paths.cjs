'use strict';
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

// 数据与插件版本分开：更新插件、关闭面板都不会移除任务历史。
function dataDir() {
  return path.resolve(
    process.env.SUMMON_HUD_HOME ||
      path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'SummonHUD'),
  );
}
// 同一个 Windows 目录的真实路径、大小写别名都要走同一条 IPC 管道。
function ipcDataDir() {
  const dir = dataDir();
  if (process.platform !== 'win32') return dir;
  // 首次启动目录尚不存在；先解析已有父级的短路径或 junction，再补回剩余段。
  function resolveExisting(p) {
    try { return fs.realpathSync.native(p); }
    catch (err) {
      if (err.code !== 'ENOENT') throw err;
      const parent = path.dirname(p);
      return parent === p ? p : path.resolve(resolveExisting(parent),path.basename(p));
    }
  }
  return resolveExisting(dir).toLowerCase();
}
// Windows 锁住进程工作目录及其父目录。宿主入口都用绝对资源路径，
// 因此启动后可离开安装目录，让在线换版移走整套旧文件。
function leaveInstallCwd(root) {
  if (process.platform !== 'win32') return;
  const rel = path.relative(root,process.cwd());
  if (rel === '' || (rel !== '..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel))) {
    if (process.env.SUMMON_HUD_HOME) process.env.SUMMON_HUD_HOME = dataDir();
    process.chdir(os.homedir());
  }
}
const reportsDir = (home = dataDir()) => path.join(home,'reports');
const attachmentsDir = (home = dataDir()) => path.join(home,'attachments');
module.exports = { dataDir, ipcDataDir, leaveInstallCwd, reportsDir, attachmentsDir };
