'use strict';
// MCP 只提供代理工具与聊天链接；界面由右栏 Sidecar 独占。
const path = require('node:path');
const {AGENT_TOOLS,PANEL,registration,verify,withoutBinding} = require('./binding.cjs');
const {isSubagent,SUBAGENT} = require('../src/antigravity-conversations.cjs');
const {version} = require('../package.json');
const {createUpdater} = require('../src/updater.cjs');
const {leaveInstallCwd} = require('../src/paths.cjs');
const sdk = require('./dist/sdk.cjs');
const panelText = '已就绪，点击在右栏打开 [agy召唤符](sidecar://summon-hud/panel/)。';
const str={type:'string'},int={type:'integer',minimum:0};
const strings={type:'array',items:str}, bool={type:'boolean'};
const waitMaxMs=60000;
const binding={type:'string',description:'由 Antigravity Hook 注入，请省略。'};
const obj=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const id={taskId:str}, bound=(props,req)=>obj({...props,hostBinding:binding},req);
// 派单、续聊与打回共用同一组运行配置。空串表示恢复 Codex 默认，省略表示继承。
const nonBlank={...str,pattern:'\\S'}, turn={type:'integer',minimum:1};
const limit={...turn,maximum:64000};
const attachmentIds={...strings,maxItems:10,items:nonBlank,description:'本会话已上传的附件 ID，支持仅发送附件。'};
const attachments={...strings,maxItems:10,items:{...nonBlank,maxLength:32767},
  description:'要直接交给 Codex 的本机图片或附件文件路径（支持绝对路径或相对当前工作目录路径，最多 10 个，单文件不超过 20 MiB；图片会原样展示在面板并支持大图预览）。支持仅发送附件。'};
const fileInputs={attachmentIds,attachments};
const inputRequired=key=>({anyOf:[{required:[key],properties:{[key]:nonBlank}},
  ...Object.keys(fileInputs).map(k=>({required:[k],properties:{[k]:{minItems:1}}}))]});
const config={
  workMode:{...str,enum:['read','write'],description:'本轮工作意图。read 不占写锁，不改变系统权限。省略时按 permission 推断。'},
  permission:{enum:['read-only','workspace-write','danger-full-access'],type:'string'},
  model:{...str,maxLength:200},effort:{...str,maxLength:40},
  serviceTier:{...str,maxLength:64,pattern:'^[^\\s\\x00-\\x1f\\x7f-\\x9f]*$'},
  writePaths:{type:'array',maxItems:128,items:{...nonBlank,maxLength:32767},
    description:'文件或目录，相对路径基于工作目录。[] 清空声明，写任务锁定整个工作目录。'}
};
const task={taskId:nonBlank};
const toolDefs=[
  {name:PANEL,title:'agy召唤符',description:'提供打开右栏 agy召唤符 的链接。',inputSchema:bound({})},
  {name:'codex_capabilities',description:'只读查询当前目录可用模型、各模型推理强度及速度档位、默认设置、技能、插件与工具。force 刷新缓存。',inputSchema:bound({force:bool})},
  {name:'codex_dispatch',description:'向当前父会话派单，返回 taskId 和后台等待命令。用户提供截图、图片或参考文件时，用 attachments 传本机路径，把原件交给 Codex，无需只用文字转述。省略 permission 继承面板权限。纯分析、调研、审阅用 workMode: "read"，不占写锁，不依赖系统只读沙箱；要求强制只读时另设 permission: "read-only"。修改文件按实际目标声明 writePaths。确有前置依赖才用 dependsOn 跟踪最新交付，fromTaskIds 引用固定版本。重要交付设 requireReview: true。省略 model、effort、serviceTier 继承用户设置，选型先查 codex_capabilities。',inputSchema:{
    ...bound({prompt:{...str,maxLength:150000},...fileInputs,title:str,...config,requireReview:bool,
      dependsOn:strings,contextIds:strings,fromTaskIds:strings,publishKey:str,sharedContextEnabled:bool}),...inputRequired('prompt')}},
  {name:'codex_steer',description:'向运行或等待中的任务实时纠偏；可附 turnId 防止串轮。用户补充截图、图片或参考文件时，用 attachments 传本机路径让 Codex 直接查看原件。不能改变工作范围、回答问题或替代人工审批；送达未知时不要自动重发。',inputSchema:{
    ...bound({...task,text:{...str,maxLength:150000},...fileInputs,turnId:nonBlank},['taskId']),...inputRequired('text')}},
  {name:'codex_review',description:'仅主脑可验收 review_pending 任务。独立核验后传 expectedTurnNumber；approve 批准，reject 附 feedback 原线程返工。仅返工可调整下轮配置或附文件；用 attachments 传用户截图、图片或参考文件的本机路径，让 Codex 对照原件修改。',inputSchema:{
    ...bound({...task,decision:{...str,enum:['approve','reject']},expectedTurnNumber:turn,note:str,feedback:str,...fileInputs,...config},['taskId','decision']),
    // 避免批准时携带无效配置，打回必须给出可执行的反馈。
    anyOf:[
      {properties:{decision:{enum:['approve']}},not:{anyOf:Object.keys({...config,...fileInputs}).map(key=>({required:[key]}))}},
      {properties:{decision:{enum:['reject']}},anyOf:['feedback','note'].map(key=>({required:[key],properties:{[key]:nonBlank}}))}
    ]
  }},
  {name:'codex_inspect',description:'按轮读取文件变更、范围偏离、命令结果和完整最终回复；includeDiff 读取统一 diff，pathFilter 按路径筛选。按 nextDiffOffset / nextMessageOffset 续读。重要任务需对照实际文件和 Git。',inputSchema:bound(
    {...task,turnNumber:turn,includeDiff:bool,diffOffset:int,diffLimit:limit,pathFilter:nonBlank,messageOffset:int,messageLimit:limit},['taskId'])},
  {name:'codex_status',description:'读取当前父会话中指定任务的进展与结果。长事件可传 eventId 和字符 offset 分页。',inputSchema:bound({...id,eventId:str,offset:int},['taskId'])},
  {name:'codex_wait',description:'前台等待任务，最长 60 秒；长等请用后台等待命令。',inputSchema:{
    ...bound({...id,taskIds:{...strings,minItems:1},mode:{type:'string',enum:['actionable','change']},
      since:{anyOf:[int,{type:'object',additionalProperties:int}]},timeoutMs:{...int,maximum:waitMaxMs}}),
    anyOf:[{required:['taskId']},{required:['taskIds']}]
  }},
  {name:'codex_reply',description:'回答普通问题或继续已结束的 Codex 会话；人工审批交给用户。自由文本答复或续聊可用 attachments 传用户截图、图片或参考文件的本机路径，供 Codex 直接查看。仅终态续聊可调整权限和运行配置。纯分析、调研、审阅本轮用 workMode: "read"，写入按实际目标声明 writePaths。模型、强度、速度省略继承，传 "" 回到 Codex 默认。',inputSchema:bound(
    {...id,...config,text:str,...fileInputs,requestId:{type:['string','integer']},answers:{type:'object',additionalProperties:{type:'array',items:str}}},['taskId'])},
  {name:'codex_cancel',description:'停止当前父会话的指定任务。',inputSchema:bound(id,['taskId'])},
  {name:'codex_context_publish',description:'在当前父会话发布资料，或从已完成任务摘取最终回复。',inputSchema:{
    ...bound({key:str,kind:{type:'string',enum:['note','decision','artifact','task_summary','file_ref']},
      title:str,content:str,tags:strings,fromTaskId:str}),
    anyOf:[{required:['title','content']},{required:['fromTaskId']}]
  }},
  {name:'codex_context_list',description:'列出当前父会话资料；默认返回摘录，full 为 true 时读正文。',inputSchema:bound({ids:strings,key:str,full:bool})}
];

