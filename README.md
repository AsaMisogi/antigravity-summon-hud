# agy召唤符（Antigravity Summon HUD）

<p>
  <img alt="Version 2.2.0" src="docs/badges/version.svg">
  <a href="LICENSE"><img alt="License MIT" src="docs/badges/license.svg"></a>
  <img alt="Node.js &gt;=22.13" src="docs/badges/node.svg">
  <img alt="Antigravity Plugin" src="docs/badges/platform.svg">
</p>

**以此符召唤来自 Codex 的灵体们，为你而战。**

在 Antigravity 对话中把分析、编码、重构与验证工作直接派发给本机 Codex；在对话右栏实时查看结构化进度、回答追问与审批权限，**任务跑起来后由本机事件自动唤醒主对话，彻底告别轮询烧 Token。**

[![右栏展开后：历史目录与任务时间线并排。](docs/screenshots/workspace-wide.png)](docs/screenshots/workspace-wide.png)

*宽右栏可并排查看历史目录与任务时间线。文中截图使用虚构项目、任务、额度和更新数据，点击可看原图。*

---

## 为什么选择 agy召唤符？

市面上常见的 Codex 接入方案多停留在「终端脚本封装」或「同步阻塞式 MCP 调用」：长任务容易超时断联，或者需要主模型反复调用状态工具轮询，既烧 Token 又难以看清 Codex 正在做什么。

**agy召唤符**是专为 Antigravity 桌面版打造的**全链路原生调度插件**，把「主脑统筹（Antigravity） + 专项实操（本机 Codex）」变成真正可投入日常生产的工作流：

| 维度 | 常见终端 / 简易 MCP 封装 | agy召唤符（Antigravity Summon HUD） |
| --- | --- | --- |
| **长任务等待成本** | 主模型反复轮询状态持续消耗 Token，或因工具超时直接中断 | **真·零 Token 后台事件等待**：本地 IPC 长连接静默守候，终态/待答/审批时精准唤醒主对话 |
| **可视化与交互** | 聊天窗堆砌大段纯文本日志，难以阅读且无法人工介入 | **原生右栏 Sidecar 工作台**：独立目录与时间线、完整 Markdown 流式排版、折叠工具日志、账户额度实时监控 |
| **多任务协作** | 只能单线程串行，或靠主对话手动来回搬运上下文 | **DAG 任务依赖编排 + 会话级共享协作资料板**：独立任务并发、依赖任务自动接力、资料安全隔离不污染指令 |
| **会话绑定与安全** | 手动填写项目路径/会话 ID，子代理可能误派单或越权 | **Hooks 加密会话自动绑定（HMAC-SHA256）**：免手填路径与会话 ID，防重放、拦子代理误派、人工审批强制护栏 |
| **持久化与续聊** | 刷新或关窗即丢状态，只能重开新线程 | **独立本机 Daemon + SQLite WAL**：关面板不取消任务，支持跨会话检索历史与原 Codex 线程续聊 |
| **升级与维护** | 需手动重新克隆、手动停进程、Windows 下易遇目录锁报错 | **内置 Git 增量静默检查 + Windows 原子热替换**：不启动 Codex 即可检查更新，支持验包回滚与 ZIP 包后续升级 |

---

## 核心技术特性

### 1. 真·零 Token 事件驱动后台等待
派单后由插件返回一个轻量级本机等待命令（`host/wait.cjs`），通过命名管道长连接监听本机调度器的状态变更事件：
- **等待期间不消耗任何模型 Token**：主模型无需轮询「做完了吗」，直接交由 Antigravity 后台命令通知机制自动唤醒；
- **智能多任务汇聚**：一次可同时监听多个并行 Codex 任务，任一任务完成、发起追问、请求权限审批或触发停止即刻唤醒；
- **兜底巡检不误杀**：默认 10 分钟兜底汇报一次状态（可配置），到点只反馈当前进展，绝不强行取消或重复派单。

### 2. 原生右栏 Sidecar 工作台与完整 Markdown 流式体验
通过 Antigravity Sidecar 独占注册右侧 `AUX_PANE` 面板，与主对话无缝并排：
- **零依赖 XSS-Safe Markdown 渲染引擎**：全面适配任务说明、Codex 实时回复、思考摘要、协作资料板及待答表单；完整支持标题、带语言栏与一键复制的围栏代码块、GFM 表格（支持对齐与行内管道符）、嵌套/任务列表、多级引用、分隔线与安全链接策略；目录与摘要自动剥离 MD 符号，彻底告别语法残留；
- **流式块级 DOM 增量复用**：收到增量更新时仅更新尾部变化块，原地保留已稳定的代码块与段落节点，阅读时**不丢文本选区、不重置代码块滚动位置**；
- **`--hud-*` 宿主样式隔离与主题自适应**：自动读取 Antigravity 亮/暗主题色板与字体缩放比例，同时避免样式污染宿主环境；
- **进度、工具与额度分层呈现**：工具命令与输出自动折叠分组、支持独立复制；顶栏实时显示账户剩余额度与重置时间。

