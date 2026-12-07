'use strict';
// 发布版本取自运行包，提交号取自安装器的记录；不读开发 checkout 的 HEAD。
const fs = require('node:fs');
const path = require('node:path');
const marker = 'antigravity-summon-hud/local-install-v1';
const format = 'antigravity-summon-hud/local-install-v2';
const sha = /^[a-f0-9]{40}$/;
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function readInstalled(root) {
  const {version} = readJson(path.join(root,'package.json'));
  let record;
  try { record = readJson(path.join(root,'.install-meta.json')); }
  catch (err) {
    if (err.code === 'ENOENT') return {version,commit:null,dirty:false};
    throw err;
  }
  if (record.format !== format || record.version !== version || (record.commit !== null && !sha.test(record.commit)))
    throw Error('安装版本记录与运行包不一致。');
  return {version,commit:record.commit,dirty:record.dirty === true};
}
function publicRemote(remote) {
  if (!remote) return null;
  if (!remote.includes('://')) return remote;
  try {
    const url = new URL(remote);
    url.username = url.password = url.search = url.hash = '';
    return url.href;
  } catch { return null; }
}
function panelMeta(root, rewardSrc) {
  const {version,commit} = readInstalled(root);
  return {version,commit:commit?.slice(0,8) ?? null,rewardSrc};
}
function panelScript(meta) {
  return 'window.__SUMMON_PANEL_META__=' + JSON.stringify(meta).replaceAll('<','\\u003c') + ';';
}
module.exports = {marker,format,sha,readJson,readInstalled,publicRemote,panelMeta,panelScript};