// 游标按 UTF-16 码元计数；边界撞上代理对时，把完整字符留给下一页。
function safeSlice(str,start,limit) {
  let end=start+limit;
  const high=str.charCodeAt(end-1), low=str.charCodeAt(end);
  if(high>=0xD800&&high<=0xDBFF&&low>=0xDC00&&low<=0xDFFF)end--;
  return str.slice(start,end);
}

// 让模型只读当前任务的近期进展；完整历史供面板检查，较长结果可按 eventId 续读。
function report(t,args) {
  const scope={workMode:t.workMode,scopeMode:t.scopeMode,effectiveWritePaths:t.effectiveWritePaths,
    reports:t.reports,workspacePeers:t.workspacePeers};
  if(args.eventId) {
    const e=t.events?.find(e=>e.id===args.eventId);if(!e)throw Error('当前任务中没有这个事件。');
    const start=Number.isSafeInteger(args.offset)?Math.max(0,args.offset):0,raw=e.text||'';
    const text=safeSlice(raw,start,18000), next=start+text.length;
    return {...scope,taskId:t.id,eventId:e.id,title:e.title,offset:start,text,nextOffset:next<raw.length?next:null};
  }
  // 只有任务说明和续聊（含打回返工）划分新轮，纠偏与答题不截断本轮结果。
  // 显式按事件 ID 续读仍可访问历史，默认摘要则绝不能借用上一轮的成功消息。
  const all=t.events||[];
  const boundary=all.findLastIndex(e=>e.kind==='user' && ['任务说明','继续任务'].includes(e.title));
  const rows=all.slice(boundary+1), selected=rows.slice(-10);
  const last=rows.findLast(e=>e.kind==='message'); if(last&&!selected.includes(last)) selected.unshift(last);
  return {...scope,taskId:t.taskId||t.id,title:t.title,status:t.status,stopRequested:Boolean(t.stopRequested),revision:t.revision,pending:t.pending||null,
    model:t.model,actualModel:t.actualModel,effort:t.effort,actualEffort:t.actualEffort,
    serviceTier:t.serviceTier,actualServiceTier:t.actualServiceTier,goal:t.goal,
    permission:t.permission,actualPermission:t.actualPermission,turnNumber:t.turnNumber,turnId:t.turnId,
    requireReview:t.requireReview,reviewStatus:t.reviewStatus,approvedTurnNumber:t.approvedTurnNumber,
    deliverableTurn:t.deliverableTurn,cwd:t.cwd,writePaths:t.writePaths,waitingReason:t.waitingReason,
    blockedByTaskIds:t.blockedByTaskIds,artifactSummary:t.artifactSummary,publishStatus:t.publishStatus,
    threadId:t.threadId||null,context:t.context||null,events:selected.map(e=>{
      const raw=e.text||'', text=safeSlice(raw,0,6000);
      return {...e,text,...(text.length<raw.length?{moreText:{eventId:e.id,offset:text.length}}:{})};
    })};
}
const textResult=(obj)=>({content:[{type:'text',text:JSON.stringify(obj)}]});