### 3. DAG 任务编排与会话级共享协作资料板
- **并发与接力自由组合**：独立任务自动并发执行；通过 `dependsOn` 声明前置依赖，内置环路检测，依赖等待不占用并发槽，前置全部完成后自动触发下游任务，前置失败自动级联取消下游；
- **会话级协作资料板**：主模型与 Codex 均可发布结构化资料（架构契约、分析结论、文件索引等），也支持配置 `publishKey` 在任务完成后自动沉淀结论；后续任务通过 `contextIds` / `fromTaskIds` 精准引用，系统将其作为独立 `additionalContext` 注入而不篡改原始指令，且严格按 Antigravity 父会话隔离。

### 4. 独立守护进程、SQLite WAL 与 Hooks 加密绑定
- **本机按需 Daemon + SQLite WAL**：任务状态、时间线事件、用户偏好与协作资料全部落盘本地 SQLite（WAL 事务提交后广播变更），关闭面板或重启前端窗口不会中断正在执行的 Codex 任务；
- **`PreToolUse` HMAC 自动绑定**：通过 Antigravity 插件 Hook 自动签发带 15 分钟有效期与防重放校验的会话绑定凭证，免去手动配置工作区路径与会话 ID，并自动拦截子代理越权派单；
- **直连本机 Codex `app-server` 协议**：基于 stdio JSON-RPC 2.0 驱动本机已登录的 Codex，原生支持线程恢复（原线程续聊）、优雅中断、反向追问与实时额度查询，零外部中转服务。

```mermaid
flowchart LR
  A["Antigravity 主对话"] -- "PreToolUse Hook (HMAC 绑定)" --> B["MCP Server (host/server.cjs)"]
  B -- "本地 IPC + 随机票据" --> C["本机 Daemon 调度器 + SQLite WAL"]
  A -. "wait.cjs 零 Token 后台监听" .-> C
  C -- "stdio JSON-RPC 2.0" --> D["本机 Codex app-server"]
  E["右栏 Sidecar 工作台 (UI)"] <--> C
```

### 5. 清晰可控的权限边界与安全护栏
- **三档权限模型**：在 `设置 → Codex` 中自由切换「只读」「工作区可写」「完整权限」（默认完整权限）。模型派单时只能降权（如只读审阅显式传 `read-only`），**无法越权突破面板设定的上限**；
- **人工审批不可代签**：普通技术追问既可由 Antigravity 主脑直接回答，也可在右栏面板答复；涉及敏感操作或权限审批的请求强制拦截，必须由用户本人在右栏面板确认；
- **内置增量更新与 Windows 原子热替换**：启动后静默通过本地 Git bare 缓存检查更新（不启动 Codex、不自动安装）；确认升级后先组包校验完整性，再停空闲调度器并执行同卷替换，在 Windows 宿主锁定目录时自动退化为逐文件原子替换并在异常时逆序回滚。

---

## 界面预览

| 右栏侧板 · 浅色 | 协作与关于 · 深色 |
| :---: | :---: |
| <a href="docs/screenshots/sidepane-narrow.png"><img width="246" src="docs/screenshots/sidepane-narrow.png" alt="窄侧栏：在聊天旁查看待答问题、可选答案和任务进展。"></a> | <a href="docs/screenshots/about-update.png"><img width="440" src="docs/screenshots/about-update.png" alt="协作与关于：当前版本、可安装的新提交和微信赞赏码。"></a> |
| 不离开聊天，直接查看进度并回答 Codex 的追问。 | 确认版本与提交后再增量更新，无需重新下载整仓。 |

---

## 快速开始

### 环境要求
- **操作系统**：Windows（支持 Antigravity 桌面版右栏 Sidecar）
- **运行环境**：**Node.js 22.13** 或更新版本
- **本机依赖**：已登录并可正常运行的本机 **Codex**
- **可选依赖**：**Git**（用于克隆源码或使用面板增量更新）

### 安装步骤

1. 打开 PowerShell，克隆仓库并一键安装到本机 Antigravity 插件目录：

   ```powershell
   git clone https://github.com/AsaMisogi/antigravity-summon-hud.git
   cd antigravity-summon-hud
   npm run install:local
   ```

   > **提示**：仓库已内置打包好的宿主依赖（`host/dist/`），安装前**无需运行 `npm install`**。若直接下载 GitHub Release / 源码 ZIP 解压，在解压根目录运行 `npm run install:local` 即可，同样支持后续在面板中在线增量更新。
   >
   > **从 2.1.1 或更早版本升级**：先等待运行中任务结束并退出 Antigravity，再用新版源码运行 `npm run install:local`；所有任务历史、设置与协作资料均自动保留。2.1.2 用户可直接通过面板内置更新器升级至 2.2.0。

