'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CodexClient } = require('../src/codex.cjs');

// 使用真实协议形状但不启动模型，覆盖最容易串线的地方：两个方向的请求编号、
// 问题归属、答复数据形状、断线和用户配置。在线运行单列在 codex-live.cjs。
function wire() {
  const client = new CodexClient(), output = [], events = [];
  client.owned.add('a');
  client.owned.add('b');
  client._write = data => output.push(JSON.parse(JSON.stringify(data)));
  client.on('event', e => events.push(e));
  const server = (method, params, id) => client._receive({ id, method, params });
  return { client, output, events, server };
}

test('异常 JSON 形状不会中断另一条线程；坏请求收到错误而不是进入任务状态',()=>{
  const {client,output,events,server}=wire(), diagnostics=[];
  client.on('diagnostic',s=>diagnostics.push(s));
  client._receive(null);
  server('item/completed',{threadId:'a'});
  server('item/completed',{threadId:'a',item:{id:'f',type:'fileChange',changes:[null]}});
  server('thread/tokenUsage/updated',{threadId:'a',tokenUsage:{last:null}});
  server('turn/completed',{threadId:'a',turnId:'t',turn:null});
  server('turn/plan/updated',{threadId:'a',plan:[null]});
  server('item/tool/requestUserInput',{threadId:'a',questions:[null]},5);
  server('mcpServer/elicitation/request',{threadId:'a',mode:'form',requestedSchema:{properties:{x:null}}},6);
  assert.equal(diagnostics.length,6);
  assert.deepEqual(output.map(x=>x.id),[5,6]);
  assert.ok(output.every(x=>x.error));
  assert.equal(client.questions.size,0);
  assert.equal(events.length,0);
  server('item/completed',{threadId:'b',turnId:'t',item:{id:'m',type:'agentMessage',text:'照常工作'}});
  assert.deepEqual(events.map(e=>[e.threadId,e.text]),[['b','照常工作']]);
});

test('服务端请求与客户端 RPC 可以使用相同的 ID；问题只能由自己的线程回答一次', async () => {
  const { client, output, events, server } = wire();
  const rpc = client._rpc('model/list', {});
  server('item/tool/call', { threadId: 'a', turnId: 't', tool: 'summon_ask_parent', arguments: { question: '选哪一个？', options: ['甲','乙'] } }, 1);
  assert.equal(events[0].kind, 'question');
  await assert.rejects(client.answer('b', '1', '甲'), /不属于/);
  await client.answer('a', '1', '乙');
  assert.deepEqual(output[1], { id: 1, result: { success: true, contentItems: [{ type: 'inputText', text: '乙' }] } });
  await assert.rejects(client.answer('a', '1', '重复'), /过期/);
  client._receive({ id: 1, result: { data: [] } });
  assert.deepEqual(await rpc, { data: [] });
});

test('原生多题各收各的答案；已由服务端解决的问题不再接收回复', async () => {
  const { client, output, server, events } = wire();
  const p = { threadId: 'a', turnId: 't', questions: [
    { id:'x', question:'地区？', options:null }, { id:'y', question:'语言？', options:[{label:'中文'}] }
  ] };
  server('item/tool/requestUserInput', p, 3);
  assert.deepEqual(events[0].questions[1], { id: 'y', text: '语言？', options: ['中文'] });
  await assert.rejects(client.answer('a', '3', '模糊输入'), /分别回答/);
  await client.answer('a','3','',{ x: ['香港'], y: ['中文'] });
  assert.deepEqual(output[0].result.answers, { x:{answers:['香港']}, y:{answers:['中文']} });
  server('item/tool/requestUserInput', p, 4);
  server('serverRequest/resolved', {threadId:'a', requestId:4});
  assert.equal(events.at(-1).type,'questionResolved');
  await assert.rejects(client.answer('a', '4', '迟到'), /过期/);
});

