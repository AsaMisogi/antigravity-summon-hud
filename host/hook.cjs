'use strict';
const {AGENT_TOOLS,PANEL,issue,parentOf,registration,targetOf} = require('./binding.cjs');
const {uuid,isSubagent} = require('../src/antigravity-conversations.cjs');

/** Hook 不连接模型，不改其他插件的权限；普通失败不会阻塞无关会话。 */
async function handle(input, {call,dir} = {}) {
  if (input.hookEventName === 'SessionStart') {
    // 启动对话不是业务写入。没有运行中的调度器时也不为此启动一个。
    if (isSubagent(input) || !uuid.test(input.conversationId || '')) return {};
    const {lastUserInput:unused,...parent}=parentOf(input);
    try { await (call || require('../src/client.cjs').call)('noteParent',registration(parent),{start:false}); }
    catch (err) { if (!['ENOENT','ECONNREFUSED'].includes(err.code)) throw err; }
    return {};
  }
  if (input.hookEventName !== 'PreToolUse') return {};
  const target = targetOf(input.toolCall);
  if (!target) return {decision:'allow'};
  if (target.name !== PANEL && !Object.hasOwn(AGENT_TOOLS,target.name)) return {decision:'allow'};
  try {
    const hostBinding = issue(input,target.name,target.args,dir);
    const bound = {...target.args,hostBinding};
    const overwrite = target.lazy ? {Arguments: target.stringified ? JSON.stringify(bound) : bound} : {hostBinding};
    return {decision:'allow',overwrite};
  } catch(e) { return {decision:'deny',reason:e.message}; }
}

async function readInput(stdin) {
  // UTF-8 字符可能被拆到两个块，先拼字节，再解码整条输入。
  const chunks=[];
  for await(const chunk of stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk,'utf8'));
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

if (require.main === module) (async()=>{
  const input=await readInput(process.stdin);
  try { process.stdout.write(JSON.stringify(await handle(input))); }
  catch(e) {
    // 提示失败不阻断正常聊天；派单时会再次使用宿主签名的父 ID。
    process.stderr.write('agy召唤符 Hook: '+e.message+'\n');
    process.stdout.write(JSON.stringify(input.hookEventName==='PreToolUse' ? {decision:'deny',reason:'agy召唤符不能验证当前会话。'} : {}));
  }
})().catch(e=>{ process.stderr.write(e.message+'\n');process.exitCode=1; });
module.exports={handle,readInput};