2. 重新打开 Antigravity，在对话右侧选择 **+ → 插件 → agy召唤符**。也可以在对话里直接说「打开 agy召唤符」，点击回复中的 **agy召唤符** 链接即可唤出右栏。

3. 打开任意项目对话，试着下达你的第一条召唤指令：

   > 用 agy召唤符让 Codex 只读分析当前项目：找出启动时最耗时的一步，给出代码依据和改进建议。

### 进阶玩法示例
- **多任务并发 + 接力**：
  > 用 agy召唤符并行派发两个任务：任务 1 梳理后端导出字段并发布到协作资料板；任务 2 审查前端表单校验。等任务 1 完成后，再派任务 3 引用该资料编写对应的边界测试。
- **原线程续聊**：任务完成后如果需要补充修改，直接说「继续刚才那个 Codex 任务，把超时重试也加上」，插件会复用原 Codex 线程无缝续聊，无需重新喂背景。

---

## 更新、卸载与本地数据

### 在线增量更新
插件启动后默认静默检查仓库 `main` 分支（仅拉取轻量 Git 元数据，不启动 Codex，不会自动覆盖安装）。当顶栏出现 **「有更新」** 徽标时，点击它或进入 **设置 → 协作与关于 → 版本与更新**，确认目标版本与提交日志后点击 **「立即增量更新」**。
- 若有任务正在运行、待答或排队，请等待其结束后再更新；
- 更新完成后重启或重载 Antigravity 使新版宿主生效；
- 若从含未提交改动的本地开发目录安装，更新器会保护你的改动不予覆盖；请改用干净源码目录重新运行 `npm run install:local`。

*(注：若旧对话恢复了两个同名右栏标签，关闭旧启动卡，保留能显示任务目录的标签即可。)*

### 卸载
等待任务结束并退出 Antigravity，在源码根目录运行：

```powershell
npm run uninstall:local
```

卸载只会移除插件运行入口，**完整保留**你的任务历史、偏好设置与协作资料。

### 本地数据位置

| 路径 | 用途 |
| --- | --- |
| `%USERPROFILE%\.gemini\config\plugins\summon-hud` | 插件运行文件与安装元数据 |
| `%LOCALAPPDATA%\SummonHUD\history.sqlite` | 任务历史、偏好设置与协作资料（SQLite WAL） |
| `%LOCALAPPDATA%\SummonHUD\updater\` | Git 增量更新缓存与检查状态 |

### 隐私与故障排查
- **隐私边界**：插件所有历史与协作资料仅保存在本机，只读取 Antigravity 会话索引中的标题、工作区及父子关系，**绝不读取聊天全文日志，也不接触 Codex 登录凭据文件**。请勿在派发指令或协作资料中明文放入密钥与凭据。备份数据库前请先结束任务并关闭应用，若同目录存在 `-wal` / `-shm` 文件请一并备份。
- **连接诊断**：遇到异常时请打开 **设置 → 连接与诊断**，可一目了然地排查面板桥接、本机调度器或 Codex 服务状态。若提示缺少会话绑定，请回到项目对话中重试，并确认 Antigravity 插件 Hooks 处于启用状态。

---

## 开发与测试

```powershell
# 运行全量离线自动化测试（不消耗 Codex 额度）
npm test

# 修改宿主 MCP SDK 依赖后重新打包（仅改 UI 或 src/ 无需重打）
npm --prefix host ci
npm --prefix host run build
```

- **浏览器端到端测试**：`test/ui-browser.cjs` 需要 Playwright 与 Chromium，可通过环境变量 `PLAYWRIGHT_PATH` 指向已有 Playwright 安装目录、`UI_CHROMIUM_PATH` 指向已有 Chromium 可执行文件；未配置时自动跳过。
- **真实账户联调测试**：如需验证真实 Codex 派单与续聊，设置 `SUMMON_CODEX_LIVE=1` 后执行 `npm run test:live`（会消耗少量 Codex 额度）。
- **协议文档**：Codex `app-server` 协议字段与调试说明详见 [docs/codex-protocol.md](docs/codex-protocol.md)。

---

## 关于

作者：[朝禊ASOGI](https://space.bilibili.com/315312) · [MIT 开源协议](LICENSE)

如果 **agy召唤符** 帮你省下了反复盯任务的时间、大幅提升了多模型协同开发效率，欢迎给仓库点个 **Star** ⭐，也可以在插件的 **「协作与关于」** 页面用微信扫码赞赏支持。
