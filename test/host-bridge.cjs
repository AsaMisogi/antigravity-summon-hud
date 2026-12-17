'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const net=require('node:net'),{EventEmitter,once}=require('node:events');
const {randomUUID}=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process'),{createInterface}=require('node:readline');
const {handle,readInput}=require('../host/hook.cjs');
const {issue,verify,PANEL}=require('../host/binding.cjs');
const {createServer,report,toolDefs}=require('../host/server.cjs');
const {install,verifyStage}=require('../scripts/install.cjs');
// 握手和安装元数据以发布清单为准。
const {version}=require('../package.json');
const oldResourceUri='ui://summon-hud/desk.html';
const panelText='已就绪，点击在右栏打开 [agy召唤符](sidecar://summon-hud/panel/)。';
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
test('SessionStart 只提示运行中的 daemon；签名只保留 80 字定位词',async t=>{
  const env=process.env;
  const address='127.0.0.1:1234', secret='test-only-secret';
  const keys=['ANTIGRAVITY_LS_ADDRESS','ANTIGRAVITY_CSRF_TOKEN'], initial=keys.map(key=>env[key]);
  t.after(()=>keys.forEach((key,i)=>initial[i]===undefined ? delete env[key] : env[key]=initial[i]));
  env[keys[0]]=address;
  delete env[keys[1]];
  const notes=[];
  const input='  \r\n\r\n  '+ '候'.repeat(100)+' \n其余内容';
  for (const p of [id,randomUUID()]) {
    await handle({conversationId:p,cwd:'',hookEventName:'SessionStart',lastUserInput:input,transcriptPath:'do-not-read'},
      {call:(...args)=>notes.push(args)});
    env[keys[1]]=secret;
  }
  assert.deepEqual(notes.map(([action,,options])=>[action,options]),Array(2).fill(['noteParent',{start:false}]));
  const parents=notes.map(([,parent])=>parent);
  assert.notEqual(parents[0].id,parents[1].id);
  assert.equal(parents[0].locateText,'候'.repeat(80));
  assert.equal(parents[0].lastUserInput,undefined);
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
test('实际 SessionStart 不启动 daemon；子代理不发提示，也不能独立调用派单和资料工具',async t=>{
  const dir=tmp(t), start={conversationId:id,hookEventName:'SessionStart',cwd:process.cwd()};
  const result=spawnSync(process.execPath,[path.resolve(__dirname,'../host/hook.cjs')],{
    input:JSON.stringify(start),encoding:'utf8',timeout:5000,windowsHide:true,env:{...process.env,SUMMON_HUD_HOME:dir}});
  assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),{});
  assert.deepEqual(fs.readdirSync(dir),[]);
  for (const child of [{parentConversationId:randomUUID(),agentName:'self'}, {nestingDepth:1}, {depth:2}]) {
    assert.deepEqual(await handle({...start,...child},{call:()=>assert.fail('子代理不发提示')}),{});
    for (const [name,args] of [['codex_dispatch',{prompt:'任务'}],['codex_context_publish',{title:'资料',content:'正文'}]]) {
      const result=await handle({...pre(direct(name),args),...child},{dir});
      assert.equal(result.decision,'deny');assert.match(result.reason,/子代理.*父会话/);
    }
    const args={}, hook={...pre(direct(PANEL),args),...child};
    const {overwrite}=await handle(hook,{dir});
    const {parent}=verify(PANEL,overwrite,dir);
    assert.equal(parent.parentConversationId,child.parentConversationId);
    assert.equal(parent.nestingDepth,child.nestingDepth ?? child.depth);
    const {invoke}=createServer({dir,call:()=>assert.fail('面板链接不访问 IPC')});
    assert.equal((await invoke(PANEL,overwrite)).structuredContent.parentId,id);
  }
});
test('Hook 合并 stdin 字节，保留跨块的中文和 Emoji',async t=>{
  const dir=tmp(t),args={prompt:'中文🙂继续'}, expected=pre(direct('codex_dispatch'),args);
  const bytes=Buffer.from(JSON.stringify(expected));
  // 强制在三字节汉字和四字节 Emoji 内部分块，避免依赖管道的实际分块时机。
  const zh=bytes.indexOf('中'), emoji=bytes.indexOf('🙂');
  const input=await readInput([
    bytes.subarray(0,zh).toString('utf8'),bytes.subarray(zh,zh+1),
    bytes.subarray(zh+1,emoji+2),bytes.subarray(emoji+2)
  ]);
  assert.deepEqual(input,expected);
  const {overwrite}=await handle(input,{dir});
  assert.equal(verify('codex_dispatch',{...args,...overwrite},dir).parent.id,id);
});
test('lazy 包装只识别本插件；其他工具保持原宿主权限',async t=>{
  const dir=tmp(t),payload={taskId:'abc'};
  const lazy=(server,tool)=>pre('call_mcp_tool',{ServerName:server,ToolName:tool,Arguments:JSON.stringify(payload)});
  const {overwrite:{Arguments}}=await handle(lazy('summon-hud_desk','codex_status'),{dir});
  assert.equal(verify('codex_status',JSON.parse(Arguments),dir).parent.id,id);
  assert.deepEqual(await handle(lazy('unrelated_desk',PANEL),{dir}),{decision:'allow'});
  assert.equal((await handle(pre('read_resource',{ServerName:'summon-hud_desk',Uri:oldResourceUri}),{dir})).decision,'allow');
  assert.equal((await handle(pre('read_resource',{ServerName:'unrelated',Uri:oldResourceUri}),{dir})).decision,'allow');
});

