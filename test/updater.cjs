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
const {execFile,execFileSync,spawn} = require('node:child_process');
const {promisify} = require('node:util');
const {setTimeout:delay} = require('node:timers/promises');

const temp = fs.mkdtempSync(path.join(os.tmpdir(),'summon-update-test-'));
const ipcHome = path.join(temp,'ipc');
process.env.SUMMON_HUD_HOME = ipcHome;
process.env.SUMMON_HUD_UPDATE_STARTUP_MS = 'off';
test.after(() => fs.rmSync(temp,{recursive:true,force:true}));
const {createUpdater} = require('../src/updater.cjs');
const {install} = require('../src/install.cjs');
const {call,stopDaemon} = require('../src/client.cjs');
const {endpoint,ticket} = require('../src/ipc.cjs');
const {serveSocket} = require('../src/daemon.cjs');
const {format,readInstalled} = require('../src/install-meta.cjs');
const exec = promisify(execFile);
const source = path.resolve(__dirname,'..');
const git = (...args) => execFileSync('git',args,{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
const missing = () => Error('不应触发任务 IPC');
const revFor = (dir,ref='HEAD') => git('-C',dir,'rev-parse',ref);
const write = (dir,file,value) => fs.writeFileSync(path.join(dir,file),value);
function fixture(t,{home:customHome}={}) {
  const dir = fs.mkdtempSync(path.join(temp,'fixture-'));
  const home = customHome || path.join(dir,'data');
  const work = path.join(dir,'source'), remote = path.join(dir,'remote.git'), config = path.join(dir,'config');
  fs.mkdirSync(work);
  const files = ['package.json','LICENSE','src','ui','host/package.json','host/plugin','host/sidecar','host/dist',
    ...['server','binding','hook','ui-actions','wait'].map(n=>'host/'+n+'.cjs')];
  fs.mkdirSync(path.join(work,'host'));
  for (const name of files) fs.cpSync(path.join(source,name),path.join(work,name),{recursive:true});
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
  const base = commit('initial release');
  git('init','--bare',remote);
  const push = (...options) => git('-C',work,'push',...options,remote,'HEAD:refs/heads/main');
  push();
  const identity = {commit:base,ref:'refs/heads/main',remote};
  const root = path.join(config,'plugins','summon-hud');
  const env = {SUMMON_HUD_UPDATE_REMOTE:remote,SUMMON_HUD_UPDATE_STARTUP_MS:'off'};
  const startup = () => install({source:work,config,identity,stop:missing});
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
  assert.deepEqual({...installedBefore,installedAt:null},{format,version:'2.1.2',commit:f.base,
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
  const first=f.advance('2.1.3','release one');
  const found=await u.checkForUpdates({force:true});
  assert.equal(found.status,'update_available');
  assert.deepEqual(found.candidate,{version:'2.1.3',commit:first,shortCommit:first.slice(0,8),title:'release one',relation:'fast_forward'});
  assert.equal(git('--git-dir='+repo,'rev-parse','--is-bare-repository'),'true');

  const target=f.advance('2.2.0','release two');
  assert.equal((await u.checkForUpdates({force:true})).candidate.commit,target);
  assert.equal(git('--git-dir='+repo,'cat-file','-t',first),'commit');
  assert.equal(git('--git-dir='+repo,'cat-file','-t',target),'commit');
  const fetches=argsSeen.filter(a=>a[1]==='fetch');
  assert.equal(fetches.length,2);
  assert.ok(fetches[0].includes('--depth=20'));
  assert.ok(!fetches[1].some(arg=>arg.startsWith('--depth')));
  assert.equal(argsSeen.filter(a=>a[0]==='init').length,1);
  const later=f.advance('2.3.0','not yet checked');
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
    const first=f.advance('2.1.3','first fetch');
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
    assert.equal(init.serverInfo.version,'2.1.2');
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
    assert.match(original,/__SUMMON_PANEL_META__=\{"version":"2\.1\.2"/);
    assert.equal((await fetch(`http://127.0.0.1:${port}/workspace`,{signal:t.signal})).status,404);

    const target=f.advance('2.2.0','incremental update while hosts are online');
    const found=await u.checkForUpdates({force:true});
    assert.equal(found.candidate?.commit,target,found.message);
    const result=await u.applyUpdate(target);
    assert.equal(result.status,'updated_pending_reload',result.message);
    assert.equal(readInstalled(f.root).version,'2.2.0');
    assert.equal(readInstalled(f.root).commit,target);
    assert.deepEqual(await request(2,'ping'),{});
    assert.equal(await readPanel(),original);
  });

test('旧安装目录无法改名时，EBUSY 与 EPERM 给出中文处理指引并保留原始错误',{timeout:25000},async t=>{
  const f=fixture(t); await f.startup();
  const rename=fs.renameSync;
  let cause;
  t.mock.method(fs,'renameSync',(from,to)=>{
    if(from===f.root&&path.basename(to)==='previous') throw cause;
    return rename(from,to);
  });
  for (const code of ['EBUSY','EPERM']) {
    cause=Object.assign(Error('resource busy or locked'),{code});
    await assert.rejects(install({source:f.work,config:f.config,stop:()=>{}}),err=>{
      assert.match(err.message,/安装目录.*占用.*退出 Antigravity.*关闭占用该目录的窗口.*重试/);
      assert.equal(err.cause,cause);
      return true;
    });
    assert.equal(readInstalled(f.root).commit,f.base);
  }
});

test('真实 IPC 有 running/waiting/queued 时拒绝更新并保留原安装',{timeout:25000},async t=>{
  const f=fixture(t,{home:ipcHome}); await f.startup();
  const candidate=f.advance('2.2.0','ready');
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
  const bad=f.advance('2.1.3','missing component',()=>fs.unlinkSync(component));
  await u.checkForUpdates();
  const failed=await u.applyUpdate(bad);
  assert.equal(failed.status,'error');
  assert.match(failed.message,/components\.js/);
  assert.equal(stopped,0);
  assert.equal(readInstalled(f.root).commit,f.base);
  const good=f.advance('2.2.0','restore component',()=>fs.writeFileSync(component,bytes));
  await u.checkForUpdates({force:true});
  const rename=fs.renameSync;
  const mock=t.mock.method(fs,'renameSync',(old,next)=>{
    if(path.basename(old)==='stage' && next===f.root) throw Error('测试：第二次改名失败');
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
  const fork=f.advance.bind(null,'2.2.0','unrelated');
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
  const valid=f.advance('2.2.0','valid forward');
  assert.notEqual(valid,target);
  assert.equal((await dirty.checkForUpdates({force:true})).status,'update_available');
  assert.match((await dirty.applyUpdate(valid)).message,/本地改动/);
  assert.equal(readInstalled(f.root).commit,f.base);
});