test('敏感输入不进入历史；人工审批只接受服务端允许的当次结果', async () => {
  const { client, output, server, events } = wire();
  server('item/tool/requestUserInput', { threadId:'a', questions:[{id:'p', isSecret:true}] }, 5);
  assert.equal(events.length, 0);
  assert.match(output.at(-1).error.message, /Secret/);
  server('item/commandExecution/requestApproval', {threadId:'a',command:'fixture',availableDecisions:['decline','cancel']},6);
  assert.equal(events[0].kind,'approval');
  assert.deepEqual(events[0].options,['decline']);
  await assert.rejects(client.answer('a',6,'accept'), /决定/);
  await client.answer('a',6,'decline');
  assert.deepEqual(output.at(-1),{id:6,result:{decision:'decline'}});
  server('item/permissions/requestApproval',{threadId:'a',permissions:{network:{enabled:true},fileSystem:null}},7);
  await client.answer('a',7,'accept');
  assert.deepEqual(output.at(-1).result,{permissions:{network:{enabled:true}},scope:'turn'});
});

test('连接器标准表单只交本人填写；返回类型与可选项符合协议', async () => {
  const { client, output, server, events } = wire();
  const schema = {type:'object',required:['count','choice'],properties:{
    count:{type:'integer',minimum:1},choice:{type:'string',enum:['日','月']},optional:{type:'string'}
  }};
  server('mcpServer/elicitation/request',{mode:'form',threadId:'a',serverName:'demo',message:'确认信息',requestedSchema:schema},9);
  assert.ok(events.at(-1).humanOnly);
  await assert.rejects(client.answer('a',9,'',{count:['0'],choice:['日']}),/范围/);
  await client.answer('a',9,'',{count:['2'],choice:['月']});
  assert.deepEqual(output.at(-1).result,{action:'accept',content:{count:2,choice:'月'},_meta:null});
});

test('上下文取最后一次模型调用；额度按分钟区分且合并稀疏更新', async () => {
  const { client, server, events } = wire();
  client.connect = async () => {};
  // 单周套餐槽位是 primary；秒和毫秒两种重置时间须得到同一单位。
  client._rpc = async () => ({rateLimitResetCredits:{availableCount:'2'},rateLimits:{
    limitId:'codex',planType:'prolite',ordinaryUsageAllowed:false,
    primary:{windowDurationMins:10080,usedPercent:17,resetsAt:9}}});
  const first = await client.limits();
  assert.deepEqual(first.weekly,{usedPercent:17,remainingPercent:83,resetsAt:9000,windowDurationMins:10080,slot:'primary'});
  assert.equal(first.fiveHour,null);
  assert.equal(first.planType,'prolite');
  assert.equal(first.resetCreditsCount,2);
  server('account/rateLimits/updated',{rateLimits:{limitId:'another',primary:{windowDurationMins:300,usedPercent:99}}});
  assert.equal(events.length,0);
  server('account/rateLimits/updated',{rateLimits:{limitId:null,planType:'other'}});
  assert.equal(events.pop().type,'limitsStale');
  assert.deepEqual(client.lastLimits,first);
  server('account/rateLimits/updated',{rateLimits:{limitId:'codex',planType:null,ordinaryUsageAllowed:null,primary:{usedPercent:12.34,resetsAt:null}}});
  const patch = events.at(-1).limits;
  assert.deepEqual(patch.weekly,{...first.weekly,usedPercent:12.34,remainingPercent:87.7});
  assert.equal(patch.planType,'prolite'); assert.equal(patch.ordinaryUsageAllowed,false);
  client._rpc = async () => ({rateLimits:{limitId:'codex',planType:'plus',primary:{windowDurationMins:300,usedPercent:-0.5,resetsAt:1700000000000},secondary:{windowDurationMins:10080,usedPercent:101}}});
  const plus = await client.limits();
  assert.equal(plus.fiveHour.remainingPercent,100); assert.equal(plus.fiveHour.usedPercent,-0.5);
  assert.equal(plus.fiveHour.resetsAt,1700000000000); assert.equal(plus.weekly.remainingPercent,0);
  server('account/rateLimits/updated',{rateLimits:{limitId:'codex',secondary:{windowDurationMins:60,usedPercent:3}}});
  assert.equal(events.at(-1).limits.extraWindows[0].remainingPercent,97);
  server('thread/tokenUsage/updated',{threadId:'a',turnId:'t',tokenUsage:{last:{totalTokens:11},total:{totalTokens:49},modelContextWindow:99}});
  assert.deepEqual([events.at(-1).used,events.at(-1).total,events.at(-1).window],[11,49,99]);
});

