'use strict';
const os = require('node:os');
const path = require('node:path');

// 数据与插件版本分开：更新插件、关闭面板都不会移除任务历史。
function dataDir() {
  return path.resolve(
    process.env.SUMMON_HUD_HOME ||
      path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'SummonHUD'),
  );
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
module.exports = { dataDir, leaveInstallCwd };
