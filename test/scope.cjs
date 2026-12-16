'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {normalizeWritePaths,isWriteTask,effectiveScope,scopesOverlap,findScopeDeviations} = require('../src/scope.cjs');

// 真正创建目录联接/符号链接，不依赖仓库所在卷是否区分大小写或已有同名文件。
function workspace(ctx) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(),'summon-scope-'));
  ctx.after(() => fs.rmSync(cwd,{recursive:true,force:true}));
  return {cwd,roots:(...names) => normalizeWritePaths(names,cwd)};
}

test('规范化去重，按路径层级判断文件与目录冲突，不能只看字符串前缀',ctx => {
  const {cwd,roots} = workspace(ctx);
  const app = roots('src/app'), file = roots('src/app/index.js');
  assert.deepEqual(roots('src/./app','src/x/../app',path.join(cwd,'src','app')),app);
  assert.ok(scopesOverlap(file,file));
  assert.ok(scopesOverlap(app,file));
  assert.ok(scopesOverlap(file,app));
  assert.ok(scopesOverlap(app,roots('src/app/..cache')));
  assert.equal(scopesOverlap(app,roots('src/application')),false);
  assert.equal(scopesOverlap(app,roots('tests')),false);
  if (process.platform === 'win32') {
    assert.deepEqual(roots('SRC\\App\\Index.JS'),file);
    assert.equal(scopesOverlap(['c:\\src'],['d:\\src']),false);
  }
  assert.deepEqual(findScopeDeviations(['src/app/a','src/application/a','src','src'],app,cwd),['src/application/a','src']);
  for (const bad of ['src',null,{},[false],[''],['  '],['a\0b'],['a'.repeat(32768)],Array(129).fill('src')])
    assert.throws(() => normalizeWritePaths(bad,cwd),/writePaths/);
});

test('写任务默认占整个 cwd，只读无论是否声明范围都不占锁',ctx => {
  const {cwd,roots} = workspace(ctx);
  const write = {cwd,permission:'workspace-write'}, read = {...write,permission:'read-only',writePaths:['.']};
  assert.equal(isWriteTask(read),false);
  assert.deepEqual(effectiveScope(read),[]);
  assert.equal(isWriteTask({...write,workMode:'read'}),false);
  assert.deepEqual(effectiveScope({...write,permission:'danger-full-access',workMode:'read'}),[]);
  assert.deepEqual(effectiveScope(write),roots('.'));
  assert.deepEqual(effectiveScope({...write,permission:'danger-full-access',writePaths:[]}),roots('.'));
  assert.ok(scopesOverlap(effectiveScope(write),roots('src/new')));
  assert.equal(scopesOverlap(effectiveScope(read),roots('.')),false);
  assert.deepEqual(findScopeDeviations(['src/new'],[],cwd),['src/new']);
});

test('真实联接/软链下尚未创建的多层目录与原路径共用同一把锁',ctx => {
  const {cwd,roots} = workspace(ctx);
  const real = path.join(cwd,'target'), alias = path.join(cwd,'alias');
  fs.mkdirSync(real);
  fs.symlinkSync(real,alias,process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(roots('alias/a/b/new.txt'),roots('target/a/b/new.txt'));
  assert.ok(scopesOverlap(roots('target/a'),normalizeWritePaths(['a/b'],alias)));
  assert.deepEqual(findScopeDeviations(['alias/a/b','alias/z'],['target/a'],cwd),['alias/z']);
  const frozen=roots('future');
  fs.symlinkSync(real,path.join(cwd,'future'),process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(findScopeDeviations(['future/x'],frozen,cwd,{frozen:true}),['future/x']);
});