test('协作工具要求验签并固定父会话；等待保留单任务和多任务结果',async t=>{
  const dir=tmp(t), calls=[];
  const timeout={wakeReason:'timeout_checkin',timedOut:true,triggeredTaskId:null,tasks:[{id:'a'},{id:'b'}]};
  const {invoke}=createServer({dir,call:async(a,p,o)=>{
    if(a==='registerParent')return {id,title:'宿主标题',titleSource:'antigravity'};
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
  const meta={parentId:id,parentTitle:'宿主标题',parentTitleSource:'antigravity'};
  assert.deepEqual(await signed('codex_context_list',{ids:['note'],key:'contract',full:true}),{...meta,items:[{id:'note'}]});
  assert.deepEqual(calls.pop(),['listContext',{ids:['note'],key:'contract',full:true,parentId:id},undefined]);
  const single=await signed('codex_wait',{taskId:'a',mode:'change',since:2,timeoutMs:0});
  assert.equal(single.wakeReason,'changed');assert.equal(single.timedOut,false);assert.equal(single.revision,3);
  assert.deepEqual(calls.pop(),['wait',{taskId:'a',mode:'change',since:2,timeoutMs:0,parentId:id},{timeoutMs:0,signal:undefined}]);
  assert.deepEqual(await signed('codex_wait',{taskIds:['a','b'],mode:'actionable',timeoutMs:60000}),{...timeout,...meta});
  assert.deepEqual(calls.pop(),['wait',{taskIds:['a','b'],mode:'actionable',timeoutMs:60000,parentId:id},{timeoutMs:60000,signal:undefined}]);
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
  assert.match(toolDefs.find(tool=>tool.name==='codex_dispatch').description,/省略 permission.*继承.*workMode: "read".*不占写锁.*permission: "read-only"/);
  for (const name of ['codex_dispatch','codex_reply','codex_review'])
    assert.deepEqual(schemas[name].properties.workMode.enum,['read','write']);
  for (const name of ['codex_dispatch','codex_reply','codex_steer','codex_review']) {
    assert.equal(schemas[name].properties.attachmentIds.maxItems,10);
    const {attachments}=schemas[name].properties;
    assert.equal(attachments.type,'array');
    assert.equal(attachments.maxItems,10);
    assert.deepEqual(attachments.items,{type:'string',pattern:'\\S',maxLength:32767});
    assert.match(toolDefs.find(tool=>tool.name===name).description,/attachments/);
  }
  for (const [name,key] of [['codex_dispatch','prompt'],['codex_steer','text']]) {
    assert.deepEqual(schemas[name].anyOf.map(x=>x.required),[[key],['attachmentIds'],['attachments']]);
    assert.equal(schemas[name].anyOf[2].properties.attachments.minItems,1);
    assert.ok(!schemas[name].required.includes(key));
  }
  const approve=schemas.codex_review.anyOf.find(branch=>branch.properties.decision.enum.includes('approve'));
  for(const key of ['attachmentIds','attachments']) assert.ok(approve.not.anyOf.some(x=>x.required.includes(key)));
  for (const key of ['dependsOn','contextIds','fromTaskIds']) assert.equal(dispatch[key].items.type,'string');
  assert.equal(dispatch.publishKey.type,'string');assert.equal(dispatch.sharedContextEnabled.type,'boolean');
  const wait=schemas.codex_wait;
  assert.deepEqual(wait.properties.mode.enum,['actionable','change']);
  assert.equal(wait.properties.timeoutMs.maximum,60000);
  assert.deepEqual(wait.anyOf.map(x=>x.required),[['taskId'],['taskIds']]);
  assert.deepEqual(Object.keys(schemas).sort(),Object.keys(tools).sort());
});
// 走真实 Hook 签名与 MCP 调度，覆盖新工具的回执边界和返工等待命令。
test('能力、纠偏、证据原样返回；验收绑定父会话，仅返工返回后台命令',async t=>{
  const dir=tmp(t),calls=[];
  const raw={capabilities:{models:[{id:'m',efforts:['persistent']}],settings:{serviceTier:''}},
    agentDispatch:{taskId:'t',status:'queued'},agentReply:{id:'t',status:'running'},
    agentSteer:{deliveryStatus:'unknown',eventId:'e'},inspect:{files:[],diff:'<raw>',nextDiffOffset:42}};
  const {invoke}=createServer({dir,call:async(a,p)=>{
    calls.push([a,p]);
    if(a==='agentReview')return {taskId:'t',status:p.decision==='approve'?'completed':'queued',publishStatus:{ok:false,error:'原因'}};
    return raw[a];
  }});
  const change={permission:'workspace-write',workMode:'write',model:'m',effort:'persistent',serviceTier:'ultrafast',writePaths:['ui']};
  const signed=async(name,action,args)=>{
    const schema=toolDefs.find(d=>d.name===name).inputSchema;
    assert.equal(schema.additionalProperties,false);
    for(const key of Object.keys(args))assert.ok(schema.properties[key],key);
    const {overwrite}=await handle(pre(direct(name),args),{dir});
    const {parentId,parentTitle,parentTitleSource,...result}=JSON.parse((await invoke(name,{...args,...overwrite})).content[0].text);
    assert.deepEqual([parentId,parentTitle,parentTitleSource],[id,'反重力会话 · '+id.slice(0,8),'fallback']);
    const [[reg,binding],actual]=calls.splice(0);
    assert.equal(reg,'registerParent');assert.equal(binding.id,id);
    if(action==='capabilities')assert.equal(binding.writes,false);
    assert.deepEqual(actual,[action,{...args,parentId:id}]);
    return result;
  };
  assert.deepEqual(await signed('codex_capabilities','capabilities',{force:true}),raw.capabilities);
  assert.deepEqual(await signed('codex_steer','agentSteer',{taskId:'t',turnId:'r',text:'纠偏'}),raw.agentSteer);
  const attachments=[path.join(dir,'.user_uploaded','截图 #1.png'),'参考资料/说明.md'];
  await signed('codex_dispatch','agentDispatch',{attachments});
  await signed('codex_steer','agentSteer',{taskId:'t',attachments});
  await signed('codex_reply','agentReply',{taskId:'t',requestId:2,attachments});
  await signed('codex_reply','agentReply',{taskId:'t',text:'继续',attachments});
  assert.deepEqual(await signed('codex_inspect','inspect',{taskId:'t',turnNumber:2,pathFilter:'a',includeDiff:true,
    diffOffset:3,diffLimit:10,messageOffset:1,messageLimit:2}),raw.inspect);
  const review={taskId:'t',expectedTurnNumber:2};
  const ok=await signed('codex_review','agentReview',{...review,decision:'approve',note:'通过'});
  assert.equal(ok.watchCommand,undefined);assert.equal(ok.publishStatus.error,'原因');
  for(const extra of [{attachments},{attachmentIds:['uploaded']}]) {
    const args={...review,decision:'approve',...extra};
    const {overwrite}=await handle(pre(direct('codex_review'),args),{dir});
    await assert.rejects(invoke('codex_review',{...args,...overwrite}),/不能携带附件/);
    assert.deepEqual(calls,[]);
  }
  const retry=await signed('codex_review','agentReview',{...review,decision:'reject',feedback:'修复',attachments,attachmentIds:['uploaded'],...change});
  assert.ok(retry.watchCommand.endsWith('--task t --parent '+id));
  for(const name of ['codex_dispatch','codex_reply']){
    const schema=toolDefs.find(d=>d.name===name).inputSchema;
    for(const key of Object.keys(change))assert.ok(schema.properties[key]);
    if(name==='codex_dispatch')assert.equal(schema.properties.requireReview.type,'boolean');
  }
  for(const tool of toolDefs)assert.equal(require('../host/plugin/mcp_config.json').mcpServers.desk.tools[tool.name].eager,true);
});

test('默认报告只看本轮，纠偏不分轮；失败不借用旧结果，历史仍可显式读',()=>{
  const meta={model:'m',actualModel:'a',effort:'max',actualEffort:'ultra',serviceTier:'',actualServiceTier:'priority',
    goal:{tokenBudget:null},permission:'read-only',actualPermission:null,turnNumber:2,requireReview:true,reviewStatus:'pending',
    approvedTurnNumber:null,deliverableTurn:null,cwd:'p',writePaths:[],waitingReason:null,blockedByTaskIds:[],
    artifactSummary:{commandCount:2},publishStatus:null};
  const events=[{id:'old',kind:'message',text:'旧结果'},{kind:'user',title:'继续任务',subtype:'review_rejected'},
    {kind:'error',text:'新失败'}];
  const t={id:'t',...meta,events};
  const r=report(t,{});
  assert.deepEqual(r.events,[events.at(-1)]);
  for(const [key,value] of Object.entries(meta))assert.deepEqual(r[key],value);
  assert.equal(report(t,{eventId:'old'}).text,'旧结果');
  events.push({id:'new',kind:'message',text:'新消息'},{kind:'user',title:'实时纠偏',subtype:'steer'},...Array(11).fill({kind:'tool'}));
  assert.equal(report(t,{}).events[0].id,'new');
});

test('长 Codex 结果可按事件续读，不仅保留首段',()=>{
  const all='候'.repeat(22000);const task={id:'t',events:[{id:'e',kind:'message',text:all}]};
  const brief=report(task,{});const page=report(task,brief.events[0].moreText);
  assert.equal(page.nextOffset,null);assert.equal(brief.events[0].text+page.text,all);
});
test('预览和分页都不会拆开 Emoji，游标可无损拼回原文',()=>{
  // 在第 6000 和续读后第 18000 个码元处各放一个 Emoji 的高代理项。
  const prefix='候'.repeat(5999), body='🙂'+'字'.repeat(17997), tail='🚀结束';
  const task={id:'t',events:[{id:'e',kind:'message',text:prefix+body+tail}]};
  const [brief]=report(task,{}).events;
  assert.equal(brief.text,prefix);
  assert.equal(brief.moreText.offset,5999);
  const page=report(task,brief.moreText);
  assert.equal(page.text,body);
  assert.equal(page.nextOffset,23998);
  const last=report(task,{eventId:page.eventId,offset:page.nextOffset});
  assert.equal(last.text,tail);
  assert.equal(last.nextOffset,null);
  assert.equal(brief.text+page.text+last.text,task.events[0].text);
});

// 通过真实 stdin/stdout 握手，验证支持 MCP Apps 的宿主也不会发现旧资源。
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
  assert.equal(init.serverInfo.version,version);
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  return Object.assign(request,{home,init,cancelLast(){
    // 已取消的 MCP 调用不再期望回包。
    pending.get(id).resolve();
    pending.delete(id);
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:id,reason:'测试取消'}})+'\n');
  }});
}
test('MCP 对支持 UI 的客户端也只公布面板链接，不支持资源枚举或读取',{timeout:12000},async t=>{
  const send=await session(t,{extensions:{'io.modelcontextprotocol/ui':{},'com.google.antigravity/ui':{entrypoints:['aux_pane','global']}}});
  const {tools}=await send('tools/list');const panel=tools.find(x=>x.name===PANEL);
  assert.deepEqual(send.init.capabilities,{tools:{}});
  assert.doesNotMatch(JSON.stringify(tools),/"(?:resourceUri|com\.google\.antigravity\/ui)":/);
  assert.equal(panel.title,'agy召唤符');
  assert.ok(!tools.some(t=>t.name==='summon_panel_action'));
  await assert.rejects(send('resources/list'),/Method not found/i);
  await assert.rejects(send('resources/read',{uri:oldResourceUri}),/Method not found/i);
  const result=await send('tools/call',{name:PANEL,arguments:{}});
  assert.deepEqual(result,{content:[{type:'text',text:panelText}]});
  assert.deepEqual(fs.readdirSync(send.home),[]);
});
test('非界面客户端可用宿主绑定打开链接，不登记空父会话',async t=>{
  const send=await session(t,{});
  const h=pre(direct(PANEL),{});
  const hostBinding=issue(h,PANEL,{},send.home);
  const before=fs.readdirSync(send.home);
  assert.deepEqual(await send('tools/call',{name:PANEL,arguments:{hostBinding}}),
    {content:[{type:'text',text:panelText}],structuredContent:{parentId:id}});
  assert.deepEqual(fs.readdirSync(send.home),before);
  assert.equal((await send('tools/call',{name:PANEL,arguments:{hostBinding:'invalid'}})).isError,true);
});

