'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {once} = require('node:events');
const actions = require('../host/ui-actions.cjs');
// 面板注入的版本必须来自当前发布包。
const {version} = require('../package.json');
const sidecar = import('../host/sidecar/main.mjs');
const host = '127.0.0.1:8551';
const request = (url, body, headers={}) => new Request('http://'+host+url,{
  method:body===undefined?'GET':'POST',body,headers:{host,'content-type':'application/json',...headers}
});
const post = (url, data, headers) => request(url,JSON.stringify(data),headers);

test('只允许回环主机和匹配的来源；拒绝缺失 Host、别名、跨端口和跨站',async()=>{
  const {isLocalHostRequest}=await sidecar;
  for (const name of ['localhost','127.0.0.1','[::1]']) {
    assert.equal(isLocalHostRequest({headers:{host:name+':1234',origin:'http://'+name+':1234'}}),true);
    assert.equal(isLocalHostRequest({headers:{Host:name}}),true);
  }
  for (const headers of [
    {},{host:'evil.test'},{host:'127.0.0.2'},{host:'127.1'},{host:'localhost.evil.test'},
    {host:'127.0.0.1:65536'},{host:'localhost:0'},{host,origin:'null'},{host,origin:'https://example.test'},
    {host,origin:'http://127.0.0.1:8552'},{host,origin:'http://localhost:8551'},{host,origin:'https://'+host},
    {host,origin:'http://'+host+'/path'},{host,'sec-fetch-site':'cross-site'},{host,'sec-fetch-site':'same-site'}
  ]) assert.equal(isLocalHostRequest({headers}),false,JSON.stringify(headers));
});

test('静态资源缺件返回 404，赞赏码返回 JPEG 原始字节，入口注入版本',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'summon-sidecar-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const bridgePath=path.join(dir,'sidecar-bridge.js');
  const routes=[['/','index.html','<head></head><body>panel</body>','text/html'],['/style.css','style.css','body{}','text/css'],
    ['/bridge.js','sidecar-bridge.js','/* bridge */','application/javascript'],
    ['/components.js','components.js','/* components + i18n */','application/javascript'],['/app.js','app.js','/* app */','application/javascript']];
  for(const [url,file,content] of routes)fs.writeFileSync(path.join(dir,file),content);
  const {createSidecarHandlers}=await sidecar;
  const handle=createSidecarHandlers({uiDir:dir,bridgePath,call:()=>assert.fail('静态请求不得访问 IPC')});
  for(const [url,file,content,type] of routes){
    const res=await handle(request(url+'?fresh=1'));
    assert.equal(res.status,200);assert.equal(res.headers['Cache-Control'],'no-store');
    assert.ok(res.contentType.startsWith(type));
    if(url==='/') {
      const meta=JSON.parse(res.body.match(/window\.__SUMMON_PANEL_META__=(.*?);<\/script>/)[1]);
      assert.deepEqual(meta,{version,commit:null,rewardSrc:'/assets/wechat-reward.jpg',
        systemLocale:Intl.DateTimeFormat().resolvedOptions().locale});
      assert.match(res.body,/<script src="\/preload\.js"><\/script>/);
    } else assert.equal(res.body,content);
  }
  assert.equal((await handle(request('/workspace'))).status,404);
  assert.equal((await handle(request('/i18n.js'))).status,404);
  assert.equal((await handle(request('/assets/wechat-reward.jpg'))).status,404);
  fs.mkdirSync(path.join(dir,'assets'));
  const jpeg=fs.readFileSync(path.join(__dirname,'../ui/assets/wechat-reward.jpg'));
  fs.writeFileSync(path.join(dir,'assets/wechat-reward.jpg'),jpeg);
  const reward=await handle(request('/assets/wechat-reward.jpg'));
  assert.equal(reward.contentType,'image/jpeg');
  assert.deepEqual(reward.body,jpeg);
  fs.writeFileSync(path.join(dir,'components.js'),'/* new component */');
  assert.equal((await handle(request('/components.js'))).body,'/* new component */');
  fs.writeFileSync(path.join(dir,'app.js'),'/* new app */');
  assert.equal((await handle(request('/app.js'))).body,'/* new app */');
  assert.equal((await handle(request('/unknown'))).status,404);
  assert.equal((await handle(post('/app.js',{}))).status,405);
});

