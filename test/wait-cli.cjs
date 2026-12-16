'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {once} = require('node:events');
const {fork} = require('node:child_process');
const {parseArgs,runWait} = require('../host/wait.cjs');
const {serveSocket} = require('../src/daemon.cjs');
const parse = (...args) => parseArgs(args);

test('等待参数合并、保序去重、钳制秒数，since 只用于单任务 change',()=>{
  assert.deepEqual(parse('--task','a','--tasks',' b, a,c ','--task','d','--timeout','4000','--parent','p'),
    {taskIds:['a','b','c','d'],mode:'actionable',timeoutSec:1800,since:undefined,parentId:'p'});
  assert.deepEqual(parse('--task','x','--timeout','0.1','--mode','change','--since','0'),
    {taskIds:['x'],mode:'change',timeoutSec:10,since:0,parentId:undefined});
  for(const args of [[],['--task'],['--tasks','a,,b'],['--wat','a'],['--task','a','--timeout','Infinity'],
    ['--task','a','--mode','other'],['--task','a','--since','0'],['--tasks','a,b','--mode','change','--since','2'],
    ['--task','a','--mode','change','--since','-2']]) assert.throws(()=>parse(...args));
});

test('单次 IPC 等待携带两个相同超时值；摘要只摘本轮最终回复',async()=>{
  const calls=[];
  const result=await runWait(parse('--tasks','a','--mode','change','--since','4','--timeout','12','--parent','p'),{
    call:async(...args)=>{
      calls.push(args);
      return {id:'a',title:'前端',status:'completed',revision:5,wakeReason:'completed',timedOut:false,turnStartedAt:30,
        finishedAt:80,priorDurationMs:10,summary:'运行中',waitSummary:'最终 '+'字'.repeat(476)+'…',events:[
          {kind:'message',text:'上一轮的正文'},{kind:'user',title:'继续任务'},
          {kind:'message',text:' 最终\n'+ '字'.repeat(600)},{kind:'tool',text:'工具日志'}]};
    },now:(()=>{const stamps=[55,85];return ()=>stamps.shift();})()});
  assert.deepEqual(calls,[['wait',{taskId:'a',mode:'change',since:4,timeoutMs:12000,parentId:'p'},{timeoutMs:12000}]]);
  assert.deepEqual(result,{wakeReason:'completed',timedOut:false,triggeredTaskId:'a',elapsedMs:30,
    tasks:[{id:'a',title:'前端',status:'completed',revision:5,pending:null,summary:'最终 '+'字'.repeat(476)+'…',elapsedMs:60}]});
});

// 单任务与批量唤醒共用同一摘要投影，不应将「待验收」降成普通完成。
test('review_required 保留轮号和阻塞来源，不计入验收等待时间',async()=>{
  const meta={parentId:'p',parentTitle:'父标题',parentTitleSource:'antigravity'};
  const item={...meta,id:'a',status:'review_pending',turnNumber:2,reviewStatus:'pending',waitingReason:null,
    workMode:'read',scopeMode:'none',effectiveWritePaths:[],reports:[{id:'report'}],
    blockedByTaskIds:[],turnStartedAt:10,finishedAt:50};
  for(const multi of [false,true]){
    const r=await runWait(parse('--tasks',multi?'a,b':'a','--timeout','20'),{call:async()=>({
      wakeReason:'review_required',timedOut:false,...(multi?{triggeredTaskId:'a',tasks:[item,
        {...meta,id:'b',turnNumber:0,waitingReason:'dependency_review',blockedByTaskIds:['a']}]}:item)})});
    for(const [key,value] of Object.entries(meta)) assert.equal(r[key],value);
    assert.equal(r.tasks[0].workMode,'read');assert.deepEqual(r.tasks[0].reports,item.reports);
    assert.equal(r.wakeReason,'review_required');assert.equal(r.triggeredTaskId,'a');
    assert.equal(r.tasks[0].turnNumber,2);assert.equal(r.tasks[0].reviewStatus,'pending');
    assert.equal(r.tasks[0].elapsedMs,40);
    if(multi){assert.equal(r.tasks[1].waitingReason,'dependency_review');assert.deepEqual(r.tasks[1].blockedByTaskIds,['a']);}
  }
});

