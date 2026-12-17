# Antigravity Summon HUD (agy召唤符)

<p>
  <a href="README.md">简体中文</a> ·
  <strong>English</strong> ·
  <a href="README.ja.md">日本語</a>
</p>

<p>
  <img alt="Version 2.5.4" src="docs/badges/version.svg">
  <a href="LICENSE"><img alt="License MIT" src="docs/badges/license.svg"></a>
  <img alt="Node.js &gt;=22.13" src="docs/badges/node.svg">
  <img alt="Antigravity Plugin" src="docs/badges/platform.svg">
</p>

**Summon Codex spirits from this talisman to work alongside you.**

Dispatch analysis, coding, refactoring, and verification tasks straight from your Antigravity chat to your local Codex. Track structured live timelines, answer follow-up questions, and approve permissions right inside the side pane — **while local IPC events wake the parent chat automatically with zero polling tokens.**

[![Wide side pane: conversation directory and live task timeline side by side.](docs/screenshots/workspace-wide.png)](docs/screenshots/workspace-wide.png)

*Wide side pane showing the conversation directory alongside the live task timeline.*

---

## Quick Start

### Requirements
- **OS**: Windows (with Antigravity Desktop right-pane Sidecar support)
- **Runtime**: **Node.js 22.13** or later
- **Local CLI**: Installed and authenticated local **Codex**
- **Optional**: **Git** (for cloning or using the built-in incremental updater)

### Installation

1. Open PowerShell, clone the repository, and install directly into your local Antigravity plugins directory:

   ```powershell
   git clone https://github.com/AsaMisogi/antigravity-summon-hud.git
   cd antigravity-summon-hud
   npm run install:local
   ```

   > **Note**: Prebuilt host dependencies (`host/dist/`) are bundled in the repo — **no `npm install` needed**. You can also download a GitHub Release / source ZIP, extract it, and run `npm run install:local` from the extracted root.
   >
   > **Upgrading**: From **v2.1.2 / v2.2.0 / v2.3.x / v2.4.0 / v2.5.x**, you can upgrade directly to **v2.5.4** with one click under **Settings → Collab & About → Version & Updates**. The incremental update keeps your task history, settings, and shared notes. On **v2.1.1 or earlier**, wait for active tasks to finish, quit Antigravity, and run `npm run install:local` from the latest source.

2. Reopen Antigravity and open **+ → Plugins → agy召唤符** from the right side of any conversation (or simply say *"Open Summon HUD"* and click the returned sidecar link).

3. Try your first summon prompt in any project chat:

   > Use Summon HUD to dispatch a read-only Codex task: find the slowest startup step in this project, cite the code, and propose a fix.

### Advanced Workflows
- **Parallel + Chained Pipeline**:
  > Use Summon HUD to run two tasks in parallel. Limit one to `ui/` and the other to `docs/`. Declare each task's write scope and require independent review for both. Once both pass, run a read-only check that the UI matches the docs.
- **Native Thread Follow-Up**: Need another iteration after a task completes? Just ask Antigravity to continue that Codex task — Summon HUD resumes the original Codex thread with full prior context.

---

## Updates, Uninstall & Local Data

### Built-In Incremental Updates
On startup, the panel silently checks `main` using lightweight Git metadata (never launching Codex or auto-installing). When the **Update** badge appears in the top bar, click it or open **Settings → Collab & About → Version & Updates**, inspect the commit summary, and click **Install Update**.
- Wait until running, pending, or queued tasks finish before updating;
- Restart or reload Antigravity after installation completes;
- Installs from dirty local dev checkouts are protected from accidental overwrite.

### Uninstall
Wait for active tasks to finish, quit Antigravity, and run from the repository root:

```powershell
npm run uninstall:local
```

Uninstalling removes only the plugin runtime entrypoints and **preserves** all task history, preferences, and shared context notes.

### Local Data Paths