// 反重力使用本机 shell：路径按 PowerShell / POSIX shell 引号规则转义。
function watchCommand(taskId,parentId) {
  const quote = value => "'" + (process.platform === 'win32'
    ? value.replaceAll("'", "''") : value.replaceAll("'", "'\\''")) + "'";
  const arg = value => /^[a-z0-9_-]+$/i.test(value) ? value : quote(value);
  return `node ${quote(path.join(__dirname,'wait.cjs'))} --task ${arg(taskId)} --parent ${arg(parentId)}`;
}

function createServer({call=(...args)=>require('../src/client.cjs').call(...args),dir}={}) {
  const server=new sdk.Server({name:'summon-hud',title:'agy召唤符',version},{capabilities:{tools:{}}});
  const spent=new Map();
  async function invoke(name,args,{signal}={}) {
    if(name===PANEL) {
      const parentId = args.hostBinding ? verify(name,args,dir).parent.id : null;
      // 复制链接不登记会话；真正打开右栏时由宿主提供当前对话。
      return {content:[{type:'text',text:panelText}],
        ...(parentId ? {structuredContent:{parentId}} : {})};
    }
    if(!Object.hasOwn(AGENT_TOOLS,name))throw Error('未知工具。');
    const env=verify(name,args,dir), now=Date.now();
    if(isSubagent(env.parent))throw Error(SUBAGENT);
    const payload={...withoutBinding(args),parentId:env.parent.id};
    if(name==='codex_review' && payload.decision==='approve' && (payload.attachments!==undefined || payload.attachmentIds!==undefined))
      throw Error('验收通过不能携带附件；请在打回返工时提供。');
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
    // 仅能首次创建历史的操作标记 writes；能力查询需绑定目录，但不产生历史。
    const writes = name === 'codex_dispatch' || name === 'codex_context_publish';
    let parent;
    try { parent=await call('registerParent',{...registration(env.parent),verifyHost:true,writes}); }
    catch (err) { spent.delete(mark); throw err; }
    // 不展开签名信封或注册参数。等待期间标题可能已同步，优先取返回时的投影。
    const respond=(result,source=result)=>textResult({...result,parentId:env.parent.id,
      parentTitle:source.parentTitle || parent?.title || '反重力会话 · '+env.parent.id.slice(0,8),
      parentTitleSource:source.parentTitleSource || parent?.titleSource || 'fallback'});
    // 资料和多任务等待有自己的返回形状，不能套用单任务 report。
    if(name==='codex_wait'){
      // SDK 的取消通知直接沿 IPC 关闭本次等待，不会取消任务本身。
      const result=await call('wait',payload,{timeoutMs:payload.timeoutMs,signal});
      return respond(result.tasks ? result : {...report(result,args),waitSummary:result.waitSummary,
        timedOut:result.timedOut,wakeReason:result.wakeReason},result);
    }
    const result=await call(AGENT_TOOLS[name],payload);
    // 能力、送达回执和证据包不是任务视图，保留后端原有结构与分页游标。
    if(name==='codex_context_list')return respond({items:result});
    if(['codex_context_publish','codex_capabilities','codex_steer','codex_inspect'].includes(name))
      return respond(result);
    const summary=report(result,args);
    if(name==='codex_dispatch'||name==='codex_reply'||(name==='codex_review'&&args.decision==='reject'&&result.status==='queued'))
      summary.watchCommand=watchCommand(summary.taskId,env.parent.id);
    return respond(summary,result);
  }
  server.setRequestHandler(sdk.ListToolsRequestSchema,async()=>({tools:toolDefs}));
  server.setRequestHandler(sdk.CallToolRequestSchema,async({params},extra)=>{
    try {return await invoke(params.name,params.arguments||{},extra);}
    catch(e){return {isError:true,content:[{type:'text',text:e.message||'调度失败。'}]};}
  });
  return {server,invoke};
}
if(require.main===module) {
  const updater=createUpdater();
  leaveInstallCwd(path.resolve(__dirname,'..'));
  createServer().server.connect(new sdk.StdioServerTransport())
    .then(()=>updater.scheduleStartupCheck(8000))
    .catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={createServer,report,toolDefs};
