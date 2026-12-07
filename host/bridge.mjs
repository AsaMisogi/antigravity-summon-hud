import {App,PostMessageTransport,applyDocumentTheme,applyHostStyleVariables} from '@modelcontextprotocol/ext-apps/app-with-deps';

// 模块地图：会话握手 → 快照订阅 → 面板操作与外链。
// 官方 Apps 协议通过父窗口通信；不向网页公开端口、文件路径或 daemon 凭证。
const key=window.__summonViewKey;
delete window.__summonViewKey;
const subscribers=new Set();
let taskId=null,rev=null,latest=null,connected=null,focus=null,generation=0;
let timer, session=null;
let nextMessageId=0;

function appTransport(){
  // SDK 每次新建 App 都从 0 编号，父窗口却不变。给每次握手分配不重叠的
  // 请求编号，避免重连后迟到的旧回包被当成新请求的响应。
  const base=nextMessageId;
  let last=base-1;
  const transport=new PostMessageTransport(window.parent,window.parent);
  const send=transport.send.bind(transport),start=transport.start.bind(transport);
  transport.send=(message,...rest)=>{
    if(message.method&&typeof message.id==='number'){
      const id=base+message.id;
      last=Math.max(last,id);nextMessageId=Math.max(nextMessageId,id+1);
      message={...message,id};
    }else if(message.method==='notifications/cancelled'&&typeof message.params?.requestId==='number'){
      message={...message,params:{...message.params,requestId:base+message.params.requestId}};
    }
    return send(message,...rest);
  };
  transport.start=()=>{
    const incoming=transport.onmessage;
    transport.onmessage=(message,...rest)=>{
      if(!message.method&&'id' in message){
        if(typeof message.id!=='number'||message.id<base||message.id>last)return;
        message={...message,id:message.id-base};
      }
      incoming?.(message,...rest);
    };
    return start();
  };
  return transport;
}
const signal=(on)=>{if(connected!==on){connected=on;for(const s of subscribers)s.link(on);}};
const request=async(current,action,payload)=>{
  const r=await current.app.callServerTool({name:'summon_panel_action',arguments:{action,payload,viewKey:key}});
  if(r.isError)throw Error(r.content?.find(c=>c.type==='text')?.text||'调度服务拒绝了操作。');
  if(!r.structuredContent)throw Error('宿主未返回结构化调度数据。');
  return action==='listContext' ? r.structuredContent.items : r.structuredContent;
};
function schedule(delay){
  clearTimeout(timer);
  if(subscribers.size)timer=setTimeout(()=>session?.ready ? refresh(session) : connect(),delay);
}
async function refresh(current){
  if(!current.ready||!subscribers.size)return;
  if(current.ongoing){current.again=true;return;}
  const gen=generation; current.ongoing=true;
  try{
    const state=await request(current,'snapshot',{...(!latest?{panelOpened:true}:{}),...(taskId?{taskId}:{}),...(rev==null?{}:{since:rev})});
    if(current!==session||gen!==generation)return;
    signal(true);
    if(!state.unchanged){
      latest=state;rev=state.revision;
      const update=focus ? {...state,focusParentId:focus} : state;
      // 定位是一次性通知，不写进缓存，避免重订阅时抢走用户选择。
      focus=null;
      for(const s of subscribers)s.state(update);
    }
  } catch{if(current===session&&gen===generation)signal(false);}
  finally{
    current.ongoing=false;
    if(current===session){
      const active=latest?.tasks?.some(t=>['queued','running','waiting'].includes(t.status));
      const wait=current.again?0:document.hidden?8000:connected===false?2500:active?750:2200;
      current.again=false;schedule(wait);
    }
  }
}
function invalidate(){
  rev=null;generation++;
  if(session?.ongoing)session.again=true;else schedule(0);
}
function selectTask(id){
  if(taskId===(id||null))return;
  taskId=id||null;invalidate();
}
// 主题通知可能只包含变量；不要让局部更新把浅色面板切回深色。
function applyHostTheme(ctx, initial=false){
  if(initial || ctx?.theme){
    const theme=ctx?.theme==='light'?'light':'dark';
    applyDocumentTheme(theme);
    document.documentElement.dataset.colorScheme=theme;
    document.documentElement.dataset.theme=theme;
  }
  if(ctx?.styles?.variables)applyHostStyleVariables(ctx.styles.variables);
}
function disconnect(current){
  if(current!==session)return;
  // 先摘掉旧会话再关闭传输。旧握手、回包、onclose 都不能改变新会话。
  session=null;rev=null;latest=null;generation++;
  clearTimeout(timer);
  if(current)void current.app.close().catch(()=>{});
  signal(false);
}
function connect(){
  if(session)return session.handshake;
  const app=new App({name:'summon-hud-panel',title:'agy召唤符',
    version:window.__SUMMON_PANEL_META__?.version || '2.1.0'},{},{autoResize:false});
  const current=session={app,ready:false,ongoing:false,again:false};
  app.ontoolresult=r=>{
    if(current!==session||typeof r.structuredContent?.parentId!=='string')return;
    focus=r.structuredContent.parentId;
    taskId=latest?.tasks?.find(t=>t.parentId===focus)?.id||null;
    invalidate();
  };
  app.onhostcontextchanged=ctx=>{if(current===session)applyHostTheme(ctx);};
  app.onclose=()=>{
    if(current!==session)return;
    disconnect(current);schedule(document.hidden?8000:1500);
  };
  current.handshake=(async()=>{
    try{
      // 握手完成之前不发送 tools/call；失败后的重试一定是新 App 实例。
      await app.connect(appTransport(),{timeout:6000});
      if(current!==session)return;
      applyHostTheme(app.getHostContext(),true);
      current.ready=true;
      await refresh(current);
    }catch{
      if(current===session){disconnect(current);schedule(document.hidden?8000:1500);}
    }
  })();
  return current.handshake;
}
document.addEventListener('visibilitychange',()=>schedule(document.hidden?8000:0));
window.summonBridge={
  mode:'mcp-app',
  subscribe(state,link){
    const s={state,link};subscribers.add(s);
    if(connected!=null)link(connected);if(latest)state(latest);
    if(subscribers.size===1)schedule(0);
    return ()=>{subscribers.delete(s);if(!subscribers.size)clearTimeout(timer);};
  },
  selectTask,
  reconnect(){
    disconnect(session);
    return connect();
  },
  async action(name,payload={}){
    const current=session;
    if(!current?.ready)throw Error('agy召唤符未连接宿主，请重连后再试。');
    const result=await request(current,name,payload);
    if(current===session&&!['snapshot','locate','listContext','updateStatus','checkUpdate','applyUpdate'].includes(name))invalidate();
    return result;
  },
  async openLink(url){
    // 宿主可能正常回包却拒绝打开；两类失败都交回 UI 提供复制。
    const current=session;
    if(typeof url!=='string'||!url.startsWith('https://')||!current?.ready)return {opened:false};
    try{
      new URL(url);
      if(!current.app.getHostCapabilities()?.openLinks)return {opened:false};
      const result=await current.app.openLink({url});
      return {opened:!result.isError};
    }catch{return {opened:false};}
  }
};
