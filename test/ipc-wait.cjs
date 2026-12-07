'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {serveSocket} = require('../src/daemon.cjs');
const {waitMs,socketWaitMs,clientTimeoutMs} = require('../src/ipc.cjs');

test('IPC 长等保留默认值、回包余量和硬上限', () => {
  assert.deepEqual([waitMs(),waitMs(-2),waitMs(Infinity)],[20000,0,1800000]);
  assert.deepEqual([clientTimeoutMs(),clientTimeoutMs(20000),clientTimeoutMs(600000),clientTimeoutMs(Infinity)],
    [60000,60000,615000,1900000]);
  assert.deepEqual([socketWaitMs(),socketWaitMs(600000),socketWaitMs(18000000)],[35000,615000,1815000]);
});

// 用假 socket 精确触发 close 和 error，不需要打开管道或等待真实的几分钟。
class Socket extends EventEmitter {
  timeouts = [];
  output = [];
  setEncoding() {}
  setTimeout(ms) { this.timeouts.push(ms); }
  write(data) { this.output.push(data); }
  end(data) { this.write(data); }
}
const packet = (key,action,payload) => JSON.stringify({key,action,payload})+'\n';

for (const event of ['close','error']) test(`守护进程认证后给 wait 延时；${event} 中止正在等待的 Desk 请求`, async () => {
  const socket = new Socket(), active = new Set(), start = Date.now();
  let signal, action, payload, touched = start;
  const desk = {call(a,p,o) {
    ({signal} = o); action = a; payload = p;
    return new Promise((_,reject) => signal.addEventListener('abort',() => reject(signal.reason),{once:true}));
  }};
  serveSocket(socket,{desk,key:'local-test-key',active,touch:() => { touched++; },isEnding:() => false});
  socket.emit('data',packet('local-test-key','wait',{taskId:'t',timeoutMs:1800000}));
  assert.deepEqual(socket.timeouts,[65000,1815000]);
  assert.equal(socket.output[0],'SUMMON/1\n');
  assert.equal(action,'wait');
  assert.equal(payload.taskId,'t');
  assert.equal(active.size,1);
  assert.equal(signal.aborted,false);
  socket.emit(event,new Error('模拟断开'));
  assert.equal(signal.aborted,true);
  assert.equal(active.size,0);
  await Promise.resolve();
  assert.ok(touched > start);
  assert.deepEqual(socket.output,['SUMMON/1\n']);
});

test('错误票据不会启动长等或占用活跃请求名额', async () => {
  const socket = new Socket(), active = new Set();
  serveSocket(socket,{desk:{call() { assert.fail('不应进入 Desk'); }},key:'local-test-key',active,touch() {}});
  socket.emit('data',packet('wrong-key','wait',{timeoutMs:1800000}));
  assert.deepEqual(socket.timeouts,[65000]);
  assert.equal(active.size,0);
  assert.match(JSON.parse(socket.output[1]).error,/无法验证/);
});
