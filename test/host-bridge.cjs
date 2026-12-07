'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const vm=require('node:vm');
const {randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process'),{createInterface}=require('node:readline');
const {handle}=require('../host/hook.cjs');
const {issue,verify,APP_TOOL,PANEL}=require('../host/binding.cjs');
const {createServer,report,toolDefs}=require('../host/server.cjs');
const {URI,renderResource}=require('../host/resource.cjs');
const {install,verifyStage}=require('../scripts/install.cjs');
const id=randomUUID();
function tmp(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'summon-hook-test-'));t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));return dir;}
const pre=(name,args)=>({hookEventName:'PreToolUse',conversationId:id,cwd:process.cwd(),toolCall:{name,args,id:randomUUID()}});
const direct=name=>'mcp_summon-hud_desk_'+name;
test('真实身份绑定到工具和参数；旧证书与修改后的内容不能提交',async t=>{
  const dir=tmp(t),args={prompt:'只读评估',permission:'read-only'},h=pre(direct('codex_dispatch'),{...args,toolSummary:'反重力显示的步骤说明'});
  const {overwrite:{hostBinding}}=await handle(h,{dir});
  const packet={...args,hostBinding};
  assert.equal(verify('codex_dispatch',packet,dir).parent.id,id);
  assert.throws(()=>verify('codex_dispatch',{...packet,prompt:'另一个任务'},dir),/绑定/);
  assert.throws(()=>verify('codex_status',packet,dir),/绑定/);
  assert.throws(()=>verify('codex_dispatch',packet,dir,Date.now()+16*60000),/绑定/);
  const out=[];
  const {invoke}=createServer({dir,call:async(a,p)=>{out.push([a,p]);return a==='agentDispatch'?{id:'t',status:'queued'}:{};}});
  const result=JSON.parse((await invoke('codex_dispatch',packet)).content[0].text);
  // 返回的命令既能定位绝对脚本路径，也保留当前父会话限制。
  assert.ok(result.watchCommand.includes(path.resolve(__dirname,'../host/wait.cjs')));
  assert.ok(result.watchCommand.endsWith('--task t --parent '+id));
  assert.equal(out[0][1].id,id);
  assert.deepEqual(out[1],['agentDispatch',{...args,parentId:id}]);
  await assert.rejects(invoke('codex_dispatch',packet),/已经处理/);
  await assert.rejects(invoke('codex_dispatch',args),/绑定/);
});
test('会话登记保留原输入和 80 字定位词；仅本地 IPC 携带成对的 LS 提示',async t=>{
  const env=process.env;
  const address='127.0.0.1:1234', secret='test-only-secret';
  const keys=['ANTIGRAVITY_LS_ADDRESS','ANTIGRAVITY_CSRF_TOKEN'], initial=keys.map(key=>env[key]);
  t.after(()=>keys.forEach((key,i)=>initial[i]===undefined ? delete env[key] : env[key]=initial[i]));
  env[keys[0]]=address;
  delete env[keys[1]];
  const parents=[];
  const input='  \r\n\r\n  '+ '候'.repeat(100)+' \n其余内容';
  for (const p of [id,randomUUID()]) {
    await handle({conversationId:p,cwd:'',hookEventName:'SessionStart',lastUserInput:input,transcriptPath:'do-not-read'},
      {call:(a,v)=>parents.push(v)});
    env[keys[1]]=secret;
  }
  assert.notEqual(parents[0].id,parents[1].id);
  assert.equal(parents[0].locateText,'候'.repeat(80));
  assert.equal(parents[0].lastUserInput,input);
  assert.equal(parents[0].cwd,'');
  assert.equal(parents[0].lsHint,undefined);
  assert.deepEqual(parents[1].lsHint,{lsAddress:address,csrfToken:secret});
  const dir=tmp(t), args={taskId:'t',text:'请继续'};
  const {overwrite:{hostBinding}}=await handle({...pre(direct('codex_reply'),args),lastUserInput:input},{dir});
  const signed=verify('codex_reply',{...args,hostBinding},dir);
  assert.equal(signed.parent.locateText,'候'.repeat(80));
  assert.equal(signed.parent.lsHint,undefined);
  assert.ok(!Buffer.from(hostBinding.split('.')[0],'base64url').toString().includes(secret));
  const calls=[];
  const {invoke}=createServer({dir,call:async(a,p)=>{calls.push([a,p]);return {id:'t'};}});
  const reply=JSON.parse((await invoke('codex_reply',{...args,hostBinding})).content[0].text);
  assert.deepEqual(calls[0][1].lsHint,{lsAddress:address,csrfToken:secret});
  assert.deepEqual(calls[1],['agentReply',{...args,parentId:id}]);
  assert.match(reply.watchCommand,/ --task t --parent /);
});
test('lazy 包装只识别本插件；其他工具保持原宿主权限；模型不可审批或取 UI 资源',async t=>{
  const dir=tmp(t),payload={taskId:'abc'};
  const lazy=(server,tool)=>pre('call_mcp_tool',{ServerName:server,ToolName:tool,Arguments:JSON.stringify(payload)});
  const {overwrite:{Arguments}}=await handle(lazy('summon-hud_desk','codex_status'),{dir});
  assert.equal(verify('codex_status',JSON.parse(Arguments),dir).parent.id,id);
  assert.deepEqual(await handle(lazy('unrelated_desk',APP_TOOL),{dir}),{decision:'allow'});
  assert.equal((await handle(lazy('summon-hud_desk',APP_TOOL),{dir})).decision,'deny');
  assert.equal((await handle(pre('read_resource',{ServerName:'summon-hud_desk',Uri:URI}),{dir})).decision,'deny');
  assert.equal((await handle(pre('read_resource',{ServerName:'unrelated',Uri:URI}),{dir})).decision,'allow');
});