| Path | Purpose |
| --- | --- |
| `%USERPROFILE%\.gemini\config\plugins\summon-hud` | Plugin runtime files & installation metadata |
| `%LOCALAPPDATA%\SummonHUD\history.sqlite` | Task history, per-turn evidence, preferences, and shared notes (SQLite WAL) |
| `%LOCALAPPDATA%\SummonHUD\reports\` | Managed Markdown report files saved by long read/analysis tasks |
| `%LOCALAPPDATA%\SummonHUD\attachments\` | Uploaded images/files for dispatch, live guidance, and follow-ups, plus tool image cache |
| `%LOCALAPPDATA%\SummonHUD\updater\` | Bare Git update cache & check state |

### Privacy & Diagnostics
- **Privacy**: The HUD stores history, evidence, and shared notes locally. It reads conversation titles, workspace paths, and parent/child relationships from the Antigravity index, not chat transcripts or Codex credential files. Keep secrets out of prompts, command output, diffs, and shared notes. Before backing up `history.sqlite`, finish active tasks, close Antigravity, and include the `-wal` and `-shm` files if present.
- **Connection Diagnostics**: Open **Settings → Diagnostics** to inspect the panel bridge, local daemon, Codex service, and title sync status at a glance.

---

## What's New in v2.5.4 / v2.5.x

- **Reliable long-report file delivery (clear guidance + auto-archive safety net)**: Clarified that `summon_save_report` writes outside the project and works even in `workMode: "read"` or `read-only` sandboxes, eliminating over-defensive chat dumps; added an automatic 12,000-char read-only fallback archiver that saves the full Markdown report and leaves a clean outline summary + report card in chat.
- **Clearer top-left Back button**: Styled `#back` as a distinct bordered button with a bolder left arrow; standard 365px narrow panes keep compact `← Back` text alongside the sticky status pill, while ultra-narrow 320px panes use a prominent square icon button.

- **Direct image & file forwarding from Antigravity**: `codex_dispatch`, `codex_steer`, `codex_reply`, and `codex_review` (on reject) now accept local file paths via `attachments`. When you share screenshots or files with Antigravity, it can forward the originals straight to Codex (`localImage` for images) with managed copies preserved in history and clickable thumbnails/Lightbox in the side pane, while blocking credentials and internal plugin files.

- **Automatic Windows Store Codex hot-update recovery**: When the Store Codex app updates and removes its old version folder, the daemon detects the stale executable on idle connects and health checks and seamlessly switches to the new version—preventing `codex-code-mode-host.exe` spawn failures without interrupting active tasks.

- **Decoupled `workMode` & workspace peer awareness**: Declare `workMode: "read"` for analysis, audits, and reviews so read tasks never take write locks (even on Store Codex builds without OS read-only sandboxes). Reads run freely alongside writes; only overlapping write scopes queue. Active same-directory peers are injected into execution context and queryable via `summon_workspace_status`.
- **Automatic Markdown reports for long analyses**: When read/analysis output is lengthy, Codex can save structured reports via `summon_save_report` under a managed directory (keeping your Git working tree clean) and return a concise summary with file paths. Short answers still reply directly in chat.
- **Antigravity conversation titles visible to models**: Every MCP tool result, background wait summary, context listing, and Codex execution context now includes `parentId`, `parentTitle`, and `parentTitleSource`.
- **Dedicated image-viewing rows & Lightbox**: Native `imageView` items and tool image results appear outside collapsed step groups with lazy-loaded thumbnails and a full native `<dialog>` Lightbox (zoom, 1:1 view, keyboard navigation, and path copy).
- **Paste, drag & upload images and attachments**: Live guidance, follow-ups, free-text replies, and manual dispatches all support `Ctrl+V` screenshot paste, drag-and-drop, and multi-file upload (up to 20 MiB/file, image-only or mixed). Images use native `localImage` input; other files pass managed path references.
- **Refined reading, header & live-feedback UX**:
  - Open tasks at the **latest messages (bottom)** by default (configurable in Settings), paired bottom-right **Top / Latest** jump buttons, and a live breadcrumb status pill when scrolled down;
  - Task list and detail views show context usage with crisp **SVG circular rings** and compact token counts (with 3-tier warning colors, never confused with task completion), sticky breadcrumb pills show status, model, reasoning effort, and compact tokens, and list badges can be toggled per item in Settings;
  - Seamless nested wheel scrolling across collapsed prompts, Markdown tables, and code blocks, plus a subtle left timeline rail hover cue for reliable full-page scrolling;
  - Cleaner 3-layer detail header with always-visible context usage, collapsible scope/dependency/reference/report summary pill, and explicit blocker task names;
  - Scrollable max-height Codex replies plus **Expand fully / Restore height** for both coordinator prompts and Codex replies; **Next turn** selectors now display actual current values directly;
  - Live working indicator row at the timeline tail, subtle pulsing icon on the active node, and smooth fade-in transitions for newly streamed Markdown output (respecting `prefers-reduced-motion`).

---

## Previous Highlights (v2.4.0)

