# agy召唤符 2.0 · 后端契约

Sidecar 和 MCP App 的面板操作经宿主桥接调用 `client.call(action, payload?, options?)`，请求本机 Desk。除非标为 `?`，以下字段均返回；`null` 表示当前没有值。时间戳和耗时统一用毫秒，名称带 `Sec` 的配置用秒。失败时 `Desk.call` 拒绝 Promise，IPC 把错误消息传给调用方。

**会话边界：** MCP 代理工具只从已验证的宿主绑定填入 `parentId`，不接收模型提供的父 ID。`dispatch` / `reply` 是本人面板入口；代理走 `agentDispatch` / `agentReply`，不能提权或处理人工审批。`reconnectCodex`、`settings`、全局 `snapshot` 和删除资料等操作只在面板开放。

## `snapshot`：HUD 一次取齐列表、选中任务和诊断

请求 `{ taskId?: string; since?: number; panelOpened?: boolean; parentId?: string }`。不带 `parentId` 是原有的全局面板；带 `parentId` 只返回该父会话及其任务、资料计数，`taskId` 若给出也必须属于该会话。首次打开可传 `panelOpened:true` 以刷新额度。没有选中任务时回退到最近任务，只有选中任务带 `events`。当 `since` 与当前 `revision` 相同，返回 `{ unchanged:true, revision }`；切换选中任务或父会话范围时不传 `since`。