test('工具事件保持线程和项目标识，保留耗时，不输出隐式原始推理', () => {
  const { server, events } = wire();
  const p = {threadId:'a',turnId:'t',item:{id:'i',type:'commandExecution',command:'echo fixture',durationMs:8,aggregatedOutput:'fixture',status:'completed'}};
  server('item/completed',p);
  assert.equal(events[0].itemId,'i');
  assert.equal(events[0].durationMs,8);
  assert.equal(events[0].text,'fixture');
  server('item/reasoning/textDelta',{threadId:'a',turnId:'t',itemId:'i',delta:'raw'});
  server('item/completed',{...p,threadId:'elsewhere'});
  assert.equal(events.length,1);
});

test('进展、思考摘要、压缩上下文都有稳定子类型，并保留旧标题', () => {
  const {server,events} = wire(), p = {threadId:'a',turnId:'t'};
  for (const item of [
    {id:'c',type:'agentMessage',phase:'commentary',text:'进度'},
    {id:'r',type:'reasoning',summary:['摘要']},
    {id:'x',type:'contextCompaction'},
    {id:'m',type:'agentMessage',phase:'final_answer',text:'结果'},
  ]) server('item/completed',{...p,item});
  assert.deepEqual(events.map(e=>[e.kind,e.subtype,e.title]),[
    ['progress','commentary','进展'],['progress','reasoning','思考摘要'],
    ['progress','compaction','压缩上下文'],['message',undefined,'Codex'],
  ]);
  server('item/reasoning/summaryTextDelta',{...p,itemId:'r',delta:'流式摘要'});
  assert.equal(events.at(-1).subtype,'reasoning');
});

test('续聊等待退订结束；仅首次注册反问工具，权限与强度分别送入正确请求', async () => {
  const { client, server } = wire();
  client.connect = async () => {};
  const calls = [];
  let release;
  client._rpc = async (method,p) => {
    calls.push({method,p});
    if(method==='thread/unsubscribe') return new Promise(r=>{release=r;});
    return method==='turn/start' ? {turn:{id:'t'}} : {thread:{id:'a'},model:'m'};
  };
  await client.open({cwd:process.cwd()});
  assert.equal(calls[0].p.sandbox,'danger-full-access');
  assert.equal(calls[0].p.dynamicTools[0].name,'summon_ask_parent');
  const launched = client.turn('a','分析',{effort:'high'});
  let ready = false;
  launched.then(()=>{ready=true;});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ready,false);
  server('turn/started',{threadId:'a',turn:{id:'t',status:'inProgress'}});
  await launched;
  assert.equal(calls[1].p.effort,'high');
  server('turn/completed',{threadId:'a',turn:{id:'t',status:'completed'}});
  const next = client.open({threadId:'a',cwd:process.cwd(),permission:'read-only'});
  await Promise.resolve();
  assert.equal(calls.at(-1).method,'thread/unsubscribe');
  release({status:'unsubscribed'}); await next;
  assert.equal(calls.at(-1).method,'thread/resume');
  assert.equal(calls.at(-1).p.sandbox,'read-only');
  assert.equal(calls.at(-1).p.dynamicTools,undefined);
  await assert.rejects(client.open({cwd:'.',permission:'bad'}),/权限/);
});

test('turn/start 明确拒绝会退订该线程，不影响其他线程', async () => {
  const {client,output} = wire();
  client.contextHandlers.set('a',()=>[]);
  const turn = client.turn('a','运行任务');
  // 走实际 RPC 应答分支，与超时等本地错误区分。
  client._receive({id:output[0].id,error:{code:-32602,message:'启动被拒绝'}});
  await assert.rejects(turn,/启动被拒绝/);
  assert.equal(client.starting.has('a'),false);
  assert.deepEqual([...client.owned],['b']);
  assert.equal(client.contextHandlers.has('a'),false);
  const {id,method,params} = output.at(-1);
  assert.deepEqual({method,params},{method:'thread/unsubscribe',params:{threadId:'a'}});
  client._receive({id,result:{}});
  await client.releasing.get('a');
});

