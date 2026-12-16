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

/** 只发送一次 wait；默认时限走轻量设置接口，摘要直接用调度器的统一摘录。 */
async function runWait({taskIds, mode, timeoutSec, since, parentId}, {call=ipcCall, now=Date.now} = {}) {
  const scope = parentId === undefined ? {} : {parentId};
  if (timeoutSec === undefined) {
    try { timeoutSec = (await call('waitDefaults', scope)).defaultWaitCapSec; }
    catch { /* 设置不可读时沿用 600 秒；若调度服务不可用，由 wait 报告错误。 */ }
  }
  const timeoutMs = Math.round(1000 * clampSec(Number.isFinite(timeoutSec) ? timeoutSec : 600));
  const target = taskIds.length === 1 ? {taskId:taskIds[0]} : {taskIds};
  const started = now();
  const result = await call('wait', {...target, mode, ...(since === undefined ? {} : {since}), timeoutMs, ...scope}, {timeoutMs});
  const finished = now();
  const meta = ['parentId','parentTitle','parentTitleSource'];
  const pick = (row,keys) => Object.fromEntries(keys.filter(k => row[k] !== undefined).map(k => [k,row[k]]));
  // 无 --parent 时允许观察不同父会话；此时只在各自任务上列出归属。
  const sample = result.tasks?.[0];
  const common = sample?.parentId && result.tasks.every(t => t.parentId === sample.parentId) ? sample : result;
  return {
    ...pick(common,meta),
    // review_required 是一次独立唤醒，不能将待验收误报为完成。
    wakeReason:result.wakeReason,
    timedOut:result.timedOut,
    triggeredTaskId:result.timedOut ? null : result.triggeredTaskId ?? result.id ?? null,
    elapsedMs:Math.max(0, finished - started),
    tasks:(result.tasks || [result]).map(task => ({
      id:task.id, title:task.title, status:task.status, revision:task.revision,
      // 老版 daemon 没有这些字段时保持原摘要形状，保留新版本合法的 0、null 和空数组。
      ...pick(task,[...meta,'turnNumber','reviewStatus','waitingReason','blockedByTaskIds',
        'workMode','scopeMode','effectiveWritePaths','reports','workspacePeers']),
      pending:task.pending ?? null, summary:task.waitSummary ?? task.summary ?? '',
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