- **Steer a running task.** Use **Live guidance** in the side pane or call `codex_steer` from the parent chat. There's no need to restart the task. The HUD never retries automatically if delivery is uncertain. Questions and approvals still require a separate response.
- **Require independent review.** Set `requireReview: true` at dispatch. The lead agent checks the work, then calls `codex_review` with the verified `expectedTurnNumber` to approve it or request changes in the same thread. Stale turn numbers are rejected. Dependent tasks wait for approval.
- **Inspect each turn.** Open **Turn evidence** or use `codex_inspect` to see file changes, the unified diff, commands, and exit codes. Shell commands can change files without producing a diff, so check the working tree and Git as well.
- **Adjust permissions on follow-up.** The lead agent can set permissions for the next turn with `codex_reply`. The scheduler checks your limits when a task enters and leaves the queue, then again just before execution. Requests above the limit can't run.
- **Choose a model for the job.** Query `codex_capabilities` for available models and options. The task list and detail view show model names. Use **Next turn** in the thread to change the model, reasoning effort, or speed.
- **Choose persistence and speed independently.** On supported models, set `effort: "persistent"` to track progress toward a goal. Select a separate `serviceTier` for speeds such as Fast or Ultra Fast.
- **Prevent conflicting writes.** Declare files or directories in `writePaths`. Tasks with disjoint scopes can run in parallel; overlapping writes wait. A writer locks the working directory by default. Read-only tasks take no write lock.

---

## Why Antigravity Summon HUD?

Typical Codex integrations rely on shell wrapper scripts or blocking MCP calls: long-running jobs time out, or the coordinator model burns tokens polling status in a loop while dumping unreadable raw logs into chat.

**Antigravity Summon HUD** is a **native end-to-end orchestration plugin** built for Antigravity Desktop, turning **Coordinator (Antigravity) + Specialist Worker (Local Codex)** into a rock-solid daily engineering workflow:

| Dimension | Shell Wrappers / Simple MCP | Antigravity Summon HUD |
| --- | --- | --- |
| **Long-Task Waiting Cost** | Parent model spends tokens polling or hits tool timeouts | **Zero-token background waiting**: Local IPC wakes the parent chat for task outcomes, questions, permission requests, reviews, and stop requests |
| **Visibility & Interaction** | Walls of plain text dumped into chat with no interactive control | **Native Right-Pane Sidecar Workbench**: Multilingual UI, compact directory, active pulse overview, streaming Markdown, collapsible tool logs & live quota |
| **Multi-Task Orchestration** | Single-threaded serial runs or manual copy-paste context handoffs | **DAG Dependencies + Per-Chat Shared Context Board**: Parallel & chained tasks, clickable dependency/source links, batch stop & parameter duplication |
| **Binding & Guardrails** | Manual workspace/session IDs; subagents risk accidental dispatches | **HMAC-SHA256 Hook Auto-Binding**: Zero manual path/session wiring, replay protection, subagent dispatch guard & human-only approval gate |
| **Persistence & Continuity** | Closing or refreshing loses state; forces brand-new threads | **Local Daemon + SQLite WAL**: Closing the pane never kills running tasks; cross-chat history search & seamless native thread follow-ups |
| **Updates & Maintenance** | Manual git pull, manual process kill, Windows folder-lock errors | **Silent Git Incremental Checker + Windows Atomic Swap**: Checks updates without launching Codex, verifies packages, rolls back & recovers on interruption |

---

## Core Architecture & Features

### 1. Zero-Token Event-Driven Background Waiting
Dispatching a task returns a lightweight local wait command (`host/wait.cjs`) connected over a local named pipe to the scheduler daemon:
- **No polling tokens**: Antigravity wakes the parent chat when a task finishes, asks a question, needs permission or independent review, or receives a stop request;
- **Multi-task aggregation**: Watch multiple parallel Codex tasks in a single command and wake immediately when any task becomes actionable;
- **Instant cancellation propagation**: Cancelling an MCP wait or CLI watcher immediately closes the IPC socket and releases daemon listeners;
- **Safe check-in cap**: Defaults to a configurable 10-minute check-in that only reports progress — never killing or re-dispatching live runs.

### 2. Native Right-Pane Sidecar Workbench & Streaming Markdown
Registered exclusively to Antigravity's right `AUX_PANE` so it stays docked beside your main chat:
- **Auto-Detected Multilingual UI**: Defaults to your machine's system locale (`zh-CN` / `en` / `ja`) with instant live switching and locale-aware dates, numbers, and sorting;
- **Zero-Dependency XSS-Safe Markdown Engine**: Full support for headings, fenced code blocks with language headers and one-click copy, GFM tables, nested & task lists, blockquotes, horizontal rules, and safe link handling;
- **Incremental Block-Level DOM Reuse**: Streaming updates patch only the trailing changed block, **preserving text selection and code-block scroll position**; collapsed step groups defer DOM reconciliation until expanded;
- **`--hud-*` Theme Isolation**: Inherits Antigravity's light/dark palette and font scale cleanly without leaking styles, paired with emerald-teal progress icons, shimmer activity cues, and an initial loading skeleton.

