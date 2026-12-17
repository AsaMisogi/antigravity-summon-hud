'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { CodexClient, RpcResponseError, sandboxPolicyFor, approvalPolicyFor } = require('../src/codex.cjs');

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

test('商店版工具宿主丢失只提示诊断，不吞原始错误、不影响其他线程',async () => {
  const error = 'failed to spawn code-mode host C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1212.4238.0_x64__2p2nqsd0c76g0\\app\\resources\\codex-code-mode-host.exe: host executable was not found';
  const p = {threadId:'a',turnId:'t'};
  const {client,server,events,output} = wire();
  client.connection.status = 'connected';
  server('item/commandExecution/outputDelta',{...p,itemId:'c',delta:error.replace('WindowsApps','local')});
  server('item/completed',{...p,item:{id:'msg',type:'agentMessage',text:error}});
  server('error',{threadId:'external',error:{message:error}});
  assert.equal(client.statusSnapshot().lastError,null);
  server('item/completed',{...p,item:{id:'c',type:'commandExecution',aggregatedOutput:error}});
  assert.equal(events.at(-1).text,error);
  const {lastError,lastErrorAt,status} = client.statusSnapshot();
  assert.match(lastError,/商店.*更新.*任务结束.*重连/);
  assert.ok(lastErrorAt);
  assert.equal(status,'connected');
  server('item/agentMessage/delta',{threadId:'b',turnId:'other',itemId:'m',delta:'继续交付'});
  assert.equal(events.at(-1).text,'继续交付');
  assert.deepEqual([...client.owned],['a','b']);

  // 工具、重试通知与 RPC 拒绝走不同分支，诊断不能改写原始错误类型。
  for (const [method,params] of [
    ['item/completed',{item:{id:'node',type:'mcpToolCall',tool:'node_repl',error:{message:error}}}],
    ['item/commandExecution/outputDelta',{itemId:'c',delta:error}],
    ['error',{willRetry:true,error:{message:error}}],
  ]) {
    client.connection.lastError = null;
    server(method,{...p,...params});
    assert.equal(client.statusSnapshot().lastError,lastError);
    assert.equal(events.at(-1).text,error);
  }
  client.connection.lastError = null;
  const rpc = client._rpc('model/list',{});
  client._receive({id:output.at(-1).id,error:{message:error}});
  await assert.rejects(rpc,err => err instanceof RpcResponseError && err.message === error);
  assert.equal(client.statusSnapshot().lastError,lastError);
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

test('turn/steer 只发送规定参数；同文不推断确认，仅 clientId 回显可确认，明确拒绝可辨识',async () => {
  const {client,output,events,server} = wire();
  for (const args of [['a',null,'改'],['x','t','改'],['a','t',' ']]) await assert.rejects(client.steer(...args));
  assert.equal(output.length,0);
  const send = client.steer('a','t','  调整范围\n',{clientUserMessageId:'event-1'});
  assert.deepEqual(output[0],{id:1,method:'turn/steer',params:{threadId:'a',expectedTurnId:'t',
    clientUserMessageId:'event-1',input:[{type:'text',text:'  调整范围\n',text_elements:[]}]}});
  const item = {id:'u',type:'userMessage',clientId:'event-1'}, msg = {threadId:'a',turnId:'t',item};
  server('item/started',msg);
  server('item/completed',{...msg,item:{...item,clientId:null}});
  server('item/completed',msg);
  assert.deepEqual(events.map(e => [e.type,e.clientId,e.turnId]),[['steerConfirmed','event-1','t']]);
  client._receive({id:1,result:{turnId:'t'}});
  await send;
  const rejected = client.steer('a','stale','错轮');
  client._receive({id:2,error:{message:'expectedTurnId mismatch'}});
  await assert.rejects(rejected,RpcResponseError);
  assert.equal(client.owned.has('a'),true);
});

test('纠偏超时早于 IPC 断开，不重发、不退订；后续 clientId 仍可确认',async ctx => {
  const {client,output,events,server} = wire();
  ctx.mock.timers.enable({apis:['setTimeout']});
  const result = client.steer('a','t','纠偏',{clientUserMessageId:'id'});
  ctx.mock.timers.tick(20000);
  await assert.rejects(result,{code:'ETIMEDOUT'});
  ctx.mock.timers.tick(90000);
  assert.equal(output.length,1);
  server('item/completed',{threadId:'a',turnId:'t',item:{type:'userMessage',id:'item',clientId:'id'}});
  assert.equal(events[0].type,'steerConfirmed');
});

test('open 返回真实配置与活跃状态；turn/start 在同线程切换三种沙箱且不改变原始输入',async () => {
  const {client,server} = wire(), calls = [];
  client.connect = async () => {};
  client._rpc = async (method,params) => {
    calls.push({method,params});
    return {thread:{id:'a',status:{type:method === 'thread/start' ? 'active' : 'idle'}},model:'actual',
      sandbox:{type:'readOnly'},approvalPolicy:'never',reasoningEffort:'medium'};
  };
  const cwd = process.cwd();
  assert.deepEqual(await client.open({cwd,model:'wanted',permission:'workspace-write'}),{
    threadId:'a',model:'actual',actualPermission:'read-only',approvalPolicy:'never',reasoningEffort:'medium',
    actualServiceTier:null,threadActive:true});
  assert.equal(calls[0].params.approvalPolicy,'on-request');
  assert.equal((await client.open({threadId:'a',cwd})).threadActive,false);
  for (const [permission,sandboxPolicy,approvalPolicy] of [
    ['danger-full-access',{type:'dangerFullAccess'},'never'],
    ['workspace-write',{type:'workspaceWrite',writableRoots:[cwd],networkAccess:false,
      excludeTmpdirEnvVar:false,excludeSlashTmp:false},'on-request'],
    ['read-only',{type:'readOnly',networkAccess:false},'never'],
  ]) {
    const sent = client.turn('a','原文',{permission,cwd,model:'m',effort:'high'});
    const {method,params} = calls.at(-1);
    assert.equal(method,'turn/start');
    assert.deepEqual([params.sandboxPolicy,params.approvalPolicy,params.model,params.effort,params.input[0].text],
      [sandboxPolicy,approvalPolicy,'m','high','原文']);
    assert.match(params.additionalContext['antigravity-summon:workflow'].value,/architecture.*scope.*summon_ask_parent/);
    server('turn/started',{threadId:'a',turn:{id:permission}});
    await sent;
  }
  assert.deepEqual(sandboxPolicyFor('workspace-write').writableRoots,[]);
  assert.throws(() => approvalPolicyFor('bad'),/权限/);
  await assert.rejects(client.turn('a','不应启动',{permission:'invalid'}),/权限/);
  assert.equal(client.starting.size,0);
});

test('能力目录按服务端顺序保留完整模型信息、动态推理强度与速度档位，兼容无新字段的旧模型',async () => {
  const {client} = wire(), cwd = process.cwd();
  client.connect = async () => {};
  const efforts = ['low','medium','high','xhigh','max','ultra','persistent','future-effort'];
  const tiers = [{id:'priority',name:'Fast',description:'速度优先'},{id:'ultrafast',name:'Ultra Fast',description:'按需启用'}];
  const model = {id:'catalog-id',model:'gpt-6.3-astra',displayName:'GPT-6.3-Astra',isDefault:true,
    description:'模型说明',defaultReasoningEffort:'medium',defaultServiceTier:'default',
    supportedReasoningEfforts:efforts.map(reasoningEffort => ({reasoningEffort,description:'说明：'+reasoningEffort})),
    additionalSpeedTiers:['priority'],serviceTiers:tiers,inputModalities:['text','image']};
  client._rpc = async (method,p) => {
    if (method === 'model/list') return p.cursor === 'more'
      ? {data:[{model:'older',displayName:'旧模型'}]} : {data:[model,{hidden:true,model:'hidden'}],nextCursor:'more'};
    if (method === 'skills/list') {
      assert.deepEqual(p.cwds,[cwd]);
      return {data:[{skills:[{name:'开发',enabled:true}]}]};
    }
    if (method === 'plugin/list') throw Error('插件不可用');
    return {data:[{name:'local',tools:{read:{}}}]};
  };
  client.connection.sandboxWarning='运行期诊断';
  client.binaryInfo={sandboxNotice:'二进制推测'};
  const caps = await client.capabilities(cwd);
  assert.equal(caps.sandboxNotice,'运行期诊断');
  assert.deepEqual(caps.models,[{
    id:model.model,name:model.displayName,description:'模型说明',isDefault:true,defaultEffort:'medium',efforts,
    effortDetails:efforts.map(value => ({value,description:'说明：'+value})),
    defaultServiceTier:'default',serviceTiers:tiers,additionalSpeedTiers:['priority'],inputModalities:['text','image'],
  },{id:'older',name:'旧模型',description:'',isDefault:false,defaultEffort:null,efforts:[],effortDetails:[],
    defaultServiceTier:null,serviceTiers:[],additionalSpeedTiers:[]}]);
  assert.deepEqual([caps.skills,caps.plugins,caps.tools,caps.errors],[['开发'],[],['local/read'],{plugins:'插件不可用'}]);
});

test('速度与推理强度互不绑定：默认字段缺席，显式档位在新建、恢复与开轮均原样传递',async () => {
  const {client,server} = wire(), calls = [];
  client.connect = async () => {};
  client._rpc = async (method,params) => {
    calls.push({method,params});
    return {thread:{id:'a'},model:'m',serviceTier:'reported-tier'};
  };
  for (const [serviceTier,effort] of [[undefined,'persistent'],['','ultra'],['priority','max'],
    ['ultrafast','persistent'],['default','future-effort'],['new-tier',undefined]]) {
    for (const threadId of [undefined,'a']) {
      const opened = await client.open({threadId,serviceTier,cwd:process.cwd()});
      assert.equal(opened.actualServiceTier,'reported-tier');
      const started = client.turn('a','测试',{serviceTier,effort});
      server('turn/started',{threadId:'a',turn:{id:'t'}});
      await started;
      const [open,turn] = calls.slice(-2);
      assert.deepEqual([open.method,turn.method],[threadId ? 'thread/resume' : 'thread/start','turn/start']);
      assert.equal(turn.params.effort,effort);
      for (const {params} of [open,turn]) {
        assert.equal(Object.hasOwn(params,'serviceTier'),Boolean(serviceTier));
        assert.equal(params.serviceTier,serviceTier || undefined);
        assert.equal(Object.hasOwn(params,'serviceTierForTurn'),false);
      }
    }
  }
});

test('实际档位区分缺失和清空；持久目标允许空轮号和空预算，拒绝串线程或损坏帧',() => {
  const {client,server,events} = wire(), diagnostics = [];
  client.on('diagnostic',s => diagnostics.push(s));
  for (const threadSettings of [{effort:'persistent',serviceTier:'priority'},{model:'new'},{serviceTier:null}])
    server('thread/settings/updated',{threadId:'a',threadSettings});
  assert.equal(events[0].actualEffort,'persistent');
  assert.equal(events[0].actualServiceTier,'priority');
  assert.equal(Object.hasOwn(events[1],'actualServiceTier'),false);
  assert.equal(events[2].actualServiceTier,null);
  const goal = {threadId:'a',objective:'持续核对',status:'active',tokenBudget:null,tokensUsed:0,
    timeUsedSeconds:0,createdAt:100,updatedAt:102};
  const update = (threadId,turnId,goal) => server('thread/goal/updated',{threadId,turnId,goal});
  update('a',null,goal);
  update('a','t',{...goal,tokensUsed:21,tokenBudget:40});
  update('other','t',goal);
  update('b','t',goal);
  update('a','t',{...goal,tokensUsed:'unknown'});
  server('thread/goal/cleared',{threadId:'other'});
  server('thread/goal/cleared',{threadId:'a'});
  assert.equal(diagnostics.length,2);
  assert.deepEqual(events.slice(3).map(e => [e.type,e.threadId]),[['goal','a'],['goal','a'],['goalCleared','a']]);
  assert.deepEqual(events[3].goal,goal);
  assert.equal(events[4].turnId,'t');
  assert.equal(events[4].goal.tokenBudget,40);
});

test('协议证据投影保留真实设置、重路由、空 diff、退出码与移动目标，不重复携带单文件 diff',() => {
  const {client,server,events} = wire(), p = {threadId:'a',turnId:'tx'}, diag = [];
  client.on('diagnostic',s => diag.push(s));
  server('thread/settings/updated',{threadId:'a',threadSettings:{effort:'high',model:'m',
    sandboxPolicy:{type:'workspaceWrite'},approvalPolicy:'on-request'}});
  server('model/rerouted',{...p,fromModel:'m',toModel:'m2'});
  server('turn/diff/updated',{...p,diff:''});
  server('turn/diff/updated',{...p,diff:'累计'});
  server('turn/diff/updated',{...p,diff:42});
  server('turn/diff/updated',{...p,threadId:'other',diff:'不能串线'});
  assert.equal(diag.length,1);
  const [settings,reroute] = events;
  assert.deepEqual([settings.actualModel,settings.actualEffort,settings.actualPermission,settings.approvalPolicy,
    reroute.actualModel,reroute.turnId],['m','high','workspace-write','on-request','m2','tx']);
  assert.deepEqual(events.slice(2).map(e => [e.type,e.turnId,e.diff]),[['diff','tx',''],['diff','tx','累计']]);
  for (const [exitCode,aggregatedOutput] of [[null,null],[0,''],[7,'失败']]) {
    const cmd = {id:'c',type:'commandExecution',command:'fixture',source:'unifiedExecStartup',cwd:'dir',
      status:'completed',durationMs:0,exitCode,aggregatedOutput};
    server('item/completed',{...p,item:cmd});
    for (const k of ['command','cwd','source','exitCode','aggregatedOutput','durationMs','status'])
      assert.equal(events.at(-1)[k],cmd[k]);
  }
  server('item/completed',{...p,item:{id:'f',type:'fileChange',status:'declined',changes:[
    {path:'old',kind:{type:'update',move_path:'new'},diff:'省略'},{path:'gone',kind:{type:'delete'}}]}});
  assert.equal(events.at(-1).status,'declined');
  assert.deepEqual(events.at(-1).changes,[{path:'old',kind:'update',movePath:'new'},{path:'gone',kind:'delete',movePath:null}]);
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
  const info = await binaryDetails(process.execPath);
  assert.equal(info.path,await fs.realpath(process.execPath));
  assert.equal(info.fileVerified,true);
  assert.equal((await binaryDetails(__dirname)).fileVerified,false);
  assert.equal((await binaryDetails(process.execPath+'.missing')).fileVerified,false);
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
  const spawnProcess = exe => {
    const child = Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
      exe,pid:1000+children.length,exitCode:null,killed:false});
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

// 只模拟 app-server 和商店返回的当前入口；路径解析、文件消失与优雅关闭都走真实代码。
async function installedClient(ctx,options = {}) {
  const dir = await fs.mkdtemp(path.join(require('node:os').tmpdir(),'hud-codex-update-'));
  ctx.after(() => fs.rm(dir,{recursive:true,force:true}));
  const files = [];
  for (const version of ['26.1212.4238.0','26.1212.5555.0']) {
    const exe = path.join(dir,'OpenAI.Codex_'+version,'app','resources','codex.exe');
    await fs.mkdir(path.dirname(exe),{recursive:true});
    await fs.writeFile(exe,'mock',{mode:0o755});
    files.push(await fs.realpath(exe));
  }
  const [old,next] = files, store = {current:old,lookups:0};
  const mock = mockProcess();
  const client = new CodexClient({spawnProcess:mock.spawnProcess,
    resolveBinary:async () => { store.lookups++; return store.current; },...options});
  ctx.after(() => client.close());
  await client.connect();
  assert.equal(client.binaryInfo.fileVerified,true);
  return {client,store,old,next,...mock};
}

test('空闲时旧文件消失：并发派单与探活只换一次进程，不向调度器广播任务中断',async ctx => {
  const {client,store,old,next,children,requests} = await installedClient(ctx);
  const events = [], diagnostics = [];
  client.on('event',e => events.push(e.type));
  client.on('diagnostic',message => diagnostics.push(message));
  store.current = next;
  await fs.unlink(old);
  const [,opened] = await Promise.all([client.connect(),client.open({cwd:process.cwd()}),client.healthCheck(),client.connect()]);
  assert.equal(opened.threadId,'running');
  assert.deepEqual(children.map(c => c.exe),[old,next]);
  assert.equal(children[0].exitCode,0);
  assert.equal(children[0].killed,false);
  assert.equal(client.statusSnapshot().binaryPath,next);
  assert.equal(client.statusSnapshot().reconnectCount,1);
  assert.equal(store.lookups,2);
  assert.deepEqual(events,['connected']);
  assert.deepEqual(diagnostics,['检测到 Codex 安装版本已更新，已自动重连新版本。']);
  assert.equal(requests.filter(f => f.method === 'thread/start').length,1);
});

test('旧文件被删除时，不打断正在打开、运行或退订的线程；空闲后 connect 立即切换',async ctx => {
  const {client,store,old,next,children} = await installedClient(ctx);
  const [child] = children;
  // 暂缓 thread/start 的回包，覆盖还没拿到线程 ID 的启动空窗。
  child.stdout.pause();
  const sent = require('node:events').once(child.stdin,'data');
  const opening = client.open({cwd:process.cwd()});
  await sent;
  assert.equal(client.isIdle(),false);
  store.current = next;
  await fs.unlink(old);
  await client.connect();
  assert.equal(child.stdin.writable,true);
  child.stdout.resume();
  const {threadId} = await opening;
  assert.ok(client.owned.has(threadId));
  await client.connect();
  assert.equal((await client.healthCheck()).pid,child.pid);
  assert.equal((await client.reconnect({force:false})).pid,child.pid);
  assert.ok(client.owned.has(threadId));
  child.stdout.pause();
  const releasing = client.releaseThread(threadId);
  assert.equal(client.isIdle(),false);
  await client.connect();
  assert.equal(child.exitCode,null);
  assert.equal(child.killed,false);
  assert.equal(store.lookups,1);
  child.stdout.resume();
  await releasing;
  assert.equal(client.isIdle(),true);
  await client.connect();
  assert.deepEqual(children.map(c => c.exe),[old,next]);
  assert.equal(child.exitCode,0);
});

test('异步文件检查返回前已有新线程接管，放弃这次换版',async ctx => {
  const checking = Promise.withResolvers();
  const {client,store,next,children} = await installedClient(ctx,{checkBinaryExists:() => checking.promise});
  store.current = next;
  const pending = client.connect();
  client.owned.add('racing');
  checking.resolve(false);
  await pending;
  assert.equal(children.length,1);
  assert.equal(children[0].stdin.writable,true);
  assert.ok(client.owned.has('racing'));
  await client.releaseThread('racing');
  await client.connect();
  assert.equal(client.statusSnapshot().binaryPath,next);
});

test('探活失败但旧管道仍在，普通重连只执行一次换版',async ctx => {
  const {client,store,old,next,children} = await installedClient(ctx);
  const events = [];
  client.on('event',e => events.push(e.type));
  client._connectionError('error','Codex 请求超时：account/read');
  store.current = next;
  await fs.unlink(old);
  const status = await client.reconnect({force:false});
  assert.deepEqual([status.status,status.binaryPath,status.reconnectCount],['connected',next,1]);
  assert.equal(children.length,2);
  assert.deepEqual(events,['connected']);
});

test('旧文件已消失但新版暂时不可用：报告真实错误，不虚报成功，下次连接可恢复',async ctx => {
  const {client,old,next,children} = await installedClient(ctx);
  const diagnostics = [];
  client.on('diagnostic',s => diagnostics.push(s));
  await fs.unlink(old);
  client.resolveBinary = async () => { throw Error('新版安装尚未就绪'); };
  await assert.rejects(client.connect(),/安装尚未就绪/);
  assert.equal(client.statusSnapshot().status,'error');
  assert.match(client.statusSnapshot().lastError,/安装尚未就绪/);
  assert.deepEqual(diagnostics,[]);
  client.resolveBinary = async () => next;
  await client.connect();
  assert.equal(client.statusSnapshot().status,'connected');
  assert.deepEqual(children.map(c => c.exe),[old,next]);
});

for (const method of ['healthCheck','reconnect']) {
  test('商店新旧文件并存时，普通 connect 不查商店，空闲 '+method+' 会切换新版',async ctx => {
    const {client,store,old,next,children,requests} = await installedClient(ctx);
    // 只设置包来源标记，非 Windows 也能离线验证深检，无需查询本机包身份。
    client.binaryInfo.isWindowsStorePackage = true;
    store.current = process.platform === 'win32' ? old.toUpperCase() : old;
    assert.equal((await client.healthCheck()).pid,1000);
    assert.equal(store.lookups,2);
    store.current = next;
    await client.connect();
    assert.equal(store.lookups,2);
    assert.equal(children.length,1);
    const result = method === 'healthCheck' ? await client.healthCheck() : await client.reconnect({force:false});
    assert.deepEqual([result.status,result.pid,result.binaryPath],['connected',1001,next]);
    assert.equal(store.lookups,3);
    assert.equal(children[0].exitCode,0);
    assert.equal(children[0].killed,false);
    assert.equal(requests.at(-1).method,'account/read');
    await fs.access(old);
  });
}

test('未验证的 PATH 命令和模拟二进制不会被误判为安装消失',async ctx => {
  const mock = mockProcess();
  let checks = 0;
  const client = new CodexClient({binary:'fake-codex',spawnProcess:mock.spawnProcess,
    resolveBinary:async binary => binary,checkBinaryExists:async () => { checks++; return false; }});
  ctx.after(() => client.close());
  await client.connect();
  assert.equal(client.binaryInfo.fileVerified,false);
  for (let i = 0; i < 3; i++) await client.connect();
  await client.healthCheck();
  await client.reconnect({force:false});
  assert.equal(checks,0);
  assert.equal(mock.children.length,1);
  assert.equal(client.statusSnapshot().reconnectCount,0);
});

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

test('已退订线程仅接受同一纠偏三元组的迟到回显，不能串轮或重复确认',async ctx=>{
  const {client,server,events}=wire();
  ctx.mock.timers.enable({apis:['setTimeout']});
  const pending=client.steer('a','t','修改',{clientUserMessageId:'c'});
  ctx.mock.timers.tick(20001);
  await assert.rejects(pending,{code:'ETIMEDOUT'});
  server('turn/completed',{threadId:'a',turn:{id:'t',status:'completed'}});
  assert.equal(client.owned.has('a'),false);
  const echo=(threadId,turnId,clientId)=>server('item/completed',{threadId,turnId,item:{id:'u',type:'userMessage',clientId}});
  echo('b','t','c'); echo('a','t2','c'); echo('a','t','other');
  echo('a','t','c'); echo('a','t','c');
  assert.deepEqual(events.map(e=>e.type),['done','steerConfirmed']);
  assert.equal(client.unconfirmed.size,0);
});

test('工具注册不依赖资料板，启动与纠偏共用多模态输入，不把上下文混入正文',async()=>{
  const {client,output,server}=wire(), calls=[];
  client.connect=async()=>{};
  client._rpc=async(method,params)=>{
    calls.push({method,params});
    if (method==='thread/start') return {thread:{id:'a'}};
    if (method==='turn/start') server('turn/started',{threadId:'a',turn:{id:'t'}});
    return {};
  };
  await client.open({cwd:process.cwd(),permission:'read-only',executionTool:(name,args,turnId)=>({name,args,turnId})});
  assert.deepEqual(calls[0].params.dynamicTools.map(t=>t.name),['summon_ask_parent','summon_workspace_status','summon_save_report']);
  const report = calls[0].params.dynamicTools.find(t=>t.name==='summon_save_report');
  assert.match(report.description,/HUD host.*outside the project.*read mode.*read-only sandbox.*path/i);
  assert.doesNotMatch(report.description,/only if file delivery is allowed/i);
  const file={name:'图.png',mime:'image/png',size:20,isImage:true,path:'C:\\cache\\1.png'};
  const doc={name:'记录.txt',mime:'text/plain',size:42,isImage:false,path:'C:\\cache\\2.txt'};
  const execution={parentId:'p',parentTitle:'宿主标题',parentTitleSource:'antigravity',workMode:'read',effectiveWritePaths:[],activePeers:[]};
  await client.turn('a','',{attachments:[file],execution,permission:'read-only'});
  const {input,additionalContext}=calls.at(-1).params;
  assert.deepEqual(input,[{type:'localImage',path:file.path}]);
  assert.match(additionalContext['antigravity-summon:execution'].value,/宿主标题/);
  assert.match(additionalContext['antigravity-summon:execution'].value,
    /In read mode do not modify project files;.*still use summon_save_report.*outside the project/);
  const delivery = additionalContext['antigravity-summon:delivery'].value;
  assert.match(delivery,/2000.*3000.*must use summon_save_report.*one or more Markdown/);
  assert.match(delivery,/only a concise summary.*saved paths/);
  assert.match(delivery,/read-only sandbox.*do not prohibit summon_save_report/);
  assert.doesNotMatch(delivery,/when file delivery is allowed|if writing files is prohibited/);
  await client.steer('a','t','',{attachments:[doc,file]});
  const mixed=calls.at(-1).params.input;
  assert.deepEqual(mixed[1],input[0]);
  for (const s of [doc.name,doc.mime,'42',JSON.stringify(doc.path)]) assert.ok(mixed[0].text.includes(s));
  for(const tool of ['summon_workspace_status','summon_save_report']){
    server('item/tool/call',{threadId:'a',turnId:'t',tool,arguments:{}},9);
    assert.deepEqual(JSON.parse(output.at(-1).result.contentItems[0].text),{name:tool,args:{},turnId:'t'});
  }
});

test('imageView、MCP、动态工具图片按魔数落盘并只投影元数据；无效图不回显编码',ctx=>{
  const fs=require('node:fs'),path=require('node:path');
  const home=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'hud-codex-images-'));
  ctx.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const {client,server,events}=wire();
  client.contextHandlers.set('a',{home,cwd:home});
  const jpeg=fs.readFileSync(path.join(__dirname,'../ui/assets/wechat-reward.jpg'));
  const data=jpeg.toString('base64');
  fs.writeFileSync(path.join(home,'test.png'),jpeg);
  for(const item of [
    {type:'imageView',path:'test.png'},
    {type:'mcpToolCall',result:{content:[{type:'image',data,mimeType:'image/png'}]}},
    {type:'dynamicToolCall',tool:'image',contentItems:[{type:'inputImage',imageUrl:'data:image/jpeg;base64,'+data}]},
    {type:'dynamicToolCall',tool:'invalid',contentItems:[{type:'inputImage',imageUrl:'data:image/svg+xml;base64,PHN2Zy8+'}]}
  ]) server('item/completed',{threadId:'a',turnId:'t',item:{...item,id:item.type}});
  assert.equal(events.length,4);
  for(const e of events.slice(0,3)){
    const [image]=e.media;
    assert.deepEqual([e.kind,e.subtype,e.title,image.available,image.mime,image.size],
      ['tool','imageView','查看图片',true,'image/jpeg',jpeg.length]);
    assert.ok(image.width>0 && image.height>0 && image.id);
    assert.deepEqual(fs.readFileSync(image.path),jpeg);
  }
  assert.equal(events[3].media[0].available,false);
  assert.doesNotMatch(JSON.stringify(events),/base64|PHN2Zy8\+|\/9j\/4/);
});
