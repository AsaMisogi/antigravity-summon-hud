# Codex 派单、续聊与验收协议（v2.5.0）

同一项任务有三个标识：`taskId` 是 HUD 的任务，`threadId` 是可恢复的 Codex 会话，`turnId` 只标识一次实际执行。HUD 另用从 1 开始的 `turnNumber` 索引证据和验收版本。**运行中补充要求用 `codex_steer`，结束后续聊用 `codex_reply`，待验收时用 `codex_review`。**

下文区分两层接口：主脑调用 [MCP 工具](../host/server.cjs)，[调度器](../src/desk.cjs)检查状态、权限和依赖，再由 [CodexClient](../src/codex.cjs) 通过标准输入输出调用本机 app-server。

## 一次派单怎样走到结果

1. 调度器在出队转为 `running` 时递增 `turnNumber`。`CodexClient.connect()` 连接本机 CLI 的 app-server。登录由 Codex 负责，插件不打开认证文件。
2. `open()` 调用 `thread/start`，把工作目录、模型和文件访问范围交给 Codex。新任务注册 `summon_ask_parent`（请示）、`summon_workspace_status`（查边界）、`summon_save_report`（交付报告）。资料板开关仅控制 `summon_read_context` 和 `summon_publish_note`。恢复原线程走 `thread/resume`，不重复注册，升级前的旧线程可能没有新增工具。
3. `turn()` 把原始任务送入 `turn/start`，进展汇报要求和协作摘录放在独立的 `additionalContext` 中。可中断的轮次 ID 来自 `turn/started` 通知，不靠 RPC 应答推测；若完成通知先到，也会记录该轮的真实 ID。
4. `item/started`、增量和 `item/completed` 更新同一条时间线记录。`turn/completed` 给出执行结果。轮次结束即退订，让 Codex 回收空闲运行时，不删除磁盘会话。下次用 `thread/resume` 恢复原会话，再启动新一轮。

空闲时，`connect()` 发现已验证的 Codex 可执行文件消失就会重新查找安装并自动重连；「健康检测」和普通重连还会核对 Windows 商店版的安装路径，即使旧目录仍在也能切换到新版。线程正在启动、运行或退订时不自动切换，等空闲后的下一次连接或检测再处理。

服务端提问与客户端 RPC 的 ID 分开存储，答案必须同时匹配问题和线程。普通任务澄清可由反重力回答；命令审批和连接器向本人收集的表单只接受人的操作。包含短期授权链接或要求浏览器验证的连接器需在其自身受信界面处理，链接不进入永久聊天记录。

## 运行中纠偏：只投递给指定轮次

主脑调用 `codex_steer({taskId, text, turnId, attachments, attachmentIds})`，或由用户在右栏「实时纠偏」中插话。文字和附件至少提供一种。仅 `running`、`waiting` 且已取得真实 `turnId` 的任务可接收；正在停止或收尾时拒绝。调用方可省略 `turnId`，传入时必须匹配当前轮。下发的 `turn/steer` 参数示例：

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

纠偏不新开一轮、不改配置，也不消耗待答问题。回答普通问题仍须用 `codex_reply` 带对应的 `requestId`；人工审批仍由本人操作。每条连接最多保留 1024 个待回显的 `(threadId,turnId,clientId)`。即使已收到 `turn/completed` 并退订，也仅接受三者完全匹配的迟到回显；不重新接管线程。

## 续聊和返工：重新确认配置与权限

终态续聊和打回返工共用入队逻辑。模型、强度、速度和权限优先级为本次显式值、任务原设定、面板默认值。`model`、`effort`、`serviceTier` 传 `""` 表示清除该项覆盖，省略则继承。`workMode` 每轮单独声明，省略按本轮权限推断。回答问题时禁止夹带这些配置、`permission` 或 `writePaths`。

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
3. `decision: "approve"` 将本轮标为 `approved`，任务变为 `completed`，`approvedTurnNumber` 和 `deliverableTurn` 指向当前轮。批准不能改配置，也不能传 `attachments` 或 `attachmentIds`。`decision: "reject"` 须附非空 `feedback`（也接受 `note`），可同时附上截图或参考文件，指定下一轮配置。调度器记录 `changes_requested`，将反馈和附件一起送回原线程排队返工；成功后重新验收。

