'use strict';
// 项目配置属于宿主；这里只读文件，把真实根目录与父会话快照关联起来。
const fs = require('node:fs');
const path = require('node:path');
const {fileURLToPath} = require('node:url');
const normalized = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
const within = (root, p) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

// Hook 只信任绝对路径。保留第一个大小写拼写用于展示，比较时按平台折叠大小写。
function workspacePaths(input) {
  const paths = new Map();
  for (const p of Array.isArray(input) ? input : []) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) continue;
    const key = normalized(p);
    if (!paths.has(key)) paths.set(key, path.resolve(p));
    if (paths.size === 16) break;
  }
  return [...paths.values()];
}
class Projects {
  constructor(dir) { this.dir = dir; this.until = 0; }
  read() {
    if (Date.now() < this.until) return this.rows;
    const rows = [];
    let names;
    try { names = fs.readdirSync(this.dir).filter(n => n.endsWith('.json')).sort(); }
    catch { names = []; } // 未配置任何项目也可使用调度台。
    for (const file of names) {
      try {
        const p = JSON.parse(fs.readFileSync(path.join(this.dir,file),'utf8'));
        if (!p.id || !p.name || Object.hasOwn(p,'sidecar')) continue;
        const roots = new Set();
        for (const r of [...(p.projectResources?.resources || []), p]) {
          for (const uri of [r.folderUri, r.gitFolder?.folderUri]) {
            if (typeof uri !== 'string' || !uri.startsWith('file://')) continue;
            try { roots.add(path.resolve(fileURLToPath(uri))); } catch { /* 单个无效 URI 不影响其它根。 */ }
          }
        }
        rows.push({id:p.id,name:p.name,roots:[...roots]});
      } catch { /* 宿主可能正在替换文件；下一次缓存更新再读。 */ }
    }
    this.until = Date.now() + 15000;
    return this.rows = rows;
  }
  // 优先选最具体的真实项目；路径边界区分 repo 和 repo-old。
  group(parent, privateRoot) {
    const candidates = [...workspacePaths([parent.cwd]), ...workspacePaths(parent.workspacePaths)].map(normalized);
    let match;
    for (const proj of this.read()) for (const root of proj.roots) {
      const key = normalized(root);
      if ((!match || key.length > match.projectRoot.length) && candidates.some(p => within(key,p)))
        match = { projectKey:'project:'+proj.id, projectId:proj.id, projectName:proj.name, projectRoot:root };
    }
    if (match) return match;
    const roots = workspacePaths(parent.workspacePaths);
    const cwd = parent.cwd || (roots.length === 1 ? roots[0] : '');
    if (cwd && path.isAbsolute(cwd) && !within(normalized(privateRoot),normalized(cwd)) && fs.statSync(cwd,{throwIfNoEntry:false})?.isDirectory())
      return {projectKey:'cwd:'+normalized(cwd),projectId:null,projectName:path.basename(cwd)||cwd,projectRoot:cwd};
    // 空项目是固定业务键，显示名称由面板语言决定。
    return {projectKey:'none',projectId:null,projectName:'无项目',projectRoot:''};
  }
}
module.exports = {Projects, workspacePaths};
