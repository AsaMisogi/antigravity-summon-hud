'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Desk } = require('../src/desk.cjs');
const { Store } = require('../src/store.cjs');
const { CodexClient } = require('../src/codex.cjs');

const pump = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** 仅替换 Codex 协议对端。排队、事件关联、事务和恢复走实际实现与磁盘 SQLite。 */
class Wire extends EventEmitter {
  opened = [];
  turns = [];
  answers = [];
  stops = [];
  async connect() {}
  async open(args) {
    this.opened.push(args);
    return {
      threadId: args.threadId || 'thread-' + this.opened.length,
      model: args.model || 'test',
    };
  }
  async turn(threadId, prompt, options) {
    const turn = { threadId, prompt, options, turnId: 'turn-' + (this.turns.length + 1) };
    this.turns.push(turn);
    if (this.holdStart) await this.holdStart.promise;
    return { turnId: turn.turnId };
  }
  async answer(threadId, requestId, text, answers) {
    this.answers.push({ threadId, requestId, text, answers });
    if (this.holdAnswer) await this.holdAnswer.promise;
  }
  async interrupt(threadId, turnId) {
    this.stops.push({ threadId, turnId });
  }
  event(turn, payload) {
    this.emit('event', { threadId: turn.threadId, turnId: turn.turnId, ...payload });
  }
  async capabilities() {
    return { models: [], plugins: [], skills: [], tools: [] };
  }
  async limits() {
    return { fiveHour: null, weekly: null };
  }
  close() {}
}