```ts
type Millis = number;
type Permission = 'read-only' | 'workspace-write' | 'danger-full-access';
type TaskStatus = 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled' | 'interrupted';

type Snapshot = { unchanged: true; revision: number } | {
  revision: number;
  parents: ParentSummary[];
  tasks: (TaskSummary | TaskDetail)[];
  detailTaskId: string | null;
  contextCounts: Record<string, number>;     // parentId → 资料条数，没资料返回 0
  settings: Settings;
  uiPrefs: UiPrefs;
  models: Model[];
  capabilities: Capabilities;
  limits: Limits;
  connection: Connection;
};

type Parent = {
  id: string; title: string; hasTitle: boolean; cwd: string; workspacePaths: string[];
  createdAt: Millis; url: string | null;
  locateText: string;                       // 首条搜索短句，没有则为空
  titleSource: 'antigravity' | 'user_input' | 'fallback';
  titleSyncedAt: Millis | null;              // 该会话最近取得标题的时间
};
type ParentSummary = Parent & {
  projectKey: string; projectId: string | null; projectName: string; projectRoot: string;
  lastActivityAt: Millis; taskCount: number; runningCount: number; waitingCount: number;
  failedCount: number; contextCount: number;
};

type TaskSummary = {
  id: string; parentId: string; cwd: string; title: string; prompt: string; summary: string;
  model: string; actualModel?: string; effort: string; permission: Permission;
  status: TaskStatus; stopRequested: boolean; pending: Pending | null; revision: number;
  createdAt: Millis; updatedAt: Millis; queuedAt: Millis;
  startedAt: Millis | null; turnStartedAt: Millis | null; finishedAt: Millis | null;
  priorDurationMs: Millis;
  threadId: string | null; turnId: string | null;
  context: { used: number; limit?: number | null; total: number } | null; // 模型 token 使用量
  dependsOn: string[]; contextIds: string[]; fromTaskIds: string[];
  publishKey: string | null; sharedContextEnabled: boolean;
};
type TaskDetail = TaskSummary & { events: TimelineEvent[] };
type Pending = {
  requestId: string; text: string; kind: 'question' | 'approval'; options?: string[];
  questions?: { id: string; text: string; options?: string[]; optional?: boolean }[];
  humanOnly?: boolean;
};
type TimelineEvent = {
  id: string; kind: 'user' | 'message' | 'progress' | 'question' | 'error' | 'plan' | 'tool';
  title: string; text: string; time: Millis;
  phase?: string; status?: string; startedAt?: Millis; durationMs?: Millis;
};

type Settings = {
  model: string; effort: string; permission: Permission; maxConcurrent: number;
  sharedContextEnabled: boolean; defaultWaitCapSec: number;
};
type UiPrefs = {
  sortBy: 'lastActivity' | 'createdAt' | 'status' | 'oldestActivity';
  dateFilter: 'all' | 'today' | '7d' | '30d' | 'custom'; dateFrom: string; dateTo: string;
  viewTab: 'all' | 'active' | 'waiting'; collapsedProjects: string[]; collapsedParents: string[];
  projectPageSize: number; collapseSteps: boolean; density: 'comfortable' | 'compact';
  fontScale: 'sm' | 'md' | 'lg'; defaultWaitCapSec: number;
  settingsTab: 'codex' | 'connection' | 'interface' | 'collaboration';
};
type Model = { id: string; name: string; efforts: string[] };
type Capabilities = {
  models?: Model[]; skills?: string[]; plugins?: string[]; tools?: string[];
  errors: Record<string, string>; sandboxNotice?: string | null;
};
type LimitWindow = {
  usedPercent: number; remainingPercent: number; windowDurationMins: number;
  resetsAt: Millis | null; slot: 'primary' | 'secondary';
};
type LimitData = {
  fiveHour: LimitWindow | null; weekly: LimitWindow | null; extraWindows: LimitWindow[];
  planType: string | null; limitId: string | null; ordinaryUsageAllowed: boolean | null;
  resetCreditsCount: number | null;
};
type Limits = LimitData & {
  status: 'loading' | 'ready' | 'error'; updatedAt: Millis | null;
  error: string | null; data: LimitData;
};
type Connection = {
  daemon: { ok: true; pid: number; startedAt: Millis; version: string };
  codex: {
    status: 'idle' | 'connecting' | 'connected' | 'disconnected' | 'error';
    binaryPath: string | null; binaryKind: 'store' | 'standalone' | 'custom' | null;
    pid: number | null; connectedAt: Millis | null; lastActivityAt: Millis | null;
    lastError: string | null; lastErrorAt: Millis | null; reconnectCount: number;
    sandboxWarning: string | null;
  };
  antigravity: TitleStatus;
};
type TitleStatus = {
  titleSyncOk: boolean | null;              // null = 还未尝试；true 允许会话暂时没有已命名标题
  lastSyncedAt: Millis | null; lastError: string | null;
  endpointReady: boolean;                  // 找到了可尝试的回环端点，不代表 RPC 已成功
};
```

**任务计时：** `startedAt` 是任务首次开始，不随续聊重置。`turnStartedAt` 是本轮起点，新一轮排队期间为 `null`；执行中（`running` / `waiting`）`finishedAt` 为 `null`。本轮耗时为 `max(0, (finishedAt ?? now) - turnStartedAt)`，无 `turnStartedAt` 则为 `0`。总耗时为 `priorDurationMs + 本轮耗时`，不把两轮间的空闲或排队时间算进去。工具和进展事件运行期间用 `event.startedAt ?? event.time`，完成后优先用 `durationMs`。

## 等待与派单

| Action | 入参 | 出参 |
| --- | --- | --- |
| `wait` | `{ parentId?, taskId?, taskIds?: string[], mode?: 'change' \| 'actionable', since?: number \| Record<string, number>, timeoutMs?: number }` | 单任务：`TaskDetail & { timedOut, wakeReason }`；多任务：`{ timedOut, wakeReason, triggeredTaskId: string \| null, tasks: TaskSummary[] }` |
| `dispatch` / `agentDispatch` | `{ parentId, prompt, title?, model?, effort?, permission?, dependsOn?: string[], contextIds?: string[], fromTaskIds?: string[], publishKey?: string \| null, sharedContextEnabled?: boolean }` | `TaskSummary & { taskId: string }`，`taskId` 与 `id` 相同 |

