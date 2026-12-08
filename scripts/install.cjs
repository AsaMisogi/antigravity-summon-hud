'use strict';
// 命令行入口只负责读本地 checkout 的身份；装配和换版与在线更新共用。
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {install:installSource,verifyStage} = require('../src/install.cjs');
const source = path.resolve(__dirname,'..');
function localIdentity() {
  const git = (...args) => {
    const result = spawnSync('git',['-C',source,...args],{encoding:'utf8',windowsHide:true,timeout:5000});
    return result.status === 0 ? result.stdout.trim() : null;
  };
  const commit = git('rev-parse','--verify','HEAD');
  const status = git('status','--porcelain','--untracked-files=all');
  // ZIP 没有 Git 元数据；有 HEAD 但读不到状态时，仍保守地视为有改动。
  return {commit,ref:git('symbolic-ref','-q','HEAD'),remote:git('remote','get-url','origin'),
    dirty:(commit !== null || status !== null) && status !== ''};
}
function install(options = {}) {
  return installSource({...options,identity:options.identity ?? (options.uninstall ? {} : localIdentity())});
}
if (require.main === module)
  install({uninstall:process.argv.includes('--uninstall')})
    .then(result => console.log(JSON.stringify(result,null,2)))
    .catch(err => { console.error(err.message); process.exitCode = 1; });
module.exports = {install,verifyStage};
