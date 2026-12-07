'use strict';
// MCP 公开代理工具与两个面板入口；面板凭证只在当前连接有效。
// 更新动作直接交给独立引擎，查看版本不需要唤醒任务调度器。
const crypto = require('node:crypto');
const path = require('node:path');
const {AGENT_TOOLS,APP_TOOL,PANEL,registration,verify,withoutBinding} = require('./binding.cjs');
const {URI,MIME,renderResource} = require('./resource.cjs');
const {version} = require('../package.json');
const {createUpdater,UPDATE_ACTIONS,updateAction} = require('../src/updater.cjs');
const {leaveInstallCwd} = require('../src/paths.cjs');
const sdk = require('./dist/sdk.cjs');
const str={type:'string'},int={type:'integer',minimum:0};
const strings={type:'array',items:str}, bool={type:'boolean'};
const waitMaxMs=60000;
const binding={type:'string',description:'由 Antigravity Hook 注入，请省略。'};
const obj=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const id={taskId:str}, bound=(props,req)=>obj({...props,hostBinding:binding},req);
// 左栏只由 MCP 注册；Sidecar 仍只占对话旁的右栏入口。
const panelMeta={ui:{resourceUri:URI},'com.google.antigravity/ui':{entrypoints:[
  {type:'aux_pane',title:'agy召唤符'},{type:'global',title:'agy召唤符'}
]}};
const UI_ACTIONS=new Set(require('./ui-actions.cjs'));
const toolDefs=[
  {name:PANEL,title:'agy召唤符',description:'打开侧面板查看任务、额度、设置和待答问题。',inputSchema:bound({}),_meta:panelMeta},
  {name:'codex_dispatch',description:'向当前父会话派单，可指定依赖与协作资料；立即返回 taskId 和后台等待命令。常规开发、构建、测试任务请省略 permission，自动继承用户在设置中选定的默认权限（例如「完整权限」）；仅在纯只读分析或审计时显式传 permission: "read-only"。不要传 workspace-write 把常规任务降权，以免触发不必要的审批。',inputSchema:bound(
    {prompt:str,title:str,model:str,effort:str,permission:{enum:['read-only','workspace-write','danger-full-access'],type:'string'},
      dependsOn:strings,contextIds:strings,fromTaskIds:strings,publishKey:str,sharedContextEnabled:bool},['prompt'])},
  {name:'codex_status',description:'读取当前父会话中指定任务的进展与结果。长事件可传 eventId 和字符 offset 分页。',inputSchema:bound({...id,eventId:str,offset:int},['taskId'])},
  {name:'codex_wait',description:'前台等待一个或多个任务，最长 60 秒；长等请用后台等待命令。',inputSchema:{
    ...bound({...id,taskIds:{...strings,minItems:1},mode:{type:'string',enum:['actionable','change']},
      since:{anyOf:[int,{type:'object',additionalProperties:int}]},timeoutMs:{...int,maximum:waitMaxMs}}),
    anyOf:[{required:['taskId']},{required:['taskIds']}]
  }},
  {name:'codex_reply',description:'回答普通问题或继续已结束的 Codex 会话；人工权限审批请交给用户。',inputSchema:bound(
    {...id,text:str,requestId:{type:['string','integer']},answers:{type:'object',additionalProperties:{type:'array',items:str}}},['taskId'])},
  {name:'codex_cancel',description:'停止当前父会话的指定任务。',inputSchema:bound(id,['taskId'])},
  {name:'codex_context_publish',description:'在当前父会话发布资料，或从已完成任务摘取最终回复。',inputSchema:{
    ...bound({key:str,kind:{type:'string',enum:['note','decision','artifact','task_summary','file_ref']},
      title:str,content:str,tags:strings,fromTaskId:str}),
    anyOf:[{required:['title','content']},{required:['fromTaskId']}]
  }},
  {name:'codex_context_list',description:'列出当前父会话资料；默认返回摘录，full 为 true 时读正文。',inputSchema:bound({ids:strings,key:str,full:bool})},
  {name:APP_TOOL,description:'agy召唤符 iframe 专用接口。',inputSchema:obj({viewKey:str,action:{type:'string',enum:[...UI_ACTIONS]},payload:{type:'object'}},['viewKey','action']),_meta:{ui:{visibility:['app']}}}
];

// 让模型只读当前任务的近期进展；完整历史供面板检查，较长结果可按 eventId 续读。
function report(t,args) {
  if(args.eventId) {
    const e=t.events?.find(e=>e.id===args.eventId);if(!e)throw Error('当前任务中没有这个事件。');
    const start=Number.isSafeInteger(args.offset)?Math.max(0,args.offset):0,raw=e.text||'';
    return {taskId:t.id,eventId:e.id,title:e.title,offset:start,text:raw.slice(start,start+18000),nextOffset:raw.length>start+18000?start+18000:null};
  }
  const rows=t.events||[], selected=rows.slice(-10);
  const last=rows.findLast(e=>e.kind==='message'); if(last&&!selected.includes(last)) selected.unshift(last);
  return {taskId:t.taskId||t.id,title:t.title,status:t.status,stopRequested:Boolean(t.stopRequested),revision:t.revision,pending:t.pending||null,
    threadId:t.threadId||null,context:t.context||null,events:selected.map(e=>({...e,text:(e.text||'').slice(0,6000),
      ...((e.text||'').length>6000?{moreText:{eventId:e.id,offset:6000}}:{})}))};
}
const textResult=(obj)=>({content:[{type:'text',text:JSON.stringify(obj)}]});

