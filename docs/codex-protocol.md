# Codex 派单、续聊与验收协议（v2.4.0）

同一项任务有三个标识：`taskId` 是 HUD 的任务，`threadId` 是可恢复的 Codex 会话，`turnId` 只标识一次实际执行。HUD 另用从 1 开始的 `turnNumber` 索引证据和验收版本。**运行中补充要求用 `codex_steer`，结束后续聊用 `codex_reply`，待验收时用 `codex_review`。**

下文区分两层接口：主脑调用 [MCP 工具](../host/server.cjs)，[调度器](../src/desk.cjs)检查状态、权限和依赖，再由 [CodexClient](../src/codex.cjs) 通过标准输入输出调用本机 app-server。

## 一次派单怎样走到结果

1. 调度器在出队转为 `running` 时递增 `turnNumber`。`CodexClient.connect()` 连接本机 CLI 的 app-server。登录由 Codex 负责，插件不打开认证文件。
2. `open()` 调用 `thread/start`，把工作目录、模型和文件访问范围交给 Codex。这个线程另有一个 `summon_ask_parent` 工具：遇到必须向负责人确认的决定，Codex 可以调用它，停下来等答复。
3. `turn()` 把原始任务送入 `turn/start`，进展汇报要求和协作摘录放在独立的 `additionalContext` 中。可中断的轮次 ID 来自 `turn/started` 通知，不靠 RPC 应答推测；若完成通知先到，也会记录该轮的真实 ID。
4. `item/started`、增量和 `item/completed` 更新同一条时间线记录。`turn/completed` 给出执行结果。轮次结束即退订，让 Codex 回收空闲运行时，不删除磁盘会话。下次用 `thread/resume` 恢复原会话，再启动新一轮。

服务端提问与客户端 RPC 的 ID 分开存储，答案必须同时匹配问题和线程。普通任务澄清可由反重力回答；命令审批和连接器向本人收集的表单只接受人的操作。包含短期授权链接或要求浏览器验证的连接器需在其自身受信界面处理，链接不进入永久聊天记录。

## 运行中纠偏：只投递给指定轮次

主脑调用 `codex_steer({taskId, text, turnId})`，或由用户在右栏「实时纠偏」中插话。仅 `running`、`waiting` 且已取得真实 `turnId` 的任务可接收；正在停止或收尾时拒绝。调用方可省略 `turnId`，传入时必须匹配当前轮。下发的 `turn/steer` 参数示例：

```json
{
  "threadId": "thread-A",
  "expectedTurnId": "turn-2",
  "clientUserMessageId": "event-8",
  "input": [{ "type": "text", "text": "保留原有入口，只改布局。", "text_elements": [] }]
}
```

服务端用 `expectedTurnId` 防止迟到的指令串到下一轮。`clientUserMessageId` 是本地时间线事件 ID，`deliveryStatus` 有三态：

- `sending`：先记录，再发请求。
- `accepted`：RPC 成功，或 `item/completed` 的 `userMessage.clientId` 与原事件 ID、轮次匹配。回显只更新原记录，不按相同文案猜测，也不重复插入。
- `unknown`：20 秒超时、连接异常，或重启时发现未确认的发送。**不自动重发**；后续匹配的回显仍可确认。若服务端明确拒绝，撤销未确认记录并向调用方报错。

纠偏不新开一轮、不改配置，也不消耗待答问题。回答普通问题仍须用 `codex_reply` 带对应的 `requestId`；人工审批仍由本人操作。

## 续聊和返工：重新确认配置与权限

终态续聊和打回返工共用入队逻辑。配置优先级为本次显式值、任务原设定、面板默认值。`model`、`effort`、`serviceTier` 传 `""` 表示清除该项覆盖，省略则继承。回答问题时禁止夹带这些配置、`permission` 或 `writePaths`。