test('turn/start 应答超时不会退订，迟到的启动通知仍交付真实轮次', async ctx => {
  const {client,output,events,server} = wire();
  ctx.mock.timers.enable({apis:['setTimeout']});
  const turn = client.turn('a','运行任务');
  // RPC 应答丢失：本地超时不等于服务端没接单。
  ctx.mock.timers.tick(90000);
  await Promise.resolve();
  assert.equal(client.starting.has('a'),true);
  server('turn/started',{threadId:'a',turn:{id:'t'}});
  assert.deepEqual(await turn,{turnId:'t'});
  assert.equal(client.starting.has('a'),false);
  assert.equal(client.owned.has('a'),true);
  assert.equal(output.length,1);
  server('turn/completed',{threadId:'a',turn:{id:'t',status:'completed'}});
  assert.equal(events.at(-1).type,'done');
  assert.equal(client.owned.has('a'),false);
  assert.equal(output.at(-1).method,'thread/unsubscribe');
  client._receive({id:output.at(-1).id,result:{}});
  await client.releasing.get('a');
});

// 显式环境覆盖优先，但不存在的旧安装路径不能挡住调用方指定的后备入口。
test('二进制覆盖与路径诊断对应实际安装文件', async t=>{
  const {findBinary,binaryDetails}=require('../src/codex.cjs');
  const before=process.env.SUMMON_CODEX_BINARY;
  t.after(()=>{if(before===undefined)delete process.env.SUMMON_CODEX_BINARY;else process.env.SUMMON_CODEX_BINARY=before;});
  process.env.SUMMON_CODEX_BINARY=process.execPath;
  assert.equal(await findBinary('fallback'),process.execPath);
  assert.equal((await binaryDetails(process.execPath)).path, await require('node:fs/promises').realpath(process.execPath));
  process.env.SUMMON_CODEX_BINARY=process.execPath+'.missing';
  await assert.rejects(findBinary('fallback'),/SUMMON_CODEX_BINARY.*missing/);
});

test('协作工具仅按需注册，立即应答并沿用线程归属；原始输入和资料分开', async () => {
  const {client,server,output,events} = wire();
  client.connect = async () => {};
  const requests = [];
  client._rpc = async (method,p) => {
    requests.push({method,p});
    return method === 'turn/start' ? {turn:{id:'turn'}} : {thread:{id:'a'},model:'mock'};
  };
  const seen = [];
  await client.open({cwd:process.cwd(),contextTool:(name,args) => { seen.push([name,args]); return [{title:'本父资料'}]; }});
  assert.deepEqual(requests[0].p.dynamicTools.map(t => t.name),['summon_ask_parent','summon_read_context','summon_publish_note']);
  const publish = requests[0].p.dynamicTools.find(t => t.name === 'summon_publish_note');
  assert.equal(publish.inputSchema.properties.content.maxLength,12000);
  const turn = client.turn('a','  原文\n',{sharedContext:'任务 A：接口 v2'});
  server('turn/started',{threadId:'a',turn:{id:'turn'}});
  await turn;
  assert.equal(requests[1].p.input[0].text,'  原文\n');
  assert.match(requests[1].p.additionalContext['antigravity-summon:shared-context'].value,/任务 A/);
  server('item/tool/call',{threadId:'a',tool:'summon_read_context',arguments:{key:'api'}},10);
  server('item/tool/call',{threadId:'b',tool:'summon_publish_note',arguments:{title:'未启用'}},11);
  server('item/tool/call',{threadId:'external',tool:'summon_read_context',arguments:{}},12);
  assert.deepEqual(seen,[['summon_read_context',{key:'api'}]]);
  assert.equal(output[0].result.success,true);
  assert.deepEqual(JSON.parse(output[0].result.contentItems[0].text),[{title:'本父资料'}]);
  assert.match(output[1].error.message,/not enabled/);
  assert.match(output[2].error.message,/does not own/);
  assert.equal(events.length,0);
  assert.equal(client.questions.size,0);
  await client.releaseThread('a');
  assert.equal(client.contextHandlers.has('a'),false);
});