指定 `publishKey` 时，普通任务成功即尝试发布，需验收的任务延迟到批准时才发布。批准事务内用 `SAVEPOINT review_publish` 隔离资料写入：发布失败只回滚该步骤，记录 `publishStatus` 和失败原因，验收仍可提交。`RELEASE` 不是独立提交；外层任务或审计事件写入失败，资料和验收一并回滚。

**例：A 第 1 轮已交付，B 还在排队，A 又开始第 2 轮。**

- B 用 `fromTaskIds`：派单时就要求 A 可交付，冻结第 1 轮的轮号和最终回复事件 ID。A 后续返工不改这份引用。
- B 用 `dependsOn`：每次调度都看 A 的**最新**交付资格。第 2 轮执行中或待验收时继续等；成功且按需通过验收后取第 2 轮结果。失败、取消或中断会级联取消仍在排队的下游，不回退到第 1 轮。同一来源同时出现时以 `dependsOn` 为准。

## 本轮工作模式和写范围

`codex_dispatch`、终态 `codex_reply` 和 `codex_review(decision:"reject")` 共享下表。面板的 `dispatch`、`reply` 使用同名字段。**工作模式是行为约定，不是沙箱。** 纯分析、调研、审阅传 `workMode:"read"`，不会改变 `permission`。要求操作系统强制只读时仍须使用 `permission:"read-only"`，即使沙箱不可用也不会自动提权。`capabilities.sandboxNotice` 优先使用运行时确认的警告。

| 本轮输入 | 视图的 `workMode` / `scopeMode` | `effectiveWritePaths` |
| --- | --- | --- |
| 只读权限，或显式声明只读意图 | `read` / `none` | `[]` |
| 可写权限，写任务未细分范围 | `write` / `workspace` | 规范化工作目录组成的单项数组 |
| 可写权限，写任务声明了目标 | `write` / `paths` | 规范化绝对路径数组 |

旧数据和省略 `workMode` 的新请求都按权限推断：仅 `read-only` 推为读，其余推为写。只读权限显式配写模式、读任务传非空 `writePaths` 均报错。写转读清空范围，读转写重新确定；只有写转写省略 `writePaths` 才继承。视图直接展示这三个返回字段，不根据权限或空数组推测。

[src/scope.cjs](../src/scope.cjs) 把 `writePaths` 当作调度约定，不是文件系统沙箱。相对路径按任务 `cwd` 解析，最多 128 项；解析已存在的最长祖先的真实路径，再拼回尚不存在的后缀。Windows 下统一大小写，目录联接也参与判断。

读任务不占写锁，仍受真实依赖、验收与并发名额限制。写任务传 `writePaths:[]` 清除细分范围。不同父会话共享调度器：写路径相同或互为祖先时，后来的任务以 `scope_conflict` 排队。等待答复仍持锁；排队不占执行槽。启动时冻结本轮模式与路径，锁和证据使用同一份范围；读任务上报的任何已应用改动均列入 `scopeDeviations`。

## 会话标题与当前目录动态

所有 `codex_*` 工具的成功结果、等待 CLI、`summon_read_context` 和执行上下文均返回 `parentId`、`parentTitle`、`parentTitleSource`。真实宿主标题或缓存的真实标题标记为 `antigravity`，其次为 `user_input`（用户输入定位词），最后为 `fallback`（短 ID）。后台等待跨父会话时分别看各任务的字段。模型端 `codex_context_list` 和 `summon_read_context` 返回 `{parentId,parentTitle,parentTitleSource,items:[...]}`，条目字段不变。面板和 IPC 的 `listContext` 仍返回数组。

每轮 `turn/start` 前生成 `additionalContext["antigravity-summon:execution"]`（`kind:"application"`），含父会话信息、`taskId`、本轮三个范围字段和 `activePeers`。后者只看目录或路径重叠且处于 `running` / `waiting` 的其他任务。可用 `summon_workspace_status({})` 刷新，不发纠偏、不改变状态。