test('默认上限只读取一次；退回 600 秒，超时巡检保留全部监听任务',async()=>{
  for (const cap of [85,2000,undefined,'error']) {
    const calls=[];
    const pending={requestId:'1',kind:'question',text:'采用哪种接口？'};
    const summary={id:'a',title:'任务 A',status:'waiting',revision:3,pending,summary:'已有进展'};
    const result=await runWait(parse('--tasks','a,b','--parent','p'),{call:async(...args)=>{
      calls.push(args);
      if(args[0]==='waitDefaults'){
        if(cap==='error')throw Error('设置不可读');
        return {defaultWaitCapSec:cap};
      }
      return {wakeReason:'timeout_checkin',timedOut:true,triggeredTaskId:null,tasks:[summary,
        {id:'b',title:'任务 B',status:'queued',revision:1}]};
    }});
    const timeoutMs=(cap===85?85:cap===2000?1800:600)*1000;
    assert.deepEqual(calls,[['waitDefaults',{parentId:'p'}],['wait',{taskIds:['a','b'],parentId:'p',
      mode:'actionable',timeoutMs},{timeoutMs}]]);
    assert.equal(result.timedOut,true);assert.equal(result.triggeredTaskId,null);
    assert.deepEqual(result.tasks,[{...summary,elapsedMs:0},
      {id:'b',title:'任务 B',status:'queued',revision:1,pending:null,summary:'',elapsedMs:0}]);
  }
});

// 用临时管道接入真实的 IPC 客户端和服务端处理函数，避免启动用户的守护进程。
async function fixture(t, handler) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'summon-wait-test-'));
  const env={...process.env,SUMMON_HUD_HOME:dir};
  const ipcFile=require.resolve('../src/ipc.cjs'), cached=require.cache[ipcFile], original=process.env.SUMMON_HUD_HOME;
  let endpoint,ticket;
  try {
    process.env.SUMMON_HUD_HOME=dir;
    delete require.cache[ipcFile];
    ({endpoint,ticket}=require(ipcFile));
  } finally {
    if(original===undefined)delete process.env.SUMMON_HUD_HOME; else process.env.SUMMON_HUD_HOME=original;
    require.cache[ipcFile]=cached;
  }
  const active=new Set();
  fs.writeFileSync(ticket,'test-ticket');
  const server=net.createServer(socket=>serveSocket(socket,{desk:{call:handler},active,key:'test-ticket',touch(){},isEnding:()=>false}));
  t.after(async()=>{
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    fs.rmSync(dir,{recursive:true,force:true});
  });
  server.listen(endpoint);
  await once(server,'listening');
  // Windows 的 child.kill 不会把 SIGINT/SIGTERM 交给 JS；注入等价的进程事件，仍由实际 CLI 关闭真实 IPC。
  const control=path.join(dir,'signal-hook.cjs');
  fs.writeFileSync(control,"process.on('message', signal => process.emit(signal)); process.channel.unref();\n");
  return {env,control,active};
}
function spawnWait(t, args, {env=process.env,control}={}) {
  const child=fork(path.resolve(__dirname,'../host/wait.cjs'),args,{
    env,stdio:['ignore','pipe','pipe','ipc'],execArgv:control&&process.platform==='win32'?['--require',control]:[]
  });
  t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();});
  let stdout='',stderr='';
  child.stdout.on('data',x=>stdout+=x);
  child.stderr.on('data',x=>stderr+=x);
  const done=once(child,'close').then(([code])=>({code,stdout,stderr}));
  return {child,done};
}

test('真实 CLI：健康巡检退出 0，参数错误和调度器错误为中文且退出非 0',{timeout:6000},async t=>{
  const f=await fixture(t,(action,payload)=>{
    assert.equal(action,'wait');
    if(payload.taskId==='fail')throw Error('调度服务正在关闭。');
    return {id:'a',title:'A',status:'running',revision:1,timedOut:true,wakeReason:'timeout_checkin'};
  });
  const options=id=>['--task',id,'--timeout','10'];
  const timeout=await spawnWait(t,options('a'),f).done;
  assert.equal(timeout.code,0);assert.equal(timeout.stderr,'');
  assert.equal(JSON.parse(timeout.stdout).wakeReason,'timeout_checkin');
  assert.equal(JSON.parse(timeout.stdout).triggeredTaskId,null);
  const unavailable=await spawnWait(t,options('fail'),f).done;
  assert.equal(unavailable.code,1);assert.match(unavailable.stderr,/等待失败.*调度服务/);
  const invalid=await spawnWait(t,[],f).done;
  assert.equal(invalid.code,1);assert.equal(invalid.stdout,'');assert.match(invalid.stderr,/指定至少一个任务/);
});

for (const name of ['SIGINT','SIGTERM']) test(`${name} 中断 CLI 并释放守护进程监听`,{timeout:6000},async t=>{
  let started,aborted;
  const begin=new Promise(resolve=>{started=resolve;});
  const end=new Promise(resolve=>{aborted=resolve;});
  const f=await fixture(t,(_action,_payload,{signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>{aborted();reject(signal.reason);},{once:true});
    started();
  }));
  const {child,done}=spawnWait(t,['--task','a','--timeout','1800'],f);
  await Promise.race([begin,done.then(result=>assert.fail('未进入等待：'+JSON.stringify(result)))]);
  if(process.platform==='win32')child.send(name);else child.kill(name);
  assert.deepEqual(await done,{code:0,stdout:'',stderr:''});
  await end;
  assert.equal(f.active.size,0);
});