test('协作工具要求验签并固定父会话；等待保留单任务和多任务结果',async t=>{
  const dir=tmp(t), calls=[];
  const timeout={wakeReason:'timeout_checkin',timedOut:true,triggeredTaskId:null,tasks:[{id:'a'},{id:'b'}]};
  const {invoke}=createServer({dir,call:async(a,p,o)=>{
    if(a==='registerParent')return;
    calls.push([a,p,o]);
    if(a==='wait')return p.taskIds ? timeout : {id:'a',wakeReason:'changed',timedOut:false,revision:3};
    if(a==='publishContext')return {id:'note',...p};
    return [{id:'note'}];
  }});
  async function signed(name,args) {
    const {overwrite}=await handle(pre(direct(name),args),{dir});
    return JSON.parse((await invoke(name,{...args,...overwrite})).content[0].text);
  }
  const publish={key:'contract',kind:'decision',title:'接口',content:'契约',tags:['api']};
  await assert.rejects(invoke('codex_context_publish',publish),/绑定/);
  // 即使调用方额外塞入 parentId，宿主也以已验证的会话为准。
  assert.equal((await signed('codex_context_publish',{...publish,parentId:'其他会话'})).parentId,id);
  assert.deepEqual(calls.pop(),['publishContext',{...publish,parentId:id},undefined]);
  assert.deepEqual(await signed('codex_context_list',{ids:['note'],key:'contract',full:true}),[{id:'note'}]);
  assert.deepEqual(calls.pop(),['listContext',{ids:['note'],key:'contract',full:true,parentId:id},undefined]);
  const single=await signed('codex_wait',{taskId:'a',mode:'change',since:2,timeoutMs:0});
  assert.equal(single.wakeReason,'changed');assert.equal(single.timedOut,false);assert.equal(single.revision,3);
  assert.deepEqual(calls.pop(),['wait',{taskId:'a',mode:'change',since:2,timeoutMs:0,parentId:id},{timeoutMs:0}]);
  assert.deepEqual(await signed('codex_wait',{taskIds:['a','b'],mode:'actionable',timeoutMs:60000}),timeout);
  assert.deepEqual(calls.pop(),['wait',{taskIds:['a','b'],mode:'actionable',timeoutMs:60000,parentId:id},{timeoutMs:60000}]);
  await assert.rejects(signed('codex_wait',{taskId:'a',timeoutMs:60001}),/60000/);
  await assert.rejects(signed('codex_wait',{}),/至少一个/);
  assert.deepEqual(calls,[]);
  await assert.rejects(invoke('reconnectCodex',{}),/未知工具/);
});