test('真实 MCP 取消通知跨 IPC 关闭连接并释放 Desk 长等监听',{timeout:12000},async t=>{
  const send=await session(t,{}), active=new Set(), sockets=new Set();
  const {serveSocket}=require('../src/daemon.cjs');
  const {Desk}=require('../src/desk.cjs');
  const ipc=spawnSync(process.execPath,['-p','JSON.stringify(require("./src/ipc.cjs"))'],{
    cwd:path.join(__dirname,'..'),env:{...process.env,SUMMON_HUD_HOME:send.home},encoding:'utf8',windowsHide:true});
  assert.equal(ipc.status,0,ipc.stderr);
  const {endpoint,ticket}=JSON.parse(ipc.stdout), key='fixture-key';
  fs.writeFileSync(ticket,key);
  const task={id:'running',parentId:id,status:'running',revision:1};
  const desk=Object.assign(new EventEmitter(),{task:()=>task,lifetime:new AbortController(),
    call(action,payload,{signal}) {
      if (action==='registerParent') return;
      assert.equal(action,'wait');
      const wait=Desk.prototype.wait.call(this,payload,signal);
      this.emit('waiting');
      return wait.finally(()=>this.emit('released'));
    }});
  let waitSocket;
  const server=net.createServer(socket=>{
    sockets.add(socket);
    socket.once('close',()=>sockets.delete(socket));
    serveSocket(socket,{desk:{call(action,...args){
      if (action==='wait') waitSocket=socket;
      return desk.call(action,...args);
    }},key,active,touch(){},isEnding:()=>false});
  });
  server.listen(endpoint);
  await once(server,'listening');
  try {
    const args={taskId:task.id,mode:'actionable',timeoutMs:60000};
    const hostBinding=issue(pre(direct('codex_wait'),args),'codex_wait',args,send.home);
    const waiting=once(desk,'waiting',{signal:t.signal});
    const call=send('tools/call',{name:'codex_wait',arguments:{...args,hostBinding}});
    await Promise.race([waiting,call]);
    assert.equal(desk.listenerCount('change'),1);
    assert.equal(active.has(waitSocket),true);
    const released=once(desk,'released',{signal:t.signal});
    send.cancelLast();
    await released;
    assert.equal(desk.listenerCount('change'),0);
    assert.equal(active.has(waitSocket),false);
    assert.equal(task.status,'running');
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve=>server.close(resolve));
  }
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

test('离线暂存安装能加载发布产物；缺少 Sidecar 或残留外部脚本会拒绝升级',async t=>{
  const home=process.env.SUMMON_HUD_HOME;
  process.env.SUMMON_HUD_HOME=tmp(t);
  t.after(()=>{if(home===undefined)delete process.env.SUMMON_HUD_HOME;else process.env.SUMMON_HUD_HOME=home;});
  const installed=await install({config:tmp(t),stop:()=>assert.fail('首装不用停服务')});
  const stage=installed.path;
  const file=name=>path.join(stage,name);
  assert.equal(installed.installed,true);
  assert.ok(fs.existsSync(file('host/wait.cjs')));
  for (const excluded of ['docs','test','node_modules','host/launcher.html','host/resource.cjs','host/bridge.mjs',
    'host/dist/bridge.js','host/dist/bridge.js.licenses.txt'])
    assert.equal(fs.existsSync(file(excluded)),false,excluded);
  assert.deepEqual(fs.readdirSync(stage,{recursive:true}).filter(name=>/\.md$/i.test(name))
    .map(name=>name.split(path.sep).join('/')),['skills/summon-codex/SKILL.md']);
  assert.equal(JSON.parse(fs.readFileSync(file('.install-meta.json'))).version,version);
  assert.equal(JSON.parse(fs.readFileSync(file('sidecars/panel/sidecar.json'),'utf8')).command,process.execPath);
  // 从安装后的两层目录导入，验证 client、白名单和 UI 路径不是只在源码布局有效。
  const {createSidecarHandlers}=await import(require('node:url').pathToFileURL(file('sidecars/panel/main.mjs')).href);
  const asset=await createSidecarHandlers()({method:'GET',url:'/bridge.js',headers:{host:'localhost'}});
  assert.equal(asset.status,200);assert.match(asset.body,/mode:'sidecar'/);
  const index=file('ui/index.html'), html=fs.readFileSync(index,'utf8');
  fs.writeFileSync(index,html.replace(/\/components\.js|\/app\.js/g,src=>src==='/components.js'?'/app.js':'/components.js'));
  assert.throws(()=>verifyStage(stage),/面板资源不完整/);
  fs.writeFileSync(index,html.replace('</head>','<script src="https://example.invalid/external.js"></script></head>'));
  assert.throws(()=>verifyStage(stage),/只能引用本地脚本/);
  fs.writeFileSync(index,html);
  for (const name of ['src/media.cjs','ui/components.js','ui/app.js','ui/assets/wechat-reward.jpg','sidecars/panel/sidecar-bridge.js']) {
    const bytes=fs.readFileSync(file(name));
    fs.unlinkSync(file(name));
    assert.throws(()=>verifyStage(stage),new RegExp(path.basename(name)));
    fs.writeFileSync(file(name),bytes);
  }
  const manifestFile=file('sidecars/panel/sidecar.json'), manifest=fs.readFileSync(manifestFile,'utf8');
  const parsed=JSON.parse(manifest);
  parsed.ui_config.views[1]={path:'/workspace',entrypoint:'SIDECAR_UI_ENTRYPOINT_SIDEBAR',title:'agy召唤符'};
  fs.writeFileSync(manifestFile,JSON.stringify(parsed));
  assert.throws(()=>verifyStage(stage),/只注册一个/);
  fs.writeFileSync(manifestFile,manifest);
  const panel=require(file('host/server.cjs')).toolDefs.find(t=>t.name===PANEL);
  for (const meta of [{ui:{resourceUri:oldResourceUri}},{'com.google.antigravity/ui':{}}]) {
    panel._meta=meta;
    assert.throws(()=>verifyStage(stage),/不得声明界面资源或入口/);
  }
  delete panel._meta;
  const components=file('ui/components.js'), js=fs.readFileSync(components);
  fs.writeFileSync(components,'const =');
  assert.throws(()=>verifyStage(stage),SyntaxError);
  fs.writeFileSync(components,js);
  const reward=file('ui/assets/wechat-reward.jpg');
  fs.writeFileSync(reward,Buffer.from([0xff,0xd8,0,0]));
  assert.throws(()=>verifyStage(stage),/完整的 JPEG/);
});

test('每个模型接口均携带签名会话的标题和来源；状态分页保留报告与工作范围，不转发连接提示',async t=>{
  const dir=tmp(t), meta={parentId:id,parentTitle:'最新标题',parentTitleSource:'antigravity'};
  const scope={workMode:'read',scopeMode:'none',effectiveWritePaths:[],reports:[{id:'r'}],workspacePeers:[{anonymousId:'peer-1'}]};
  const {invoke}=createServer({dir,call:async action=>{
    if(action==='registerParent')return {id,title:meta.parentTitle,titleSource:meta.parentTitleSource,
      lsHint:{lsAddress:'private-address',csrfToken:'private-hint'}};
    if(action==='listContext')return [];
    return {id:'t',...scope,events:[{id:'e',kind:'message',text:'结果'}]};
  }});
  for(const {name} of toolDefs.filter(d=>d.name.startsWith('codex_'))){
    const args=name==='codex_status'?{taskId:'t',eventId:'e'}:name==='codex_dispatch'?
      {attachmentIds:['file'],workMode:'read'}:{taskId:'t'};
    const hostBinding=issue(pre(direct(name),args),name,args,dir);
    const raw=(await invoke(name,{...args,hostBinding})).content[0].text;
    assert.doesNotMatch(raw,/private-address|private-hint|lsHint/);
    const parsed=JSON.parse(raw);
    for(const [k,v] of Object.entries(meta))assert.equal(parsed[k],v,name);
    if(['codex_dispatch','codex_status','codex_wait','codex_capabilities'].includes(name))
      for(const [k,v] of Object.entries(scope))assert.deepEqual(parsed[k],v,name);
  }
});
