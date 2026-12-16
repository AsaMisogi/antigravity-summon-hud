'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const {once} = require('node:events');
const os = require('node:os');
const path = require('node:path');
const {AntigravityTitles,loopbackAddress} = require('../src/antigravity-titles.cjs');

const token = 'offline-fixture-token';
const send = (res,value) => res.end(JSON.stringify(value));
async function serverFor(t, reply) {
  const calls = [];
  const server = http.createServer(async (req,res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    const call = {method:req.method,path:req.url,headers:req.headers,body:JSON.parse(data)};
    calls.push(call);
    reply(call,res);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'agy-title-fixture-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  return {port:server.address().port,calls,dir};
}

test('仅接受严格回环字面地址，不允许 URL 规范化扩大范围', () => {
  for (const addr of ['127.1:7','127.0.0.2:7','0x7f000001:7','2130706433:7','[::ffff:127.0.0.1]:7',
    'http://localhost.evil.test:7','http://localhost:7@outside.test','localhost:7/other','https://localhost:7','localhost:65536'])
    assert.equal(loopbackAddress(addr),null,addr);
  assert.deepEqual(loopbackAddress('http://[::1]:42/'),{host:'::1',port:42});
  assert.deepEqual(loopbackAddress('localhost:42'),{host:'localhost',port:42});
  assert.deepEqual(loopbackAddress('127.0.0.1:42'),{host:'127.0.0.1',port:42});
});

test('内存提示只用于对应父会话，标题和诊断均不返回凭据', async t => {
  const fixture = await serverFor(t,(call,res) => send(res,{conversation:{id:call.body.conversationId,
    annotations:{title:call.body.conversationId === 'echo' ? token : '真实标题'},state:{summary:'摘要标题'}}}));
  const client = new AntigravityTitles(fixture.dir);
  assert.throws(() => client.setHint('p',{lsAddress:'example.org:80',csrfToken:token}),/严格回环/);
  const hint = {lsAddress:`http://localhost:${fixture.port}`,csrfToken:token};
  assert.equal(client.setHint('p',hint),true);
  assert.equal(client.setHint('p',hint),false);
  client.setHint('echo',hint);
  const result = await client.fetch(['p']);
  assert.equal(result.titles.get('p'),'真实标题');
  assert.equal(result.ok,true);
  const call = fixture.calls[0];
  assert.equal(call.method,'POST');
  assert.equal(call.path,'/product.v1.ConversationService/GetConversation');
  assert.deepEqual(call.body,{conversationId:'p'});
  assert.deepEqual([call.headers['x-antigravity-csrf-token'],call.headers['x-codeium-csrf-token'],
    call.headers['connect-protocol-version'],call.headers['content-type']],[token,token,'1','application/json']);
  assert.equal((await client.fetch(['echo'])).titles.get('echo'),'摘要标题');
  const absent = await client.fetch(['other']);
  assert.equal(absent.endpointReady,false);
  assert.equal(absent.ok,false);
  assert.equal(fixture.calls.length,2);
  assert.doesNotMatch(JSON.stringify([client,result,[...result.titles],absent]),new RegExp(token));
});

test('扫描跳过无效或死亡 PID；分页批量只保留指定 ID 并按标题优先级提取', async t => {
  const fixture = await serverFor(t,(call,res) => send(res,call.body.pageToken === 'more' ? {conversations:[
    {conversationId:'b',state:{summary:'兼容摘要'}}]} : {nextPageToken:'more',conversations:[
    {id:'a',annotations:{title:'正式标题'},state:{summary:'旧摘要'}},{id:'foreign',annotations:{title:'其他会话'}}]}));
  const write = (name,row) => fs.writeFileSync(path.join(fixture.dir,name),JSON.stringify(row));
  write('hub_bad.json',{pid:0,httpPort:fixture.port,csrfToken:'incorrect'});
  write('hub_external.json',{pid:process.pid,address:'example.org:80',csrfToken:'incorrect'});
  write('ls_live.json',{pid:process.pid,httpPort:fixture.port,csrfToken:token});
  const client = new AntigravityTitles(fixture.dir);
  const result = await client.fetch(['a','b']);
  assert.deepEqual([...result.titles],[['a','正式标题'],['b','兼容摘要']]);
  assert.equal(fixture.calls.length,2);
  assert.equal(fixture.calls[0].headers['x-codeium-csrf-token'],token);
  assert.match(fixture.calls[0].path,/ListConversations$/);
  assert.deepEqual(fixture.calls[1].body,{pageSize:50,includeArchived:true,pageToken:'more'});
});

test('单条路由不可用时回退列表；拒绝跟随重定向或泄漏响应体', async t => {
  const fixture = await serverFor(t,(call,res) => {
    if (call.path.endsWith('/GetConversation')) {
      res.writeHead(302,{Location:'http://example.invalid:80/leak'}).end(token);
    } else if (call.path.endsWith('/ListConversations')) {
      send(res,{conversations:{p:{annotations:{title:'列表标题'}}}});
    } else assert.fail('不该跟随重定向');
  });
  const client = new AntigravityTitles(fixture.dir);
  client.setHint('p',{lsAddress:`127.0.0.1:${fixture.port}`,csrfToken:token});
  const result = await client.fetch(['p']);
  assert.equal(result.titles.get('p'),'列表标题');
  assert.equal(fixture.calls.length,2);
});

test('不应答的回环服务器在 2500ms 后退出，且仍能诊断端点已发现', async t => {
  const fixture = await serverFor(t,() => {});
  fs.writeFileSync(path.join(fixture.dir,'hub_live.json'),JSON.stringify({pid:process.pid,httpPort:fixture.port,csrfToken:token}));
  const result = await new AntigravityTitles(fixture.dir).fetch(['a','b']);
  assert.deepEqual([result.ok,result.endpointReady,result.titles.size],[false,true,0]);
  assert.match(result.lastError,/请求超时/);
});

test('提示端点正常但不含目标标题时，继续查询发现的有效端点',async t=>{
  const miss=await serverFor(t,(_,res)=>send(res,{conversations:[]}));
  const hit=await serverFor(t,(_,res)=>send(res,{conversation:{id:'p',annotations:{title:'后续命中'}}}));
  fs.writeFileSync(path.join(miss.dir,'live.json'),JSON.stringify({pid:process.pid,httpPort:hit.port,csrfToken:token}));
  const client=new AntigravityTitles(miss.dir);
  client.setHint('p',{lsAddress:'127.0.0.1:'+miss.port,csrfToken:token});
  const result=await client.fetch(['p']);
  assert.equal(result.ok,true);
  assert.equal(result.titles.get('p'),'后续命中');
  assert.equal(hit.calls.length,1);
});