test('新版派单、等待和资料工具已在 MCP 清单公开，面板白名单独立',()=>{
  const schemas=Object.fromEntries(toolDefs.map(tool=>[tool.name,tool.inputSchema]));
  const {tools}=require('../host/plugin/mcp_config.json').mcpServers.desk;
  for (const name of ['codex_context_publish','codex_context_list']) {
    assert.equal(tools[name].eager,true);
    assert.ok(schemas[name].properties.hostBinding);
    assert.equal(schemas[name].properties.parentId,undefined);
  }
  const dispatch=schemas.codex_dispatch.properties;
  assert.ok(!schemas.codex_dispatch.required.includes('permission'));
  assert.match(toolDefs.find(tool=>tool.name==='codex_dispatch').description,/省略 permission.*继承.*仅在纯只读.*permission: "read-only"/);
  for (const key of ['dependsOn','contextIds','fromTaskIds']) assert.equal(dispatch[key].items.type,'string');
  assert.equal(dispatch.publishKey.type,'string');assert.equal(dispatch.sharedContextEnabled.type,'boolean');
  const wait=schemas.codex_wait;
  assert.deepEqual(wait.properties.mode.enum,['actionable','change']);
  assert.equal(wait.properties.timeoutMs.maximum,60000);
  assert.deepEqual(wait.anyOf.map(x=>x.required),[['taskId'],['taskIds']]);
  assert.deepEqual(schemas[APP_TOOL].properties.action.enum,require('../host/ui-actions.cjs'));
});
test('长 Codex 结果可按事件续读，不仅保留首段',()=>{
  const all='候'.repeat(22000);const task={id:'t',events:[{id:'e',kind:'message',text:all}]};
  const brief=report(task,{});const page=report(task,brief.events[0].moreText);
  assert.equal(page.nextOffset,null);assert.equal(brief.events[0].text+page.text,all);
});