### 3. DAG Orchestration & Shared Session Context Board
- **Pin a delivered version with `fromTaskIds`.** At dispatch, the HUD saves a reference to the source task's delivered turn and final reply. Later follow-ups don't change that reference.
- **Wait for the latest delivery with `dependsOn`.** The scheduler checks for cycles. Waiting takes no concurrency slot. If an upstream task starts another turn or awaits review, queued dependents keep waiting. If it fails, is cancelled, or is interrupted, queued dependents are cancelled rather than released on an earlier success.
- **Share notes.** Reference board entries with `contextIds`. Notes and task results travel in `additionalContext`, leaving the prompt intact. Set `publishKey` to publish the result on delivery. If review is required, publication waits for approval.

### 4. Standalone Local Daemon, SQLite WAL & HMAC Hook Binding
- **On-Demand Daemon + SQLite WAL**: Persists task history, timeline events, per-turn evidence, preferences, and context notes locally. Normalizes Windows real paths and case aliases so one physical data directory never spawns duplicate daemons;
- **`PreToolUse` HMAC Auto-Binding**: Automatically signs short-lived, replay-protected session bindings from Antigravity plugin hooks and blocks accidental subagent dispatches;
- **Direct Local Codex `app-server` Protocol**: Speaks stdio JSON-RPC 2.0 directly to your logged-in local Codex — supporting native thread resumption, live steering, graceful interruption, reverse questions, and live quota queries with zero external relays.

```mermaid
flowchart LR
  A["Antigravity Parent Chat"] -- "PreToolUse Hook (HMAC Binding)" --> B["MCP Server (host/server.cjs)"]
  B -- "Local IPC + Ticket" --> C["Local Daemon + SQLite WAL"]
  A -. "wait.cjs Zero-Token Watcher" .-> C
  C -- "stdio JSON-RPC 2.0" --> D["Local Codex app-server"]
  E["Right-Pane Sidecar UI (EN/ZH/JA)"] <--> C
```

### 5. Clear Permission Boundaries & Safety Guardrails
- **Three permission levels**: Choose **Read-Only**, **Workspace Write**, or **Full Access** (default) under **Settings → Codex**. The lead agent must stay within this ceiling for dispatches, follow-ups, and revisions. Use `read-only` for audits. `writePaths` coordinates writers and flags deviations; it does not enforce a sandbox.
- **Human-Only Approvals**: Routine technical questions can be answered by either Antigravity or you in the side pane, while sensitive permission prompts are strictly gated for manual confirmation in the side pane;
- **Incremental Updates & Windows Atomic Swap**: Silently checks `main` via a local bare Git cache without starting Codex; verifies staged packages, stops idle daemons, and falls back to per-file atomic in-place replacement with rollback and crash recovery when Windows holds directory locks.

---

## Screenshots

| Narrow Side Pane · Light | Collab & About · Dark |
| :---: | :---: |
| <a href="docs/screenshots/sidepane-narrow.png"><img width="246" src="docs/screenshots/sidepane-narrow.png" alt="Narrow side pane showing pending questions, selectable options, and live progress."></a> | <a href="docs/screenshots/about-update.png"><img width="440" src="docs/screenshots/about-update.png" alt="Collab & About view showing current version, available update commit, and tip QR code."></a> |
| Monitor live progress and answer Codex prompts without leaving chat. | Review version and commit details before applying incremental updates. |

---

## Development & Testing

```powershell
# Run full offline automated test suite (uses zero Codex quota)
npm test

# Rebuild host MCP SDK bundle (only needed after changing host/ dependencies)
npm --prefix host ci
npm --prefix host run build
```

- **Browser E2E Tests**: `test/ui-browser.cjs` uses Playwright & Chromium (configure via `PLAYWRIGHT_PATH` and `UI_CHROMIUM_PATH`; skipped automatically if unavailable).
- **Live Codex Integration**: Set `SUMMON_CODEX_LIVE=1` and run `npm run test:live` to verify real local Codex dispatch & follow-up (uses a small amount of Codex quota).
- **Protocol Reference**: See [docs/codex-protocol.md](docs/codex-protocol.md) for Codex `app-server` protocol details.

---

## About

Author: [AsaMisogi (朝禊ASOGI)](https://space.bilibili.com/315312) · [MIT License](LICENSE)

If **Antigravity Summon HUD** saves you from babysitting long tasks and supercharges your multi-model workflow, please give the repository a **Star** ⭐ — or support the author via the WeChat QR code in the **Collab & About** panel.
