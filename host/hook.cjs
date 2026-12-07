'use strict';
const {AGENT_TOOLS,APP_TOOL,PANEL,issue,parentOf,registration,targetOf} = require('./binding.cjs');

/** Hook 不连接模型，不改其他插件的权限；普通失败不会阻塞无关会话。 */
async function handle(input, {call,dir} = {}) {
  if (input.hookEventName === 'SessionStart') {
    // 只有 SessionStart 的本地登记带语言服务提示，PreToolUse 不接触凭证。
    const parent=registration(parentOf(input));
    await (call || require('../src/client.cjs').call)('registerParent',parent);
    return {};
  }
  if (input.hookEventName !== 'PreToolUse') return {};
  // App 自己加载 HTML 不经过模型的 read_resource；阻止模型把界面专用能力当作文本读取。
  const c=input.toolCall;
  if(c?.name==='read_resource' && /^summon[-_]hud_desk$/.test(c.args?.ServerName) && c.args?.Uri==='ui://summon-hud/desk.html')
    return {decision:'deny',reason:'这是仅供agy召唤符显示的界面资源；请使用 open_summon_panel。'};
  const target = targetOf(input.toolCall);
  if (!target) return {decision:'allow'};
  if (target.name === APP_TOOL) return {decision:'deny',reason:'此工具仅接受用户在 agy召唤符里的操作。'};
  if (target.name !== PANEL && !Object.hasOwn(AGENT_TOOLS,target.name)) return {decision:'allow'};
  try {
    const hostBinding = issue(input,target.name,target.args,dir);
    const bound = {...target.args,hostBinding};
    const overwrite = target.lazy ? {Arguments: target.stringified ? JSON.stringify(bound) : bound} : {hostBinding};
    return {decision:'allow',overwrite};
  } catch(e) { return {decision:'deny',reason:e.message}; }
}

if (require.main === module) (async()=>{
  let text='';
  for await(const chunk of process.stdin) text+=chunk;
  const input=JSON.parse(text);
  try { process.stdout.write(JSON.stringify(await handle(input))); }
  catch(e) {
    // 启动登记失败时仍让用户正常说话。下一次派单会用真实父 ID 补登记。
    process.stderr.write('agy召唤符 Hook: '+e.message+'\n');
    process.stdout.write(JSON.stringify(input.hookEventName==='PreToolUse' ? {decision:'deny',reason:'agy召唤符不能验证当前会话。'} : {}));
  }
})().catch(e=>{ process.stderr.write(e.message+'\n');process.exitCode=1; });
module.exports={handle};
