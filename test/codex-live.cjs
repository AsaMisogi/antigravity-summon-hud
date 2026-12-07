'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { mkdtemp, rmdir } = require('node:fs/promises');
const { CodexClient } = require('../src/codex.cjs');

// 显式打开才使用当前账户的少量模型额度。只读临时目录，不读取原项目内容；
// 第二轮使用全新的子进程，验证续聊并非碰巧保存在第一个客户端的内存里。
test('本机真实 Codex：提问、答复、上下文、进程重启续聊', {
  skip: process.env.SUMMON_CODEX_LIVE !== '1', timeout: 180000
}, async t => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'summon-codex-live-'));
  const first = new CodexClient(), second = new CodexClient();
  t.after(async () => { await Promise.all([first.close(),second.close()]); await rmdir(cwd); });
  const thread = await first.open({ cwd, permission:'read-only' });
  const observe = (client, onEvent) => new Promise((resolve,reject) => {
    const read = e => {
      if (e.type === 'disconnect') { client.off('event',read); reject(new Error(e.error)); return; }
      if (e.threadId !== thread.threadId) return;
      try { Promise.resolve(onEvent(e)).catch(reject); } catch (err) { reject(err); }
      if (e.type === 'done') {
        client.off('event',read);
        if (e.status === 'completed') resolve(); else reject(new Error(e.error || e.status));
      }
    };
    client.on('event',read);
  });
  let question = '', answer = '', usage = null;
  const done = observe(first, async e => {
    if(e.type === 'question') { question=e.text; await first.answer(e.threadId,e.requestId,'17'); }
    if(e.type === 'usage') usage = e;
    if(e.type === 'item' && e.kind === 'message' && e.phase === 'completed') answer = e.text;
  });
  await Promise.all([done,first.turn(thread.threadId,'Integration test. First call summon_ask_parent to ask for the input number. Use no other tools. Once answered, reply only with the number you received plus five.',{effort:'low'})]);
  assert.ok(question);
  assert.match(answer, /\b22\b/);
  assert.ok(usage && usage.used > 0 && usage.window >= usage.used);
  await first.close();
  await second.open({ threadId:thread.threadId,cwd,permission:'read-only' });
  let remembered = '';
  const continued = observe(second,e => {
    if(e.type === 'item' && e.kind === 'message' && e.phase === 'completed') remembered = e.text;
  });
  await Promise.all([continued,second.turn(thread.threadId,'Without any tools, reply only with the original input number from before the addition.',{effort:'low'})]);
  assert.match(remembered,/\b17\b/);
});
