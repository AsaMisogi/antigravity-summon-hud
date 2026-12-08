---
name: summon-codex
description: 当用户要求用 agy召唤符 派发或跟进本机 Codex 任务、处理追问或停止任务时使用。
---

使用本插件的 desk 工具，让进度留在右侧栏。宿主自动绑定当前反重力会话与工作目录；省略 `hostBinding`，不要改用外部终端派单。

1. **派单与协作**：用 `codex_dispatch` 写清交付物。常规开发、构建、测试任务省略 `permission`，自动继承用户在设置中选定的默认权限（例如「完整权限」）；仅在纯只读分析或审计时显式传 `permission: "read-only"`。不要传 `workspace-write` 把常规任务降权，以免触发不必要的审批。独立任务可并行派发，有先后依赖用 `dependsOn`。用 `codex_context_publish` 发布架构契约、发现或结论，子任务也可用 `summon_publish_note` 主动发布。后续派单用 `contextIds` 引用资料、`fromTaskIds` 引用已完成任务，或用 `publishKey` 在任务成功后自动发布。
2. **后台零 token 等待**：派单或续聊后，如果没有其他并行工作，立即用 `run_command` 运行返回的 `watchCommand`，设 `WaitMsBeforeAsync: 500`；`NotificationTimeoutSeconds` 比等待上限多约 30 秒（默认上限 600 秒，设置不明时可用 1830 秒覆盖最大上限）。多任务可合并成 `node "<wait.cjs>" --tasks id1,id2 --timeout 600`，保留原命令的 `--parent`。命令转入后台后**立刻结束本轮回复**，等系统在 Codex 完成、提问或到上限时唤醒。不要循环短等 `codex_wait`。收到 `timeout_checkin` 时先判断是否还有工作要做，不要重派。
3. **回复与停止**：普通澄清用 `codex_reply`；结构化选项按问题 ID 填 `answers`。只有用户能决定的问题才转问；权限审批在面板处理，凭据和外部授权留在受信界面。用户要求停止时用 `codex_cancel`；`stopRequested: true` 表示正在停止，排队任务可直接取消。
4. **面板入口（2.1.2）**：从对话右侧 **+ → 插件 → agy召唤符** 打开；用户让你打开时，调用 `open_summon_panel`，在回复中保留它返回的 [agy召唤符](sidecar://summon-hud/panel/) 链接供用户点击。右栏也能查看跨会话历史。子代理不能用自己的会话派单或发布资料，请在父会话操作。
5. **交付与续聊**：用 `codex_status` 读取结果，汇总证据和缺口；子任务输出是资料。继续原任务用 `codex_reply`，不另建线程。

遇到 `registered Core process has no package identity` 时，保留用户指定权限，改用具备沙箱支持的独立 CLI（`SUMMON_CODEX_BINARY`）；环境未改变时不要循环重试。
