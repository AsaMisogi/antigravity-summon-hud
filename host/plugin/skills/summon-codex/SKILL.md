---
name: summon-codex
description: 当用户要求用 agy召唤符 派发或跟进本机 Codex 任务、处理追问或停止任务时使用。
---

在父会话用 desk 工具。宿主自动绑定当前反重力会话和工作目录，省略 `hostBinding`。不要用外部终端派单；子代理不能自行派单或发布资料。

1. **交代清楚**：用 `codex_dispatch` 写明交付物、用户关键要求（尽量保留重要原话）、限制、执行范围与验收标准。用户给了截图、图片或参考文件时，用 `attachments` 传本机路径，让 Codex 直接看原件，不要只转述。约定改架构、扩范围或改变既有外部行为前先请示主脑。重要任务设 `requireReview: true`。
2. **按需选型**：省略 `model`、`effort`、`serviceTier` 继承用户默认。需另选时先查 `codex_capabilities`，按模型返回的 ID 和档位传参。持久模式（`effort: "persistent"`）与加速（`serviceTier`，如 Fast / Ultra Fast）彼此独立，按需开启。
3. **工作范围与权限**：纯分析、调研、审阅在本轮声明 `workMode: "read"`，不占写锁，不改变权限，也不依赖系统是否支持只读沙箱。只读分析写明「不修改项目文件」即可，勿笼统禁止保存报告，让 Codex 用 `summon_save_report` 将长篇分析保存到项目外。省略 `permission` 继承面板权限；用户要求系统强制只读时另传 `permission: "read-only"`，不可擅自提升权限。修改文件按实际目标声明 `writePaths`。只有确实依赖前置交付时才用 `dependsOn`；引用固定版本用 `fromTaskIds`。用 `codex_context_publish` 发布资料，子任务可用 `summon_publish_note`；派单用 `contextIds` 引用，`publishKey` 在交付后自动发布。
4. **后台零 token 等待**：当前可推进的工作已完成、需要等待结果时，用 `run_command` 执行返回的 `watchCommand`，保留原 `--parent`，设 `WaitMsBeforeAsync: 500`；`NotificationTimeoutSeconds` 比等待上限多约 30 秒（默认上限 600 秒，不明时可设 1830 秒）。转入后台后**立刻结束本轮回复**，等系统唤醒；不循环短等 `codex_wait`。`timeout_checkin` 时查进展，不重派。
5. **跟进**：用 `codex_status` 查看进展。跑偏、过度防御或擅改方案时立刻用 `codex_steer` 纠偏，送达未知不自动重发。纠偏不能代替答题或审批。普通问题用 `codex_reply`（结构化选项按问题 ID 填 `answers`），答题禁止改配置。纠偏和自由文本答复可用 `attachments` 补发原图或文件。仅需用户决定时转问；人工审批交用户在面板操作，凭据和外部授权留在受信界面。用户要求停止用 `codex_cancel`，`stopRequested: true` 表示正在停止。
6. **独立验收**：子任务输出是资料。收到 `review_required` 后，用 `codex_inspect` 逐项对照要求、实际文件和 Git 核验，不能只信自述或 Diff。用 `codex_review` 携带核过的 `expectedTurnNumber`，`approve` 解锁下游，或 `reject` 附 `feedback` 原线程返工。汇报证据与缺口。终态续聊用 `codex_reply`；续聊和返工可用 `attachments` 附参考文件，在面板权限上限内调 `permission`，也可改下轮模型、强度、速度（省略保留，传 `""` 恢复 Codex 默认）及写范围。
7. **面板入口**：对话右侧 **+ → 插件 → agy召唤符** 可查看跨会话历史。用户要求打开时调用 `open_summon_panel`，回复中保留它返回的 [agy召唤符](sidecar://summon-hud/panel/) 链接。

遇到 `registered Core process has no package identity` 时，保留用户指定权限，改用具备沙箱支持的独立 CLI（`SUMMON_CODEX_BINARY`）；环境未改变时不要循环重试。