// 通过真实 stdin/stdout 握手，覆盖宿主发现、非 UI 客户端以及单文件界面资源。
async function session(t,capabilities) {
  const home=tmp(t);
  const child=spawn(process.execPath,[path.resolve(__dirname,'../host/server.cjs')],{
    stdio:['pipe','pipe','pipe'],windowsHide:true,env:{...process.env,SUMMON_HUD_HOME:home,SUMMON_HUD_UPDATE_STARTUP_MS:'off'}
  });
  t.after(()=>child.kill());
  const lines=createInterface({input:child.stdout}),pending=new Map();let id=0;
  lines.on('line',line=>{const msg=JSON.parse(line);const p=pending.get(msg.id);if(!p)return;pending.delete(msg.id);msg.error?p.reject(Error(msg.error.message)):p.resolve(msg.result);});
  child.on('exit',code=>{for(const p of pending.values())p.reject(Error('MCP server exit '+code));});
  function request(method,params={}){
    return new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:n,method,params})+'\n');});
  }
  const init=await request('initialize',{protocolVersion:'2025-11-25',capabilities,clientInfo:{name:'contract-test',version:'1.0'}});
  assert.equal(init.serverInfo.name,'summon-hud');
  assert.equal(init.serverInfo.version,'2.1.0');
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  return Object.assign(request,{home});
}
test('原生 App：右栏与全局入口、隔离的更新动作、内联赞赏码',{timeout:12000},async t=>{
  const send=await session(t,{extensions:{'io.modelcontextprotocol/ui':{},'com.google.antigravity/ui':{entrypoints:['aux_pane','global']}}});
  const {tools}=await send('tools/list');const panel=tools.find(x=>x.name===PANEL),action=tools.find(x=>x.name===APP_TOOL);
  assert.deepEqual(tools.filter(x=>x._meta?.['com.google.antigravity/ui']),[panel]);
  assert.deepEqual(panel._meta['com.google.antigravity/ui'].entrypoints.map(e=>e.type),['aux_pane','global']);
  assert.equal(panel.title,'agy召唤符');
  assert.ok(panel._meta['com.google.antigravity/ui'].entrypoints.every(e=>e.title==='agy召唤符'));
  assert.deepEqual(action._meta.ui.visibility,['app']);
  const {contents:[r]}=await send('resources/read',{uri:URI});
  assert.equal(r.mimeType,'text/html;profile=mcp-app');assert.match(r.text,/window\.__summonViewKey=/);assert.match(r.text,/agy召唤符/);
  assert.doesNotMatch(r.text,/<(?:script|link)\b[^>]*(?:src|href)=["']\/(?:bridge|components|app|style)\./i);
  assert.ok(Buffer.byteLength(r.text,'utf8')<10*1024*1024);
  assert.equal((await send('tools/call',{name:APP_TOOL,arguments:{viewKey:'fake',action:'settings',payload:{}}})).isError,true);
  assert.equal((await send('tools/call',{name:PANEL,arguments:{}})).isError,undefined);
  const key=JSON.parse(r.text.match(/window\.__summonViewKey=(.*?);/)[1]);
  const update=(name,payload={})=>send('tools/call',{name:APP_TOOL,arguments:{viewKey:key,action:name,payload}});
  assert.equal((await update('updateStatus')).structuredContent.current.version,'2.1.0');
  assert.equal((await update('checkUpdate',{remote:'fixture'})).isError,true);
  assert.equal((await update('applyUpdate',{commit:'a'.repeat(40),path:'fixture'})).isError,true);
  assert.deepEqual(fs.readdirSync(send.home),[]);
});
test('非界面客户端不会发现或调用人工操作接口',async t=>{
  const send=await session(t,{});
  assert.ok(!(await send('tools/list')).tools.some(x=>x.name===APP_TOOL));
  assert.equal((await send('resources/list')).resources.length,0);
  assert.equal((await send('tools/call',{name:APP_TOOL,arguments:{viewKey:'none',action:'reply'}})).isError,true);
});

// 登记失败发生在业务调用之前。同一凭证能补登记一次，但成功后不能重派。
test('登记失败可重试；工作区去重，省略的权限不被宿主覆写',async t=>{
  const dir=tmp(t),args={prompt:'构建并测试'},hook=pre(direct('codex_dispatch'),args);
  hook.workspacePaths=[dir,dir,'相对目录'];
  const packet={...args,hostBinding:issue(hook,'codex_dispatch',args,dir)};
  let attempts=0,jobs=0;
  const {invoke}=createServer({dir,call:async(name,p)=>{
    if(name==='registerParent'){
      assert.deepEqual(p.workspacePaths,[dir]);
      if(!attempts++)throw Error('登记失败');
      return p;
    }
    assert.deepEqual(p,{...args,parentId:id});
    jobs++;return {id:'t',stopRequested:true};
  }});
  await assert.rejects(invoke('codex_dispatch',packet),/登记失败/);
  const result=await invoke('codex_dispatch',packet);
  assert.equal(JSON.parse(result.content[0].text).stopRequested,true);
  await assert.rejects(invoke('codex_dispatch',packet),/已经处理/);
  assert.equal(jobs,1);
});

test('ui:// 严格要求组件、赞赏码和加载顺序，并转义内联脚本',t=>{
  const dir=tmp(t);
  for(const folder of ['ui/assets','host/dist'])fs.mkdirSync(path.join(dir,folder),{recursive:true});
  const write=(file,text)=>fs.writeFileSync(path.join(dir,file),text);
  const index=components=>write('ui/index.html',`<html><head><link href="/style.css" rel="stylesheet">
    <script defer src="/bridge.js"></script>${components?'<script defer src="/components.js"></script>':''}
    <script defer src="/app.js"></script></head><body></body></html>`);
  write('host/dist/bridge.js','/* bridge fixture */');
  write('ui/app.js','/* app fixture */');
  write('ui/style.css','body{color:black}');
  write('package.json','{"version":"2.1.0"}');
  index(true);
  assert.throws(()=>renderResource('key',dir),/wechat-reward\.jpg/);
  const reward=fs.readFileSync(path.join(__dirname,'../ui/assets/wechat-reward.jpg'));
  write('ui/assets/wechat-reward.jpg',reward);
  assert.throws(()=>renderResource('key',dir),/components\.js/);
  write('ui/components.js','console.log("</script>")');
  const {text}=renderResource('key',dir);
  assert.match(text,/<style>body\{color:black\}<\/style>/);
  assert.ok(text.includes('<script>/* bridge fixture */</script><script>console.log("<\\/script>")</script><script>/* app fixture */</script>'));
  const meta=JSON.parse(text.match(/window\.__SUMMON_PANEL_META__=(.*?);<\/script>/)[1]);
  assert.deepEqual(meta,{version:'2.1.0',commit:null,rewardSrc:'data:image/jpeg;base64,'+reward.toString('base64')});
  assert.doesNotMatch(text,/<script[^>]*src=/);
  index(false);
  assert.throws(()=>renderResource('key',dir),/按顺序/);
});

test('MCP 桥接版本、外链能力、首连失败与重连隔离',async()=>{
  const instances=[], timers=new Map(), states=[], links=[];
  class PostMessageTransport {
    sent=[];
    async send(message){this.sent.push(message);}
    async start(){}
  }
  class App {
    constructor(info){this.info=info;this.index=instances.push(this)-1;}
    async connect(transport){
      this.transport=transport;
      this.received=[];
      transport.onmessage=message=>this.received.push(message);
      await transport.start();
      await transport.send({jsonrpc:'2.0',method:'ui/initialize',id:0});
      if(this.index===0)throw Error('模拟首连失败');
    }
    async close(){this.closed=true;this.onclose?.();}
    getHostContext(){return {theme:'light'};}
    getHostCapabilities(){return this.hostCaps;}
    async openLink({url}){
      this.linkUrl=url;
      if(this.openResult instanceof Error)throw this.openResult;
      return this.openResult || {};
    }
    async callServerTool({arguments:{action,payload}}){
      this.body=payload;
      if(action==='listContext')return {structuredContent:{items:[{id:'note'}]}};
      if(this.later)return this.later;
      return {structuredContent:{revision:this.index,tasks:[]}};
    }
  }
  const window={__summonViewKey:'key',__SUMMON_PANEL_META__:{version:'2.1.7'}},root={dataset:{}};
  const run=async delay=>{
    const [id,entry]=[...timers.entries()][0] || [];
    assert.equal(entry?.delay,delay);
    timers.delete(id);
    await entry.fn();
  };
  const code=fs.readFileSync(path.join(__dirname,'../host/bridge.mjs'),'utf8').replace(/^import [^\n]*\n/,'');
  // 用可控计时器和 SDK 替身验证桥接状态，不等真实退避秒数。
  vm.runInNewContext(code,{window,document:{documentElement:root,addEventListener(){}},App,PostMessageTransport,URL,
    applyDocumentTheme(){},applyHostStyleVariables(){},
    setTimeout:(fn,delay)=>{const id=Symbol();timers.set(id,{fn,delay});return id;},
    clearTimeout:id=>timers.delete(id)});
  const bridge=window.summonBridge;
  const url='https://space.bilibili.com/315312';
  assert.equal(bridge.mode,'mcp-app');
  assert.equal((await bridge.openLink(url)).opened,false);
  const stop=bridge.subscribe(state=>states.push(state.revision),link=>links.push(link));
  await run(0);
  assert.deepEqual(links,[false]);assert.equal(instances[0].closed,true);
  await run(1500);
  assert.deepEqual(states,[1]);assert.equal(root.dataset.theme,'light');
  const current=instances[1];
  assert.equal(current.info.version,'2.1.7');
  assert.equal((await bridge.openLink(url)).opened,false);
  assert.equal(current.linkUrl,undefined);
  current.hostCaps={openLinks:{}};
  for(const unsafe of ['http://example.test','javascript:alert(1)','https://'])
    assert.equal((await bridge.openLink(unsafe)).opened,false);
  assert.equal(current.linkUrl,undefined);
  assert.equal((await bridge.openLink(url)).opened,true);
  assert.equal(current.linkUrl,url);
  current.openResult={isError:true};
  assert.equal((await bridge.openLink(url)).opened,false);
  current.openResult=Error('宿主连接中断');
  assert.equal((await bridge.openLink(url)).opened,false);
  delete window.__SUMMON_PANEL_META__;
  assert.deepEqual(await bridge.action('listContext',{}),[{id:'note'}]);
  instances[1].onclose();
  await run(1500);
  assert.equal(instances[2].info.version,'2.1.0');
  assert.deepEqual(states,[1,2]);
  let finishOld;
  instances[2].later=new Promise(resolve=>{finishOld=resolve;});
  const oldPoll=run(2200);
  await bridge.reconnect();
  assert.deepEqual(states,[1,2,3]);
  // 真实 SDK 会复用从 0 开始的内部编号；共享父窗口必须能区分新旧回包。
  const oldId=instances[2].transport.sent[0].id, next=instances[3].transport;
  assert.notEqual(next.sent[0].id,oldId);
  next.onmessage({id:oldId,result:{}});
  assert.deepEqual(instances[3].received,[]);
  next.onmessage({id:next.sent[0].id,result:{}});
  assert.equal(instances[3].received[0].id,0);
  finishOld({structuredContent:{revision:99,tasks:[]}});
  await oldPoll;
  assert.deepEqual(states,[1,2,3]);
  assert.equal(instances[3].body.panelOpened,true);
  stop();assert.equal(timers.size,0);
});

test('离线暂存安装能加载发布产物；缺少 Sidecar 或残留外部脚本会拒绝升级',async t=>{
  const home=process.env.SUMMON_HUD_HOME;
  process.env.SUMMON_HUD_HOME=tmp(t);
  t.after(()=>{if(home===undefined)delete process.env.SUMMON_HUD_HOME;else process.env.SUMMON_HUD_HOME=home;});
  const installed=await install({config:tmp(t),stop:()=>assert.fail('首装不用停服务')});
  const stage=installed.path;
  const file=name=>path.join(stage,name);
  assert.equal(installed.installed,true);
  assert.ok(fs.existsSync(file('host/wait.cjs')));
  for (const excluded of ['docs','test','node_modules'])
    assert.equal(fs.existsSync(file(excluded)),false,excluded);
  assert.deepEqual(fs.readdirSync(stage,{recursive:true}).filter(name=>/\.md$/i.test(name))
    .map(name=>name.split(path.sep).join('/')),['skills/summon-codex/SKILL.md']);
  assert.equal(JSON.parse(fs.readFileSync(file('.install-meta.json'))).version,'2.1.0');
  assert.equal(JSON.parse(fs.readFileSync(file('sidecars/panel/sidecar.json'),'utf8')).command,process.execPath);
  // 从安装后的两层目录导入，验证 client、白名单和 UI 路径不是只在源码布局有效。
  const {createSidecarHandlers}=await import(require('node:url').pathToFileURL(file('sidecars/panel/main.mjs')).href);
  const asset=await createSidecarHandlers()({method:'GET',url:'/bridge.js',headers:{host:'localhost'}});
  assert.equal(asset.status,200);assert.match(asset.body,/mode:'sidecar'/);
  const index=file('ui/index.html'), html=fs.readFileSync(index,'utf8');
  fs.writeFileSync(index,html.replace('</head>','<script src="/遗漏.js"></script></head>'));
  assert.throws(()=>verifyStage(stage),/面板资源不完整/);
  fs.writeFileSync(index,html);
  for (const name of ['ui/components.js','ui/assets/wechat-reward.jpg']) {
    const bytes=fs.readFileSync(file(name));
    fs.unlinkSync(file(name));
    assert.throws(()=>verifyStage(stage),new RegExp(path.basename(name)));
    fs.writeFileSync(file(name),bytes);
  }
  fs.renameSync(file('sidecars/panel/sidecar-bridge.js'),file('sidecars/panel/sidecar-bridge.missing'));
  assert.throws(()=>verifyStage(stage),/sidecar-bridge\.js/);
});
