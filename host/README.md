# agy召唤符 2.0 · 反重力宿主接入

点击左侧栏「插件」下的 **agy召唤符**，即用 Sidecar 打开原生右侧栏。也可在对话调用 `open_summon_panel`，通过 MCP App 打开同一工作台。Sidecar 未启用时可用 MCP 入口；两条路都不接管中间聊天下文。

## 两个面板入口，共用同一调度器

| 入口 | 运行路径 |
| --- | --- |
| Sidecar | 安装在 `sidecars/panel/`，只注册一个右侧栏视图。用宿主 SDK 提供回环 HTTP、同源页面和预加载器；宿主签发 UI 令牌时，POST 请求必须带令牌。 |
| MCP App | `host/server.cjs` 使用 stdio，提供一个 `aux_pane` 资源。`renderResource()` 内联工作台资源；专用动作只对支持 MCP Apps 的客户端发布，并校验该连接的面板凭证。 |

两种入口沿用宿主主题，调用同一份面板动作白名单，经本机 IPC 访问 Desk。面板按快照版本刷新：有活跃任务时约每 0.75 秒，空闲约 2.2 秒，隐藏时约 8 秒。切换任务或提交变更后立即刷新。诊断显示桥接、调度器、Codex 三层连接，并单列标题同步。健康检测不会启动模型轮次。

## 父会话绑定、标题与权限

`SessionStart` 把真实 `conversationId`、工作目录和可用的定位词登记为父会话；中途安装可在首次派单时补登记。同一工作区中的两个聊天仍是不同父会话。项目分组只读宿主项目记录，按最长目录根匹配；未匹配时使用有效工作目录，否则归入「无项目」。

`PreToolUse` 签名绑定工具、调用 ID、当前父会话和原参数，有效期 15 分钟。MCP 验签后填入父 ID，不用最近活动的窗口猜测。若宿主提供语言服务提示，则仅通过本机 IPC 交给调度器，用于标题同步；提示不进签名或历史。插件不读宿主聊天日志。同步来的标题用于显示；复制定位词给 **Ctrl+K** 搜索时仍使用首条可用输入，缺失时回退到会话 ID。

常规开发、构建、测试派单省略 `permission`，继承用户设置的默认权限；仅纯只读分析或审计显式传 `permission: "read-only"`。显式 `workspace-write` 可能不必要地降低权限并触发审批。代理不能提高用户默认权限或代答人工审批。资料工具绑定同一父会话：`codex_context_publish` 发布资料或提取最终回复，`codex_context_list` 读取资料；派单可指定依赖、引用和自动发布键。

## 后台等待怎样唤醒代理

派单或续聊返回带 `--parent` 的 `watchCommand`。代理用 `run_command` 启动它，设 `WaitMsBeforeAsync: 500`，进入后台后结束本轮，不循环调用 `codex_wait`。CLI 默认订阅一次可处理状态的 IPC 等待，不占用模型轮次。多任务可用 `--tasks id1,id2` 并保留 `--parent`；看进度增量是另设的 `--mode change`，不会作为默认唤醒条件。

默认兜底 600 秒，可在界面设 60–1800 秒；命令行可用 `--timeout` 覆盖，限制在 10–1800 秒。让 `NotificationTimeoutSeconds` 比等待上限多约 30 秒（上限未知可用 1830 秒）。收到 `timeout_checkin` 先看是否仍需等待，任务不会被停止或重派。MCP 的前台 `codex_wait` 默认 20 秒、最多 60 秒。

## 安装包与验证

根目录安装器组合 `host/plugin/`、宿主文件、Sidecar、后端、UI、文档与 `host/dist/`，不复制 `node_modules/`。MCP 和 Sidecar 使用安装时的 Node 可执行文件。更新前等待执行和排队任务结束；安装与重载步骤见[项目说明](../README.md#安装更新与卸载windows)。

修改 SDK、浏览器桥接源码或依赖后，在 `host/` 运行 `npm ci`，再从根目录运行 `node host/build.cjs`，生成 `host/dist/` 内的运行产物及许可证。单改 UI 无需打包 SDK。宿主桥接可单独验证：`node --test test/host-bridge.cjs test/sidecar.cjs test/wait-cli.cjs`。
