'use strict';
// 所有 Git 操作都指向临时 bare 仓库或本机 HTTP；任务 IPC 使用独立数据目录。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const {pathToFileURL} = require('node:url');
const {runInNewContext} = require('node:vm');
const {execFile,execFileSync,spawn} = require('node:child_process');
const {promisify} = require('node:util');
const {setTimeout:delay} = require('node:timers/promises');

const temp = fs.mkdtempSync(path.join(os.tmpdir(),'summon-update-test-'));
const ipcHome = path.join(temp,'ipc');
process.env.SUMMON_HUD_HOME = ipcHome;
process.env.SUMMON_HUD_UPDATE_STARTUP_MS = 'off';
test.after(() => fs.rmSync(temp,{recursive:true,force:true}));
const {createUpdater} = require('../src/updater.cjs');
const {install,commitInstall,verifyStage} = require('../src/install.cjs');
const {call,stopDaemon} = require('../src/client.cjs');
const {endpoint,ticket} = require('../src/ipc.cjs');
const {serveSocket} = require('../src/daemon.cjs');
const {format,readInstalled} = require('../src/install-meta.cjs');
// 候选版本相对当前发布包递增，发版后仍覆盖快进、分叉与降级。
const {version} = require('../package.json');
const [major,minor,patch] = version.split('.').map(Number);
const patchRelease = `${major}.${minor}.${patch+1}`;
const minorRelease = `${major}.${minor+1}.0`;
const exec = promisify(execFile);
const source = path.resolve(__dirname,'..');
const git = (...args) => execFileSync('git',args,{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
const missing = () => Error('不应触发任务 IPC');
const revFor = (dir,ref='HEAD') => git('-C',dir,'rev-parse',ref);
const write = (dir,file,value) => fs.writeFileSync(path.join(dir,file),value);
const lockError = (code,message='resource busy or locked') => Object.assign(Error(message),{code});
const tempWrite = file => path.basename(file).startsWith('.summon-tmp-');
function tree(root) {
  return Object.fromEntries(fs.readdirSync(root,{recursive:true,withFileTypes:true}).map(e=>{
    const file=path.join(e.parentPath,e.name);
    return [path.relative(root,file),e.isDirectory() ? null : fs.readFileSync(file)];
  }));
}
// Git 和 ZIP 安装测试共用一套当前发布文件，只有 Git 夹具会初始化仓库。
function copyRelease(work) {
  const files = ['package.json','LICENSE','src','ui','host/package.json','host/plugin','host/sidecar','host/dist',
    ...['server','binding','hook','ui-actions','wait'].map(n=>'host/'+n+'.cjs')];
  fs.mkdirSync(path.join(work,'host'),{recursive:true});
  for (const name of files) fs.cpSync(path.join(source,name),path.join(work,name),{recursive:true});
}
function fixture(t,{home:customHome,legacyCommit}={}) {
  const dir = fs.mkdtempSync(path.join(temp,'fixture-'));
  const home = customHome || path.join(dir,'data');
  const work = path.join(dir,'source'), remote = path.join(dir,'remote.git'), config = path.join(dir,'config');
  if (legacyCommit) fs.mkdirSync(work);
  else copyRelease(work);
  git('init','--initial-branch=main',work);
  git('-C',work,'config','user.email','fixture@example.invalid');
  git('-C',work,'config','user.name','Summon fixture');
  git('-C',work,'config','commit.gpgsign','false');
  git('-C',work,'config','core.autocrlf','false');
  const commit = title => {
    git('-C',work,'add','-A');
    git('-C',work,'commit','-m',title);
    return revFor(work);
  };
  // 直升测试从实际发布提交安装，不用当前代码模拟旧验包规则。
  if (legacyCommit) {
    git('-C',work,'fetch','--no-tags',source,legacyCommit);
    git('-C',work,'checkout','--detach','FETCH_HEAD');
  }
  const base = legacyCommit ? revFor(work) : commit('initial release');
  git('init','--bare',remote);
  const push = (...options) => git('-C',work,'push',...options,remote,'HEAD:refs/heads/main');
  push();
  const identity = {commit:base,ref:'refs/heads/main',remote};
  const root = path.join(config,'plugins','summon-hud');
  const env = {SUMMON_HUD_UPDATE_REMOTE:remote,SUMMON_HUD_UPDATE_STARTUP_MS:'off'};
  const startup = () => (legacyCommit ? require(path.join(work,'src/install.cjs')).install : install)
    ({source:work,config,identity,stop:missing});
  function advance(version,title,beforeCommit) {
    for (const f of ['package.json','host/package.json','host/plugin/plugin.json']) {
      const value = JSON.parse(fs.readFileSync(path.join(work,f)));
      write(work,f,JSON.stringify({...value,version},null,2));
    }
    beforeCommit?.();
    const target = commit(title);
    push();
    return target;
  }
  return {dir,root,work,home,base,remote,config,env,startup,advance,commit,push};
}
const update = (f,options={}) => createUpdater({root:f.root,home:f.home,env:f.env,idle:missing,...options});
const realGit = (args,timeout) => exec('git',args,{encoding:'utf8',windowsHide:true,timeout})
  .then(r=>r.stdout);
async function until(predicate) {
  for (let n=0;n<200;n++) {
    if (await predicate()) return;
    await delay(15);
  }
  assert.fail('等待测试条件超时');
}

function startFixtureProcess(t,entry,cwd,env) {
  const child=spawn(process.execPath,[entry],{cwd,env,windowsHide:true,stdio:['pipe','pipe','inherit']});
  const closed=once(child,'close');
  const lines=createInterface({input:child.stdout});
  t.after(async()=>{
    if(child.exitCode===null&&child.signalCode===null) child.kill();
    await closed;
  });
  async function readLine() {
    const [line]=await Promise.race([once(lines,'line',{signal:t.signal}),closed]);
    assert.equal(typeof line,'string',`${entry} 未就绪或已退出 (${line})`);
    return line;
  }
  return {child,readLine};
}

test('无 Git 的 ZIP 解包目录经安装脚本生成干净的安装记录',async t=>{
  const dir=fs.mkdtempSync(path.join(temp,'zip-'));
  const unpacked=path.join(dir,'unpacked'), config=path.join(dir,'config');
  copyRelease(unpacked);
  // 从解包目录加载入口，让脚本对真实的无 .git 路径执行 Git 检测。
  fs.mkdirSync(path.join(unpacked,'scripts'));
  fs.copyFileSync(path.join(source,'scripts/install.cjs'),path.join(unpacked,'scripts/install.cjs'));
  const installed=await require(path.join(unpacked,'scripts/install.cjs')).install({config,stop:missing});
  const {commit,ref,remote,dirty}=JSON.parse(fs.readFileSync(path.join(installed.path,'.install-meta.json')));
  assert.deepEqual({commit,ref,remote,dirty},{commit:null,ref:null,remote:null,dirty:false});
  assert.deepEqual(readInstalled(installed.path),{version,commit:null,dirty:false});
  // .git 存在，但 checkout 不可读取；两条 Git 命令失败也不能当干净 ZIP。
  fs.mkdirSync(path.join(unpacked,'.git'));
  const damaged=await require(path.join(unpacked,'scripts/install.cjs')).install({config:path.join(dir,'damaged'),stop:missing});
  assert.deepEqual(readInstalled(damaged.path),{version,commit:null,dirty:true});
});

test('旧版在线更新器可直升当前版本，重载的组件脚本初始化三语词典',{timeout:25000},async t=>{
  for (const [oldVersion,legacyCommit] of [
    ['2.1.2','f33e81b1d01ea9675d68039c75e3234bfeaa74d0'],
    ['2.2.0','217af71bd49801b4988e332b820923721164d5b3']
  ]) await t.test(oldVersion,async()=>{
    const f=fixture(t,{legacyCommit});
    await f.startup();
    assert.equal(readInstalled(f.root).version,oldVersion);
    const {createUpdater}=require(path.join(f.root,'src/updater.cjs'));
    let stops=0;
    const u=createUpdater({root:f.root,home:f.home,env:f.env,idle:()=>{},stop:()=>{stops++;}});
    const target=f.advance(version,'当前热修版本',()=>copyRelease(f.work));
    const found=await u.checkForUpdates({force:true});
    assert.equal(found.status,'update_available',found.message);
    assert.equal(found.candidate.commit,target);
    assert.equal(found.candidate.relation,'fast_forward');
    const result=await u.applyUpdate(target);
    assert.equal(result.status,'updated_pending_reload',result.message);
    assert.deepEqual(readInstalled(f.root),{version,commit:target,dirty:false});
    assert.equal(stops,1);
    const {createSidecarHandlers}=await import(pathToFileURL(path.join(f.root,'sidecars/panel/main.mjs')).href);
    const handle=createSidecarHandlers();
    const get=url=>handle({method:'GET',url,headers:{host:'localhost'}});
    const panel=await get('/');
    assert.equal(panel.status,200);
    assert.deepEqual(Array.from(panel.body.matchAll(/<script defer src="([^"]+)"/g),m=>m[1]),
      ['/bridge.js','/components.js','/app.js']);
    const components=await get('/components.js');
    assert.equal(components.status,200);
    assert.equal((await get('/i18n.js')).status,404);
    const window={};
    runInNewContext(components.body,{window},{filename:'components.js'});
    assert.equal(typeof window.summonUI.renderMarkdown,'function');
    const {summonI18n}=window;
    assert.deepEqual([...summonI18n.SUPPORTED_LOCALES],['zh-CN','en','ja']);
    for (const [locale,title] of [['zh-CN','agy召唤符 · Codex 调度台'],
      ['en','Antigravity Summon HUD · Codex Desk'],['ja','agy召喚符 · Codex ワークベンチ']]) {
      summonI18n.setLocale(locale);
      assert.equal(summonI18n.t('app.title'),title);
    }
  });
});

test('新安装器递归复制未来 UI 资源，并校验页面引用的新脚本',async t=>{
  const dir=fs.mkdtempSync(path.join(temp,'extra-ui-'));
  const checkout=path.join(dir,'candidate');
  copyRelease(checkout);
  const ui=path.join(checkout,'ui'), index=path.join(ui,'index.html');
  fs.mkdirSync(path.join(ui,'assets','future'));
  const data=Buffer.from([0,1,2,255]);
  write(ui,'assets/future/theme.bin',data);
  write(ui,'future.js','window.future = true;');
  write(ui,'assets/future/nested.js','window.nested = true;');
  const outside=path.join(dir,'outside');
  fs.mkdirSync(outside);
  write(outside,'ignored.js','throw Error("不应复制")');
  fs.symlinkSync(outside,path.join(ui,'linked'),'junction');
  fs.writeFileSync(index,fs.readFileSync(index,'utf8')
    .replace('<script defer src="/components.js">','<script defer src = "/future.js?v=1"></script><script src="/preload.js"></script>\n    $&')
    .replace('</head>','<script defer src=/assets/future/nested.js></script></head>'));
  const {path:stage}=await install({source:checkout,config:path.join(dir,'config'),stop:missing});
  assert.deepEqual(fs.readFileSync(path.join(stage,'ui/assets/future/theme.bin')),data);
  assert.equal(fs.readFileSync(path.join(stage,'ui/future.js'),'utf8'),'window.future = true;');
  assert.equal(fs.existsSync(path.join(stage,'ui/linked')),false);
  const nested=path.join(stage,'ui/assets/future/nested.js');
  assert.equal(fs.readFileSync(nested,'utf8'),'window.nested = true;');
  fs.writeFileSync(nested,'const =');
  assert.throws(()=>verifyStage(stage),SyntaxError);
  fs.writeFileSync(nested,' \n');
  assert.throws(()=>verifyStage(stage),/安装文件为空：ui\/assets\/future\/nested\.js/);
  fs.unlinkSync(nested);
  assert.throws(()=>verifyStage(stage),{code:'ENOENT',path:nested});
});

test('下次安装先恢复中断的目录切换或原位替换，且不动正常卸载的备份',async t=>{
  for (const mode of ['rename','in-place','uninstalled']) {
    const config=fs.mkdtempSync(path.join(temp,'recover-'+mode+'-'));
    const checkout=path.join(config,'candidate');
    copyRelease(checkout);
    const {path:dest}=await install({source:checkout,config,stop:missing});
    const original=tree(dest);
    const updates=path.join(config,'.summon-hud-updates');
    let work,backup;
    if (mode==='rename') {
      // 切换和当场回滚都遇错，验证实际安装器留下足够的信息供下次恢复。
      const rename=fs.renameSync;
      const injection=t.mock.method(fs,'renameSync',(from,to)=>{
        if (to===dest) throw lockError('EBUSY');
        if (from===dest) { backup=to;work=path.dirname(to); }
        return rename(from,to);
      });
      try {
        await assert.rejects(install({source:checkout,config,stop:()=>{}}),/从此目录恢复旧版/);
      } finally { injection.mock.restore(); }
      assert.equal(fs.existsSync(dest),false);
      assert.deepEqual(tree(backup),original);
    } else {
      work=fs.mkdtempSync(path.join(updates,'install-'));
      backup=path.join(work,'previous');
      if (mode==='in-place') {
        fs.cpSync(dest,backup,{recursive:true});
        fs.writeFileSync(path.join(work,'in-place'),'');
        write(dest,'LICENSE','已被中断安装替换');
        fs.unlinkSync(path.join(dest,'ui','style.css'));
        write(dest,'.summon-tmp-stranded','中断时的临时文件');
      } else fs.renameSync(dest,backup); // 正常卸载：只有 previous，没有 stage。
    }
    // 候选验包必然失败，便于观察新版本未提交时恢复出的原安装。
    write(checkout,path.join('ui','components.js'),'const =');
    let stops=0;
    await assert.rejects(install({source:checkout,config,stop:()=>{stops++;}}),/候选验包失败/);
    assert.equal(stops,mode==='in-place'?1:0,mode);
    if (mode==='uninstalled') {
      assert.equal(fs.existsSync(dest),false);
      assert.deepEqual(tree(backup),original);
    } else {
      assert.deepEqual(tree(dest),original,mode);
      assert.equal(fs.existsSync(work),false,mode);
    }
  }
});

test('启动检查静默、跨进程去重、成功缓存 10 分钟；手动检查跳过缓存',{timeout:25000},async t=>{
  const f=fixture(t); await f.startup();
  let calls=0,clock=Date.now(),hold=false,unblock;
  const gate=new Promise(resolve=>{unblock=resolve;});
  const options={now:()=>clock,env:{...f.env,SUMMON_HUD_UPDATE_STARTUP_MS:'1'},git:async(args,ms)=>{
    calls++;
    assert.equal(ms,8000);
    if(hold) await gate;
    return realGit(args,ms);
  }};
  const a=update(f,options), b=update(f,options);
  a.scheduleStartupCheck(5000);
  b.scheduleStartupCheck(8000);
  await until(()=>a.getUpdateStatus().status==='up_to_date');
  assert.equal(calls,1);
  assert.equal((await b.checkForUpdates()).status,'up_to_date');
  assert.equal(calls,1);
  hold=true;
  const inFlight=b.checkForUpdates({force:true});
  try {
    await until(()=>fs.existsSync(path.join(f.home,'updater','check.lock')));
    const module=path.join(source,'src/updater.cjs');
    const code='const u=require(process.argv[1]).createUpdater({root:process.argv[2],home:process.argv[3]});'+
      'u.checkForUpdates({force:true}).then(x=>console.log(x.status)).catch(e=>{console.error(e);process.exitCode=1})';
    const child=await exec(process.execPath,['-e',code,module,f.root,f.home],{env:{...process.env,...f.env},timeout:5000});
    assert.equal(child.stdout.trim(),'busy');
  } finally {unblock();}
  assert.equal((await inFlight).status,'up_to_date');
  assert.equal(calls,2);
  // 宿主被关闭时磁盘锁可能来不及删，下一个宿主必须能接手。
  const keeper=spawn(process.execPath,['-e',
    'require(process.argv[1]).takeLock(process.argv[2]).then(()=>{console.log("locked");setInterval(()=>{},1000)})',
    path.join(source,'src/maintenance.cjs'),path.join(f.home,'updater','check.lock')],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  const keeperExit=once(keeper,'exit');
  t.after(()=>{if(keeper.exitCode===null&&keeper.signalCode===null)keeper.kill();});
  await once(keeper.stdout,'data');
  assert.equal((await a.checkForUpdates({force:true})).status,'busy');
  keeper.kill();
  await keeperExit;
  assert.equal(fs.existsSync(path.join(f.home,'updater','check.lock')),true);
  clock+=10*60*1000+1;
  await a.checkForUpdates();
  assert.equal(calls,3);
  assert.deepEqual(fs.readdirSync(f.home),['updater']);
  assert.equal(fs.existsSync(path.join(ipcHome,'service.log')),false);
});

test('引用缺失、远端离线、HTTP 鉴权失败、超时和 Git 缺失分型',{timeout:25000},async t=>{
  const f=fixture(t); await f.startup();
  const run=(env,git)=>update(f,{env:{...f.env,...env},git}).checkForUpdates({force:true});
  assert.equal((await run({SUMMON_HUD_UPDATE_REF:'refs/heads/missing'})).status,'ref_missing');
  assert.equal((await run({SUMMON_HUD_UPDATE_REMOTE:path.join(f.dir,'missing.git')})).status,'offline');
  const server=http.createServer((_req,res)=>{
    res.writeHead(401,{'WWW-Authenticate':'Basic realm="summon test"'});res.end();
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  assert.equal((await run({SUMMON_HUD_UPDATE_REMOTE:'http://127.0.0.1:'+server.address().port+'/private.git'})).status,'access_required');
  assert.equal((await run({},async(_args,ms)=>{assert.equal(ms,8000);throw Object.assign(Error(),{killed:true});})).status,'timeout');
  assert.equal((await run({},async()=>{throw Object.assign(Error(),{code:'ENOENT'});})).status,'git_unavailable');
});

test('真实首拉与后续增量 fetch，安装绑定 SHA、留旧版与用户数据；新进程确认重载',{timeout:25000},async t=>{
  const f=fixture(t,{home:ipcHome}); await f.startup();
  const installedBefore=JSON.parse(fs.readFileSync(path.join(f.root,'.install-meta.json')));
  assert.deepEqual({...installedBefore,installedAt:null},{format,version,commit:f.base,
    ref:'refs/heads/main',remote:f.remote,dirty:false,installedAt:null});
  assert.equal((await update(f).checkForUpdates()).status,'up_to_date');
  const argsSeen=[];
  const repo=path.join(f.home,'updater','repo.git');
  let stopCalls=0;
  const u=createUpdater({root:f.root,home:f.home,env:f.env,git:async(args,ms)=>{argsSeen.push(args);return realGit(args,ms);},
    stop:async()=>{
      stopCalls++;
      await stopDaemon();
      await assert.rejects(call('health',{},{start:false}),e=>['ENOENT','ECONNREFUSED'].includes(e.code));
      await assert.rejects(call('waitDefaults'),{code:'BUSY'});
    }});
  const first=f.advance(patchRelease,'release one');
  const found=await u.checkForUpdates({force:true});
  assert.equal(found.status,'update_available');
  assert.deepEqual(found.candidate,{version:patchRelease,commit:first,shortCommit:first.slice(0,8),title:'release one',relation:'fast_forward'});
  assert.equal(git('--git-dir='+repo,'rev-parse','--is-bare-repository'),'true');

  const target=f.advance(minorRelease,'release two');
  assert.equal((await u.checkForUpdates({force:true})).candidate.commit,target);
  assert.equal(git('--git-dir='+repo,'cat-file','-t',first),'commit');
  assert.equal(git('--git-dir='+repo,'cat-file','-t',target),'commit');
  const fetches=argsSeen.filter(a=>a[1]==='fetch');
  assert.equal(fetches.length,2);
  assert.ok(fetches[0].includes('--depth=20'));
  assert.ok(!fetches[1].some(arg=>arg.startsWith('--depth')));
  assert.equal(argsSeen.filter(a=>a[0]==='init').length,1);
  const later=f.advance(`${major}.${minor+2}.0`,'not yet checked');
  assert.equal((await u.applyUpdate(later)).status,'error');
  assert.equal(stopCalls,0);

  // 用真实的数据库和 daemon 验证管道退出与设置保留，期间不会调用 Codex。
  const daemonCwd=path.join(f.root,'src');
  const daemon=spawn(process.execPath,[path.join(daemonCwd,'daemon.cjs')],{cwd:daemonCwd,windowsHide:true,stdio:'ignore'});
  const ended=once(daemon,'exit');
  t.after(()=>{if(daemon.exitCode===null&&daemon.signalCode===null)daemon.kill();});
  await until(async()=>{try{await call('health',{},{start:false});return true;}catch{return false;}});
  if (process.platform==='win32') {
    // 必须在 daemon 仍运行时验证 cwd 已释放；更新本身会先正常停掉 daemon。
    const moved=daemonCwd+'-cwd-check';
    fs.renameSync(daemonCwd,moved);
    fs.renameSync(moved,daemonCwd);
  }
  await call('settings',{defaultWaitCapSec:135},{start:false});
  await call('registerParent',{id:'kept',title:'保留记录'},{start:false});
  await call('publishContext',{parentId:'kept',title:'保留记录',content:'只发布资料'},{start:false});
  await call('noteParent',{id:'uncommitted',title:'只打开过对话'},{start:false});
  const result=await u.applyUpdate(target);
  assert.equal(result.status,'updated_pending_reload',result.message);
  assert.equal(result.current.commit,target);
  assert.equal(stopCalls,1);
  assert.deepEqual(await ended,[0,null]);
  const {Store}=require('../src/store.cjs'), store=new Store(ipcHome);
  try {
    assert.equal(store.preference('settings').defaultWaitCapSec,135);
    assert.deepEqual(store.parents().map(p=>p.id),['kept']);
    assert.equal(store.contextCount('kept'),1);
  } finally {store.close();}
  const backupDir=path.join(f.config,'.summon-hud-updates');
  const backups=fs.readdirSync(backupDir).map(name=>path.join(backupDir,name,'previous')).filter(p=>fs.existsSync(p));
  assert.equal(backups.length,1);
  assert.equal(readInstalled(backups[0]).commit,f.base);
  assert.equal(u.getUpdateStatus().status,'updated_pending_reload');
  assert.equal(update(f).getUpdateStatus().status,'up_to_date');
  assert.equal((await update(f).checkForUpdates()).status,'up_to_date');
});

test('Windows：从安装根目录和子目录启动的 MCP 与 Sidecar 保持在线，Git 换版成功',
  {skip:process.platform!=='win32',timeout:25000},async t=>{
    const f=fixture(t); await f.startup();
    const u=createUpdater({root:f.root,home:f.home,env:f.env});
    const first=f.advance(patchRelease,'first fetch');
    assert.equal((await u.checkForUpdates()).candidate?.commit,first);

    const env={...process.env,...f.env,SUMMON_HUD_HOME:f.home};
    const mcp=startFixtureProcess(t,path.join(f.root,'host/server.cjs'),f.root,env);
    const request=async(id,method,params)=>{
      const reply=mcp.readLine();
      mcp.child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
      const message=JSON.parse(await reply);
      assert.equal(message.id,id);
      assert.equal(message.error,undefined);
      return message.result;
    };
    const init=await request(1,'initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'update-test',version:'1.0'}});
    assert.equal(init.serverInfo.version,version);
    mcp.child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');

    // 仅代替 Antigravity 提供的 SDK；cwd 切换和 HTTP 路由走安装包的真实入口。
    const sdk=path.join(f.root,'node_modules','sidecar_sdk');
    fs.mkdirSync(sdk,{recursive:true});
    write(sdk,'index.js',`
      exports.SidecarApp=class {
        async run() {
          const server=require('node:http').createServer((_req,res)=>res.writeHead(404).end());
          server.listen(0,'127.0.0.1');
          await require('node:events').once(server,'listening');
          console.log(server.address().port);
          return server;
        }
      };
      exports.Response=class {
        constructor(body,options) { Object.assign(this,options,{body}); }
      };
    `);
    const panelDir=path.join(f.root,'sidecars','panel');
    const sidecar=startFixtureProcess(t,path.join(panelDir,'main.mjs'),panelDir,env);
    const port=Number(await sidecar.readLine());
    assert.ok(Number.isInteger(port)&&port>0,'Sidecar 未报告监听端口');
    const readPanel=async(view='/')=>{
      const reply=await fetch(`http://127.0.0.1:${port}${view}`,{signal:t.signal});
      assert.equal(reply.status,200);
      return reply.text();
    };
    const original=await readPanel();
    const panelMeta=JSON.parse(original.match(/window\.__SUMMON_PANEL_META__=(.*?);<\/script>/)[1]);
    assert.equal(panelMeta.version,version);
    assert.equal((await fetch(`http://127.0.0.1:${port}/workspace`,{signal:t.signal})).status,404);

    const target=f.advance(minorRelease,'incremental update while hosts are online');
    const found=await u.checkForUpdates({force:true});
    assert.equal(found.candidate?.commit,target,found.message);
    const result=await u.applyUpdate(target);
    assert.equal(result.status,'updated_pending_reload',result.message);
    assert.equal(readInstalled(f.root).version,minorRelease);
    assert.equal(readInstalled(f.root).commit,target);
    assert.deepEqual(await request(2,'ping'),{});
    assert.equal(await readPanel(),original);
  });

test('Git 更新遇顶层 EBUSY 时原位替换，写完运行文件后才提交版本，完整保留备份',{timeout:25000},async t=>{
  const f=fixture(t); await f.startup();
  write(f.root,'host/bridge.mjs','old bridge');
  write(f.root,'host/launcher.html','old launcher');
  fs.mkdirSync(path.join(f.root,'legacy/deep'),{recursive:true});
  write(f.root,'legacy/deep/resource','old resource');
  fs.mkdirSync(path.join(f.root,'src/replaced.cjs'));
  write(f.root,'src/replaced.cjs/old','directory becomes file');
  const original=tree(f.root);
  const target=f.advance(minorRelease,'in-place release',()=>write(f.work,'src/replaced.cjs','// new runtime file\n'));
  let stopped=false;
  const u=update(f,{idle:()=>{},stop:async()=>{await delay(1);stopped=true;}});
  assert.equal((await u.checkForUpdates()).candidate.commit,target);

  const rename=fs.renameSync, written=[];
  let backup, expected;
  t.mock.method(fs,'renameSync',(from,to)=>{
    if (from===f.root) {
      assert.equal(stopped,true);
      assert.equal(path.basename(to),'previous');
      backup=to;
      throw lockError('EBUSY');
    }
    assert.notEqual(to,f.root);
    if (tempWrite(from)) {
      assert.equal(path.dirname(from),path.dirname(to));
      if (!expected) {
        assert.deepEqual(tree(backup),original);
        expected=tree(path.join(path.dirname(backup),'stage'));
      }
      written.push(path.relative(f.root,to));
    }
    return rename(from,to);
  });
  const result=await u.applyUpdate(target);
  assert.equal(result.status,'updated_pending_reload',result.message);
  assert.equal(result.current.commit,target);
  const metadata=['package.json','.install-meta.json'];
  const runtime=Object.keys(expected).filter(file=>expected[file]!==null&&!metadata.includes(file)).sort();
  assert.deepEqual(written,[...runtime,...metadata]);
  assert.deepEqual(tree(f.root),expected); // 包括所有新文件、删除的旧文件和空目录，以及无临时文件。
  assert.deepEqual(tree(backup),original);
  assert.equal(readInstalled(backup).commit,f.base);
  assert.equal(readInstalled(f.root).commit,target);
  assert.deepEqual(fs.readdirSync(path.dirname(backup)),['previous']);
});

test('共享安装器遇顶层 EPERM 时返回原位安装结果和可用备份',{timeout:25000},async t=>{
  const f=fixture(t); await f.startup();
  const original=tree(f.root), rename=fs.renameSync;
  t.mock.method(fs,'renameSync',(from,to)=>{
    if (from===f.root && path.basename(to)==='previous') throw lockError('EPERM');
    return rename(from,to);
  });
  const result=await commitInstall({source:f.work,dest:f.root,stop:()=>{}});
  assert.deepEqual(result,{installed:true,path:f.root,backup:result.backup,inPlace:true});
  assert.equal(path.basename(result.backup),'previous');
  assert.deepEqual(tree(result.backup),original);
  assert.equal(readInstalled(f.root).commit,null);
});

test('旧版备份复制失败时不写入安装目录，不留下不完整的备份',{timeout:25000},async t=>{
  const f=fixture(t); await f.startup();
  const original=tree(f.root), injected=Error('测试：复制备份失败');
  t.mock.method(fs,'renameSync',(from,to)=>{
    assert.equal(from,f.root);
    assert.equal(path.basename(to),'previous');
    throw lockError('EBUSY');
  });
  t.mock.method(fs,'cpSync',(from,to)=>{
    assert.equal(from,f.root);
    fs.mkdirSync(to);
    fs.copyFileSync(path.join(from,'LICENSE'),path.join(to,'LICENSE'));
    throw injected;
  });
  await assert.rejects(commitInstall({source:f.work,dest:f.root,stop:()=>{}}),err=>err===injected);
  assert.deepEqual(tree(f.root),original);
  assert.deepEqual(fs.readdirSync(path.join(f.config,'.summon-hud-updates')),[]);
});

test('原位替换写入或清理失败时恢复旧文件、目录、版本，移除新增文件和临时文件',{timeout:25000},async t=>{
  const f=fixture(t); await f.startup();
  write(f.root,'host/bridge.mjs','old bridge');
  write(f.root,'host/launcher.html','old launcher');
  fs.rmSync(path.join(f.root,'sidecars'),{recursive:true});
  write(f.root,'sidecars','file becomes directory');
  const original=tree(f.root);
  const added='src/000-new.cjs', replacement='replacement license for test\n';
  const target=f.advance(minorRelease,'rollback fixture',()=>{
    write(f.work,added,'// new runtime file\n');
    write(f.work,'LICENSE',replacement);
  });
  const rename=fs.renameSync, copy=fs.copyFileSync, unlink=fs.unlinkSync;
  let backup, injected, failAt;
  t.mock.method(fs,'renameSync',(from,to)=>{
    if (from===f.root && path.basename(to)==='previous') {backup=to;throw lockError('EBUSY');}
    return rename(from,to);
  });
  t.mock.method(fs,'copyFileSync',(from,to,mode)=>{
    copy(from,to,mode);
    if (failAt==='write' && tempWrite(to) && from===path.join(path.dirname(backup),'stage','ui','app.js')) {
      assert.equal(fs.existsSync(path.join(f.root,added)),true);
      assert.equal(fs.readFileSync(path.join(f.root,'LICENSE'),'utf8'),replacement);
      assert.equal(readInstalled(f.root).commit,f.base);
      throw injected;
    }
  });
  t.mock.method(fs,'unlinkSync',file=>{
    if (failAt==='cleanup' && file===path.join(f.root,'host','bridge.mjs')) {
      assert.equal(fs.existsSync(path.join(f.root,'host','launcher.html')),false);
      assert.equal(readInstalled(f.root).commit,target);
      throw injected;
    }
    return unlink(file);
  });
  for (failAt of ['write','cleanup']) {
    injected=Error('注入原位换版失败：'+failAt);
    await assert.rejects(commitInstall({source:f.work,dest:f.root,identity:{commit:target},stop:()=>{}}),err=>err===injected);
    assert.deepEqual(tree(f.root),original);
    assert.deepEqual(tree(backup),original);
    assert.equal(readInstalled(f.root).commit,f.base);
  }
});

test('回滚写入失败时继续恢复其他文件，清理临时文件，并报告完整备份路径',{timeout:25000},async t=>{
  const f=fixture(t); await f.startup();
  const original=tree(f.root), rename=fs.renameSync;
  const file=path.join('src','install-meta.cjs'), replacement=Buffer.concat([original[file],Buffer.from('\n// new content\n')]);
  write(f.work,file,replacement);
  write(f.work,'LICENSE','replacement license for test\n');
  const writeFailure=lockError('EBUSY'), restoreFailure=lockError('EPERM');
  let backup, rollingBack=false;
  t.mock.method(fs,'renameSync',(from,to)=>{
    if (from===f.root && path.basename(to)==='previous') {backup=to;throw lockError('EBUSY');}
    if (tempWrite(from) && to===path.join(f.root,'ui','app.js') && !rollingBack) {
      rollingBack=true;
      throw writeFailure;
    }
    if (tempWrite(from) && to===path.join(f.root,file) && rollingBack) throw restoreFailure;
    return rename(from,to);
  });
  await assert.rejects(commitInstall({source:f.work,dest:f.root,stop:()=>{}}),err=>{
    assert.ok(err instanceof AggregateError);
    assert.equal(err.cause,writeFailure);
    assert.deepEqual(err.errors,[writeFailure,restoreFailure]);
    assert.ok(err.message.includes(backup));
    return true;
  });
  assert.deepEqual(tree(backup),original);
  assert.deepEqual(tree(f.root),{...original,[file]:replacement});
});

test('卸载遇 EBUSY 或 EPERM 时提示退出 Antigravity，不修改安装目录；其他换名错误不走原位路径',{timeout:25000},async t=>{
  const f=fixture(t); await f.startup();
  const original=tree(f.root);
  let cause;
  t.mock.method(fs,'renameSync',(from,to)=>{
    if(from===f.root&&path.basename(to)==='previous') throw cause;
    assert.fail('顶层换名失败后不应尝试其他换名操作');
  });
  for (const code of ['EBUSY','EPERM']) {
    cause=lockError(code);
    await assert.rejects(commitInstall({dest:f.root,uninstall:true,stop:()=>{}}),err=>{
      assert.match(err.message,/安装目录.*占用.*无法卸载.*退出 Antigravity.*重试卸载/);
      assert.equal(err.cause,cause);
      return true;
    });
    assert.deepEqual(tree(f.root),original);
  }
  cause=lockError('EXDEV');
  await assert.rejects(commitInstall({source:f.work,dest:f.root,stop:()=>{}}),err=>err===cause);
  assert.deepEqual(tree(f.root),original);
  assert.deepEqual(fs.readdirSync(path.join(f.config,'.summon-hud-updates')),[]);
});

test('真实 IPC 有 running/waiting/queued 时拒绝更新并保留原安装',{timeout:25000},async t=>{
  const f=fixture(t,{home:ipcHome}); await f.startup();
  const candidate=f.advance(minorRelease,'ready');
  const u=createUpdater({root:f.root,home:f.home,env:f.env,stop:missing});
  assert.equal((await u.checkForUpdates()).status,'update_available');
  fs.mkdirSync(ipcHome,{recursive:true});
  fs.writeFileSync(ticket,'fixture-ticket');
  const tasks=new Map([['one',{status:'running'}]]), active=new Set();
  const desk={tasks,busy:new Set(),call:missing};
  const server=net.createServer(s=>serveSocket(s,{desk,active,key:'fixture-ticket',isEnding:()=>false,touch(){},stop:missing}));
  server.listen(endpoint); await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  for(const status of ['running','waiting','queued']) {
    tasks.get('one').status=status;
    const result=await u.applyUpdate(candidate);
    assert.equal(result.status,'busy',result.message);
    assert.match(result.message,/等任务结束/);
    assert.equal(readInstalled(f.root).commit,f.base);
    assert.equal(u.getUpdateStatus().status,'update_available');
    assert.equal(fs.existsSync(path.join(f.home,'maintenance.lock')),false);
  }
});

test('残缺候选验包失败不停止 daemon；提交失败逆序恢复整套旧版',{timeout:25000},async t=>{
  const f=fixture(t); await f.startup();
  let stopped=0;
  const u=update(f,{idle:()=>{},stop:()=>{stopped++;}});
  const component=path.join(f.work,'ui/components.js'), bytes=fs.readFileSync(component);
  const bad=f.advance(patchRelease,'missing component',()=>fs.unlinkSync(component));
  await u.checkForUpdates();
  const failed=await u.applyUpdate(bad);
  assert.equal(failed.status,'error');
  assert.match(failed.message,/components\.js/);
  assert.equal(stopped,0);
  assert.equal(readInstalled(f.root).commit,f.base);
  const good=f.advance(minorRelease,'restore component',()=>fs.writeFileSync(component,bytes));
  await u.checkForUpdates({force:true});
  const rename=fs.renameSync;
  const mock=t.mock.method(fs,'renameSync',(old,next)=>{
    if(path.basename(old)==='stage' && next===f.root) throw lockError('EBUSY','测试：第二次改名失败');
    return rename(old,next);
  });
  try {assert.match((await u.applyUpdate(good)).message,/第二次改名失败/);}
  finally {mock.mock.restore();}
  assert.equal(stopped,1);
  assert.deepEqual(fs.readFileSync(path.join(f.root,'ui/components.js')),bytes);
  assert.equal(readInstalled(f.root).commit,f.base);
});

test('非快进、降级与本地脏安装均不能覆盖当前版本',{timeout:25000},async t=>{
  const f=fixture(t); await f.startup();
  const u=update(f);
  f.advance('2.0.0','older version');
  assert.equal((await u.checkForUpdates({force:true})).candidate.relation,'downgrade');
  git('-C',f.work,'checkout','--orphan','other');
  const fork=f.advance.bind(null,minorRelease,'unrelated');
  assert.throws(fork,/rejected|failed to push/i);
  f.push('--force');
  const unrelated=await u.checkForUpdates({force:true});
  assert.equal(unrelated.status,'error');
  assert.equal(unrelated.candidate.relation,'not_fast_forward');

  git('-C',f.work,'checkout','main');
  // 从已安装提交的历史继续发布。
  write(f.work,'ui/app.js',fs.readFileSync(path.join(f.work,'ui/app.js'),'utf8')+'\n/* fixture */');
  const target=f.commit('newer on original history');
  f.push('--force');
  const meta=path.join(f.root,'.install-meta.json');
  fs.writeFileSync(meta,JSON.stringify({...JSON.parse(fs.readFileSync(meta)),dirty:true}));
  const dirty=update(f);
  assert.equal((await dirty.checkForUpdates({force:true})).status,'error'); // 仍低于当前安装版本。
  const valid=f.advance(minorRelease,'valid forward');
  assert.notEqual(valid,target);
  assert.equal((await dirty.checkForUpdates({force:true})).status,'update_available');
  assert.match((await dirty.applyUpdate(valid)).message,/本地改动/);
  assert.equal(readInstalled(f.root).commit,f.base);
});
