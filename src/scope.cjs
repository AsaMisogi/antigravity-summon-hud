'use strict';
// 写范围是调度器的互斥约定，不是操作系统沙箱。锁与事后核对必须使用同一套路径规则，
// 否则两个任务从不同目录（尤其是 Windows 目录联接）指向同一文件时会漏判。
const fs = require('node:fs');
const path = require('node:path');

function canonical(file, cwd) {
  const absolute = path.resolve(cwd, file);
  // 新建文件、甚至整棵子树可能尚不存在。逐层向上找能解析的最长祖先，
  // 再拼回未创建的后缀。连根都不可访问时，至少保留规范的绝对路径。
  let ancestor = absolute, real = absolute;
  while (true) {
    try {
      real = path.resolve(fs.realpathSync.native(ancestor), path.relative(ancestor, absolute));
      break;
    } catch {
      const parent = path.dirname(ancestor);
      if (parent === ancestor) break;
      ancestor = parent;
    }
  }
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

function normalizeWritePaths(input = [], cwd) {
  if (!Array.isArray(input) || input.length > 128)
    throw Error('writePaths 必须是最多 128 项的路径数组。');
  const unique = new Set();
  for (const file of input) {
    if (typeof file !== 'string' || !file.trim() || file.includes('\0') || file.length > 32767)
      throw Error('writePaths 每项必须是 1–32767 字符的非空路径，不能含空字符。');
    unique.add(canonical(file,cwd));
  }
  return [...unique];
}

// 拥有写权限不等于本轮要写。没有意图字段的旧任务仍按实际权限推断。
const isWriteTask = task => task.permission !== 'read-only' && task.workMode !== 'read';
function effectiveScope(task) {
  if (!isWriteTask(task)) return [];
  // 空数组表示没有细分写范围，不能被解释为“不写文件”。
  return normalizeWritePaths(task.writePaths?.length ? task.writePaths : ['.'],task.cwd);
}

// relative 能区分相邻目录、真正的子路径和不同卷；以 ".." 开头的普通文件仍是子项。
function contains(root, file) {
  const rel = path.relative(root,file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}
function scopesOverlap(pathsA, pathsB) {
  return pathsA.some(a => pathsB.some(b => contains(a,b) || contains(b,a)));
}

// 偏离是单向判断：获准写一个文件并不意味着可改它的父目录。保留协议中的原路径，
// 方便验收者对照 diff。传入空范围（例如只读任务）时，任何实际修改都应提示。
function findScopeDeviations(changedPaths, declaredPaths, cwd, {frozen = false} = {}) {
  // 出队后新建的联接不能反向改变已授权的锁根；只解析实际改动一侧。
  const roots = frozen ? declaredPaths : normalizeWritePaths(declaredPaths,cwd);
  const outside = new Map();
  for (const file of changedPaths) {
    const resolved = canonical(file,cwd);
    if (!roots.some(root => contains(root,resolved))) outside.set(resolved,file);
  }
  return [...outside.values()];
}

module.exports = {normalizeWritePaths,isWriteTask,effectiveScope,scopesOverlap,findScopeDeviations};