- 同父条目：`{taskId,title,workMode,scopeMode,writePaths,status}`，其中 `writePaths` 是生效路径。
- 跨父条目：改用仅本次有效的 `anonymousId`，省去任务 ID 和标题。父会话限定的 `blockedByTaskIds` 也只列同父 ID。
- `codex_dispatch`、`codex_status`、`codex_wait`、`codex_capabilities` 有相关活动时附 `workspacePeers`；等待结果为任务数组时按任务查看。

## 报告、附件和图片：面板对接

### 报告只存一份正文

`additionalContext["antigravity-summon:delivery"]` 约定：简短答复（几段、约 2000 字符以内）直接回复。长篇分析、调研、审计、方案和只读汇报（预计超过约 3000 字符，或包含多章节、大表格、大量逐项证据）必须用 `summon_save_report({title,filename?,content})` 保存全文，可按主题拆成多份 Markdown。聊天只列核心结论、关键发现或建议和各份报告路径。

报告由 HUD 宿主写入项目外的 `<home>/reports/<taskId>/turn-<n>/`，不修改工作区。**「不要修改项目文件」、`workMode:"read"` 和 `permission:"read-only"` 都不限制报告工具。** 每次调用独占创建一个文件，重名追加序号，正文按 UTF-8 最多 2 MiB。用户指定了授权范围内的仓库输出路径时改用该路径；明确禁用 `summon_save_report` 或要求全文直接发到聊天时才在聊天交付全文。

旧线程可能没有报告工具。成功结束时（含待验收），仅当本轮为读模式、尚无本轮报告、最终回复达到 12,000 个 UTF-16 码元且本轮输入未明确禁止保存报告、生成文件或要求聊天全文时，调度器自动归档原文。原消息改为带导语、章节提纲（如有）、长度和路径的摘要，`codex_inspect` 的 `finalMessage` 和分页长度也以此为准。归档失败（如超出 2 MiB）则保留原回复。

任务视图、状态和等待的 `reports` 为跨轮元数据数组，`inspect` 只列所查轮。每项 `{id,name,title,path,size,turnNumber,createdAt}`，大小为字节，时间为毫秒时间戳。时间线以 `{kind:"report",reportId,title,text}` 引用，`text` 为文件名。正文仅按 ID 获取。

### 主脑可直接转交本机文件

用户给了截图、图片或参考文件时，用 `attachments` 传本机路径，让 Codex 查看原件。例如：

```js
codex_dispatch({prompt: "对照截图检查布局", attachments: ["设计/窄屏.png", "验收标准.md"]})
codex_steer({taskId, attachments: ["设计/宽屏.png"]})
codex_review({taskId, decision: "reject", expectedTurnNumber: 1, feedback: "修正截图中的裁切", attachments: ["复现.png"]})
```

- `codex_dispatch`、`codex_steer` 和 `codex_reply`（自由文本追问或终态续聊）都能只发附件。答复追问仍须带 `requestId`。纯附件派单未指定标题时，取第一个附件名。
- 路径支持绝对路径、相对任务工作目录的路径和本机 `file://` URL，每条最多 32767 个字符。可与已上传的 `attachmentIds` 混用，先取 ID 再导入路径，**合计最多 10 个，单文件最多 20 MiB**。ID 仍须属于当前父会话和适用的任务。
- 仅验签后的主脑能传路径。调度器核对真实路径和常规文件，允许工作区、Antigravity 的 `.user_uploaded` 和产物目录、桌面、下载、图片及临时目录，也允许显式转发 `<home>/reports/` 和 `<home>/attachments/` 的文件。
- 禁止导入插件数据根目录的 `history.sqlite*`、`daemon.json`、`daemon.lock`、`ipc.ticket`、`maintenance.lock`、`host-binding.key` 和 `updater/` 内的文件。用户主目录下的 `.codex/auth.json`、`.ssh/`、`.aws/`、`.gnupg/`、`.npmrc`、`.netrc`、`.git-credentials` 也不转发。任意目录下的 `.env` 和 `.env.*` 均拒绝，示例文件 `.env.example`、`.env.sample`、`.env.template` 除外。

### 面板先上传，再把 ID 随消息发送

