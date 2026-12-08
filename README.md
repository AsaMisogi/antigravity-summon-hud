# agy召唤符（Antigravity Summon HUD）

<p>
  <img alt="Version 2.1.1" src="https://img.shields.io/badge/version-2.1.1-5B63D3">
  <a href="LICENSE"><img alt="License MIT" src="https://img.shields.io/badge/license-MIT-2E7D5A"></a>
  <img alt="Node.js &gt;=22" src="https://img.shields.io/badge/Node.js-%3E%3D22-3C873A">
  <img alt="Antigravity Plugin" src="https://img.shields.io/badge/Antigravity-Plugin-444C67">
</p>

**以此符召唤来自codex的灵体们，为你而战**

在 Antigravity 对话里把工作交给本机 Codex。左边开整页统筹多条任务，右边开侧栏跟进当前聊天；任务跑起来后，不必让模型反复问「做完了吗」。

[![深色整页工作台：左边是项目、会话与任务；右边是任务结论与可折叠的执行时间线。](docs/screenshots/workspace-wide.png)](docs/screenshots/workspace-wide.png)

*整页工作台：多项目任务与执行时间线一屏可见，额度和更新提示留在顶栏。文中截图使用虚构项目、任务、额度和更新数据，点击可看原图。*

## 快速开始

需要 **Windows**、支持左右栏 Sidecar 的 **Antigravity 桌面版**、已登录的本机 **Codex**，以及 **Node.js 22.13 或更新版本**。聊天启动卡还需要宿主支持 MCP Apps。用 Git 获取源码或使用面板增量更新时，命令行需能找到 **Git**。

1. 用 PowerShell 克隆仓库并安装：

   ```powershell
   git clone https://github.com/AsaMisogi/antigravity-summon-hud.git
   cd antigravity-summon-hud
   npm run install:local
   ```

   已下载 ZIP 时只需在解压后的项目根目录运行最后一行。仓库附带宿主运行包，安装前无需运行 `npm install`。**从 2.1.0 或更早版本升级到 2.1.1**：先等任务结束并退出 Antigravity，再用 2.1.1 源码运行 `npm run install:local`。2.1.0 的更新器仍要求旧版的重复入口清单，不能验收新清单；本地安装会保留任务历史、设置和协作资料。

2. 重新打开 Antigravity。在左栏「插件」下点击 **agy召唤符**，即可打开整页工作台。
3. 打开一个项目对话，直接说：

   > 用 agy召唤符让 Codex 只读分析当前项目：找出启动时最耗时的一步，给我依据和一个改进建议。

## 派出去，再接着聊

- **左栏整页统筹，右栏贴着对话。** 左栏工作台按「项目 → Antigravity 会话 → Codex 任务」组织。右栏从 **+ → 插件 → agy召唤符** 打开，或在对话里说「打开 agy召唤符」后点击启动卡。新对话可在右栏点击「派发第一单」；只有成功派单或发布资料后，这条对话才进入历史目录。关掉面板不会取消任务。
- **零 Token 后台等待。** 派单后由本机事件通知 Antigravity；任务完成、需要追问或审批时再接着处理。后台等候本身不消耗模型 Token，Codex 执行任务仍使用账户额度。默认 10 分钟兜底报告一次状态，到点不停止、不重派。
- **让任务接力，不用手动搬结果。** 比如请 Codex「先梳理导出字段并发布到协作资料板，再让另一个任务引用这份资料写校验测试」。有依赖的任务等前置结果，独立任务可以并行；资料只在同一个 Antigravity 会话内共享。
- **进度、结论和额度分开看。** 顶栏显示账户剩余额度，点开可看重置时间；任务详情保留结构化时间线，折叠工具步骤，把任务指令、进展和结论留在阅读区。打开「运行信息」可查看本轮的模型和上下文占用。