| 请求 | HUD 发送的关键字段 |
| --- | --- |
| `thread/start` 或 `thread/resume` | `cwd`、短名 `sandbox`、`approvalPolicy`，以及选定的 `model`、`serviceTier`。恢复时另传 `threadId`、`excludeTurns: true`。 |
| `turn/start` | `threadId`、`input`、`additionalContext`，再次显式传 `sandboxPolicy` 对象和 `approvalPolicy`；按选择传 `model`、`effort`、`serviceTier`。 |

| `permission` / `sandbox` | `turn/start.sandboxPolicy`（驼峰字段） | `approvalPolicy` |
| --- | --- | --- |
| `read-only` | `{type:"readOnly", networkAccess:false}` | `never` |
| `workspace-write` | `{type:"workspaceWrite", writableRoots:[cwd], networkAccess:false, excludeTmpdirEnvVar:false, excludeSlashTmp:false}` | `on-request` |
| `danger-full-access` | `{type:"dangerFullAccess"}` | `never` |

未选速度时不发 `serviceTier`。若原线程处于加速档，续聊显式传 `serviceTier: ""`，恢复请求省略该字段，但下一次 `turn/start` 发送一次 `serviceTier: "default"`，防止沿用上轮加速。重置意图保留到取得真实轮次 ID。若直接指定字符串 `"default"`，两次请求都会原样传递。

主脑的权限上限取自面板。本人在面板显式选择权限的例外仅限当轮，主脑续聊时不能继承。调度器在三个时点核对权限：

1. **入队前**：越限直接拒绝，不撤销原有交付。
2. **出队时**：越限则失败，不启动线程。
3. **打开或恢复线程后、发送 `turn/start` 前**：若面板上限已低于请求、线程仍有活跃轮次，或 Codex 返回的可识别权限高于请求，则退订并阻断本轮，不静默改档执行。无法映射的实际权限记为 `null`。

## 按模型选强度和速度，按线程同步目标

`codex_capabilities` 按工作目录查询，缓存 90 秒；`force: true` 可刷新，正在进行的查询会复用。当前面板默认值单独读取。分页调用 `model/list`，排除隐藏模型，保留服务端顺序。用返回的模型 `id`（优先取 `model`）派单，列表和详情展示模型名。

- **推理强度**取自 `supportedReasoningEfforts`，返回 `efforts` 和带说明的 `effortDetails`。按模型可选 `max`、`ultra`、`persistent`（持久模式）等，不用本地枚举截断。
- **速度**独立取自 `serviceTiers`。用档位 ID 传 `serviceTier`，如 `priority`（Fast）、`ultrafast`（Ultra Fast），以本机目录为准。保留 `defaultEffort`、`defaultServiceTier` 和 `additionalSpeedTiers`，不据此自动开启加速。
- **实际配置**从打开线程的响应和 `thread/settings/updated` 读取；`model/rerouted` 更新 `actualModel`。请求值与 `actualModel`、`actualEffort`、`actualServiceTier`、`actualPermission` 分开记录。
- **持久目标**属于线程。`thread/goal/updated` 的 `turnId` 可以为 `null`，`thread/goal/cleared` 只需 `threadId`。执行期间同步 `objective`、`status`、`tokensUsed`、`tokenBudget`（可为空）和 `timeUsedSeconds`，忽略 `updatedAt` 早于当前快照的更新。只有目标、状态变化或清除才记时间线；用量更新写入快照和本轮证据，不改历史轮次。

## 按轮取证：Diff、文件和命令

用 `codex_inspect({taskId, turnNumber: 2, includeDiff: true})` 或在右栏展开「本轮证据」。省略轮号读取当前轮；续聊还在排队时不会把上一轮冒充为本轮。最终回复和 Diff 分别按 `nextMessageOffset`、`nextDiffOffset` 续读，传回 `messageOffset`、`diffOffset`，直到返回 `null`。游标按 UTF-16 码元计，不是字节数。`pathFilter` 按文件或目录筛选文件、偏离路径和补丁段，摘要仍统计整轮。

