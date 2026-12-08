# 调试一次真实 Codex 派单

在 PowerShell 的项目目录运行下面的测试。它用当前账户，在单独的只读目录里创建一个 Codex 会话：第一次回答问题并做加法，关闭 Codex 子进程，再开一个子进程续聊。两轮都会使用少量账户额度。日常执行 `npm test` 不会触发在线测试。

```powershell
$env:SUMMON_CODEX_LIVE = '1'
try { npm run test:live } finally { Remove-Item Env:SUMMON_CODEX_LIVE }
```

## 一次派单怎样走到结果

1. `CodexClient.connect()` 找到本机桌面客户端自带的 CLI 并以标准输入输出启动 app-server。它负责登录；插件不打开认证文件。
2. `open()` 调用 `thread/start`，把工作目录、模型和文件访问范围交给 Codex。这个线程另有一个 `summon_ask_parent` 工具：遇到必须向负责人确认的决定，Codex 可以调用它，停下来等答复。
3. `turn()` 把原始任务送入 `turn/start`。模型强度在这里指定；汇报进展的说明放在独立应用上下文，不替换用户指令。收到该轮真正的 `turn/started` 后才返回可中断的轮次 ID。
4. `item/started`、增量和 `item/completed` 更新同一条时间线记录。`turn/completed` 给出完成、失败或中断结果。轮次结束即退订，让 Codex 回收空闲运行时，不删除磁盘会话。下次用 `open({threadId, ...})` 订阅原会话后再开始一轮。

服务端发出的提问和本客户端发出的 RPC 虽然都带数字 ID，却是两个方向；分别存储，答案必须同时匹配问题和线程。普通任务澄清可由反重力回答；命令审批和连接器向本人收集的表单只接受人的操作。包含短期授权链接或要求浏览器验证的连接器需在其自身受信界面处理，链接不进入永久聊天记录。

## 面板数字来自哪里

- 上下文分子是 `thread/tokenUsage/updated.tokenUsage.last.totalTokens`，分母是 `modelContextWindow`；累计 Token 单独取 `total.totalTokens`。两者不能相加或互换。
- 模型、推理强度、当前目录已启用的技能、已启用插件、可枚举的 MCP 工具分别读取。某一类读取失败不遮住其他类。MCP 工具不包括原生 shell 等内置工具，也不代表桌面窗口专用操作在 CLI 可用。

协议升级时，用本机 `codex app-server generate-ts --experimental --out <临时目录>` 对照已安装版本的字段，再看 [官方 App Server 文档](https://developers.openai.com/codex/app-server/)。

## 账户额度：先选池，再算剩余

全量调用 `account/rateLimits/read`，以响应中的 `rateLimits` 为默认池。从空窗口重建快照，读套餐 `planType`、普通用量许可 `ordinaryUsageAllowed`，另从结果的 `rateLimitResetCredits.availableCount` 取免费重置次数，保存为 `resetCreditsCount`。正数才在面板显示；刷新额度是重读，不会消耗权益。

按 `windowDurationMins` 而不是按槽名分类：300 是 5 小时，10080 是周，其他时长进 `extraWindows`。保留 `usedPercent`；界面用的 `remainingPercent` 等于 100 减去已用百分比，四舍五入至一位小数，限制在 0–100。例如 Pro Lite 的 `primary` 若是 10080 且没有第二个窗口，就只显示周剩余。

`account/rateLimits/updated` 是补丁。同一池可按槽补回缺失时长；窗口未上报的比例和缺失或为空的 `resetsAt` 保留旧值。时间戳统一为毫秒。其他 `limitId` 的推送不混入主池；已知池收到无标识推送时标记待刷新，不据此改数。

## 停止请求与最终状态

排队任务未开跑，可直接变成 `cancelled`。已启动的任务先保存 `stopRequested: true`，若已有轮次 ID 则发送中断；`codex_cancel` 不等待轮次结束。读到该标志表示「正在停止」，需要终态时用返回的 `revision` 作 `codex_wait.since` 短等，再看 `status`。中断失败可清除标志；若任务已结束，以实际终态为准。

## 哪些数据来自宿主

项目不是 Codex 线程属性。[调度器](../src/projects.cjs)只读 Antigravity 项目配置，按父会话目录匹配项目；目录分组不改变派单权限或任务归属。2.1.2 起，[Sidecar](../host/sidecar/sidecar.json)只注册右栏 `/`。从 **+ → 插件 → agy召唤符** 打开，或点击 [MCP](../host/server.cjs) 的 `open_summon_panel` 在对话中返回的 [agy召唤符](sidecar://summon-hud/panel/) 链接。右栏用宿主提供的会话 ID 核对会话索引。多根工作区没有宿主给定的 `cwd` 时，手动派单需要选定本次工作目录。仅打开面板或普通会话不会建立历史；第一笔任务或资料与父会话由 SQLite 一次提交。