// 反重力使用本机 shell：路径按 PowerShell / POSIX shell 引号规则转义。
function watchCommand(taskId,parentId) {
  const quote = value => "'" + (process.platform === 'win32'
    ? value.replaceAll("'", "''") : value.replaceAll("'", "'\\''")) + "'";
  const arg = value => /^[a-z0-9_-]+$/i.test(value) ? value : quote(value);
  return `node ${quote(path.join(__dirname,'wait.cjs'))} --task ${arg(taskId)} --parent ${arg(parentId)}`;
}

function createServer({call=(...args)=>require('../src/client.cjs').call(...args),dir,root,updater=createUpdater({root})}={}) {
  const server=new sdk.Server({name:'summon-hud',title:'agy召唤符',version},{capabilities:{tools:{},resources:{}}});
  // 面板能力仅限当前 stdio 宿主连接。它不能连调度 daemon，也不能用于 agent 工具。
  const viewKey=crypto.randomBytes(24).toString('base64url');
  const resource=renderResource(viewKey,root);
  const supportsUI=()=>Boolean(server.getClientCapabilities()?.extensions?.['io.modelcontextprotocol/ui']);
  const spent=new Map();
  async function invoke(name,args) {
    if(name===APP_TOOL) {
      if(!supportsUI()||args.viewKey!==viewKey||!UI_ACTIONS.has(args.action))throw Error('仅限本机agy召唤符界面。');
      const result=await (UPDATE_ACTIONS.has(args.action)
        ? updateAction(updater,args.action,args.payload)
        : call(args.action,args.payload||{}));
      // MCP structuredContent 必须是对象；浏览器桥接恢复资料列表的原始数组。
      return {content:[{type:'text',text:'agy召唤符已更新。'}],structuredContent:Array.isArray(result)?{items:result}:result};
    }
    if(name===PANEL&&!args.hostBinding)return {content:[{type:'text',text:'agy召唤符已就绪。'}],structuredContent:{}};
    if(name!==PANEL&&!Object.hasOwn(AGENT_TOOLS,name))throw Error('未知工具。');
    const env=verify(name,args,dir), now=Date.now();
    const payload={...withoutBinding(args),parentId:env.parent.id};
    if(name==='codex_wait'){
      // MCP 前台预算比后台 CLI 短。即使宿主没校验 JSON Schema，也不能绕过上限。
      if(!payload.taskId&&!payload.taskIds?.length)throw Error('请提供至少一个等待任务。');
      if(payload.timeoutMs===undefined)payload.timeoutMs=20000;
      if(!Number.isInteger(payload.timeoutMs)||payload.timeoutMs<0||payload.timeoutMs>waitMaxMs)
        throw Error('前台等待时间必须是 0 到 60000 毫秒。');
    }
    for(const [k,t] of spent)if(t<now)spent.delete(k);
    const mark=env.parent.id+':'+env.id+':'+name;
    if(spent.has(mark))throw Error('这个调用已经处理，请查看任务状态。');
    spent.set(mark,env.issued+15*60*1000);
    // 先占位阻止并发重放；只在登记失败（业务尚未发送）时归还凭证。
    // 业务发送后响应丢失也可能已执行，不能允许重派。
    try { await call('registerParent',registration(env.parent)); }
    catch (err) { spent.delete(mark); throw err; }
    if(name===PANEL)return {content:[{type:'text',text:'已打开当前会话的 agy召唤符。'}],structuredContent:{parentId:env.parent.id}};
    // 资料和多任务等待有自己的返回形状，不能套用单任务 report。
    if(name==='codex_wait'){
      const result=await call('wait',payload,{timeoutMs:payload.timeoutMs});
      return textResult(result.tasks ? result : {...report(result,args),waitSummary:result.waitSummary,
        timedOut:result.timedOut,wakeReason:result.wakeReason});
    }
    const result=await call(AGENT_TOOLS[name],payload);
    if(name==='codex_context_publish'||name==='codex_context_list')return textResult(result);
    const summary=report(result,args);
    if(name==='codex_dispatch'||name==='codex_reply')summary.watchCommand=watchCommand(summary.taskId,env.parent.id);
    return textResult(summary);
  }
  server.setRequestHandler(sdk.ListToolsRequestSchema,async()=>({tools:toolDefs.filter(x=>x.name!==APP_TOOL||supportsUI())}));
  server.setRequestHandler(sdk.CallToolRequestSchema,async({params})=>{
    try {return await invoke(params.name,params.arguments||{});}
    catch(e){return {isError:true,content:[{type:'text',text:e.message||'调度失败。'}]};}
  });
  server.setRequestHandler(sdk.ListResourcesRequestSchema,async()=>({resources:supportsUI()?[{name:'agy召唤符',uri:URI,mimeType:MIME}]:[]}));
  server.setRequestHandler(sdk.ReadResourceRequestSchema,async({params})=>{
    if(!supportsUI()||params.uri!==URI)throw Error('未知界面资源。');
    return {contents:[resource]};
  });
  return {server,invoke};
}
if(require.main===module) {
  const updater=createUpdater();
  leaveInstallCwd(path.resolve(__dirname,'..'));
  createServer({updater}).server.connect(new sdk.StdioServerTransport())
    .then(()=>updater.scheduleStartupCheck(8000))
    .catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={createServer,report,toolDefs};