- `turn/diff/updated` 的 `diff` 是**本轮累计的完整补丁**。每次覆盖上次快照，不拼接。最多保存前 **200 KiB**（204,800 字节），在完整 UTF-8 字符处截断。`diffTotalBytes` 是原大小，`diffBytes` 是保留大小，`diffTruncated` 标记截断；分页只能读到已保存的部分。
- `item/completed` 中的 `commandExecution` 记录命令、目录、来源、状态、退出码、耗时和输出尾部。按 `eventId` 更新，完整记录在时间线中；退出码 `null` 表示未上报。状态为 `failed` 或退出码非零都计为失败。
- `item/completed` 中的 `fileChange` 按路径汇总增删改，`completed` 映射为 `applied`。`failed`、`declined` 分别表示失败和被拒绝，不算实际写入，也不会抹去同路径已应用的记录。移动目标从 `kind.move_path` 读取为 `movePath`；检查范围时同时核对已应用变更的原路径和目标路径。

[SQLite 存储](../src/store.cjs)用独立的 `turn_artifacts(task_id, turn_number, data)` 表，以前两列为联合主键。证据与对应任务、事件同事务写入，列表只读摘要，最终回复通过事件 ID 回查。旧库按需建表，不批量重写历史；无轮号的既有执行按第 1 轮兼容，标记 `legacy`，仅返回能从原记录还原的内容，不补造 Diff。

**空 Diff 不等于没改文件。** shell 命令直接改盘未必触发 `turn/diff/updated` 或文件变更通知。验收时还要对照工作区实物、Git 状态（包括未跟踪文件）和测试结果。

## 独立验收和下游放行

1. 派单设 `requireReview: true`。Codex 成功结束后，任务进入 `review_pending`，等待方收到 `review_required`。此时停止计时，释放并发槽和写锁，但不放行依赖、不自动发布，也不能用普通续聊绕过验收。
2. 主脑用 `codex_inspect` 核对该轮，再调用 `codex_review`。建议始终传入核过的 `expectedTurnNumber`：这是可选的乐观锁，提供时必须等于当前轮号。仅主脑能处理待验收任务；检查到落库之间没有异步等待。
3. `decision: "approve"` 将本轮标为 `approved`，任务变为 `completed`，`approvedTurnNumber` 和 `deliverableTurn` 指向当前轮。批准不能改配置。`decision: "reject"` 须附非空 `feedback`（也接受 `note`），记录 `changes_requested`，原线程排队返工，可指定下一轮配置；成功后重新验收。

指定 `publishKey` 时，普通任务成功即尝试发布，需验收的任务延迟到批准时才发布。批准事务内用 `SAVEPOINT review_publish` 隔离资料写入：发布失败只回滚该步骤，记录 `publishStatus` 和失败原因，验收仍可提交。`RELEASE` 不是独立提交；外层任务或审计事件写入失败，资料和验收一并回滚。

**例：A 第 1 轮已交付，B 还在排队，A 又开始第 2 轮。**

- B 用 `fromTaskIds`：派单时就要求 A 可交付，冻结第 1 轮的轮号和最终回复事件 ID。A 后续返工不改这份引用。
- B 用 `dependsOn`：每次调度都看 A 的**最新**交付资格。第 2 轮执行中或待验收时继续等；成功且按需通过验收后取第 2 轮结果。失败、取消或中断会级联取消仍在排队的下游，不回退到第 1 轮。同一来源同时出现时以 `dependsOn` 为准。

## 写范围如何影响并行

[src/scope.cjs](../src/scope.cjs) 把 `writePaths` 当作调度约定，不是文件系统沙箱。相对路径按任务 `cwd` 解析，最多 128 项；解析已存在的最长祖先的真实路径，再拼回尚不存在的后缀。Windows 下统一大小写，目录联接也参与判断。