// 对端仅用内存管道，真实握手、探活与重连仍由 CodexClient 执行。
function mockProcess({ failFirst = false, hangFirst = false } = {}) {
  const {PassThrough} = require('node:stream');
  const {EventEmitter} = require('node:events');
  const children = [], requests = [];
  const spawnProcess = () => {
    const child = Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
      pid:1000+children.length,exitCode:null,killed:false});
    children.push(child);
    let exitScheduled = false, input = '';
    const exit = code => {
      if (exitScheduled) return;
      exitScheduled = true;
      queueMicrotask(() => { child.exitCode = code; child.stdout.end(); child.stderr.end(); child.emit('close',code,null); });
    };
    // 假死对端连收到信号也不发 close，用来验证重连不会无限等待。
    const hangs = hangFirst && child.pid === 1000;
    child.kill = () => { child.killed = true; if (!hangs) exit(1); };
    child.stdin.on('finish',() => { if (!hangs) exit(0); });
    child.stdin.on('data',chunk => {
      input += chunk.toString();
      for (let n = input.indexOf('\n'); n >= 0; n = input.indexOf('\n')) {
        const frame = JSON.parse(input.slice(0,n)); input = input.slice(n+1);
        requests.push(frame);
        if (frame.id == null) continue;
        const payload = failFirst && child.pid === 1000 && frame.method === 'initialize'
          ? {error:{message:'APPMODEL_ERROR_NO_PACKAGE (15700)'}} : {result:{thread:{id:'running'},model:'mock'}};
        child.stdout.write(JSON.stringify({id:frame.id,...payload})+'\n');
      }
    });
    return child;
  };
  return {spawnProcess,children,requests};
}

test('连接状态覆盖握手、无损探活、子进程退出及优雅强制重连', async ctx => {
  const mock = mockProcess();
  const client = new CodexClient({binary:process.execPath,spawnProcess:mock.spawnProcess});
  ctx.after(() => client.close());
  assert.equal(client.statusSnapshot().status,'idle');
  const connected = client.connect();
  assert.equal(client.statusSnapshot().status,'connecting');
  await connected;
  assert.equal(client.statusSnapshot().status,'connected');
  assert.equal(client.statusSnapshot().binaryKind,'custom');
  assert.ok(client.statusSnapshot().connectedAt);
  assert.ok(client.statusSnapshot().lastActivityAt);
  await client.open({cwd:process.cwd()});
  const same = await client.reconnect();
  assert.equal(same.pid,1000);
  assert.deepEqual(mock.requests.at(-1).params,{refreshToken:false});
  assert.ok(client.owned.has('running'));
  assert.equal(mock.children[0].exitCode,null);
  const result = await client.reconnect({force:true});
  assert.equal(mock.children[0].exitCode,0);
  assert.equal(mock.children[0].killed,false);
  assert.equal(client.owned.has('running'),false);
  assert.deepEqual([result.status,result.pid,result.reconnectCount],['connected',1001,1]);
  mock.children[1].kill();
  await Promise.resolve();
  assert.equal(client.statusSnapshot().status,'disconnected');
  assert.match(client.statusSnapshot().lastError,/已断开/);
  assert.equal((await client.reconnect()).pid,1002);
});

test('强制重连最多等旧进程 5 秒，强杀后不再等待 close', {timeout:5000}, async ctx => {
  const mock = mockProcess({hangFirst:true});
  const client = new CodexClient({binary:process.execPath,spawnProcess:mock.spawnProcess});
  ctx.after(() => client.close());
  await client.connect();
  const [old] = mock.children;
  const kill = ctx.mock.method(old,'kill');
  ctx.mock.timers.enable({apis:['setTimeout']});
  const restarting = client.reconnect({force:true});
  await Promise.resolve();
  ctx.mock.timers.tick(4999);
  assert.equal(mock.children.length,1);
  assert.equal(kill.mock.callCount(),1);
  ctx.mock.timers.tick(1);
  assert.equal((await restarting).pid,1001);
  assert.deepEqual(kill.mock.calls.map(call=>call.arguments),[[],['SIGKILL']]);
  assert.ok(old.stdout.destroyed);
  // 旧进程迟到的 close 不会断开已经握手的新连接。
  old.emit('close',null,'SIGKILL');
  assert.equal(client.statusSnapshot().status,'connected');
});

test('握手错误可见且可重连；Windows 无包身份有中文提示，不自动提权', async ctx => {
  const mock = mockProcess({failFirst:true});
  const client = new CodexClient({binary:process.execPath,spawnProcess:mock.spawnProcess});
  ctx.after(() => client.close());
  const broken = await client.healthCheck();
  assert.equal(broken.status,'error');
  assert.equal(broken.pid,null);
  assert.ok(broken.lastErrorAt);
  assert.match(broken.sandboxWarning,/缺少 Windows 包身份/);
  assert.equal(mock.requests.some(f => f.method === 'thread/start'),false);
  const fixed = await client.reconnect();
  assert.equal(fixed.status,'connected');
  assert.equal(fixed.reconnectCount,1);
  assert.match(fixed.lastError,/NO_PACKAGE/);
});