1. 新任务用 `window.summonBridge.uploadAttachment(file,{parentId})`；已有任务用 `{taskId,parentId}`，有任务 ID 时父 ID 可省略。返回 `Attachment = {id,name,mime,size,isImage,width,height,previewable}`。非图片的宽高为 `null`。
2. `bridge.action("dispatch",{parentId,prompt,attachmentIds,...})`、`bridge.action("reply",{taskId,text,attachmentIds,...})`、`bridge.action("steer",{taskId,text,attachmentIds,turnId?})`。面板只能传 ID，不能用 `attachments` 指定路径。每次最多 10 个 ID；有附件时可空文本或省略文本。两种来源写入相同的用户事件，事件中的 `attachments?: Attachment[]` 是展示信息，不含源路径或文件正文。
3. `turn/start` 和 `turn/steer` 共用 `input`：文字为 `{type:"text",text,text_elements:[]}`，图片为 `{type:"localImage",path}`；纯图不发空文本。普通文件按名称、MIME、字节数、受控路径拼为参考说明。模型目录有 `inputModalities` 时原样保留。待答的普通文本问题使用文件引用；审批或结构化答题不能携带附件，可另用纠偏。
4. 文件独占复制到 `<home>/attachments/<id><ext>`，随消息事务绑定任务。即使原图被清理，排队、重启或查看历史时仍能读取副本。导入或提交失败只清理本次新建且未绑定的副本和草稿。启动及每 6 小时清理超过 24 小时的未提交草稿，不扫描删除已提交附件、报告或工具图片。

### 预览只按登记 ID 读取

原生 `imageView` 和 MCP / 动态工具的 `image`、`inputImage` 都投影为 `{kind:"tool",subtype:"imageView",title:"查看图片",text,media:[...]}`。每项 `{id,name,path,mime,size,width,height,source,available}`，来源为 `imageView`、`mcpToolCall` 或 `dynamicToolCall`。不可用字段可为 `null`。旧标题为 `imageView` 的事件按需转换，不改写历史；工具编码图片解码到 `attachments/media/`，不在时间线传 Base64。

| `window.summonBridge` | Sidecar 同源 POST | 请求与成功结果 |
| --- | --- | --- |
| `uploadAttachment(file,meta)` | `/api/attachments/upload` | 单文件原始二进制，最大 20 MiB；URI 编码请求头 `X-Attachment-Name`、`X-Attachment-Mime`、`X-Task-Id`、`X-Parent-Id`，归属至少指定一项。返回 `Attachment` JSON。 |
| `fetchMedia(params)` | `/api/media` | JSON `{taskId,eventId,mediaId,variant?}` 或 `{attachmentId}`，其中 `mediaId = media[i].id`。返回原图二进制，桥接返回 `Promise<Blob>`。`variant` 为展示提示，不转码。创建 Object URL 的视图负责释放。 |
| `fetchReport(taskId,reportId)` | `/api/report` | JSON `{taskId,reportId}`，返回平铺的报告元数据及 `content` 字符串。 |

三条路由沿用宿主令牌校验，不接受本机路径。预览解析已登记的真实文件，允许工作区外截图。按实际字节检查 PNG/JPEG/WebP/GIF，最大 20 MiB；返回对应 `Content-Type`、`Cache-Control: no-store` 和 `nosniff`。错误为非 2xx 的 `{error}`；面板应处理文件已移走或已改变的情况。

## 面板数字来自哪里

- 上下文分子是 `thread/tokenUsage/updated.tokenUsage.last.totalTokens`，分母是 `modelContextWindow`；累计 Token 单独取 `total.totalTokens`。视图为 `context: null | {used,limit,total,turnNumber}`。续聊入队即清空摘要，但保留上次用量。仅运行或等待中且轮号相符时按本轮实时显示；排队时 `turnNumber` 尚未递增。
- `uiPrefs` 增加 `taskOpenPosition: "latest" | "top"`（默认 `"latest"`）和布尔值 `showTaskModel`、`showTaskEffort`、`showTaskSpeed`、`showTaskContext`（均默认 `true`）。用 `bridge.action("uiPrefs", patch)` 提交变更。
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