test('系统语言优先取 Intl；不可用时按 LC_ALL、LANG 回退成标准语言标签',t=>{
  const {panelMeta}=require('../src/install-meta.cjs');
  for (const key of ['LC_ALL','LANG']) {
    const old=process.env[key];
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  const locale=()=>panelMeta(path.join(__dirname,'..'),null).systemLocale;
  process.env.LC_ALL='ja_JP.UTF-8';
  process.env.LANG='zh_CN.UTF-8';
  assert.equal(locale(),Intl.DateTimeFormat().resolvedOptions().locale);
  t.mock.method(Intl,'DateTimeFormat',()=>{throw Error('测试 ICU 不可用');});
  assert.equal(locale(),'ja-JP');
  delete process.env.LC_ALL;
  assert.equal(locale(),'zh-CN');
  process.env.LANG='C.UTF-8';
  assert.equal(locale(),null);
});

test('API 校验正文和方法，只放行面板动作且探活不拉起调度器',async()=>{
  const {createSidecarHandlers}=await sidecar;
  const calls=[];
  const updates=[];
  const updater={
    getUpdateStatus(){updates.push(['status']);return {};},
    checkForUpdates(options){updates.push(['check',options]);return {};},
    applyUpdate(commit){updates.push(['apply',commit]);return {};}
  };
  const handle=createSidecarHandlers({updater,call:async(...args)=>{calls.push(args);return {version:'test'};}});
  const conversation={id:'00000000-0000-0000-0000-000000000001',workspaceUris:['file:///fixture']};
  const data={taskId:'a',parentId:'p',panelOpened:true,since:0,conversation,currentKey:'ready:'+conversation.id};
  assert.equal((await handle(post('/api/snapshot',data,{origin:'http://'+host}))).status,200);
  assert.deepEqual(calls.pop(),['snapshot',data]);
  const batch={parentId:'p',taskIds:['a','b']};
  assert.equal((await handle(post('/api/action',{action:'cancelBatch',payload:batch}))).status,200);
  assert.deepEqual(calls.pop(),['cancelBatch',batch]);
  for(const action of actions.filter(name=>!['updateStatus','checkUpdate','applyUpdate'].includes(name))){
    assert.equal((await handle(post('/api/action',{action}))).status,200,action);
    assert.deepEqual(calls.pop(),[action,{}]);
  }
  for(const [action,payload] of [['updateStatus',{}],['checkUpdate',{}],['applyUpdate',{commit:'a'.repeat(40)}]])
    assert.equal((await handle(post('/api/action',{action,payload}))).status,200);
  assert.equal((await handle(post('/api/action',{action:'checkUpdate',payload:{remote:'bad'}}))).status,502);
  assert.deepEqual(updates,[['status'],['check',{force:true}],['apply','a'.repeat(40)]]);
  // 面板只能纠偏和取证，验收必须留在签名的主脑通道内。
  for(const action of ['steer','inspect'])assert.ok(actions.includes(action));
  for(const action of ['agentReview','review','agentSteer','capabilities','get','registerParent','noteParent','agentDispatch','agentReply','wait','stopIfIdle','health','constructor','__proto__'])
    assert.equal((await handle(post('/api/action',{action,payload:{}}))).status,403);
  for(const value of [null,[],1,{since:1.5},{taskId:4},{panelOpened:'true'},{parentId:''},{unspecified:1},
    {conversation:{id:'fake'}},{conversation:{id:null,workspaceUris:'/fixture'}},{conversation:{...conversation,cwd:'/fake'}}])
    assert.equal((await handle(post('/api/snapshot',value))).status,400);
  assert.equal((await handle(post('/api/action',{action:'snapshot',payload:{since:-1}}))).status,400);
  assert.equal((await handle(post('/api/action',{action:'reply',payload:null}))).status,400);
  assert.equal((await handle(request('/api/snapshot','{bad json'))).status,400);
  assert.equal((await handle(request('/api/snapshot','{}',{'content-type':'text/plain'}))).status,400);
  assert.equal((await handle(request('/api/action'))).status,405);
  assert.equal((await handle(post('/api/action',{action:'settings'},{origin:'http://attacker.test'}))).status,403);
  assert.equal((await handle(request('/',undefined,{host:'attacker.test'}))).status,403);
  assert.deepEqual(calls,[]);
  assert.deepEqual(JSON.parse((await handle(request('/api/health'))).body),{sidecar:{ok:true},daemon:{ok:true,version:'test'}});
  assert.deepEqual(calls,[['health',{},{start:false}]]);
  const down=createSidecarHandlers({call:async()=>{throw Error('调度器离线');}});
  const health=await down(request('/api/health'));
  assert.equal(health.status,503);
  assert.deepEqual(JSON.parse(health.body),{sidecar:{ok:true},daemon:{ok:false}});
  assert.deepEqual(JSON.parse((await down(post('/api/action',{action:'locate',payload:{parentId:'p'}}))).body),{error:'调度器离线'});
});

test('SDK HTTP 入口保留 preload，业务请求必须通过宿主令牌和真实 Host 校验',async t=>{
  const {startSidecar}=await sidecar;
  // 模拟不向 API 回调传 req 的 SDK 版本，直接检查原始 HTTP 的头与正文。
  let server;
  class SidecarApp{
    async run(){
      server=http.createServer((req,res)=>{
        if(req.url==='/preload.js') return res.end('host preload');
        res.writeHead(404).end();
      });
      server.listen(0,'127.0.0.1');
      await once(server,'listening');
      return server;
    }
  }
  class Response{constructor(body,meta){Object.assign(this,meta,{body});}}
  const old=process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
  process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN='test-token';
  t.after(async()=>{
    if(old===undefined)delete process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
    else process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN=old;
    if(server?.listening)await new Promise(resolve=>server.close(resolve));
  });
  const calls=[];
  const timers=[];
  await startSidecar({sdk:{SidecarApp,Response},updater:{scheduleStartupCheck:ms=>timers.push(ms)},
    call:async(...args)=>{calls.push(args);return {revision:1};}});
  assert.deepEqual(timers,[5000]);
  const base='http://127.0.0.1:'+server.address().port;
  const options={method:'POST',headers:{'Content-Type':'application/json'},body:'{}'};
  assert.equal(await (await fetch(base+'/preload.js')).text(),'host preload');
  assert.equal((await fetch(base+'/')).status,200);
  assert.equal((await fetch(base+'/workspace')).status,404);
  const reward=await fetch(base+'/assets/wechat-reward.jpg');
  assert.equal(reward.headers.get('content-type'),'image/jpeg');
  assert.deepEqual(Buffer.from(await reward.arrayBuffer()),fs.readFileSync(path.join(__dirname,'../ui/assets/wechat-reward.jpg')));
  assert.equal((await fetch(base+'/api/snapshot',options)).status,401);
  options.headers['X-Sidecar-Token']='test-token';
  const result=await fetch(base+'/api/snapshot',options);
  assert.deepEqual(await result.json(),{revision:1});assert.equal(result.status,200);
  assert.equal((await fetch(base+'/api/snapshot',{...options,body:'null'})).status,400);
  assert.equal((await fetch(base+'/api/snapshot',{...options,headers:{...options.headers,Origin:'https://other.test'}})).status,403);
  assert.deepEqual(calls,[['snapshot',{}]]);
});

test('浏览器桥接：快照调度、重连、宿主主题和安全外链',async()=>{
  const timers=new Map(), links=[], states=[], seen=[], queue=[], opened=[];
  const styles=new Map(), events={};
  const root={dataset:{},style:{getPropertyValue:name=>styles.get(name)||''}};
  const media={matches:false,addEventListener:(name,fn)=>events.media=fn};
  const doc={documentElement:root,hidden:false,addEventListener:(name,fn)=>events[name]=fn};
  let popup={};
  const window={matchMedia:()=>media,fetch:()=>assert.fail('应当使用宿主带令牌的 fetch'),
    open:(...args)=>{opened.push(args);if(popup instanceof Error)throw popup;return popup;},sidecar:{
    async fetch(url,options){seen.push([url,JSON.parse(options.body),options.signal]);
      assert.ok(queue.length,'未预期的请求');
      const outcome=queue.shift();
      if(outcome instanceof Error)throw outcome;
      return {ok:true,json:async()=>outcome};
    }
  }};
  const run=async ms=>{
    const [id,entry]=[...timers.entries()][0] || [];
    assert.equal(entry?.ms,ms);assert.equal(timers.size,1);
    timers.delete(id);await entry.fn();
  };
  const source=fs.readFileSync(path.join(__dirname,'../host/sidecar/sidecar-bridge.js'),'utf8');
  vm.runInNewContext(source,{window,document:doc,AbortController,URL,
    MutationObserver:class{constructor(cb){events.mutation=cb;}observe(node,opts){assert.equal(node,root);assert.equal(opts.attributeFilter[0],'style');}},
    setTimeout:(fn,ms)=>{const id=Symbol();timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id)});
  const bridge=window.summonBridge;
  assert.equal(bridge.mode,'sidecar');assert.equal(root.dataset.theme,'light');
  for(const unsafe of ['http://example.test','javascript:alert(1)','https://'])
    assert.equal(bridge.openLink(unsafe).opened,false);
  assert.deepEqual(opened,[]);
  const url='https://github.com/AsaMisogi/antigravity-summon-hud';
  assert.equal(bridge.openLink(url).opened,true);
  assert.deepEqual(opened.pop(),[url,'_blank','noopener,noreferrer']);
  popup=null;
  assert.equal(bridge.openLink(url).opened,false);
  popup=Error('宿主限制弹窗');
  assert.equal(bridge.openLink(url).opened,false);
  styles.set('--background','#111111');events.mutation();assert.equal(root.dataset.theme,'dark');
  styles.set('color-scheme','light');events.mutation();assert.equal(root.dataset.theme,'light');
  styles.clear();media.matches=true;events.media();assert.equal(root.dataset.theme,'dark');
  const stop=bridge.subscribe(state=>states.push(state.revision),on=>links.push(on));
  queue.push({revision:1,tasks:[{id:'a',status:'running'}]});
  await run(0);
  const conversation={id:null,workspaceUris:[]};
  assert.deepEqual(seen.at(-1).slice(0,2),['/api/snapshot',{panelOpened:true,conversation}]);
  queue.push({unchanged:true,revision:1});
  await run(750);
  assert.deepEqual(seen.at(-1)[1],{since:1,conversation});assert.deepEqual(states,[1]);
  bridge.selectTask('a');
  queue.push({revision:2,tasks:[{id:'a',status:'completed'}]});
  await run(0);
  assert.deepEqual(seen.at(-1)[1],{taskId:'a',conversation});assert.deepEqual(states,[1,2]);
  queue.push(Error('掉线'),Error('仍然离线'),Error('再次失败'),Error('继续退避'));
  await run(2200);await run(1500);await run(3000);await run(4000);
  doc.hidden=true;events.visibilitychange();
  queue.push({revision:3,tasks:[]});await run(8000);
  doc.hidden=false;events.visibilitychange();
  queue.push({revision:4,tasks:[]});await run(0);
  assert.deepEqual(links,[true,false,true]);
  const scheduled=[...timers.keys()][0];
  for(const action of ['snapshot','inspect','locate','listContext','updateStatus','checkUpdate','applyUpdate']){
    queue.push({action});
    assert.equal((await bridge.action(action)).action,action);
    assert.equal([...timers.keys()][0],scheduled);
  }
  queue.push({id:'a'});
  assert.equal((await bridge.action('cancel',{taskId:'a'})).id,'a');
  assert.deepEqual(seen.at(-1).slice(0,2),['/api/action',{action:'cancel',payload:{taskId:'a'}}]);
  queue.push({revision:5,tasks:[]});await run(0);
  queue.push({revision:6,tasks:[]});await bridge.reconnect();
  assert.deepEqual(seen.at(-1)[1],{taskId:'a',conversation});assert.deepEqual(states,[1,2,3,4,5,6]);
  // 纠偏立即刷新；等待答复时快轮询，转待验收后降回普通频率。
  queue.push({deliveryStatus:'accepted'},{revision:7,tasks:[{status:'waiting'}]});
  await bridge.action('steer',{taskId:'a',text:'纠偏'});await run(0);
  queue.push({revision:8,tasks:[{status:'review_pending'}]},{unchanged:true});
  await run(750);await run(2200);
  stop();assert.equal(timers.size,0);
});