- `wait` 至少需要一个任务；`taskIds` 去重并保留顺序。两种 ID 同传时校验两者，按多任务返回。`mode` 默认 `change`：已可处理的状态立即返回，否则任务 `revision !== since` 时返回 `changed`；省略 `since` 沿用旧的立即读行为。多任务可用按 ID 的 `since` 映射。`actionable` 忽略 `since` 和所有运行增量，只等待可处理状态。多个任务就绪时按请求顺序选触发项。
- `wakeReason` 是 `waiting | completed | failed | cancelled | interrupted | stop_requested | changed | timeout_checkin`。有停止请求时优先 `stop_requested`。仅 `timeout_checkin` 对应 `timedOut:true`、多任务 `triggeredTaskId:null`。`timeoutMs` 默认 `20000`，可设为 `0` 立即检查，上限 `1800000`。连接断开会取消等待，而不是返回一份超时结果。
- 后台 CLI 两处都传入同一个业务等待时长：`client.call('wait', { parentId, taskIds, mode:'actionable', timeoutMs }, { timeoutMs })`。客户端默认 60 秒，有显式选项时按 `min(1900000, max(60000, timeoutMs + 15000))`；守护进程按 Desk 业务等待上限另留 15 秒。MCP 前台 `codex_wait` 最多 60 秒。
- 派单省略 `permission` 时继承设置中的默认值；常规开发、构建、测试应省略，纯只读分析或审计才显式传 `permission: "read-only"`。代理不能指定高于用户默认值的权限。
- `dependsOn` 只接受同父会话已存在的任务，不接受环。前置全部完成才启动；等待前置的下游不占并发名额。任一前置失败、取消或中断时，阻止派单或取消已排队下游。
- 派单时验证 `contextIds` 是本会话已有资料、`fromTaskIds` 是本会话已完成任务。启动时，已删除的资料只在上下文附一行「（已跳过：资料 [id] 已被删除）」，不阻止启动；直引任务不再是已完成状态时，该轮仍会失败并说明原因。每段正文最多摘录 8,000 字符，整个上下文块最多 28,000 字符，和原始 `prompt` 分开发送。
- `sharedContextEnabled` 显式布尔值优先；省略时使用全局设置，即使资料板为空。任务还未开线程时，出队会读取当时的设置；续聊沿用原线程的工具配置。关闭工具不影响显式引用和 `publishKey`。`publishKey` 在成功完成时发布最新一轮最终回复，按键新建或更新；没有最终回复、命中凭据检查或资料板已满时，任务仍完成，时间线说明未能发布的原因。

## 协作资料板

```ts
type ContextKind = 'note' | 'decision' | 'artifact' | 'task_summary' | 'file_ref';
type ContextMeta = {
  id: string; parentId: string; key: string | null; kind: ContextKind;
  title: string; sourceTaskId: string | null; tags: string[];
  createdAt: Millis; updatedAt: Millis;
};
type ContextItem = ContextMeta & { content: string };
type ContextExcerpt = ContextMeta & { excerpt: string };
```

| Action | 入参 | 出参 |
| --- | --- | --- |
| `publishContext` | `{ parentId, key?, kind?, title, content, tags? }` 或 `{ parentId, fromTaskId, key?, title?, tags? }` | `ContextItem` |
| `listContext` | `{ parentId, ids?: string[], key?: string, full?: boolean }` | 默认 `ContextExcerpt[]`（摘前 240 字符）；`full:true` 时为 `ContextItem[]` |
| `deleteContext` | `{ parentId, id }` | `{ deleted: boolean }`；本会话没有该条时返回 `false` |

