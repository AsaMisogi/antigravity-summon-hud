'use strict';
const { call: ipcCall } = require('../src/client.cjs');

const clampSec = sec => Math.min(1800, Math.max(10, sec));

/** 把两种任务参数合并、去重，保留用户指定的唤醒优先顺序。 */
function parseArgs(argv) {
  const taskIds = [];
  let mode = 'actionable', timeoutSec, since, parentId;
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i], value = argv[i + 1]?.trim();
    if (!['--task', '--tasks', '--timeout', '--mode', '--since', '--parent'].includes(flag))
      throw Error('未知参数：' + flag);
    if (!value || value.startsWith('--')) throw Error(flag + ' 缺少参数值。');
    switch (flag) {
      case '--task': taskIds.push(value); break;
      case '--tasks': {
        const ids = value.split(',').map(id => id.trim());
        if (ids.some(id => !id)) throw Error('--tasks 包含空任务 ID。');
        taskIds.push(...ids);
        break;
      }
      case '--timeout':
        if (!Number.isFinite(Number(value))) throw Error('--timeout 必须填写有限的秒数。');
        timeoutSec = clampSec(Number(value));
        break;
      case '--mode':
        if (value !== 'actionable' && value !== 'change') throw Error('--mode 只接受 actionable 或 change。');
        mode = value;
        break;
      case '--since':
        since = Number(value);
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(since)) throw Error('--since 必须填写非负整数版本号。');
        break;
      case '--parent': parentId = value; break;
    }
  }
  const unique = [...new Set(taskIds)];
  if (!unique.length) throw Error('请用 --task 或 --tasks 指定至少一个任务。');
  if (since !== undefined && (mode !== 'change' || unique.length !== 1))
    throw Error('--since 仅用于单任务 change 模式。');
  return { taskIds:unique, mode, timeoutSec, since, parentId };
}

// 和资料板一样只取本轮最终回复，略过思考、工具输出以及更早轮次的消息。
function excerpt(task) {
  let text = task.summary || '';
  for (let i = (task.events?.length || 0) - 1; i >= 0; i--) {
    const event = task.events[i];
    if (event.kind === 'user' && ['任务说明', '继续任务'].includes(event.title)) break;
    if (event.kind === 'message' && event.text?.trim()) { text = event.text; break; }
  }
  const compact = text.trim().replace(/\s+/g, ' ');
  return compact.length > 480 ? compact.slice(0, 479) + '…' : compact;
}

/** 只发送一次 wait；未设时限时额外读取一次快照中的设置，不写设置也不轮询。 */
async function runWait({taskIds, mode, timeoutSec, since, parentId}, {call=ipcCall, now=Date.now} = {}) {
  const scope = parentId === undefined ? {} : {parentId};
  if (timeoutSec === undefined) {
    try { timeoutSec = (await call('snapshot', scope)).settings?.defaultWaitCapSec; }
    catch { /* 设置不可读时沿用 600 秒；若调度服务不可用，由 wait 报告错误。 */ }
  }
  const timeoutMs = Math.round(1000 * clampSec(Number.isFinite(timeoutSec) ? timeoutSec : 600));
  const target = taskIds.length === 1 ? {taskId:taskIds[0]} : {taskIds};
  const started = now();
  const result = await call('wait', {...target, mode, ...(since === undefined ? {} : {since}), timeoutMs, ...scope}, {timeoutMs});
  const finished = now();
  return {
    wakeReason:result.wakeReason,
    timedOut:result.timedOut,
    triggeredTaskId:result.timedOut ? null : result.triggeredTaskId ?? result.id ?? null,
    elapsedMs:Math.max(0, finished - started),
    tasks:(result.tasks || [result]).map(task => ({
      id:task.id, title:task.title, status:task.status, revision:task.revision,
      pending:task.pending ?? null, summary:excerpt(task),
      // 任务耗时累计实际轮次，不把排队与两轮之间的空闲算进去。
      elapsedMs:(task.priorDurationMs ?? 0) + (task.turnStartedAt == null ? 0 :
        Math.max(0, (task.finishedAt ?? finished) - task.turnStartedAt))
    }))
  };
}

if (require.main === module) {
  // 这个进程只负责一项等待。IPC 客户端不接收 AbortSignal；退出即关闭本进程
  // 的管道，守护进程观察到 EOF 后会立即撤下该次等待的监听器。
  process.once('SIGINT', () => process.exit(0));
  process.once('SIGTERM', () => process.exit(0));
  (async () => {
    try {
      const result = await runWait(parseArgs(process.argv.slice(2)));
      process.stdout.write(JSON.stringify(result) + '\n');
    } catch (e) {
      process.stderr.write('agy召唤符等待失败：' + e.message + '\n');
      process.exitCode = 1;
    }
  })();
}

module.exports = {parseArgs, runWait};