| 右栏侧板 · 浅色 | 协作与关于 · 深色 |
| :---: | :---: |
| <a href="docs/screenshots/sidepane-narrow.png"><img width="246" src="docs/screenshots/sidepane-narrow.png" alt="窄侧栏：在聊天旁查看待答问题、可选答案和任务进展。"></a> | <a href="docs/screenshots/about-update.png"><img width="440" src="docs/screenshots/about-update.png" alt="协作与关于：当前版本、可安装的新提交和微信赞赏码。"></a> |
| 不离开聊天，直接回答 Codex 的问题。 | 确认新提交后再更新，无需重新下载整个仓库。 |

### 权限由你决定

`设置 → Codex` 提供「只读」「工作区可写」「完整权限」。初始为**完整权限**，Codex 能以当前系统用户身份读写文件、执行命令；只做代码审阅时，派单写清「只读」即可。常规任务继承设置里的默认权限。普通追问可以让 Antigravity 回答，也可以在面板里直接答；权限审批必须由你本人确认。需要再次交代同一件事，可在原任务中续聊。

## 更新、卸载与本地数据

**更新。** 插件启动后默认静默检查项目 GitHub 仓库的 `main` 分支，用本地 Git 缓存增量下载新内容。检查不会启动 Codex，也不会自动安装。顶栏出现「有更新」时，点击它，或进入 **设置 → 协作与关于 → 版本与更新**。确认版本与提交后点「立即增量更新」。任务还在执行、待答或排队时，等它们结束再更新；安装完成后重启或重载 Antigravity。

网络不可用或 Git 无权访问时，可以先继续使用现有版本。若从含本地修改的源码安装，插件不会覆盖这些改动；请改用干净的发布源码，再运行 `npm run install:local`。

**卸载。** 等任务结束并退出 Antigravity，在源码根目录运行 `npm run uninstall:local`。这会移除插件入口，保留历史、设置与协作资料。

| 位置 | 内容 |
| --- | --- |
| `%USERPROFILE%\.gemini\config\plugins\summon-hud` | 插件运行文件 |
| `%LOCALAPPDATA%\SummonHUD\history.sqlite` | 任务历史、设置和协作资料 |
| `%LOCALAPPDATA%\SummonHUD\updater\` | Git 增量缓存与检查状态 |

**隐私。** 插件把历史和资料存到本机，只读 Antigravity 会话索引中的标题、工作区及父子关系，不读取聊天日志，也不打开 Codex 登录凭据文件。派发的指令、引用资料及任务读取的上下文仍可能交给 Codex 服务处理，别在其中放凭据。备份历史前先结束任务并关闭应用；如同目录里还有 SQLite 的 `-wal`、`-shm` 文件，请和数据库一起保存。

遇到连接问题，先打开 **设置 → 连接与诊断**，确认是面板桥接、本机调度器还是 Codex 服务断开。若派发提示缺少会话绑定，请回到 Antigravity 项目对话中重试，并确认插件 Hooks 已启用。

## 开发与测试

```powershell
npm test
npm --prefix host ci
npm --prefix host run build
```

`npm test` 默认离线，不调用真实 Codex。浏览器用例需要 Playwright 和 Chromium：可以用 `PLAYWRIGHT_PATH` 指向已有的 Playwright 安装，用 `UI_CHROMIUM_PATH` 指向已有的 Chromium 可执行文件。缺少 Playwright 时会跳过浏览器用例。修改宿主桥接后请重新构建并保留 `host/dist/` 产物；只改界面无需重打宿主包。

需要验证当前账户的真实派单与续聊时，设置 `SUMMON_CODEX_LIVE=1` 后运行 `npm run test:live`，会使用少量模型额度。协议字段与调试步骤见 [Codex 协议说明](docs/codex-protocol.md)。

## 关于

作者：[朝禊ASOGI](https://space.bilibili.com/315312) · [MIT 开源协议](LICENSE)

如果 agy召唤符帮你省下了反复盯任务的时间，欢迎给仓库点个 Star，也可以在插件的「协作与关于」用微信扫码赞赏。
