# agy召唤符 2.0

在反重力左侧栏点击「插件」下的 **agy召唤符**，右侧就会打开 Sidecar 工作台，中间仍是原对话。你可以直接在对话里说：「用 agy召唤符 让 Codex 只读分析这个项目，告诉我最值得先解决的问题。」也可以用 `open_summon_panel` 打开同一工作台的 MCP App 入口。

## v2.0 可以做什么

- **派单后让反重力等通知。** 后台等待命令监听本机事件，不需要模型轮询；等候期间不消耗模型 token。任务完成、需要回复或审批等可处理状态会唤醒反重力。默认 10 分钟兜底检查，可设 1–30 分钟；到点只报告状态，不停止任务、不重派。
- **让同会话任务接力。** 借鉴蜂巢的协作方式，每场反重力会话有独立资料板。即使资料板为空，第一个子任务也能发布接口契约或发现；后续任务可引用资料或已完成任务的最终回复。用依赖关系（DAG）让任务等齐前置结果，独立任务仍可并行。成功后的最终回复也可自动写回资料板。
- **从任务顶部读起。** 打开或切换任务先看说明、状态和待答事项。连续的工具调用与思考摘要默认折叠；要跟随输出时点「回到底部」。目录、任务详情和运行中的步骤每秒计时；续聊区分本轮与累计耗时。
- **找得到原对话，也管理得了长列表。** 目录按「项目 → 反重力会话 → Codex 任务」排列。父会话优先显示同步来的反重力真实标题，找原聊天仍用复制的定位词在反重力按 **Ctrl+K** 搜索。右键父会话或按 **Shift+F10** 可派单、复制定位词、同步标题或管理资料。项目下的会话与会话下的任务都可点「显示更多」；也可直接搜索、筛选或排序。
- **知道哪里断了。** 「连接与诊断」分别显示面板桥接、本机调度器、Codex 服务三层状态，另列标题同步。可手动重连或健康检测；强制重启 Codex 要二次确认，会中断活跃轮次。
- **设置按用途分四页。** 在「Codex」「连接与诊断」「界面与目录」「协作与关于」分别管理默认权限、连接、分页和协作等设置。全局下拉框共用主题、键盘操作和选项较多时的搜索。

## 派单权限与回复

常规开发、构建、测试任务让 `codex_dispatch` **省略 `permission`**，继承你在设置中选的默认权限；只有纯只读分析或审计才显式传 `permission: "read-only"`。不要把常规任务额外降为 `workspace-write`，以免出现本可避免的审批弹窗。

初始为「完整权限」，可按当前系统用户的权限读写文件、执行命令；也可在设置里改为「工作区可写」或「只读」。反重力不能替你提权或批准请求。普通追问可由反重力答复，也可在面板中回答；权限审批由本人处理。停止或结束后可在原任务续聊，关闭侧栏不取消任务。默认最多并发 3 个任务，可调至 1–12 个。

顶栏显示账户额度的**剩余比例**，点开可看重置时间和服务上报的权益；只上报周窗口时只显示周额度。任务的上下文用量另列在「运行信息」。

## 安装、更新与卸载（Windows）

需要支持 Sidecar 或 MCP Apps 的 Antigravity App、已登录的本机 Codex 和 Node.js **22.13+**。在项目根目录运行：

```powershell
npm run install:local
```

首次安装和更新用同一个命令，目标是 `%USERPROFILE%\.gemini\config\plugins\summon-hud`。随附的 `host/dist/` 让安装无需联网或安装开发依赖。安装器不改应用程序或其他插件；有任务执行或排队时不会更新，请等任务结束再运行。更新前一版保存在 `%USERPROFILE%\.gemini\config\.summon-hud-updates\`。

安装后重开反重力，让宿主加载新入口。若只需重载 MCP，可在「插件 → 已安装 → agy召唤符 → MCP」重启 `desk`，再关掉旧面板并重新打开。用 `npm run uninstall:local` 卸载插件，历史不会删除。

历史、设置和资料保存在 `%LOCALAPPDATA%\SummonHUD\history.sqlite`。意外退出后，未完成的活跃轮次会标记为中断，不自动重做；原 Codex 线程仍在时可续聊。备份请先结束任务并关闭应用，连同同目录中还存在的 SQLite `-wal`、`-shm` 文件一起保存。

## 测试与排查

`npm test` 运行 Node 测试。**要包含浏览器测试，先提供 Playwright 和 Chromium**：Playwright 已能从项目解析时不必设 `PLAYWRIGHT_PATH`；如果用独立安装的模块和浏览器，可分别指定它们的路径：

```powershell
$env:PLAYWRIGHT_PATH = 'C:/path/to/node_modules/playwright'
$env:UI_CHROMIUM_PATH = 'C:/path/to/chrome-headless-shell.exe'
npm test
```

浏览器测试使用模拟任务，不调用真实 Codex；截图默认写到系统临时目录，也可用 `UI_CAPTURE_DIR` 指定，例如 `ui-captures`。真实账户协议复测另见 [Codex 协议说明](docs/codex-protocol.md)。修改 `host/bridge.mjs`、`host/sdk.mjs` 或打包依赖后，在 `host/` 运行 `npm ci`，再从根目录运行 `node host/build.cjs`；保留 `host/dist/` 的产物和许可证。

- **缺少会话绑定：**确认在反重力对话中调用本插件，且 Hooks 已启用。不要手填会话 ID。
- **任务、模型或额度不更新：**先看「连接与诊断」是哪一层断开。本机调度器启动错误见 `%LOCALAPPDATA%\SummonHUD\service.log`。
- **商店版报 `registered Core process has no package identity`：**需要保留沙箱时，安装支持沙箱的独立 Codex CLI，将 `SUMMON_CODEX_BINARY` 设为其绝对路径。等任务结束、调度器退出后，从能读取新变量的进程重开宿主，再用原权限验证。插件不会为绕过错误自动放宽权限。

进一步阅读：[工作台操作](ui/PRODUCT.md) · [界面设计](ui/DESIGN.md) · [宿主接入](host/README.md) · [后端契约](src/backend-contract.md)