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
module.exports = { dataDir };
