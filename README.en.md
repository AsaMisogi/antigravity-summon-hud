# Antigravity Summon HUD (agy召唤符)

<p>
  <a href="README.md">简体中文</a> ·
  <strong>English</strong> ·
  <a href="README.ja.md">日本語</a>
</p>

<p>
  <img alt="Version 2.3.0" src="docs/badges/version.svg">
  <a href="LICENSE"><img alt="License MIT" src="docs/badges/license.svg"></a>
  <img alt="Node.js &gt;=22.13" src="docs/badges/node.svg">
  <img alt="Antigravity Plugin" src="docs/badges/platform.svg">
</p>

**Summon Codex spirits from this talisman to work alongside you.**

Dispatch analysis, coding, refactoring, and verification tasks straight from your Antigravity chat to your local Codex. Track structured live timelines, answer follow-up questions, and approve permissions right inside the side pane — **while local IPC events wake the parent chat automatically with zero polling tokens.**

[![Wide side pane: conversation directory and live task timeline side by side.](docs/screenshots/workspace-wide.png)](docs/screenshots/workspace-wide.png)

*Wide side pane showing the conversation directory alongside the live task timeline.*

---

## What's New in v2.3.0

- **Native Multilingual UI (Chinese / English / Japanese)**: Automatically detects and follows your OS system language by default, with instant zero-reload language switching under **Settings → Interface → Display Language**. Original task prompts, commands, and Codex outputs are preserved untouched.
- **Compact Single-Row Active Chat Strip**: Redesigned the top active-chat block from a tall 3-row card (~139 px) into a sleek ~42 px single-row strip, freeing nearly 100 px of vertical height and keeping the history tree comfortably scrollable even in narrow, short panes.
- **Vibrant Semantic Timeline Icons**: Highlighted Codex **Progress** commentary milestones with a crisp emerald-teal accent (`--hud-progress`), clearly separated from reasoning notes, context compaction events, plans, questions, and errors across both light and dark themes.
- **Swarm-Inspired Multi-Task Overview & Quick Controls** (inspired by Antigravity's native Swarm board):
  - **Active Tasks Pulse Strip**: Appears automatically only when active or pending tasks exist, summarizing running, queued, waiting-on-dependencies, needs-you, and quiet counts — plus a one-click **Next Pending** jump button;
  - **Live Shimmer & Gentle Quiet Hints**: Active tasks and running step groups feature subtle shimmer cues (fully respecting `prefers-reduced-motion`). Tasks with no new events for over 3 minutes show a gentle *Quiet Xm* notice without ever auto-cancelling them;
  - **One-Click Dependency & Source Jumps + Batch Stop + Duplicate & Re-dispatch**: Click upstream dependency, referenced-task, or note-source badges to jump straight to the linked task; stop all active tasks in a conversation at once (with confirmation); duplicate parameters from finished tasks into a prefilled dispatch form cleanly separated from thread follow-ups.
- **Production Hardening**: Fixed 11 verified edge-case bugs including SQLite transient write isolation & queue auto-recovery, startup-phase cancel races, thread follow-ups breaking satisfied DAG dependencies, Windows path case-alias dual-daemon splits, MCP wait cancellation propagation, auto-selected task detail stalls, and preference save retry drops.

---

## Why Antigravity Summon HUD?

Typical Codex integrations rely on shell wrapper scripts or blocking MCP calls: long-running jobs time out, or the coordinator model burns tokens polling status in a loop while dumping unreadable raw logs into chat.

**Antigravity Summon HUD** is a **native end-to-end orchestration plugin** built for Antigravity Desktop, turning **Coordinator (Antigravity) + Specialist Worker (Local Codex)** into a rock-solid daily engineering workflow:

| Dimension | Shell Wrappers / Simple MCP | Antigravity Summon HUD |
| --- | --- | --- |
| **Long-Task Waiting Cost** | Parent model burns tokens polling status, or hits tool timeouts | **True Zero-Token Event Waiting**: Local IPC watcher sleeps silently and wakes the parent chat only on completion, questions, or approvals |
| **Visibility & Interaction** | Walls of plain text dumped into chat with no interactive control | **Native Right-Pane Sidecar Workbench**: Multilingual UI, compact directory, active pulse overview, streaming Markdown, collapsible tool logs & live quota |
| **Multi-Task Orchestration** | Single-threaded serial runs or manual copy-paste context handoffs | **DAG Dependencies + Per-Chat Shared Context Board**: Parallel & chained tasks, clickable dependency/source links, batch stop & parameter duplication |
| **Binding & Guardrails** | Manual workspace/session IDs; subagents risk accidental dispatches | **HMAC-SHA256 Hook Auto-Binding**: Zero manual path/session wiring, replay protection, subagent dispatch guard & human-only approval gate |
| **Persistence & Continuity** | Closing or refreshing loses state; forces brand-new threads | **Local Daemon + SQLite WAL**: Closing the pane never kills running tasks; cross-chat history search & seamless native thread follow-ups |
| **Updates & Maintenance** | Manual git pull, manual process kill, Windows folder-lock errors | **Silent Git Incremental Checker + Windows Atomic Swap**: Checks updates without launching Codex, verifies packages, rolls back & recovers on interruption |

---

## Core Architecture & Features

### 1. Zero-Token Event-Driven Background Waiting
Dispatching a task returns a lightweight local wait command (`host/wait.cjs`) connected over a local named pipe to the scheduler daemon:
- **Zero model tokens consumed while waiting**: Antigravity's native background-task notification wakes the parent chat as soon as Codex finishes, asks a question, or needs approval;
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
- **Parallel & Sequential Pipelines**: Independent tasks run concurrently (configurable concurrency cap). Declare upstream tasks via `dependsOn` with built-in cycle detection; blocked tasks never occupy concurrency slots, satisfied upstream outputs are snapshotted safely even if you later follow up on that thread, and upstream failures cascade-cancel downstream dependents;
- **Shared Context Board**: Both Antigravity and Codex can publish structured notes (`note`, `decision`, `artifact`, `task_summary`, `file_ref`) or auto-publish via `publishKey`. Downstream tasks inject referenced notes (`contextIds` / `fromTaskIds`) via isolated `additionalContext` without mutating the original prompt.

### 4. Standalone Local Daemon, SQLite WAL & HMAC Hook Binding
- **On-Demand Daemon + SQLite WAL**: Persists task history, timeline events, preferences, and context notes locally. Normalizes Windows real paths and case aliases so one physical data directory never spawns duplicate daemons;
- **`PreToolUse` HMAC Auto-Binding**: Automatically signs short-lived, replay-protected session bindings from Antigravity plugin hooks and blocks accidental subagent dispatches;
- **Direct Local Codex `app-server` Protocol**: Speaks stdio JSON-RPC 2.0 directly to your logged-in local Codex — supporting native thread resumption, graceful interruption, reverse questions, and live quota queries with zero external relays.

```mermaid
flowchart LR
  A["Antigravity Parent Chat"] -- "PreToolUse Hook (HMAC Binding)" --> B["MCP Server (host/server.cjs)"]
  B -- "Local IPC + Ticket" --> C["Local Daemon + SQLite WAL"]
  A -. "wait.cjs Zero-Token Watcher" .-> C
  C -- "stdio JSON-RPC 2.0" --> D["Local Codex app-server"]
  E["Right-Pane Sidecar UI (EN/ZH/JA)"] <--> C
```

### 5. Clear Permission Boundaries & Safety Guardrails
- **Three-Tier Permission Model**: Configure **Read-Only**, **Workspace Write**, or **Full Access** (default) under `Settings → Codex`. Models may downgrade a single task (e.g., passing `read-only` for audits) but **can never escalate above your panel ceiling**;
- **Human-Only Approvals**: Routine technical questions can be answered by either Antigravity or you in the side pane, while sensitive permission prompts are strictly gated for manual confirmation in the side pane;
- **Incremental Updates & Windows Atomic Swap**: Silently checks `main` via a local bare Git cache without starting Codex; verifies staged packages, stops idle daemons, and falls back to per-file atomic in-place replacement with rollback and crash recovery when Windows holds directory locks.

---

## Screenshots

| Narrow Side Pane · Light | Collab & About · Dark |
| :---: | :---: |
| <a href="docs/screenshots/sidepane-narrow.png"><img width="246" src="docs/screenshots/sidepane-narrow.png" alt="Narrow side pane showing pending questions, selectable options, and live progress."></a> | <a href="docs/screenshots/about-update.png"><img width="440" src="docs/screenshots/about-update.png" alt="Collab & About view showing current version, available update commit, and tip QR code."></a> |
| Monitor live progress and answer Codex prompts without leaving chat. | Review version and commit details before applying incremental updates. |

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
   > **Upgrading from v2.2.0 or earlier to v2.3.0**: Because v2.3.0 introduces a new standalone localization script (`/i18n.js`), older in-panel updaters will reject the new asset list during verification. Wait for active tasks to finish, quit Antigravity, pull the latest source, and run `npm run install:local` (all task history, settings, and shared context notes are preserved). Once on v2.3.0, future releases can again be installed with one click from the panel.

2. Reopen Antigravity and open **+ → Plugins → agy召唤符** from the right side of any conversation (or simply say *"Open Summon HUD"* and click the returned sidecar link).

3. Try your first summon prompt in any project chat:

   > Use Summon HUD to dispatch a read-only Codex task: find the slowest startup step in this project, cite the code, and propose a fix.

### Advanced Workflows
- **Parallel + Chained Pipeline**:
  > Use Summon HUD to run two tasks in parallel: Task 1 maps backend export fields and publishes them to the shared context board; Task 2 audits frontend form validation. Once Task 1 finishes, dispatch Task 3 referencing that note to write edge-case tests.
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
| `%LOCALAPPDATA%\SummonHUD\history.sqlite` | Task history, preferences & shared context board (SQLite WAL) |
| `%LOCALAPPDATA%\SummonHUD\updater\` | Bare Git update cache & check state |

### Privacy & Diagnostics
- **Privacy Boundary**: All history and context notes stay strictly local. The plugin reads only conversation titles, workspace paths, and parent/child relationships from Antigravity's index — **never chat transcripts or Codex credential files**. Avoid placing raw secrets in prompts or shared notes. Before backing up `history.sqlite`, stop active tasks, close Antigravity, and include companion `-wal` / `-shm` files if present.
- **Connection Diagnostics**: Open **Settings → Diagnostics** to inspect the panel bridge, local daemon, Codex service, and title sync status at a glance.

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