只读任务不占写锁。可写任务默认锁整个工作目录，`[]` 表示清除细分范围；续聊省略则沿用原声明。不同父会话也共享调度器：路径相同或互为祖先时，后来的任务以 `scope_conflict` 排队，`blockedByTaskIds` 列出阻塞者。等待答复仍持锁；等待依赖或范围不占并发槽，调度器继续扫描不冲突的任务。已上报的实际写入若超出声明范围，列入 `scopeDeviations` 供验收核查。

## 面板数字来自哪里

- 上下文分子是 `thread/tokenUsage/updated.tokenUsage.last.totalTokens`，分母是 `modelContextWindow`；累计 Token 单独取 `total.totalTokens`。两者不能相加或互换。
- 模型目录、当前目录已启用的技能、已启用插件、可枚举的 MCP 工具分别读取。某一类读取失败不遮住其他类。MCP 工具不包括原生 shell 等内置工具，也不代表桌面窗口专用操作在 CLI 可用。

协议升级时，用本机 `codex app-server generate-ts --experimental --out <临时目录>` 对照已安装版本的字段，再看 [官方 App Server 文档](https://developers.openai.com/codex/app-server/)。

## 账户额度：先选池，再算剩余

全量调用 `account/rateLimits/read`，以响应中的 `rateLimits` 为默认池。从空窗口重建快照，读套餐 `planType`、普通用量许可 `ordinaryUsageAllowed`，另从结果的 `rateLimitResetCredits.availableCount` 取免费重置次数，保存为 `resetCreditsCount`。正数才在面板显示；刷新额度是重读，不会消耗权益。

按 `windowDurationMins` 而不是按槽名分类：300 是 5 小时，10080 是周，其他时长进 `extraWindows`。保留 `usedPercent`；界面用的 `remainingPercent` 等于 100 减去已用百分比，四舍五入至一位小数，限制在 0–100。例如 Pro Lite 的 `primary` 若是 10080 且没有第二个窗口，就只显示周剩余。

`account/rateLimits/updated` 是补丁。同一池可按槽补回缺失时长；窗口未上报的比例和缺失或为空的 `resetsAt` 保留旧值。时间戳统一为毫秒。其他 `limitId` 的推送不混入主池；已知池收到无标识推送时标记待刷新，不据此改数。

## 停止请求与最终状态

排队任务未开跑，可直接变成 `cancelled`。已启动的任务先保存 `stopRequested: true`，若已有轮次 ID 则发送中断；`codex_cancel` 不等待轮次结束。读到该标志表示「正在停止」，需要终态时用返回的 `revision` 作 `codex_wait.since` 短等，再看 `status`。中断失败可清除标志；若任务已结束，以实际终态为准。

## 哪些数据来自宿主

项目不是 Codex 线程属性。[调度器](../src/projects.cjs)只读 Antigravity 项目配置，按父会话目录匹配项目；目录分组不改变派单权限或任务归属。2.1.2 起，[Sidecar](../host/sidecar/sidecar.json)只注册右栏 `/`。从 **+ → 插件 → agy召唤符** 打开，或点击 [MCP](../host/server.cjs) 的 `open_summon_panel` 在对话中返回的 [agy召唤符](sidecar://summon-hud/panel/) 链接。右栏用宿主提供的会话 ID 核对会话索引。多根工作区没有宿主给定的 `cwd` 时，手动派单需要选定本次工作目录。仅打开面板或普通会话不会建立历史；第一笔任务或资料与父会话由 SQLite 一次提交。

## 调试一次真实 Codex 派单

在 PowerShell 的项目目录运行下面的测试。它用当前账户，在单独的只读目录里创建一个 Codex 会话：第一次回答问题并做加法，关闭 Codex 子进程，再开一个子进程续聊。两轮都会使用少量账户额度。日常执行 `npm test` 不会触发在线测试。

```powershell
$env:SUMMON_CODEX_LIVE = '1'
try { npm run test:live } finally { Remove-Item Env:SUMMON_CODEX_LIVE }
```
