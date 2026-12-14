'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { dataDir } = require('../src/paths.cjs');

const {workspacePaths} = require('../src/projects.cjs');
const {uuid,isSubagent,SUBAGENT} = require('../src/antigravity-conversations.cjs');

const AGENT_TOOLS = Object.freeze({
  // 代理动作统一经 Hook 验签；验收只映射到主脑专用入口。
  codex_capabilities: 'capabilities', codex_steer: 'agentSteer',
  codex_review: 'agentReview', codex_inspect: 'inspect',
  codex_dispatch: 'agentDispatch', codex_status: 'get', codex_wait: 'wait',
  codex_reply: 'agentReply', codex_cancel: 'cancel',
  codex_context_publish: 'publishContext', codex_context_list: 'listContext'
});
const PANEL = 'open_summon_panel';
const SERVER = /^summon[-_]hud_desk$/;
const ttl = 15 * 60 * 1000; // 给宿主的 MCP 人工确认留出时间。

// 所有进程读取同一个安装用户私有的随机密钥。先写完整临时文件再原子建硬链接，
// 避免两个新会话同时首次使用时看到半写文件或产生彼此不认识的密钥。
function key(dir) {
  fs.mkdirSync(dir, {recursive:true,mode:0o700});
  const file = path.join(dir, 'host-binding.key');
  try { return fs.readFileSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const tmp = file + '.' + crypto.randomUUID();
  try {
    fs.writeFileSync(tmp, crypto.randomBytes(32), {mode:0o600,flag:'wx'});
    try { fs.linkSync(tmp, file); } catch(e) { if(e.code !== 'EEXIST') throw e; }
  } finally { fs.rmSync(tmp, {force:true}); }
  return fs.readFileSync(file);
}

// Antigravity 可能更改参数键的序列化顺序；签名只绑定 JSON 值，而非传输格式。
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k)+':'+canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}
function withoutBinding(args) {
  // toolSummary 是反重力对用户显示的调用摘要：PreToolUse 能看到它，原生
  // MCP 转发时会剥掉。它不是任何 desk 工具的业务参数，不签它，也不传给调度器。
  // prompt、权限、目标任务和回答等真正影响执行的字段仍逐值签名校验。
  const { hostBinding: unused, toolSummary: hostOnly, ...values } = args;
  return values;
}
function signature(dir, envelope, args) {
  return crypto.createHmac('sha256', key(dir)).update(envelope).update('\n').update(canonical(withoutBinding(args))).digest('base64url');
}
function parentOf(hook) {
  if (!uuid.test(hook.conversationId || '')) throw Error('反重力没有提供有效的当前会话 ID。');
  // 签名同时覆盖宿主交付的多根工作区，跨进程登记时不再猜测归属。
  const roots = workspacePaths(hook.workspacePaths);
  const cwd = workspacePaths([hook.cwd])[0];
  // 只用宿主主动交付的输入：登记时保留原文，定位词只取首个非空行。
  const lastUserInput = typeof hook.lastUserInput === 'string' ? hook.lastUserInput : undefined;
  const locateText = lastUserInput?.split(/\r\n?|\n/).find(x => x.trim())?.trim().slice(0,80) || '';
  const depths = [hook.nestingDepth,hook.depth].filter(n => Number.isSafeInteger(n) && n >= 0);
  return {id:hook.conversationId, cwd:cwd || '', workspacePaths:roots, locateText,
    ...(hook.parentConversationId ? {parentConversationId:hook.parentConversationId} : {}),
    ...(depths.length ? {nestingDepth:Math.max(...depths)} : {}),
    lastUserInput, ...(locateText ? {title:locateText} : {})};
}
// 语言服务凭证只在两个受信进程发出本地 IPC 时读取，不进入可解码的签名信封。
function registration(parent, env = process.env) {
  const {ANTIGRAVITY_LS_ADDRESS:lsAddress, ANTIGRAVITY_CSRF_TOKEN:csrfToken} = env;
  return lsAddress && csrfToken ? {...parent, lsHint:{lsAddress, csrfToken}} : parent;
}
function issue(hook, tool, args, dir = dataDir(), now = Date.now()) {
  // MCP 补登记只需要短定位词；不把完整用户输入带进工具调用或撑大令牌。
  if (tool !== PANEL && isSubagent(hook)) throw Error(SUBAGENT);
  const {lastUserInput: unused, ...parent} = parentOf(hook);
  const data = {parent, tool, id:hook.toolCall.id || crypto.randomUUID(), issued:now};
  const envelope = Buffer.from(JSON.stringify(data)).toString('base64url');
  return envelope+'.'+signature(dir,envelope,args);
}
function verify(tool, args, dir = dataDir(), now = Date.now()) {
  const invalid = () => Error('反重力会话绑定无法验证，请从原对话重新调用。');
  if (typeof args.hostBinding !== 'string' || !args.hostBinding) throw Error('缺少反重力会话绑定。请确认 agy召唤符 的 Hooks 已启用，再从原对话调用。');
  if(args.hostBinding.length > 16384)throw invalid();
  const [envelope, mac, extra] = args.hostBinding.split('.');
  if (!envelope || !mac || extra !== undefined) throw invalid();
  const expected = Buffer.from(signature(dir,envelope,args)), actual = Buffer.from(mac);
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected,actual)) throw Error('反重力会话绑定与工具参数不匹配，未执行。请从原对话重新调用。');
  const payload = JSON.parse(Buffer.from(envelope,'base64url').toString());
  if (payload.tool !== tool || !uuid.test(payload.parent?.id) || !Number.isFinite(payload.issued)) throw invalid();
  if(now < payload.issued || now - payload.issued > ttl)throw Error('会话绑定已过期，请从原反重力对话重新调用。');
  return payload;
}

/** 只匹配本插件。eager 工具按名称识别；lazy 形式必须同时匹配命名空间和工具名。 */
function targetOf(call) {
  const name = call?.name || '';
  if (name === 'call_mcp_tool') {
    const a = call.args || {};
    if (!SERVER.test(a.ServerName)) return null;
    let args = a.Arguments;
    if (typeof args === 'string') args=JSON.parse(args);
    return {name:a.ToolName, args:args || {}, lazy:true, stringified:typeof a.Arguments === 'string'};
  }
  const m = /^mcp_summon[-_]hud_desk_(.+)$/.exec(name);
  return m ? {name:m[1],args:call.args || {},lazy:false} : null;
}
module.exports = {AGENT_TOOLS,PANEL,issue,verify,withoutBinding,parentOf,registration,targetOf};