function harness(ctx, {makeWire = () => new Wire(),...options} = {}) {
  // 每例独占系统临时目录；绝不触碰真实账户数据或已有会话。
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agy-desk-test-'));
  let desk, wire;
  function open() {
    wire = makeWire();
    desk = new Desk(new Store(dir), wire, {projectsDir:path.join(dir, 'projects'),titleRetryMs:[],
      titleFetcher:async () => ({titles:new Map(),ok:false,endpointReady:false}), ...options});
  }
  open();
  ctx.after(async () => {
    // 主动关闭的用例自己等待结果；清理不重复抛出已断言的关闭错误。
    try { if (!desk.closing) await desk.close(); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
  return {
    dir,
    get desk() { return desk; },
    get wire() {
      return wire;
    },
    call: (action, p = {}) => desk.call(action, p),
    async setup(count, ...parents) {
      await desk.call('settings', { maxConcurrent: count, permission: 'read-only' });
      for (const id of parents)
        await desk.call('registerParent', { id, title: '同名父会话', cwd: dir });
    },
    dispatch: (parentId, prompt) =>
      desk.call('agentDispatch', { parentId, prompt }).then((t) => t.id),
    get: (taskId) => desk.call('get', { taskId }),
    async restart() {
      await desk.close();
      open();
    },
  };
}

test('并发上限按运行任务计数；等待回答仍占名额，调低上限不误停现有任务', async (ctx) => {
  const h = harness(ctx);
  await h.setup(2, 'p');
  const ids = await Promise.all(
    ['第一件', '第二件', '第三件', '不必执行'].map((s) => h.dispatch('p', s)),
  );
  await pump();
  assert.deepEqual(
    h.wire.turns.map((t) => t.prompt),
    ['第一件', '第二件'],
  );
  await h.call('cancel', { taskId: ids[3] });
  assert.equal((await h.get(ids[3])).status, 'cancelled');
  h.wire.event(h.wire.turns[0], {
    type: 'question',
    requestId: 'q',
    kind: 'question',
    text: '需要补充什么？',
  });
  await h.call('settings', { maxConcurrent: 1 });
  h.wire.event(h.wire.turns[1], { type: 'done', status: 'completed' });
  await pump();
  assert.equal((await h.get(ids[0])).status, 'waiting');
  assert.equal((await h.get(ids[2])).status, 'queued');
  await h.call('agentReply', { parentId: 'p', taskId: ids[0], requestId: 'q', text: '按原计划' });
  h.wire.event(h.wire.turns[0], { type: 'done', status: 'completed' });
  await pump();
  assert.deepEqual(
    h.wire.turns.map((t) => t.prompt),
    ['第一件', '第二件', '第三件'],
  );
  const running = h.wire.turns[2];
  await h.call('cancel', { parentId: 'p', taskId: ids[2] });
  assert.deepEqual(h.wire.stops, [{ threadId: running.threadId, turnId: running.turnId }]);
  h.wire.event(running, { type: 'done', status: 'interrupted' });
  assert.equal((await h.get(ids[2])).status, 'cancelled');
});

// 使用真实变更通知和模拟时间，验证长等不会被 25 秒的旧上限唤醒。
test('actionable 多等忽略流式更新，返回明确触发项；change 保留旧行为', async ctx => {
  const h = harness(ctx);
  await h.setup(2,'p','other');
  const a = await h.dispatch('p','甲'), b = await h.dispatch('p','乙');
  const foreign = await h.dispatch('other','隔离');
  await pump();
  const baseline = await h.get(a);
  ctx.mock.timers.enable({apis:['setTimeout']});
  let woke = false;
  const watch = h.call('wait',{parentId:'p',taskIds:[a,b,a],mode:'actionable',timeoutMs:1800000})
    .then(result => { woke = true; return result; });
  const legacy = h.call('wait',{parentId:'p',taskId:a,since:baseline.revision,timeoutMs:1000});
  h.wire.event(h.wire.turns[0],{type:'delta',itemId:'arg',text:'流式增量'});
  ctx.mock.timers.tick(150);
  assert.equal((await legacy).wakeReason,'changed');
  assert.equal((await h.get(a)).events.at(-1).text,'流式增量');
  ctx.mock.timers.tick(30000);
  await Promise.resolve();
  assert.equal(woke,false);
  assert.equal(h.desk.listenerCount('change'),1);
  h.wire.event(h.wire.turns[1],{type:'question',kind:'question',requestId:'wait',text:'人工选择？'});
  const result = await watch;
  assert.deepEqual([result.wakeReason,result.triggeredTaskId,result.timedOut],['waiting',b,false]);
  assert.deepEqual(result.tasks.map(t => [t.id,t.events]),[[a,undefined],[b,undefined]]);
  assert.equal(h.desk.listenerCount('change'),0);
  await assert.rejects(h.call('wait',{parentId:'p',taskIds:[a,foreign]}),/当前父会话/);
  await assert.rejects(h.call('wait',{parentId:'p',taskIds:[]}),/至少一个/);
  await assert.rejects(h.call('wait',{}),/taskId/);
  await assert.rejects(h.call('wait',{taskId:a,mode:'bad'}),/模式/);
  const now = await h.get(a);
  assert.deepEqual(await h.call('wait',{taskId:a,timeoutMs:0,since:now.revision}),{...now,waitSummary:'流式增量',
    timedOut:true,wakeReason:'timeout_checkin'});
  const controller = new AbortController();
  const abandoned = h.desk.call('wait',{taskId:a,mode:'actionable'},{signal:controller.signal});
  assert.equal(h.desk.listenerCount('change'),1);
  controller.abort();
  await assert.rejects(abandoned,{name:'AbortError'});
  assert.equal(h.desk.listenerCount('change'),0);
  const stopping = h.call('wait',{taskId:a,mode:'actionable'});
  await h.call('cancel',{taskId:a});
  assert.equal((await stopping).wakeReason,'stop_requested');
});

test('同一条本轮最终回复用于单等和多等，忽略随后出现的进展',async ctx=>{
  const h=harness(ctx);await h.setup(2,'p');
  const id=await h.dispatch('p','任务甲'), other=await h.dispatch('p','任务乙');await pump();
  const turn=h.wire.turns[0], text='本轮结论\n'+'字'.repeat(500);
  h.wire.event(turn,{type:'item',kind:'message',itemId:'final',text});
  h.wire.event(turn,{type:'item',kind:'progress',itemId:'late',text:'稍后写入的进展'});
  h.wire.event(turn,{type:'done',status:'completed'});
  const single=await h.call('wait',{taskId:id,mode:'actionable'});
  const multi=await h.call('wait',{taskIds:[other,id],mode:'actionable'});
  assert.equal(single.summary,'稍后写入的进展');
  assert.equal(single.waitSummary,'本轮结论 '+'字'.repeat(474)+'…');
  assert.equal(multi.tasks[1].waitSummary,single.waitSummary);
  assert.equal(multi.tasks[1].events,undefined);
  await h.call('reply',{taskId:id,text:'继续'});await pump();
  const next=h.wire.turns.find(t=>t.turnId!==turn.turnId && t.threadId===turn.threadId);
  h.wire.event(next,{type:'item',kind:'progress',itemId:'empty',text:'本轮没有正文'});
  h.wire.event(next,{type:'done',status:'completed'});
  assert.equal((await h.call('wait',{taskId:id})).waitSummary,'本轮没有正文');
});

test('长等到期返回完整状态，默认 20 秒并限制为 30 分钟；关库也清理监听', async ctx => {
  const h = harness(ctx);
  await h.setup(1,'p');
  const id = await h.dispatch('p','等候');
  await pump();
  ctx.mock.timers.enable({apis:['setTimeout']});
  const long = h.call('wait',{taskIds:[id],mode:'actionable',timeoutMs:99999999});
  const normal = h.call('wait',{taskId:id,mode:'actionable'});
  ctx.mock.timers.tick(19999);
  assert.equal(h.desk.listenerCount('change'),2);
  ctx.mock.timers.tick(1);
  assert.equal((await normal).timedOut,true);
  ctx.mock.timers.tick(1780000);
  const result = await long;
  assert.deepEqual([result.wakeReason,result.triggeredTaskId,result.tasks[0].id],['timeout_checkin',null,id]);
  const abandoned = h.call('wait',{taskId:id,mode:'actionable'});
  await h.desk.close();
  await assert.rejects(abandoned,{name:'AbortError'});
  assert.equal(h.desk.listenerCount('change'),0);
});

test('DAG 阻塞不占并发；前置失败取消整条排队链，即便名额已满', async ctx => {
  const h = harness(ctx);
  await h.setup(1,'p','other');
  const root = await h.dispatch('p','上游');
  const middle = await h.call('dispatch',{parentId:'p',prompt:'中游',dependsOn:[root,root]});
  const leaf = await h.call('dispatch',{parentId:'p',prompt:'下游',dependsOn:[middle.id]});
  const independent = await h.dispatch('p','独立');
  await assert.rejects(h.call('dispatch',{parentId:'other',prompt:'跨父',dependsOn:[root]}),/当前父会话/);
  await pump();
  h.wire.event(h.wire.turns[0],{type:'done',status:'completed'});
  await pump();
  assert.deepEqual(h.wire.turns.map(t => t.prompt),['上游','中游']);
  assert.deepEqual((await h.get(middle.id)).dependsOn,[root]);
  assert.equal((await h.get(leaf.id)).status,'queued');
  h.wire.event(h.wire.turns[1],{type:'done',status:'failed',error:'上游接口不可用'});
  await pump();
  const cancelled = await h.get(leaf.id);
  assert.equal(cancelled.status,'cancelled');
  assert.match(cancelled.events.at(-1).text,/中游.*failed/);
  assert.equal((await h.get(independent)).status,'running');
  await assert.rejects(h.call('dispatch',{parentId:'p',prompt:'失败依赖',dependsOn:[middle.id]}),/未成功.*failed/);

  // 用旧库可能存在的异常图模拟一个环；新派单不接纳这条依赖链。
  h.desk.tasks.get(root).dependsOn = [root];
  await assert.rejects(h.call('dispatch',{parentId:'p',prompt:'环',dependsOn:[root]}),/形成环依赖/);
});

test('首个任务可向空资料板发布；排队下游不抢名额，只摘前置的最终回复', async ctx => {
  const h = harness(ctx);
  await h.setup(2,'p');
  const root = await h.call('dispatch',{parentId:'p',prompt:'准备接口',publishKey:'api'});
  const downstream = await h.call('dispatch',{parentId:'p',prompt:'使用接口',dependsOn:[root.id]});
  await h.dispatch('p','可以独立运行');
  await pump();
  assert.deepEqual(h.wire.turns.map(t => t.prompt),['准备接口','可以独立运行']);
  assert.equal((await h.get(downstream.id)).status,'queued');
  assert.equal(downstream.sharedContextEnabled,true);
  assert.equal(root.sharedContextEnabled,true);
  const tool = h.wire.opened[0].contextTool;
  assert.deepEqual(tool('summon_read_context',{}),[]);
  const note = tool('summon_publish_note',{title:'接口',content:'第一个任务先发布接口约定。'});
  assert.equal(note.sourceTaskId,root.id);
  const first = h.wire.turns[0];
  h.wire.event(first,{type:'item',itemId:'final',kind:'message',text:'结果'.repeat(6500)});
  h.wire.event(first,{type:'delta',itemId:'late-command',kind:'tool',text:'命令结果不能作为最终回复'});
  h.wire.event(first,{type:'done',status:'completed'});
  await pump();
  assert.equal((await h.call('listContext',{parentId:'p',key:'api',full:true}))[0].content,'结果'.repeat(6000));
  assert.equal(h.wire.turns.at(-1).prompt,'使用接口');
  assert.equal((await h.get(downstream.id)).sharedContextEnabled,true);
  assert.equal(typeof h.wire.opened.at(-1).contextTool,'function');
  assert.doesNotMatch(h.wire.turns.at(-1).options.sharedContext,/命令结果/);
});

test('失败后立即续聊也不会撤销已排队下游的依赖取消', async ctx => {
  const h = harness(ctx);
  await h.setup(1,'p');
  const root = await h.dispatch('p','前置轮次');
  const tail = await h.call('dispatch',{parentId:'p',prompt:'排队下游',dependsOn:[root]});
  await pump();
  h.wire.event(h.wire.turns[0],{type:'done',status:'failed',error:'失败'});
  await h.call('reply',{taskId:root,text:'重试上游'});
  await pump();
  assert.equal((await h.get(tail.id)).status,'cancelled');
  assert.equal(h.wire.turns.at(-1).prompt,'重试上游');
});

test('前置成功后，续聊和续聊失败都不会让下游回退，引用沿用成功回复', async ctx => {
  const h = harness(ctx);
  await h.setup(2,'p');
  const root = await h.dispatch('p','前置');
  const gate = await h.dispatch('p','第二个前置');
  const note = await h.call('publishContext',{parentId:'p',title:'说明',content:'从资料板引用'});
  const tail = await h.call('dispatch',{parentId:'p',prompt:'等待两个前置',dependsOn:[root,gate],
    contextIds:[note.id],publishKey:'tail'});
  assert.equal(tail.waitingOnDeps,true);
  await pump();
  h.wire.event(h.wire.turns[0],{type:'item',itemId:'first',kind:'message',text:'第一轮成功结果'});
  h.wire.event(h.wire.turns[0],{type:'done',status:'completed'});
  await h.call('reply',{taskId:root,text:'额外续聊'});
  await pump();
  const ready = await h.call('dispatch',{parentId:'p',prompt:'依赖已满足',dependsOn:[root],fromTaskIds:[root]});
  assert.equal(ready.status,'queued');
  assert.equal(ready.waitingOnDeps,false);
  h.wire.event(h.wire.turns[2],{type:'done',status:'failed',error:'续聊失败'});
  await pump();
  assert.equal(h.desk.store.tasks().find(t=>t.id===root).completedOnce,true);
  assert.equal((await h.get(tail.id)).status,'queued');
  assert.match(h.wire.turns[3].options.sharedContext,/第一轮成功结果/);
  assert.doesNotMatch(h.wire.turns[3].options.sharedContext,/续聊失败/);
  h.wire.event(h.wire.turns[1],{type:'done',status:'completed'});
  await pump();
  assert.match(h.wire.turns[4].options.sharedContext,/第一轮成功结果/);
  const snapshot = await h.call('snapshot',{parentId:'p'});
  const summary = snapshot.tasks.find(t=>t.id===tail.id);
  assert.deepEqual({dependsOn:summary.dependsOn,contextIds:summary.contextIds,publishKey:summary.publishKey,
    waitingOnDeps:summary.waitingOnDeps},{dependsOn:[root,gate],contextIds:[note.id],publishKey:'tail',waitingOnDeps:false});
  assert.deepEqual(snapshot.tasks.find(t=>t.id===ready.id).fromTaskIds,[root]);
});

test('同父资料按键更新，最新最终回复自动发布；显式引用与原文分开', async ctx => {
  const h = harness(ctx);
  await h.setup(1,'p','other');
  const note = p => h.call('publishContext',{title:'接口约定',key:'api',parentId:'p',content:'路线 A',...p});
  const first = await note({tags:['接口','接口']});
  const second = await note({content:'路线 B'});
  const other = await note({parentId:'other',content:'另一个父会话的秘密资料'});
  assert.deepEqual([first.id,first.createdAt,first.tags],[second.id,second.createdAt,['接口']]);
  assert.notEqual(other.id,first.id);
  assert.deepEqual(await h.call('listContext',{parentId:'p',ids:[other.id],full:true}),[]);
  assert.deepEqual(await h.call('deleteContext',{parentId:'other',id:first.id}),{deleted:false});
  assert.equal((await h.call('listContext',{parentId:'p',key:'api'}))[0].excerpt,'路线 B');
  assert.equal((await h.call('listContext',{parentId:'p',key:'api'}))[0].content,undefined);

  const base = await h.call('dispatch',{parentId:'p',prompt:'整理契约',publishKey:'result'});
  const dependent = await h.call('dispatch',{parentId:'p',prompt:'  使用契约\n',dependsOn:[base.id],contextIds:[first.id]});
  await assert.rejects(h.call('dispatch',{parentId:'p',prompt:'跨父',contextIds:[other.id]}),/没有这个协作资料/);
  await assert.rejects(h.call('dispatch',{parentId:'p',prompt:'未完成',fromTaskIds:[base.id]}),/已完成/);
  await pump();
  const turn = h.wire.turns[0];
  h.wire.event(turn,{type:'item',kind:'message',itemId:'final',text:'最终结论：使用 v2。'});
  h.wire.event(turn,{type:'item',kind:'progress',itemId:'late',text:'这是进度，不是最终回复。'});
  h.wire.event(turn,{type:'done',status:'completed'});
  await pump();
  const auto = (await h.call('listContext',{parentId:'p',key:'result',full:true}))[0];
  assert.deepEqual([auto.kind,auto.sourceTaskId,auto.content],['task_summary',base.id,'最终结论：使用 v2。']);
  assert.equal(h.wire.turns[1].prompt,'  使用契约\n');
  assert.match(h.wire.turns[1].options.sharedContext,/路线 B[\s\S]*最终结论/);
  assert.doesNotMatch(h.wire.turns[1].options.sharedContext,/秘密资料|这是进度/);
  await assert.rejects(h.call('publishContext',{parentId:'other',fromTaskId:base.id}),/当前父会话/);
  const copied = await h.call('publishContext',{parentId:'p',fromTaskId:base.id,title:'手动摘录'});
  assert.equal(copied.content,auto.content);
  await h.call('dispatch',{parentId:'p',prompt:'照显式引用执行',fromTaskIds:[base.id],sharedContextEnabled:false});
  h.wire.event(h.wire.turns[1],{type:'done',status:'completed'});
  await pump();
  assert.equal(h.wire.opened[2].contextTool,undefined);
  assert.match(h.wire.turns[2].options.sharedContext,/最终结论/);
  assert.deepEqual((await h.call('snapshot',{parentId:'p'})).contextCounts,{p:3});
  await assert.rejects(h.call('snapshot',{parentId:'other',taskId:dependent.id}),/当前父会话/);
  await h.restart();
  assert.equal((await h.call('listContext',{parentId:'p',key:'result',full:true}))[0].id,auto.id);
  assert.equal((await h.get(dependent.id)).contextIds[0],first.id);
});

test('排队期间删除的资料只提示跳过，其余引用仍受摘录和总长度限制', async ctx => {
  const h = harness(ctx);
  await h.setup(1,'p');
  const notes = [];
  for (const label of ['甲','乙','丙','丁','删除'])
    notes.push(await h.call('publishContext',{parentId:'p',title:label,content:label.repeat(8001)}));
  const root = await h.dispatch('p','前置');
  const contextIds = notes.map(note => note.id);
  const tail = await h.call('dispatch',{parentId:'p',prompt:'使用现有资料',dependsOn:[root],contextIds});
  await pump();
  assert.equal((await h.get(tail.id)).status,'queued');
  const removed = contextIds.at(-1);
  assert.deepEqual(await h.call('deleteContext',{parentId:'p',id:removed}),{deleted:true});
  await assert.rejects(h.call('dispatch',{parentId:'p',prompt:'引用已不存在',contextIds:[removed]}),/没有这个协作资料/);
  // 没有单任务覆盖时，尚未开线程的排队任务使用启动时的设置。
  await h.call('settings',{sharedContextEnabled:false});
  h.wire.event(h.wire.turns[0],{type:'done',status:'completed'});
  await pump();
  assert.equal((await h.get(tail.id)).status,'running');
  assert.equal(h.wire.opened[1].contextTool,undefined);
  assert.equal(h.wire.turns[1].prompt,'使用现有资料');
  const {sharedContext} = h.wire.turns[1].options;
  assert.ok(sharedContext.split('\n').includes(`（已跳过：资料 [${removed}] 已被删除）`));
  assert.ok(sharedContext.includes('甲'.repeat(8000)+'\n（已截断）'));
  assert.ok(sharedContext.includes('丙'.repeat(8000)));
  assert.doesNotMatch(sharedContext,/资料「丁」/);
  assert.match(sharedContext,/其余引用因长度上限省略/);
  assert.ok(sharedContext.length > 24000 && sharedContext.length <= 28000);
});

test('资料上限、删除和协作工具的父会话范围都在 Desk 生效', async ctx => {
  const h = harness(ctx);
  await h.setup(1,'p','other');
  await h.call('settings',{sharedContextEnabled:false});
  const foreign = await h.call('publishContext',{parentId:'other',title:'外部',content:'不应读到'});
  const t = await h.call('dispatch',{parentId:'p',prompt:'启用工具',sharedContextEnabled:true,publishKey:'at-cap'});
  await pump();
  const tool = h.wire.opened[0].contextTool;
  assert.deepEqual(tool('summon_read_context',{id:foreign.id}),[]);
  assert.throws(() => tool('summon_read_context',{parentId:'other'}),/不能指定父会话/);
  const add = p => h.call('publishContext',{parentId:'p',title:'补充',content:'x'.repeat(24000),...p});
  const technical = 'token: string\ncsrfToken: header\nsecret: env.KEY\npassword: hash';
  const kept = await add({key:'note',content:technical});
  assert.equal(kept.content,technical);
  const fixtures = ['-----BEGIN RSA PRIVATE KEY-----','sk-'+'aB1-'.repeat(6),'ghp_'+'aB1_'.repeat(5),
    'github_pat_'+'aB1_'.repeat(5),'AKIA'+'AZ09'.repeat(4),'AIza'+'aB1_-'.repeat(7),
    'eyJ'+'a-'.repeat(5)+'.eyJ'+'b_'.repeat(5)+'.'+'c1'.repeat(5)];
  for (const content of fixtures) {
    await assert.rejects(add({content}),/不能发布凭据/);
    assert.throws(() => tool('summon_publish_note',{title:'凭据样例',content}),/不能发布凭据/);
  }
  const longNote = technical+'\n'+'x'.repeat(12000-technical.length-1);
  assert.throws(() => tool('summon_publish_note',{title:'说明',content:longNote+'x'}),/12000/);
  const published = tool('summon_publish_note',{title:'说明',key:'note',content:longNote});
  assert.equal(published.id,kept.id);
  assert.equal(published.sourceTaskId,t.id);
  assert.equal(tool('summon_read_context',{key:'note'})[0].content,longNote);
  assert.equal((await h.get(t.id)).status,'running');
  await assert.rejects(add({content:'x'.repeat(24001)}),/24000/);
  for (let i = 1; i < 100; i++) await add({content:i === 1 ? 'x'.repeat(24000) : '普通说明'});
  await assert.rejects(add({}),/已满/);
  assert.equal((await add({key:'note'})).id,kept.id);
  h.wire.event(h.wire.turns[0],{type:'item',itemId:'done',kind:'message',text:'这是一份结果'});
  h.wire.event(h.wire.turns[0],{type:'done',status:'completed'});
  const complete = await h.get(t.id);
  assert.equal(complete.status,'completed');
  assert.match(complete.events.at(-1).text,/已满/);
  assert.throws(() => tool('summon_read_context',{}),/没有启用/);
  assert.deepEqual(await h.call('deleteContext',{parentId:'p',id:kept.id}),{deleted:true});
  assert.equal((await add({})).content.length,24000);
});

test('首轮与续轮分别计时，工具和进展保留首次开始时间', async ctx => {
  const h = harness(ctx);
  await h.setup(1,'p');
  ctx.mock.timers.enable({apis:['Date'],now:1000});
  const id = await h.dispatch('p','首轮');
  await pump();
  const first = h.wire.turns[0];
  ctx.mock.timers.tick(20);
  h.wire.event(first,{type:'item',itemId:'tool',kind:'tool',phase:'started',title:'命令'});
  h.wire.event(first,{type:'item',itemId:'progress',kind:'progress',phase:'inProgress',title:'进度'});
  const active = await h.get(id);
  assert.deepEqual([active.startedAt,active.turnStartedAt,active.finishedAt,active.priorDurationMs],[1000,1000,null,0]);
  assert.deepEqual(active.events.slice(-2).map(e => [e.time,e.startedAt,e.durationMs]),[[1020,1020,undefined],[1020,1020,undefined]]);
  ctx.mock.timers.tick(80);
  h.wire.event(first,{type:'item',itemId:'tool',kind:'tool',phase:'completed',title:'命令完成'});
  h.wire.event(first,{type:'done',status:'completed'});
  const end = await h.get(id);
  assert.equal(end.events.find(e => e.id === 'tool').durationMs,80);
  assert.equal(end.finishedAt,1100);
  ctx.mock.timers.tick(400);
  await h.call('reply',{taskId:id,text:'请继续'});
  const queued = await h.get(id);
  assert.deepEqual([queued.turnStartedAt,queued.finishedAt,queued.priorDurationMs],[null,null,100]);
  ctx.mock.timers.tick(50);
  await pump();
  const second = await h.get(id);
  assert.deepEqual([second.startedAt,second.turnStartedAt,second.finishedAt,second.priorDurationMs],[1000,1550,null,100]);
});

test('旧 SQLite 幂等迁移保留原始行、历史事件及搜索短句', async ctx => {
  const {DatabaseSync} = require('node:sqlite');
  const h = harness(ctx);
  await h.desk.close();
  // 先模拟只含旧表的已安装库，再让真正的 Store 两次启动迁移。
  const legacy = new DatabaseSync(path.join(h.dir,'history.sqlite'));
  legacy.exec('DROP TABLE context_items');
  const parent = JSON.stringify({id:'p',title:'我想查历史代码',hasTitle:true,cwd:h.dir,createdAt:100,url:null});
  const task = JSON.stringify({id:'old',parentId:'p',cwd:h.dir,title:'老任务',model:'',effort:'',permission:'read-only',
    prompt:'旧输入',status:'completed',createdAt:100,queuedAt:100,updatedAt:300,startedAt:200,finishedAt:300,
    revision:2,threadId:'old-thread',turnId:'old-turn',context:null,questions:[]});
  legacy.prepare('INSERT INTO parents VALUES(?,?)').run('p',parent);
  legacy.prepare('INSERT INTO tasks VALUES(?,?,?)').run('old','p',task);
  legacy.prepare('INSERT INTO events(task,id,data) VALUES(?,?,?)').run('old','result',JSON.stringify({
    id:'result',kind:'message',title:'Codex',text:'留档结果',time:290}));
  legacy.close();
  await h.restart();
  const old = await h.get('old');
  assert.deepEqual([old.turnStartedAt,old.priorDurationMs,old.dependsOn,old.events[0].text],[200,0,[],'留档结果']);
  assert.equal((await h.call('locate',{parentId:'p'})).query,'我想查历史代码');
  const item = await h.call('publishContext',{parentId:'p',key:'old',fromTaskId:'old'});
  await h.restart();
  assert.equal((await h.call('listContext',{parentId:'p',key:'old',full:true}))[0].id,item.id);
  assert.equal(h.desk.store.db.prepare('SELECT data FROM tasks WHERE id=?').get('old').data,task);
  assert.equal(h.desk.store.db.prepare('SELECT data FROM parents WHERE id=?').get('p').data,parent);
});

test('登记后的四次标题同步防抖，真实标题和定位词互不覆盖', async ctx => {
  const requests = [];
  let title = '';
  const h = harness(ctx,{titleRetryMs:[0,4000,12000,30000],titleFetcher:async ids => {
    requests.push([...ids]);
    return {titles:new Map(ids.map(id => [id,title])),endpointReady:true,ok:true};
  }});
  ctx.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const lsHint = {lsAddress:'127.0.0.1:43210',csrfToken:'fixture-never-persist-token'};
  const first = await h.call('registerParent',{id:'p',cwd:h.dir,lastUserInput:'\n 最早能搜索的原话\n第二行',lsHint});
  await h.call('registerParent',{id:'p',title:'后来的调用不替换定位词',lsHint});
  assert.deepEqual([first.title,first.locateText,first.titleSource],['最早能搜索的原话','最早能搜索的原话','user_input']);
  ctx.mock.timers.tick(0);
  await pump();
  assert.equal(requests.length,1);
  title = '反重力自动命名';
  ctx.mock.timers.tick(4000);
  await pump();
  assert.deepEqual(h.desk.store.parents(),[],'异步同步标题也不能让空会话入库');
  await h.call('publishContext',{parentId:'p',title:'标题测试',content:'首条资料'});
  const state = await h.call('snapshot');
  assert.deepEqual([state.parents[0].title,state.parents[0].locateText,state.parents[0].titleSource,state.parents[0].titleSyncedAt],
    ['反重力自动命名','最早能搜索的原话','antigravity',5000]);
  assert.equal((await h.call('locate',{parentId:'p'})).query,'最早能搜索的原话');
  assert.doesNotMatch(JSON.stringify([state,h.desk.store.parents()]),/fixture-never-persist-token|127\.0\.0\.1:43210/);
  ctx.mock.timers.tick(8000); await pump();
  ctx.mock.timers.tick(18000); await pump();
  assert.deepEqual(requests,[['p'],['p'],['p'],['p']]);
  await h.restart();
  assert.equal((await h.call('locate',{parentId:'p'})).title,'反重力自动命名');
});

test('周期刷新只在有活跃客户端时执行；手动同步按父 ID 定位', async ctx => {
  ctx.mock.timers.enable({apis:['setInterval']});
  const fetches = [];
  let active = false;
  const h = harness(ctx,{clientsActive:() => active,titleFetcher:async ids => {
    fetches.push(ids); return {titles:{p:'手动标题'},ok:true,endpointReady:true};
  }});
  await h.setup(1,'p','other');
  for (const parentId of ['p','other']) await h.call('publishContext',{parentId,title:'标题测试',content:'首条资料'});
  ctx.mock.timers.tick(45000);
  assert.deepEqual(fetches,[]);
  const manual = await h.call('syncTitles',{parentId:'p'});
  assert.deepEqual(manual.parents.map(p => p.title),['手动标题']);
  active = true;
  ctx.mock.timers.tick(45000);
  await pump();
  assert.deepEqual(fetches[0],['p']);
  assert.deepEqual(new Set(fetches[1]),new Set(['p','other']));
  assert.equal((await h.call('snapshot')).connection.antigravity.titleSyncOk,true);
  await assert.rejects(h.call('syncTitles',{parentId:'foreign'}),/未找到父会话/);
});

test('空历史保留在库中但不进目录；首条任务或资料遇到 SQLite 写入错误时一起回滚', async ctx => {
  const h=harness(ctx), legacy={id:'old-empty',title:'反重力会话 · old-empt',createdAt:Date.now()};
  h.desk.store.parent(legacy);
  await h.restart();
  const store=h.desk.store;
  await h.call('noteParent',{id:'old-empty',title:'仅内存标题'});
  await h.call('noteParent',{id:'hint-only',cwd:h.dir});
  assert.deepEqual(store.parents(),[legacy]);
  assert.deepEqual((await h.call('snapshot')).parents,[]);
  assert.deepEqual(await h.call('listContext',{parentId:'hint-only'}),[]);
  await h.call('registerParent',{id:'fresh-task',cwd:h.dir});
  await h.call('registerParent',{id:'fresh-note',cwd:h.dir});
  await assert.rejects(h.call('dispatch',{parentId:'fresh-task',prompt:' '}),/请填写/);
  await assert.rejects(h.call('publishContext',{parentId:'fresh-note',title:'空',content:''}),/资料内容/);
  assert.deepEqual(store.parents(),[legacy]);
  for (const [table, action, payload] of [
    ['events','dispatch',{parentId:'fresh-task',prompt:'第一单'}],
    ['context_items','publishContext',{parentId:'fresh-note',title:'规划',content:'第一份资料'}]
  ]) {
    store.db.exec(`CREATE TRIGGER reject_first BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT,'fixture rollback'); END`);
    await assert.rejects(h.call(action,payload),/fixture rollback/);
    store.db.exec('DROP TRIGGER reject_first');
    assert.deepEqual(store.parents(),[legacy]);
    assert.deepEqual(store.tasks(),[]);
    assert.deepEqual(store.contexts(payload.parentId),[]);
    assert.deepEqual((await h.call('snapshot')).parents,[]);
  }
  const t=await h.call('dispatch',{parentId:'fresh-task',prompt:'第一单'});
  await h.call('publishContext',{parentId:'fresh-note',title:'规划',content:'第一份资料'});
  assert.equal(store.events(t.id)[0].text,'第一单');
  const state=await h.call('snapshot');
  assert.deepEqual(state.parents.map(p=>[p.id,p.taskCount,p.contextCount]).sort(),[['fresh-note',0,1],['fresh-task',1,0]]);
  assert.equal(store.parents().length,3);
});

test('从宿主只读索引核对两个新对话；阻止子代理、串会话和多根目录猜测', async ctx => {
  const fs=require('node:fs'), {randomUUID}=require('node:crypto'), {DatabaseSync}=require('node:sqlite');
  const {pathToFileURL}=require('node:url'), {readConversation}=require('../src/antigravity-conversations.cjs');
  let file;
  const h=harness(ctx,{conversationReader:id=>readConversation(id,file)});
  file=path.join(h.dir,'conversation_summaries.db');
  const projectA=path.join(h.dir,'工程 A'), projectB=path.join(h.dir,'工程 B');
  for (const dir of [projectA,projectB]) fs.mkdirSync(dir);
  const A=randomUUID(), B=randomUUID(), child=randomUUID();
  const db=new DatabaseSync(file);
  db.exec('CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, title TEXT, workspace_uris TEXT, parent_conversation_id TEXT, nesting_depth INTEGER)');
  const insert=db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?)');
  insert.run(A,'新对话 A',JSON.stringify([pathToFileURL(projectA).href]),'',0);
  insert.run(B,'新对话 B',JSON.stringify([pathToFileURL(projectA).href,pathToFileURL(projectB).href]),'',0);
  insert.run(child,'子代理','[]',A,1);
  db.close();
  await h.call('registerParent',{id:'old',cwd:h.dir});
  const old=await h.call('dispatch',{parentId:'old',prompt:'其他对话任务'});
  const a={id:A,workspaceUris:[pathToFileURL(projectB).href]}, b={id:B};
  assert.equal((await h.call('snapshot',{conversation:{id:null}})).currentConversationStatus,'no_conversation');
  assert.equal((await h.call('snapshot',{conversation:{id:randomUUID()}})).currentConversationStatus,'unverified');
  await assert.rejects(h.call('registerParent',{id:randomUUID(),verifyHost:true,writes:true}),/尚未确认/);
  await h.call('registerParent',{id:randomUUID(),verifyHost:true,writes:true,nestingDepth:0});
  assert.equal((await h.call('snapshot',{conversation:{id:child}})).currentConversationStatus,'subagent');
  await assert.rejects(h.call('registerParent',{id:child,verifyHost:true}),/子代理/);
  await assert.rejects(h.call('registerParent',{id:child,depth:1}),/子代理/);
  await assert.rejects(h.call('dispatch',{parentId:child,conversation:{id:child},prompt:'不能派单'}),/子代理/);
  const opening=await h.call('snapshot',{conversation:a});
  assert.equal(opening.currentParent.id,A);
  assert.deepEqual(opening.currentParent.workspacePaths,[projectA]);
  assert.equal(opening.detailTaskId,null);
  assert.deepEqual(opening.parents.map(p=>p.id),['old']);
  assert.equal((await h.call('snapshot',{taskId:old.id})).currentParent,null);
  assert.deepEqual(h.desk.store.parents().map(p=>p.id),['old']);
  await assert.rejects(h.call('dispatch',{parentId:'old',conversation:a,prompt:'串会话'}),/无法确认/);
  await assert.rejects(h.call('dispatch',{parentId:B,conversation:b,prompt:'猜目录'}),/多个工作区/);
  await assert.rejects(h.call('agentDispatch',{parentId:B,workspaceRoot:projectA,prompt:'代替用户选目录'}),/多个工作区/);
  const ta=await h.call('dispatch',{parentId:A,conversation:a,prompt:'A 的第一单'});
  const tb=await h.call('dispatch',{parentId:B,conversation:b,workspaceRoot:projectB,prompt:'B 的第一单'});
  assert.deepEqual([ta.parentId,ta.cwd,tb.parentId,tb.cwd],[A,projectA,B,projectB]);
  const final=await h.call('snapshot',{conversation:b});
  assert.equal(final.detailTaskId,tb.id);
  assert.equal(final.currentParent.taskCount,1);
  assert.deepEqual(new Set(final.parents.map(p=>p.id)),new Set(['old',A,B]));
  assert.equal((await h.call('snapshot',{conversation:a,since:final.revision,currentKey:final.currentKey})).currentParent.id,A);
});

test('HUD 安全探活不杀轮次；强制重连先中断旧轮并在握手后调度', async ctx => {
  const h = harness(ctx);
  await h.setup(1,'p');
  let status = 'error', healthCalls = 0, limitReads = 0;
  const restarts = [];
  h.wire.statusSnapshot = () => ({status,lastError:status === 'error' ? '模拟连接异常' : null});
  h.wire.healthCheck = async () => { healthCalls++; return h.wire.statusSnapshot(); };
  h.wire.capabilities = async () => ({models:[{id:'test',name:'测试模型',efforts:['high']}],errors:{}});
  h.wire.limits = async () => { limitReads++; return {planType:'fixture'}; };
  const gate = deferred();
  h.wire.reconnect = async options => {
    restarts.push(options);
    h.wire.emit('event',{type:'disconnect',error:'用户手动重连'});
    await gate.promise;
    status = 'connected';
  };
  const running = await h.dispatch('p','当前任务'), queued = await h.dispatch('p','等待任务');
  await pump();
  await assert.rejects(h.call('reconnectCodex'),/仍有活跃任务/);
  assert.equal((await h.get(running)).status,'running');
  assert.equal(restarts.length,0);
  status = 'connected';
  assert.equal((await h.call('reconnectCodex')).codex.status,'connected');
  assert.equal(healthCalls,2);
  const restarting = h.call('reconnectCodex',{force:true});
  await pump();
  assert.equal((await h.get(running)).status,'interrupted');
  assert.equal((await h.get(queued)).status,'queued');
  gate.resolve();
  assert.equal((await restarting).codex.status,'connected');
  await pump();
  assert.deepEqual(restarts,[{force:true}]);
  assert.equal((await h.get(queued)).status,'running');
  const health = await h.call('healthCheck',{parentId:'p',taskId:queued});
  assert.equal(health.connection.daemon.pid,process.pid);
  assert.equal(health.models[0].id,'test');
  assert.equal(health.limits.planType,'fixture');
  assert.equal(limitReads,1);
});

test('新偏好完整验证；Sidecar 和面板读到同一个默认等待上限', async ctx => {
  const h = harness(ctx);
  const defaults = (await h.call('snapshot')).uiPrefs;
  assert.deepEqual([defaults.projectPageSize,defaults.collapseSteps,defaults.density,defaults.fontScale,defaults.settingsTab],
    [5,true,'comfortable','md','codex']);
  const collapsedParents = Array.from({length:1001},(_,i) => 'p'+i);
  const prefs = await h.call('uiPrefs',{projectPageSize:0,collapseSteps:false,density:'compact',fontScale:'lg',
    settingsTab:'collaboration',defaultWaitCapSec:1800,collapsedParents});
  assert.equal(prefs.collapsedParents.length,1001);
  assert.equal((await h.call('snapshot')).settings.defaultWaitCapSec,1800);
  await assert.rejects(h.call('uiPrefs',{projectPageSize:2}),/无效/);
  await assert.rejects(h.call('settings',{defaultWaitCapSec:1801}),/60 到 1800/);
  await h.call('settings',{defaultWaitCapSec:60,sharedContextEnabled:false});
  await h.restart();
  const after = await h.call('snapshot');
  assert.deepEqual(after.uiPrefs,{...prefs,defaultWaitCapSec:60});
  assert.equal(after.settings.defaultWaitCapSec,60);
  assert.equal(after.settings.sharedContextEnabled,false);
  assert.equal(h.desk.store.preference('uiPrefs').defaultWaitCapSec,undefined);
  assert.deepEqual(await h.call('waitDefaults'),{defaultWaitCapSec:60});
});

test('旧库等待上限只迁移一次，后续只从 settings 读取', async ctx=>{
  const h=harness(ctx);
  h.desk.store.save('uiPrefs',{defaultWaitCapSec:90,fontScale:'lg'});
  await h.restart();
  assert.deepEqual(await h.call('waitDefaults'),{defaultWaitCapSec:90});
  assert.equal(h.desk.store.preference('settings').defaultWaitCapSec,90);
  assert.equal(h.desk.store.preference('uiPrefs').defaultWaitCapSec,undefined);
  assert.equal((await h.call('snapshot')).uiPrefs.fontScale,'lg');
  await h.call('settings',{defaultWaitCapSec:120});
  await h.restart();
  assert.deepEqual(await h.call('waitDefaults'),{defaultWaitCapSec:120});
});

test('重启恢复：已在运行的任务不重放，尚未提交的续聊在原线程执行，历史与输入都保留', async (ctx) => {
  const h = harness(ctx);
  await h.setup(1, 'p');
  const initial = '    阅读以下缩进的代码片段\n';
  const a = await h.dispatch('p', initial);
  await pump();
  const first = h.wire.turns[0];
  assert.equal(first.prompt, initial);
  h.wire.event(first, { type: 'done', status: 'completed' });
  const b = await h.dispatch('p', '另一项工作');
  await pump();
  const active = h.wire.turns[1];
  h.wire.event(active, { type: 'delta', itemId: 'partial', text: '尚未结束的输出' });
  const follow = '    继续刚才的分析：\n  这行有缩进\n请保留代码细节。\n';
  await h.call('agentReply', { parentId: 'p', taskId: a, text: follow });
  assert.equal((await h.get(a)).status, 'queued');
  await h.restart();
  await pump();
  const stopped = await h.get(b);
  assert.equal(stopped.status, 'interrupted');
  assert.equal(stopped.events.find((e) => e.id === 'partial')?.text, '尚未结束的输出');
  assert.equal(stopped.threadId, active.threadId);
  assert.deepEqual(
    h.wire.turns.map((t) => [t.threadId, t.prompt]),
    [[first.threadId, follow]],
  );
  const resumed = await h.get(a);
  assert.deepEqual(
    resumed.events.filter((e) => e.kind === 'user').map((e) => e.text),
    [initial, follow],
  );
  const state = await h.call('snapshot', { taskId: b });
  assert.equal(state.settings.maxConcurrent, 1);
  assert.equal(state.settings.permission, 'read-only');
  assert.equal(state.tasks.find((t) => t.id === a).events, undefined);
  assert.equal(state.tasks.find((t) => t.id === b).events.length, stopped.events.length);
  await pump();
});

test('即便两父会话同名，回复、取消和查询也不能跨父会话；代理不可自行提权', async (ctx) => {
  const h = harness(ctx);
  await h.setup(1, 'left', 'right');
  const id = await h.dispatch('left', '隔离测试');
  await pump();
  const turn = h.wire.turns[0];
  h.wire.event(turn, { type: 'question', kind: 'question', requestId: '7', text: '下一步？' });
  for (const action of ['get', 'wait', 'agentReply', 'cancel']) {
    await assert.rejects(
      h.call(action, {
        parentId: 'right',
        taskId: id,
        requestId: '7',
        text: '错误会话的回复',
        timeoutMs: 0,
      }),
      /当前父会话/,
    );
  }
  await assert.rejects(
    h.call('agentDispatch', {
      parentId: 'right',
      prompt: '只读分析',
      permission: 'danger-full-access',
    }),
    /提高默认访问权限/,
  );
  assert.equal((await h.get(id)).status, 'waiting');
  assert.equal(h.wire.answers.length, 0);
  assert.equal(h.wire.stops.length, 0);
});

test('问题按原编号答复；失败可重试，重复提交被拒绝，只有本人可作权限决定', async (ctx) => {
  const h = harness(ctx);
  await h.setup(1, 'p');
  const id = await h.dispatch('p', '检查输入');
  await pump();
  const turn = h.wire.turns[0];
  const reply = (action, requestId, answer) =>
    h.call(action, { parentId: 'p', taskId: id, requestId, ...answer });
  h.wire.event(turn, {
    type: 'question',
    kind: 'question',
    requestId: 'q',
    text: '请选择格式',
    questions: [{ id: 'format', text: '格式' }],
  });
  h.wire.event(turn, {
    type: 'question',
    kind: 'approval',
    requestId: 'a',
    text: '允许执行吗？',
    options: ['accept', 'decline'],
  });
  await assert.rejects(reply('agentReply', 'outdated', { text: '旧答复' }), /问题已变更/);
  const values = { answers: { format: ['中文列表'] } };
  h.wire.holdAnswer = deferred();
  const sending = reply('agentReply', 'q', values);
  await assert.rejects(reply('agentReply', 'q', values), /正在提交/);
  h.wire.holdAnswer.reject(Error('模拟对端暂时断开'));
  await assert.rejects(sending, /断开/);
  assert.equal((await h.get(id)).pending.requestId, 'q');
  h.wire.holdAnswer = null;
  await reply('agentReply', 'q', values);
  assert.deepEqual(h.wire.answers.at(-1).answers, values.answers);
  assert.equal((await h.get(id)).pending.requestId, 'a');
  await assert.rejects(reply('agentReply', 'a', { text: 'accept' }), /本人/);
  await reply('reply', 'a', { text: 'decline' });
  assert.equal((await h.get(id)).status, 'running');
  assert.equal(h.wire.answers.at(-1).text, 'decline');
  await assert.rejects(reply('reply', 'a', { text: 'accept' }), /已经处理/);
  h.wire.event(turn, {
    type: 'question',
    kind: 'question',
    humanOnly: true,
    requestId: 'h',
    text: '手动确认',
  });
  await assert.rejects(reply('agentReply', 'h', { text: '代替用户回答' }), /本人/);
  assert.equal((await h.get(id)).pending.requestId, 'h');
});

test('完成通知可能早于启动应答；迟到的启动应答不能把已完成任务复活', async (ctx) => {
  const h = harness(ctx);
  await h.setup(1, 'p');
  h.wire.holdStart = deferred();
  const id = await h.dispatch('p', '快速分析');
  await pump();
  const turn = h.wire.turns[0];
  const during = await h.get(id);
  assert.equal(during.turnId, null);
  const waiting = h.call('wait', {
    parentId: 'p',
    taskId: id,
    since: during.revision,
    timeoutMs: 1000,
  });
  h.wire.event(turn, { type: 'done', status: 'completed' });
  assert.equal((await waiting).status, 'completed');
  h.wire.holdStart.resolve();
  await pump();
  assert.equal((await h.get(id)).status, 'completed');
  assert.equal(h.wire.turns.length, 1);
});

// 用真实事务在事件写入点抛错：此前的任务行也必须回滚，不得唤醒下一轮。
test('事务失败不发布任务、续聊、答复或设置，也不释放运行名额', async ctx => {
  const h=harness(ctx);
  await h.setup(1,'p');
  const store=h.desk.store;
  const id=await h.dispatch('p','第一轮');
  await pump();
  const turn=h.wire.turns[0];
  h.wire.event(turn,{type:'question',kind:'question',requestId:'q',text:'继续吗？'});
  const rev=h.desk.rev, put=store.putEvent;
  store.putEvent=()=>{throw Error('写入失败');};
  await assert.rejects(h.call('reply',{taskId:id,requestId:'q',text:'继续'}),/写入失败/);
  assert.equal(h.wire.answers.length,0);
  assert.equal((await h.get(id)).pending.requestId,'q');
  await assert.rejects(h.dispatch('p','不应启动'),/写入失败/);
  assert.equal(h.desk.tasks.size,1);
  assert.throws(()=>h.desk.finish(h.desk.tasks.get(id),'failed','原因'),/写入失败/);
  assert.equal(h.desk.busy.size,1);
  assert.equal(h.desk.runs.size,1);
  assert.equal(h.desk.rev,rev);
  store.putEvent=put;
  h.wire.event(turn,{type:'done',status:'completed'});
  const before=await h.get(id);
  store.putEvent=()=>{throw Error('写入失败');};
  await assert.rejects(h.call('reply',{taskId:id,text:'未提交的续聊'}),/写入失败/);
  store.putEvent=put;
  await pump();
  assert.deepEqual(await h.get(id),before);
  assert.equal(store.tasks()[0].status,'completed');
  assert.equal(h.wire.turns.length,1);
  const save=store.save;
  store.save=()=>{throw Error('设置失败');};
  await assert.rejects(h.call('settings',{maxConcurrent:2}),/设置失败/);
  assert.equal(h.desk.settings.maxConcurrent,1);
  store.save=save;
});

test('定时刷盘失败只丢弃未提交批次，后续增量仍能落盘', async ctx => {
  const h=harness(ctx); await h.setup(1,'p');
  const id=await h.dispatch('p','流式刷盘'); await pump();
  const turn=h.wire.turns[0], store=h.desk.store;
  const log=ctx.mock.method(console,'error',()=>{});
  const fault=ctx.mock.method(store,'putEvent',()=>{throw Error('模拟磁盘写入失败');});
  ctx.mock.timers.enable({apis:['setTimeout']});
  // 在真实事务提交前注入一次故障，再推进真实的定时刷盘回调。
  h.wire.event(turn,{type:'delta',itemId:'stream',text:'未落盘'});
  ctx.mock.timers.tick(150);
  assert.deepEqual(log.mock.calls[0].arguments,['流式输出刷盘失败：','模拟磁盘写入失败']);
  assert.equal(h.desk.streams.has(id),false);
  assert.equal(store.event(id,'stream'),undefined);
  assert.equal((await h.get(id)).status,'running');
  fault.mock.restore();
  h.wire.event(turn,{type:'delta',itemId:'stream',text:'恢复落盘'});
  ctx.mock.timers.tick(150);
  assert.equal(store.event(id,'stream').text,'恢复落盘');
});

test('同步事件写入异常不离开事件发射器；终态补写后才让出并发名额', async ctx => {
  const h = harness(ctx); await h.setup(1,'p');
  const id = await h.dispatch('p','会遇到写入故障');
  const next = await h.dispatch('p','下一单');
  await pump();
  const turn = h.wire.turns[0], store = h.desk.store;
  const log = ctx.mock.method(console,'error',()=>{});
  const fault = ctx.mock.method(store,'task',()=>{throw Error('模拟 SQLite 故障');});
  ctx.mock.timers.enable({apis:['setTimeout']});
  assert.doesNotThrow(()=>h.wire.event(turn,{type:'item',itemId:'log',kind:'progress',text:'失败的写入'}));
  assert.doesNotThrow(()=>h.wire.event(turn,{type:'done',status:'completed'}));
  assert.equal((await h.get(id)).status,'running');
  assert.equal((await h.get(next)).status,'queued');
  assert.equal(h.desk.busy.size,1);
  assert.deepEqual(log.mock.calls.map(c=>c.arguments[0]),['Codex 事件未落盘：','Codex 结束事件未落盘：']);
  fault.mock.restore();
  ctx.mock.timers.tick(2000);
  await pump();
  assert.equal((await h.get(id)).status,'completed');
  assert.equal((await h.get(next)).status,'running');
});

test('排队转运行写盘失败后自动重试，不提前启动也不重复派单', async ctx => {
  const h = harness(ctx); await h.setup(1,'p');
  const id = await h.dispatch('p','暂时不能落盘');
  ctx.mock.timers.enable({apis:['setTimeout']});
  const log = ctx.mock.method(console,'error',()=>{});
  const fault = ctx.mock.method(h.desk.store,'task',()=>{throw Error('模拟 SQLite 忙');});
  await pump();
  assert.equal((await h.get(id)).status,'queued');
  assert.equal(h.wire.turns.length,0);
  assert.equal(log.mock.calls.length,1);
  fault.mock.restore();
  ctx.mock.timers.tick(2000);
  await pump();
  assert.equal((await h.get(id)).status,'running');
  assert.equal(h.wire.turns.length,1);
});

// 用可控的两个启动关口分别覆盖「已有线程无轮次」和「已有轮次未收到确认」。
test('停止立即可见、重复停止幂等；未发起轮次时主动退订', async ctx => {
  const h=harness(ctx); await h.setup(1,'p');
  const gate=deferred(), released=[];
  h.wire.open=()=>gate.promise;
  h.wire.releaseThread=async id=>released.push(id);
  const id=await h.dispatch('p','取消测试'); await pump();
  const stop=await h.call('cancel',{taskId:id});
  assert.equal(stop.stopRequested,true);
  assert.equal(h.desk.store.tasks()[0].stopRequested,true);
  assert.equal((await h.call('cancel',{taskId:id})).revision,stop.revision);
  gate.resolve({threadId:'opened',model:'test'}); await pump();
  assert.deepEqual(released,['opened']); assert.equal(h.wire.turns.length,0);
  assert.equal((await h.get(id)).status,'cancelled');
});
test('轮次启动后补发停止失败，恢复可停止状态并继续接收结果', async ctx => {
  const h=harness(ctx); await h.setup(1,'p');
  h.wire.holdStart=deferred();
  h.wire.interrupt=async()=>{throw Error('对端拒绝中断');};
  const id=await h.dispatch('p','启动中'); await pump();
  assert.equal((await h.call('cancel',{taskId:id})).stopRequested,true);
  h.wire.holdStart.resolve(); await pump();
  const t=await h.get(id);
  assert.equal(t.status,'running'); assert.equal(t.stopRequested,false);
  h.wire.event(h.wire.turns[0],{type:'done',status:'completed'});
  assert.equal((await h.get(id)).status,'completed');
});

test('真实 Codex 协议：启动应答丢失后，取消仍向真实轮次发出 interrupt 并等它结束', async ctx => {
  const frames = [];
  const h = harness(ctx,{makeWire:()=>{
    const client = new CodexClient();
    client.connect = async()=>{};
    client.limits = async()=>({});
    client._write = frame => {
      frames.push(frame);
      if (frame.method !== 'turn/start') queueMicrotask(()=>client._receive({id:frame.id,
        result:frame.method === 'thread/start' ? {thread:{id:'thread-'+frame.id}} : {}}));
    };
    return client;
  }});
  await h.setup(1,'p');
  ctx.mock.timers.enable({apis:['setTimeout']});
  const id = await h.dispatch('p','启动应答会丢失');
  const queued = await h.dispatch('p','不抢名额');
  await pump();
  const {threadId} = frames.find(f=>f.method==='turn/start').params;
  assert.equal((await h.get(id)).turnId,null);
  assert.equal((await h.call('cancel',{taskId:id})).stopRequested,true);
  ctx.mock.timers.tick(90000);
  await pump();
  assert.equal((await h.get(queued)).status,'queued');
  const turn = {threadId,turn:{id:'actual-turn',status:'inProgress'}};
  h.wire._receive({method:'turn/started',params:turn});
  await pump();
  assert.deepEqual(frames.filter(f=>f.method==='turn/interrupt').map(f=>f.params),[{threadId,turnId:'actual-turn'}]);
  assert.equal((await h.get(id)).status,'running');
  assert.equal((await h.get(queued)).status,'queued');
  h.wire._receive({method:'turn/completed',params:{...turn,turn:{...turn.turn,status:'interrupted'}}});
  await pump();
  assert.equal((await h.get(id)).status,'cancelled');
  assert.equal((await h.get(queued)).status,'running');
});

test('批量停止只触达当前父会话，返回逐项结果；排队项不等 interrupt 回包', async ctx => {
  const h = harness(ctx); await h.setup(1,'p','other');
  const running = await h.dispatch('p','正在运行');
  const queued = await h.dispatch('p','正在排队');
  const other = await h.dispatch('other','另一会话');
  await pump();
  const interrupt = deferred();
  h.wire.interrupt = ()=>interrupt.promise;
  const batch = h.call('cancelBatch',{parentId:'p',taskIds:[running,queued,other,queued]});
  assert.equal((await h.get(queued)).status,'cancelled');
  assert.equal((await h.get(other)).status,'queued');
  interrupt.reject(Error('中断被拒绝'));
  const result = await batch;
  assert.deepEqual(result,{results:[{taskId:running,ok:false,error:'中断被拒绝'},{taskId:queued,ok:true},
    {taskId:other,ok:false,error:'当前父会话中没有这个任务。'}],cancelledCount:1,failedCount:2});
  h.wire.interrupt = async()=>{};
  h.wire.event(h.wire.turns[0],{type:'question',kind:'approval',requestId:'approval',text:'是否批准？'});
  const autoQueued = await h.dispatch('p','等待前项结束');
  assert.deepEqual(await h.call('cancelBatch',{parentId:'p'}),{
    results:[{taskId:running,ok:true},{taskId:autoQueued,ok:true}],cancelledCount:2,failedCount:0});
  assert.equal((await h.get(running)).stopRequested,true);
  assert.equal((await h.get(other)).status,'queued');
});

test('最新事件时间取更新而非首次开始；快照保留流式进展子类型', async ctx => {
  const h = harness(ctx); await h.setup(1,'p');
  const id = await h.dispatch('p','检查静默时间');
  await pump();
  ctx.mock.timers.enable({apis:['setTimeout']});
  const at = Date.now()+1000, turn = h.wire.turns[0];
  for (const time of [at,at+50]) h.wire.event(turn,{type:'delta',itemId:'thought',kind:'progress',
    subtype:'reasoning',text:'摘要',at:time});
  ctx.mock.timers.tick(150);
  const state = await h.call('snapshot',{taskId:id});
  assert.equal(state.tasks[0].events.at(-1).time,at);
  assert.equal(state.tasks[0].events.at(-1).subtype,'reasoning');
  assert.equal(state.tasks[0].lastEventAt,at+50);
  h.wire.event(turn,{type:'item',itemId:'thought',kind:'progress',subtype:'reasoning',phase:'completed',at:at+100});
  assert.equal((await h.get(id)).lastEventAt,at+100);
  assert.equal((await h.call('cancel',{taskId:id})).lastEventAt,at+100);
});

test('按最长项目根、普通目录和无项目分组；最近有任务动静的会话排在前面', async ctx => {
  const h=harness(ctx),fs=require('node:fs'),{pathToFileURL}=require('node:url');
  const projects=path.join(h.dir,'projects'),root=path.join(h.dir,'配置项目'),sub=path.join(root,'子目录');
  const x=path.join(h.dir,'甲','demo'),y=path.join(h.dir,'乙','demo');
  for (const dir of [projects,sub,x,y]) fs.mkdirSync(dir,{recursive:true});
  // 故意放入损坏文件和更具体的 sidecar；它们都不能抢走普通项目归属。
  fs.writeFileSync(path.join(projects,'bad.json'),'{');
  const config=(id,name,dir,extra={})=>fs.writeFileSync(path.join(projects,id+'.json'),JSON.stringify({
    id,name,projectResources:{resources:[{gitFolder:{folderUri:pathToFileURL(dir).href}}]},...extra}));
  config('outer','外层',root); config('inner','子项目',sub); config('internal','内部',x,{sidecar:false});
  for(const [id,cwd,roots] of [['p',x,[sub]],['x',x,[]],['y',y,[]],['none','',[]]])
    await h.call('registerParent',{id,cwd,workspacePaths:roots});
  for(const parentId of ['x','y','none']) await h.call('publishContext',{parentId,title:'保留分组',content:'只有资料'});
  const id=await h.dispatch('p','测试摘要'); await pump();
  const turn=h.wire.turns[0];
  h.wire.event(turn,{type:'item',kind:'progress',itemId:'m',text:'进展\n  '+ '好'.repeat(180)});
  h.wire.event(turn,{type:'question',kind:'question',requestId:'q',text:'下一步\n  做什么？'});
  // 较早进展收到迟到的完成通知，时间线更新原行，但摘要仍应是后来的问题。
  h.wire.event(turn,{type:'item',kind:'progress',itemId:'m',text:'迟到的进展通知'});
  const state=await h.call('snapshot'),[first]=state.parents;
  assert.deepEqual([first.id,first.projectKey,first.projectId,first.projectName,first.projectRoot],['p','project:inner','inner','子项目',sub]);
  assert.deepEqual(first.workspacePaths,[sub]); assert.equal(first.taskCount,1); assert.equal(first.waitingCount,1);
  assert.equal(first.lastActivityAt,(await h.get(id)).updatedAt);
  assert.equal(state.tasks[0].summary,'下一步 做什么？');
  assert.deepEqual(state.parents.filter(p=>p.projectKey.startsWith('cwd:')).map(p=>p.projectName).sort(),['甲/demo','乙/demo'].sort());
  const none=state.parents.find(p=>p.id==='none');
  assert.deepEqual([none.projectKey,none.projectName,none.projectId,none.projectRoot],['none','无项目',null,'']);
  await pump();
  const before=await h.call('snapshot');
  assert.deepEqual(await h.call('snapshot',{since:before.revision}),{unchanged:true,revision:before.revision});
  config('inner','改名后的项目',sub);
  h.desk.projects.until=0;
  const renamed=await h.call('snapshot',{since:before.revision});
  assert.ok(renamed.revision>before.revision);
  assert.equal(renamed.parents.find(p=>p.id==='p').projectName,'改名后的项目');
});

test('面板偏好持久化、去重，非法补丁不能部分写入', async ctx => {
  const h=harness(ctx);
  const result=await h.call('uiPrefs',{sortBy:'oldestActivity',dateFilter:'custom',dateFrom:'2024-02-29',collapsedParents:['p','p']});
  assert.deepEqual(result.collapsedParents,['p']);
  await assert.rejects(h.call('uiPrefs',{viewTab:'active',dateTo:'2025-02-29'}),/无效/);
  await h.restart();
  assert.deepEqual((await h.call('snapshot')).uiPrefs,result);
});

test('语言默认跟系统且只接收四个值；旧版忽略库中未知偏好并保留已知键', async ctx => {
  const h = harness(ctx);
  assert.equal((await h.call('snapshot')).uiPrefs.locale,'auto');
  for (const locale of ['zh-CN','en','ja','auto'])
    assert.equal((await h.call('uiPrefs',{locale})).locale,locale);
  await assert.rejects(h.call('uiPrefs',{locale:'en-US'}),/无效：locale/);
  await assert.rejects(h.call('uiPrefs',{futureFlag:true}),/无效：futureFlag/);
  await h.call('uiPrefs',{locale:'ja',collapsedProjects:['none']});
  const oldPrefs = h.desk.store.preference('uiPrefs');
  assert.equal(Object.hasOwn(oldPrefs,'locale'),false);
  assert.deepEqual(oldPrefs.collapsedProjects,['__no_project__']);
  h.desk.store.save('uiPrefs',{...oldPrefs,futureFlag:true});
  await h.restart();
  const {uiPrefs} = await h.call('snapshot');
  assert.equal(uiPrefs.locale,'ja');
  assert.equal(Object.hasOwn(uiPrefs,'futureFlag'),false);
  assert.deepEqual(uiPrefs.collapsedProjects,['none']);
});

test('强制读取独立于能力发现；过期读取不能覆盖推送，断线保留数值', async ctx => {
  const h=harness(ctx), gate=deferred();
  h.wire.limits=()=>gate.promise;
  const slow=h.call('refreshLimits');
  const data={planType:'plus',fiveHour:{remainingPercent:57}};
  h.wire.emit('event',{type:'limits',limits:data});
  gate.resolve({planType:'old'});
  assert.equal((await slow).planType,'plus');
  h.wire.emit('event',{type:'disconnect',error:'断线'});
  const after=(await h.call('snapshot')).limits;
  assert.equal(after.status,'error'); assert.equal(after.fiveHour.remainingPercent,57);
  h.wire.limits=async()=>({planType:'prolite'});
  const fresh=await h.call('refreshLimits');
  assert.equal(fresh.status,'ready'); assert.equal(fresh.planType,'prolite');
});

// 手工破坏测试库里的单条 JSON；恢复路径只能跳过坏行，不能删除或重写它。
test('损坏记录逐条隔离并保留原始字节',async ctx=>{
  const h=harness(ctx); await h.setup(1,'good','bad');
  const store=h.desk.store, id=await h.dispatch('good','健康记录');
  store.db.prepare('UPDATE parents SET data=? WHERE id=?').run('{','bad');
  store.db.prepare('INSERT INTO tasks VALUES(?,?,?)').run('broken','good','{');
  store.db.prepare('INSERT INTO events(task,id,data) VALUES(?,?,?)').run(id,'broken','{');
  assert.deepEqual(store.parents().map(p=>p.id),['good']);
  assert.deepEqual(store.tasks().map(t=>t.id),[id]);
  assert.equal(store.events(id).length,1);
  assert.equal(store.db.prepare('SELECT data FROM tasks WHERE id=?').get('broken').data,'{');
});

// 显式控制子进程的退出时刻：先刷未满 150ms 的输出，等待期间库仍可读。
test('关闭先刷最后一段输出，等待 Codex 退出后才关 SQLite',async ctx=>{
  const h=harness(ctx);await h.setup(1,'p');
  const id=await h.dispatch('p','结束测试');await pump();
  const gate=deferred();
  h.wire.close=()=>gate.promise;
  h.wire.event(h.wire.turns[0],{type:'delta',itemId:'tail',text:'最后一段'});
  const closing=h.desk.close();
  assert.equal(h.desk.store.event(id,'tail').text,'最后一段');
  gate.resolve();await closing;
  assert.throws(()=>h.desk.store.tasks());
});

for (const failAt of ['刷盘','关库']) {
  test(`关闭时${failAt}失败仍会关闭 Codex`,async ctx=>{
    const h=harness(ctx); await h.setup(1,'p');
    const id=await h.dispatch('p','关闭故障'); await pump();
    const store=h.desk.store, stop=ctx.mock.method(h.wire,'close');
    const error=Error('模拟'+failAt+'失败');
    h.wire.event(h.wire.turns[0],{type:'delta',itemId:'tail',text:'待刷盘'});
    // 单独验证两条异常路径，关库故障注入时仍释放真实的测试数据库。
    if (failAt==='刷盘') ctx.mock.method(store,'putEvent',()=>{throw error;});
    else {
      const closeStore=store.close.bind(store);
      ctx.mock.method(store,'close',()=>{closeStore(); throw error;});
    }
    await assert.rejects(h.desk.close(),err=>err===error);
    assert.equal(stop.mock.callCount(),1);
    assert.equal(h.desk.streams.has(id),false);
    assert.throws(()=>store.tasks());
  });
}