- 同父会话最多 100 条，单条正文最多 24,000 字符。`key` 和 `title` 最长 160 字符，标签最多 32 个、单个最长 80 字符。省略 `key` 总是新建，带 `key` 更新同父会话的条目，保留 ID 和创建时间。`fromTaskId` 模式自动用 `task_summary` 并摘最新一轮最终回复（最多 12,000 字符），不是工具输出或任务进展。
- 无过滤条件时按更新时间降序；按 `ids` 时保留请求顺序，非本父会话或不存在的 ID 不会出现。`ids` 和 `key` 同给时取交集。
- `summon_read_context({ id?, key? })` 无选择器时读摘要，有 `id` 或 `key` 时读正文。`summon_publish_note({ title, content, key?, tags? })` 发布一条最长 12,000 字符的 `note`。两者从运行中的任务绑定父会话，不接受 `parentId`，直接返回结果，不新增待办或审批。
- 不要发布凭据。写入时拒绝明确的私钥标记和符合格式的 OpenAI、GitHub、AWS、Google API 密钥及三段 JWT；普通字段定义和环境变量引用（例如 `token: string`、`csrfToken: header`、`secret: env.KEY`）可发布。

## 标题、连接和偏好

| Action | 入参 | 出参及用途 |
| --- | --- | --- |
| `registerParent` | `{ id, cwd?, workspacePaths?: string[], title?, locateText?, lastUserInput?, lsHint?: { lsAddress: string, csrfToken: string } }` | `Parent`。优先保留既有定位词，缺失时用 `locateText`、`lastUserInput` 首个非空行（80 字符）、旧 Hook 的 `title`。`lsHint` 只走受信宿主入口，不返回、不落库。 |
| `locate` | `{ parentId }` | `{ id, title, query, url, locateText }`；Ctrl+K 使用 `query`，来自 `locateText`，无定位词则用 ID，不用同步后的 `title`。 |
| `syncTitles` | `{ parentId?: string }` | `{ parents: Parent[], antigravity: TitleStatus }`。未指定时处理最近活跃的最多 50 个父会话。成功取得标题才替换显示名，失败和未命名时保留旧名称。 |
| `reconnectCodex` | `{ force?: boolean }` | `Connection`。默认在线时无损探活、离线时重建；活跃任务期间探活失败会报错提示由本人确认。`force:true` 中断旧活跃轮次、不重放，握手后恢复排队调度。 |
| `healthCheck` | `{ parentId?: string, taskId?: string }` | `{ connection: Connection, limits: Limits, models: Model[], capabilities: Capabilities }`。探活不启动模型，连通时刷新额度/能力，并刷新标题诊断。 |
| `settings` | `Partial<Settings>` | `Settings`。默认协作开关 `true`，默认等待上限 `600`，范围 `60–1800` 秒。 |
| `uiPrefs` | `Partial<UiPrefs>` | `UiPrefs`。分页 `5`（范围 `3–50`，`0` 表示全部）；默认收起步骤，`comfortable` / `md`，默认设置页签 `codex`。折叠键去重。`defaultWaitCapSec` 与 `settings` 写入同一默认值。 |

后台在登记后立即同步并于 4、12、30 秒重查命名，活跃客户端存在时约每 45 秒刷新。`connectedAt` 和 `lastErrorAt` 分别保留最后成功握手、最后错误的时刻；`reconnectCount` 计重新建连尝试，不计健康探测。

离线测试可用 `new Desk(store, codex, { titleFetcher })` 注入异步函数：入参为请求的 `parentId[]`，返回 `{ titles: Map<string,string> | Record<string,string>, ok: boolean, endpointReady: boolean, lastError?: string }`。`ok:true` 只表示取标题接口可用，允许某个会话的标题暂时不在 `titles` 中。

旧 `get({taskId,parentId?})`、`reply` / `agentReply({taskId,parentId?,requestId?,text?,answers?})`、`cancel({taskId,parentId?})` 和 `refreshLimits({})` 仍可用，依次返回 `TaskDetail`、`TaskSummary`、`TaskSummary` 和 `Limits`。原 IPC 的 `health` 和 `stopIfIdle` 行为维持不变。
