'use strict';
// 命令行入口只负责读本地 checkout 的身份；装配和换版与在线更新共用。
const path = require('node:path');
const {existsSync} = require('node:fs');
const {spawnSync} = require('node:child_process');
const {install:installSource,verifyStage} = require('../src/install.cjs');
const source = path.resolve(__dirname,'..');
function localIdentity() {
  if (!existsSync(path.join(source,'.git'))) return {dirty:false};
  const git = (...args) => {
    const result = spawnSync('git',['-C',source,...args],{encoding:'utf8',windowsHide:true,timeout:5000});
    return result.status === 0 ? result.stdout.trim() : null;
  };
  const commit = git('rev-parse','--verify','HEAD');
  const status = git('status','--porcelain','--untracked-files=all');
  // 无 Git 元数据的 ZIP 才能以干净发布包安装；checkout 的身份读不到也要保护。
  return {commit,ref:git('symbolic-ref','-q','HEAD'),remote:git('remote','get-url','origin'),
    dirty:commit === null || status !== ''};
}
function install(options = {}) {
  return installSource({...options,identity:options.identity ?? (options.uninstall ? {} : localIdentity())});
}
if (require.main === module)
  install({uninstall:process.argv.includes('--uninstall')})
    .then(result => console.log(JSON.stringify(result,null,2)))
    .catch(err => { console.error(err.message); process.exitCode = 1; });
module.exports = {install,verifyStage};
