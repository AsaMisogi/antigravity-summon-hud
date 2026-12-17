/* 模块地图：桥接和快照 → 目录、额度与时间线 → 设置与更新 → 派发、协作与回复。
 * 渲染器不持有 Codex 权限和凭证；业务操作统一经过宿主注入的 summonBridge。 */
(() => {
  'use strict';
  const ui = window.summonUI, i18n = window.summonI18n;
  const { t: tr, formatNumber: num, formatTime: at, formatDuration: dur, dateValue: date,
    translateEventTitle, translateSystemError } = i18n;
  const { patchMarkdown, renderMarkdown, stripMarkdown } = ui;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, str) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (str != null) n.textContent = String(str);
    return n;
  };
  const ico = ui.symbol;
  const btn = (label, cls, fn, key) => {
    const b = el('button', cls, label);
    b.type = 'button';
    if (key) b.prepend(ico(key));
    b.addEventListener('click', fn);
    return b;
  };
  // 服务端状态只在展示层翻译；向宿主提交操作时始终使用协议值。
  const kinds = new Set(['user', 'message', 'tool', 'plan', 'progress', 'question', 'error', 'report', 'image']);
  const permissions = ['danger-full-access', 'workspace-write', 'read-only'];
  const statusLabel = (status) => tr('status.' + status, null, status);
  const state = { parents: [], tasks: [], models: [], settings: {}, limits: {}, capabilities: {} };
  const b = window.summonBridge, panelMeta = window.__SUMMON_PANEL_META__;
  let taskIndex = new Map();
  const selectedParent = () => state.currentParent?.id === parentId ? state.currentParent : state.parents.find((p) => p.id === parentId);
  // v2.2 使用 __no_project__；新版本以 none 表示无项目。
  const projectKey = (p) => !p.projectKey || p.projectKey === '__no_project__' ? 'none' : p.projectKey;
  let connected = false,
    received = false,
    bridgeUnavailable = false,
    parentId = null,
    taskId = null,
    view = '',
    composerKey = '',
    eventMax = ui.TIMELINE_PAGE,
    followLive = false,
    manualPick = false,
    importFocus = null,
    toastIsReceipt = false,
    toastTimer;
  function val(x) {
    return typeof x === 'string'
      ? x
      : String(x?.value ?? x?.id ?? x?.reasoningEffort ?? x?.label ?? x?.name ?? '');
  }
  function label(x) {
    return typeof x === 'string'
      ? x
      : String(x?.label ?? x?.displayName ?? x?.name ?? x?.title ?? val(x));
  }
  // 同一模型目录供列表、详情和三个配置入口使用。实际值优先；未知 ID 原样保留。
  const modelById = (id) => state.models.find((m) => id ? m.id === id : m.isDefault);
  const modelName = (id) => id ? label(modelById(id) || id) || id : tr('runtime.modelDefault');
  const effortName = (id) => id ? tr('effort.' + id, null, id) : tr('composer.default');
  const turnLabel = (number) => tr('runtime.turn', { number: num(number) });
  function tierName(value, model) {
    if (!value || value === 'default') return tr('tier.default');
    const tier = model?.serviceTiers?.find((entry) => val(entry) === value);
    const key = value === 'priority' ? 'fast' : value;
    return tr('tier.' + key, null, tier ? label(tier) : value);
  }
  function runtime(t) {
    const model = t.actualModel || t.model, effort = t.actualEffort || t.effort;
    const tier = t.actualServiceTier ?? t.serviceTier;
    return { model: modelName(model), effort, permission: t.actualPermission || t.permission,
      speed: tier && tier !== 'default' ? tierName(tier, modelById(model)) : '' };
  }
  // 只把本轮运行/等待时上报的数字称作实时窗口。续聊排队时后端尚未递增轮号。
  const currentUsage = (t) => ui.isLiveTask(t) && t.context?.turnNumber === t.turnNumber;
  // 十万以上取整到千，精确值保留在悬停提示和读屏名称里。
  const compactTokens = (v) => v < 1000 ? num(v) :
    num(v >= 100000 ? Math.round(v / 1000) : Math.round(v / 100) / 10) + 'k';
  function usageRing(ratio) {
    const ring = $('usage-ring').content.firstElementChild.cloneNode(true);
    const arc = ring.querySelector('.usage-arc');
    // 圆头在零长度时仍会画出一个点。真零只留底环；超过上限最多画一圈。
    if (ratio > 0) arc.setAttribute('stroke-dasharray', Math.min(100, ratio * 100) + ' 100');
    else arc.remove();
    return ring;
  }
  function paintUsage(node, t, place = 'task') {
    const { used, limit } = t.context || {};
    node.hidden = !Number.isFinite(used) || (place === 'task' && !prefs.showTaskContext);
    if (node.hidden) {
      // 吸顶按钮跨任务复用，新任务尚未上报时不能留下上一任务的用量。
      if (place === 'crumb' && node.dataset.key) {
        node.replaceChildren();
        delete node.dataset.key;
        delete node.dataset.level;
      }
      return;
    }
    const stale = !currentUsage(t), detail = place === 'detail';
    const key = JSON.stringify([used, limit, stale, i18n.getLocale()]);
    if (node.dataset.key === key) return;
    node.dataset.key = key;
    const bounded = Number.isFinite(limit) && limit > 0;
    const ratio = bounded ? used / limit : 0;
    // 吸顶栏的整颗按钮共用完整提示，子元素不能盖掉模型、推理强度或回顶操作。
    if (place !== 'crumb') {
      const exact = bounded ? tr('stage.contextUsage', { used: num(used), limit: num(limit) }) :
        tr('stage.used', { used: num(used) });
      node.title = (stale ? tr('stage.previous') + ' · ' : '') + exact;
      node.setAttribute('aria-label', node.title);
    }
    node.replaceChildren();
    if (detail) node.append(el('span', '', tr('stage.context')));
    node.dataset.level = ratio >= .9 ? 'high' : ratio >= .75 ? 'warn' : '';
    if (bounded) node.append(usageRing(ratio));
    const tokens = el('span', 'tokens', compactTokens(used));
    if (bounded && place !== 'task')
      tokens.append(el('span', 'token-limit', (detail ? ' / ' : '/') + compactTokens(limit)));
    node.append(tokens);
    // 只有带「上下文」明示的详情行才写百分比，不与任务状态并列。
    if (detail && bounded) node.append(el('b', '', Math.floor(100 * used / limit) + '%'));
    if (detail && stale) node.append(el('span', 'previous', tr('stage.previous')));
  }
  function paintCrumb(t, st, detailUsage) {
    const crumb = $('crumb-status'), status = statusLabel(st);
    const { model, effort } = runtime(t), strength = effortName(effort);
    put(crumb.querySelector('.crumb-state'), status);
    put(crumb.querySelector('.crumb-model'), model);
    put(crumb.querySelector('.crumb-effort'), strength);
    paintUsage(crumb.querySelector('.crumb-usage'), t, 'crumb');
    crumb.title = [tr('nav.top'), status, model, tr('settings.effort') + ' ' + strength,
      !detailUsage.hidden && detailUsage.title].filter(Boolean).join(' · ');
    crumb.setAttribute('aria-label', crumb.title);
  }
  function scopeLabel(t) {
    if (t.workMode === 'read' && t.scopeMode === 'none')
      return tr((t.actualPermission || t.permission) === 'read-only' ? 'scope.sandbox' : 'scope.agreed');
    if (t.scopeMode === 'workspace') return tr('scope.workspace');
    if (t.scopeMode === 'paths') return tr('scope.paths', { count: num(t.effectiveWritePaths.length) });
    return '';
  }
  function paintModel(node, t, detail = false) {
    const { model, effort, permission, speed } = runtime(t);
    const scope = detail && scopeLabel(t);
    const key = JSON.stringify([model, effort, speed, permission, scope, i18n.getLocale(),
      prefs.showTaskModel, prefs.showTaskEffort, prefs.showTaskSpeed]);
    if (node.dataset.key === key) return;
    node.dataset.key = key;
    node.replaceChildren();
    if (detail || prefs.showTaskModel) {
      const name = el('span', 'model-name', model);
      name.title = model;
      node.append(name);
    }
    if (detail || prefs.showTaskEffort)
      node.append(el('span', effort === 'persistent' ? 'mode-flag' : 'effort', effortName(effort)));
    if (detail || prefs.showTaskSpeed)
      node.append(el('span', speed ? 'mode-flag acceleration' : 'speed', speed || tr('tier.default')));
    if (detail && permission && !(scope && permission === 'read-only')) {
      const access = el('span', '', tr('permission.' + permission, null, permission));
      access.title = tr('settings.permission') + ' · ' + access.textContent;
      node.append(access);
    }
    if (scope) node.append(el('span', 'scope-mode', scope));
    node.hidden = !node.childElementCount;
  }
  function toast(message, { receipt = false } = {}) {
    clearTimeout(toastTimer);
    toastIsReceipt = receipt;
    $('toast').textContent = message;
    $('toast').hidden = false;
    toastTimer = setTimeout(() => ($('toast').hidden = true), 5200);
  }
  // 只收起上次发送的成功回执；切换页面或再次提交时不要误清错误提示。
  function dismissReceipt() {
    if (toastIsReceipt) $('toast').hidden = true;
  }
  function fail(error) {
    return translateSystemError(error);
  }
  async function act(name, data) {
    if (!b) throw Error(tr('error.bridgeMissing'));
    if (!connected) throw Error(tr('error.disconnected'));
    return await b.action(name, data);
  }
  async function copy(value) {
    if (!value) return false;
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      const n = el('textarea');
      n.value = value;
      const popup = $('lightbox').open ? $('lightbox') : dialog.open ? $('dialog-body') : $('hud-shell');
      n.style.position = 'fixed';
      popup.append(n);
      n.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {}
      n.remove();
      return ok;
    }
  }
  async function openLink(url) {
    const result = await b?.openLink?.(url);
    if (result?.opened) return;
    // 2.1.2 的桥仅处理 HTTPS；HTTP 和邮件链接仍可走浏览器的安全新窗口。
    if (/^(?:http:|mailto:)/.test(url)) {
      const opened = window.open(url, '_blank', 'noopener,noreferrer');
      if (opened) return;
    }
    toast(await copy(url) ? tr('md.linkCopied') : tr('md.linkCopyFailed'));
  }
  const markdownOptions = {
    onLinkClick: openLink,
    onCopyCode: async (raw) => toast(await copy(raw) ? tr('md.codeCopied') : tr('md.codeCopyFailed')),
    onCopyPath: async (path) => toast(await copy(path) ? tr('md.pathCopied') : tr('md.pathCopyFailed')),
  };
  function toggleDirectory(open) {
    dismissReceipt();
    $('layout').classList.toggle('directory-open', open);
  }
  function choose(pid, tid = null) {
    manualPick = true;
    parentId = pid;
    taskId = tid;
    beginReading(tid);
    if (view !== 'task:' + tid) composerKey = '';
    toggleDirectory(false);
    enter($('stage'));
    render();
    $('content').focus({ preventScroll: true });
    requestDetail(tid);
  }
  function requestDetail(id) {
    try {
      Promise.resolve(b?.selectTask?.(id)).catch((e) => toast(fail(e)));
    } catch (e) {
      toast(fail(e));
    }
  }
  // 历史任务只传摘要；切换时请求单条明细，未到达前不要把上一任务的过程画进来。
  function update(s) {
    if (!s || typeof s !== 'object' || s.unchanged) return;
    const first = !received;
    const previousContext = state.currentKey, previousTask = taskId;
    received = true;
    Object.assign(state, s);
    if (s.tasks) taskIndex = new Map(state.tasks.map((task) => [task.id, task]));
    if (s.uiPrefs && JSON.stringify(s.uiPrefs) !== lastRemote) {
      lastRemote = JSON.stringify(s.uiPrefs);
      Object.assign(prefs, s.uiPrefs, patch);
    }
    // 服务端确认 stopRequested 后交回显示权；后续停止失败回滚时，按钮才能重新启用。
    for (const id of stopping) {
      const t = taskIndex.get(id);
      if (!t || !active(t) || t.stopRequested) stopping.delete(id);
    }
    const current = state.currentParent, inConversation = state.currentConversationStatus != null;
    if (previousContext !== state.currentKey) manualPick = false;
    const validSelection = parentId && (parentId === current?.id || state.parents.some(p => p.id === parentId));
    if (!validSelection || (inConversation && !manualPick)) {
      ({parentId,taskId} = ui.defaultSelection(state));
    }
    if (taskId && !state.tasks.some((t) => t.id === taskId)) taskId = null;
    if (!taskId) toggleDirectory(true);
    // 同一会话内外部派单也会改变默认选中项，不必等会话键变化。
    if (taskId !== previousTask || ((first || previousContext !== state.currentKey) && taskId !== state.detailTaskId))
      requestDetail(taskId);
    render(true);
  }
  function connection(on) {
    const becameReady = on && !connected;
    connected = !!on;
    bridgeUnavailable = !on;
    render();
    if (connected && Object.keys(patch).length) savePrefsSoon();
    if (becameReady) {
      void refreshUpdateStatus();
      if (!startupStatusRead) {
        // 宿主晚几秒才发起 Git 检查。启动后补读一次缓存，不用常驻轮询。
        startupStatusRead = setTimeout(() => { if (!document.hidden) void refreshUpdateStatus(); }, 15_000);
      }
    }
  }
  const codexStates = {
    idle: ['connected', 'online', 'codexIdleTip'],
    connected: ['connected', 'online', 'codexConnectedTip'],
    connecting: ['connecting', 'connecting', 'codexConnectingTip'],
    disconnected: ['codexOffline', 'offline', 'codexOffline'],
    error: ['codexError', 'offline', 'codexError'],
  };
  const codexDescription = (status, fallback) => tr(codexStates[status] ? 'topbar.' + codexStates[status][2] : fallback);
  function renderConnection() {
    const [caption, style, description] = connected ?
      codexStates[state.connection?.codex?.status] || ['connected', 'online', 'bridgeConnectedTip'] :
      ['reconnecting', 'offline', 'bridgeDisconnectedTip'];
    const button = $('connection');
    button.className = 'connection ' + style;
    button.title = tr('topbar.' + description);
    put(button, tr('topbar.' + caption));
  }
  function render(fromSnapshot = false) {
    const scroller = $('content'), oldScroll = scroller.scrollTop, oldFollow = followLive;
    const localeChanged = syncLocale();
    const p = selectedParent(), t = taskIndex.get(taskId);
    renderCurrentConversation();
    renderTree();
    renderLimits();
    renderMain(p, t, fromSnapshot);
    renderComposer(t);
    renderConnection();
    if (localeChanged) paintUpdate();
    else renderSettings();
    if (localeChanged) {
      if (!opening && settingsView.hidden) {
        scroller.scrollTop = oldScroll;
        followLive = oldFollow;
      }
      syncBottom();
      if (restoreLocaleFocus) $('display-language')?.focus({ preventScroll: true });
    }
    tick();
    if (opening || followLive) measurePromptsSoon();
  }
  function renderCurrentConversation() {
    const status = state.currentConversationStatus, p = state.currentParent;
    const bar = $('current-conversation');
    bar.hidden = status == null;
    if (status == null) return;
    const ready = status === 'ready' && !!p;
    bar.toggleAttribute('data-ready', ready);
    const name = ready ? [p.titleSource === 'fallback' ? '' : p.title,
      projectKey(p) !== 'none' ? p.projectName : ''].filter(Boolean) : [];
    const hint = ready ? [...new Set(name)].join(' · ') || p.title || p.id : tr('current.status.' + status);
    put($('current-conversation-description'), hint);
    bar.title = ready ? [hint, p.taskCount ? tr('current.taskCount', { count: num(p.taskCount) }) :
      tr('current.noTasks')].join(' · ') : hint;
    const action = $('dispatch-current');
    action.hidden = !ready;
    action.disabled = !connected;
    action.title = tr('current.dispatchTip');
    put(action, '+ ' + tr(p?.taskCount ? 'current.dispatch' : 'current.dispatchFirst'));
  }
  $('dispatch-current').onclick = () => dispatch(state.currentParent,true);

  // 目录的持久状态与临时搜索分开。写入合并发送；旧服务不认识偏好时仍可本地使用。
  const prefs = {
    sortBy: 'lastActivity',
    dateFilter: 'all',
    dateFrom: '',
    dateTo: '',
    viewTab: 'all',
    collapsedProjects: [],
    collapsedParents: [],
    projectPageSize: 5,
    collapseSteps: true,
    taskOpenPosition: 'latest',
    showTaskModel: true,
    showTaskEffort: true,
    showTaskSpeed: true,
    showTaskContext: true,
    density: 'comfortable',
    fontScale: 'md',
    settingsTab: 'codex',
    locale: 'auto',
  };
  let patch = {},
    prefTimer,
    lastRemote = '';
  function changePrefs(delta) {
    Object.assign(prefs, delta);
    patch = { ...patch, ...delta };
    savePrefsSoon();
    render();
  }
  // 保存时串行提交，未确认字段保留本地值，避免旧快照把开关弹回去。
  let savingPrefs = false, prefsFailure;
  function savePrefsSoon() {
    clearTimeout(prefTimer);
    if (!connected || savingPrefs || !Object.keys(patch).length) return;
    prefTimer = setTimeout(async () => {
      const outgoing = patch;
      savingPrefs = true;
      let saved = false;
      try {
        await act('uiPrefs', outgoing);
        saved = true;
        if (prefsFailure && $('toast').textContent === prefsFailure) $('toast').hidden = true;
        prefsFailure = null;
        patch = Object.fromEntries(Object.entries(patch).filter(([key, value]) => !Object.is(outgoing[key], value)));
      } catch (e) {
        prefsFailure = tr('iface.prefsSaveFailed', { error: fail(e) });
        toast(prefsFailure);
      } finally {
        savingPrefs = false;
      }
      // A 失败也要继续保存期间产生的 B；没有新编辑时不循环重试。
      if (saved || patch !== outgoing) savePrefsSoon();
    }, 220);
  }
  const stamp = (t) => date(t)?.getTime() || 0;
  const dayKey = (d) =>
    [
      d.getFullYear(),
      String(d.getMonth() + 1).padStart(2, '0'),
      String(d.getDate()).padStart(2, '0'),
    ].join('-');
  const relative = (time) => i18n.formatRelativeTime(time) || tr('common.unknown');
  const active = ui.isActiveTask;
  const taskTitle = (t) => stripMarkdown(t.title || t.prompt) || t.id;
  // 后端快照把摘要压成一行；有原事件的详情尽量在压平和截断之前解析。
  function taskSummary(t) {
    if (!t.summary) return '';
    const source = t.events?.findLast((e) => ['message', 'progress', 'question', 'error'].includes(e.kind) &&
      e.text?.trim().replace(/\s+/gu, ' ').slice(0, 140) === t.summary);
    if (source?.subtype === 'goal') return goalStatus(source.goalStatus || source.text);
    return stripMarkdown(source?.text || t.summary, !source).slice(0, 140);
  }
  const stopping = new Set();
  const taskState = (t) =>
    active(t) && (t.stopRequested || stopping.has(t.id))
      ? 'stopping'
      : ui.needsHumanInput(t) && (t.status === 'approval' || t.pending?.kind === 'approval')
        ? 'approval'
        : t.status === 'queued' && t.waitingReason ? t.waitingReason
          : ui.waitsForDeps(t, taskIndex) ? 'waitingDeps' : t.status;
  // 列表采用稳定键，只移动排序确实变化的节点；收起时保留内容以完成网格过渡。
  function reconcile(container, items, keyOf, make, update) {
    const old = new Map([...container.children].map((n) => [n.dataset.key, n]));
    items.forEach((item, i) => {
      const key = String(keyOf(item)),
        node = old.get(key) || make(item);
      old.delete(key);
      node.dataset.key = key;
      update(node, item);
      if (container.children[i] !== node)
        container.insertBefore(node, container.children[i] || null);
    });
    for (const node of old.values()) node.remove();
  }
  function put(node, text) {
    text = String(text ?? '');
    if (node.textContent === text) return;
    if (node.childNodes.length === 1 && node.firstChild.nodeType === Node.TEXT_NODE)
      node.firstChild.data = text;
    else node.textContent = text;
  }
  function fold(node, open) {
    node.classList.toggle('open', open);
    node.inert = !open;
  }
  // 搜索临时展开命中的祖先。清空搜索后，还原搜索前保存的折叠偏好。
  let searchFold = null,
    lastQuery = '';
  function foldIds(field) {
    return searchFold ? searchFold[field] : prefs[field];
  }
  function changeFold(delta) {
    if (searchFold) {
      Object.assign(searchFold, delta);
      renderTree();
    } else changePrefs(delta);
  }
  const menu = ui.createContextMenu();
  const projectMore = new Map(), taskMore = new Map();
  function toggleBranch(kind, id) {
    const field = kind === 'project' ? 'collapsedProjects' : 'collapsedParents';
    const ids = new Set(foldIds(field));
    ids.has(id) ? ids.delete(id) : ids.add(id);
    changeFold({ [field]: [...ids] });
  }
  const contextCount = (p) => state.contextCounts?.[p?.id] ?? 0;
  async function runAction(name, payload, feedback) {
    try {
      const result = await act(name, payload);
      if (feedback) toast(typeof feedback === 'function' ? feedback(result) : feedback);
      return result;
    } catch (e) {
      toast(fail(e));
    }
  }
  function syncTitles(p) {
    return runAction('syncTitles', p ? { parentId: p.id } : {}, (res) => {
      const status = res?.antigravity;
      if (status) {
        state.connection = { ...state.connection, antigravity: status };
        const returned = new Map((res.parents || []).map((parent) => [parent.id, parent]));
        state.parents = state.parents.map((parent) => ({ ...parent, ...returned.get(parent.id) }));
        render();
      }
      return status?.titleSyncOk === false ? (status.lastError ? fail(status.lastError) : tr('diag.titleSyncFailed')) :
        p && !res?.parents?.some((parent) => parent.id === p.id && parent.titleSource === 'antigravity') ?
          tr('diag.titleSyncUnchanged') : tr('diag.titleSyncDone');
    });
  }
  function branch(kind, id) {
    const n = el('section', kind),
      line = el('div', 'branch-line'),
      body = el('div', 'fold'),
      inside = el('div', 'branch-items'),
      head = btn('', 'branch-head', () => toggleBranch(kind, id));
    head.append(ico('go'));
    if (kind === 'project') head.append(ico('folder'));
    head.append(el('strong', 'name'), el('small', 'activity'), el('span', 'count'));
    line.append(head);
    if (kind === 'parent') {
      menu.bind(head, () => [
        { label: tr('menu.dispatchNew'), action: () => dispatch(n.data) },
        { label: tr('menu.copyLocate'), action: locate(n.data) },
        { label: tr('menu.syncTitles'), action: () => syncTitles(n.data) },
        { label: tr('menu.manageContext'), badge: contextCount(n.data), action: () => contextBoard(n.data) },
        ...(stoppable(n.data.id).length ? [{ label: tr('menu.stopSessionTasks'), danger: true,
          action: () => askCancelBatch(n.data) }] : []),
        { label: n.classList.contains('expanded') ? tr('menu.foldTasks') : tr('menu.expandTasks'), action: () => toggleBranch(kind, id) },
      ]);
    }
    const pager = el('div', 'tree-pager');
    // 夹在网格内层，收起分支时列表和分页按钮一起消失。
    const wrapper = el('div', 'fold-inner');
    wrapper.append(inside, pager);
    body.replaceChildren(wrapper);
    n.items = inside;
    n.pager = pager;
    n.append(line, body);
    return n;
  }
  // 更新标题、计数和可访问状态，不替换有焦点的按钮或已经展开的子树。
  function paintBranch(n, data, kind) {
    const head = n.querySelector('.branch-head'),
      open = !foldIds(kind === 'project' ? 'collapsedProjects' : 'collapsedParents').includes(
        data.id,
      );
    n.data = data;
    const source = { antigravity: tr('directory.titleSource.antigravity'), user_input: tr('directory.titleSource.user_input'), fallback: tr('directory.titleSource.fallback') };
    head.title = kind === 'parent' ?
      tr('directory.locateTip', { title: data.title, source: source[data.titleSource] || tr('directory.titleSource.default'), locate: data.locateText || data.id }) :
      data.path || data.title;
    head.setAttribute('aria-expanded', open);
    put(head.querySelector('.name'), data.title);
    put(head.querySelector('.count'), num(data.count));
    const meta = head.querySelector('.activity');
    put(meta, kind === 'parent' ? relative(data.time) : data.wait ? tr('directory.waitingBadge', { count: num(data.wait) }) : '');
    meta.classList.toggle('live', kind === 'project' && data.live);
    n.classList.toggle('expanded', open);
    fold(n.children[1], open);
  }
  function clearFilters() {
    $('search').value = '';
    changePrefs({ viewTab: 'all', dateFilter: 'all', dateFrom: '', dateTo: '' });
  }
  const localOptions = (prefix, values) => Object.fromEntries(values.map((value) => [value, tr(prefix + value)]));
  const directoryFilters = document.querySelector('.filter-selects');
  let sorting, dates, filtersLocale;
  function paintFilters() {
    const locale = i18n.getLocale();
    if (filtersLocale !== locale) {
      filtersLocale = locale;
      sorting = createSelect(tr('directory.sortLabel'),
        localOptions('directory.sort.', ['lastActivity', 'createdAt', 'status', 'oldestActivity']),
        prefs.sortBy, (sortBy) => changePrefs({ sortBy }), 'sortBy', tr('directory.sortLabel'));
      dates = createSelect(tr('directory.dateFilterAria'),
        localOptions('directory.date.', ['all', 'today', '7d', '30d', 'custom']),
        prefs.dateFilter, (dateFilter) => changePrefs({ dateFilter }), 'dateFilter', tr('directory.dateLabel'));
      directoryFilters.replaceChildren(sorting.el, dates.el);
    }
    sorting.setValue(prefs.sortBy);
    dates.setValue(prefs.dateFilter);
  }
  const overview = $('overview'), overviewCounts = el('div', 'overview-counts');
  const waitingAction = btn('', 'overview-waiting', () => {
    // 总览的人工待办跳转不混入主脑验收；目录「待处理」则包含两者。
    const pending = state.tasks.filter(ui.needsHumanInput);
    if (!pending.length) return;
    const next = pending[(pending.findIndex((task) => task.id === taskId) + 1) % pending.length];
    choose(next.parentId, next.id);
  });
  const waitingCaption = el('span');
  waitingAction.append(waitingCaption, ico('go'));
  const batchAction = btn('', 'overview-stop danger', () => {
    const parent = overview.parent;
    if (parent) askCancelBatch(parent);
  });
  const overviewActions = el('div', 'overview-actions');
  overviewActions.append(waitingAction, batchAction);
  overview.append(overviewCounts, overviewActions);
  function renderOverview(now) {
    const counts = ui.taskOverview(state.tasks, now, taskIndex);
    overview.hidden = !Object.values(counts).some(Boolean);
    if (overview.hidden) return;
    const visible = Object.entries(counts).filter(([, count]) => count);
    reconcile(overviewCounts, visible, ([key]) => key,
      ([key]) => el('span', 'overview-chip overview-' + key),
      (n, [key, count]) => put(n, tr('overview.' + key, { count: num(count) })));
    overview.parent = state.currentParent || (state.currentConversationStatus == null ? selectedParent() : null);
    waitingAction.hidden = !counts.waiting;
    waitingAction.title = tr('overview.jumpWaitingTip');
    put(waitingCaption, tr('overview.jumpWaiting'));
    batchAction.hidden = !overview.parent || stoppable(overview.parent.id).length < 2;
    batchAction.disabled = !connected;
    batchAction.title = tr('overview.stopSessionTip');
    put(batchAction, tr('overview.stopSession'));
    overviewActions.hidden = waitingAction.hidden && batchAction.hidden;
  }

  function pageControls(container, hidden, expanded, moreLabel, increase, reset) {
    if (!container.firstChild) {
      container.append(btn('', 'page-more', () => container.increase()),
        btn(tr('common.collapse'), 'page-less', () => container.reset()));
    }
    container.increase = increase;
    container.reset = reset;
    const [more, less] = container.children;
    put(more, moreLabel);
    put(less, tr('common.collapse'));
    more.hidden = !hidden;
    less.hidden = !expanded;
    container.hidden = !hidden && !expanded;
  }
  function renderTree() {
    // 首次使用不是一次失败的搜索。保留已保存的排序偏好，只清空临时搜索词。
    const noParents = state.parents.length === 0;
    $('directory-tools').hidden = noParents;
    if (noParents) $('search').value = '';
    const inConversation = state.currentConversationStatus != null;
    document.querySelector('.directory').classList.toggle('first-use', noParents && received && !inConversation);
    const q = $('search').value.trim().toLowerCase(),
      now = new Date(),
      today = dayKey(now),
      since = new Date(now);
    if (q !== lastQuery) {
      lastQuery = q;
      searchFold = q ? { collapsedProjects: [], collapsedParents: [] } : null;
    }
    since.setDate(now.getDate() - (prefs.dateFilter === '7d' ? 6 : 29));
    const match = (...parts) => parts.join(' ').toLowerCase().includes(q);
    const allProjects = new Map(),
      byParent = new Map();
    for (const t of state.tasks) {
      if (!byParent.has(t.parentId)) byParent.set(t.parentId, []);
      byParent.get(t.parentId).push(t);
    }
    // 日期按本地日历日比较，而非倒推 24 小时；父会话按活动日期过滤，保留其任务上下文。
    const compare = (a, b) =>
      (prefs.sortBy === 'status' ? b.wait - a.wait : 0) ||
      (prefs.sortBy === 'createdAt'
        ? b.created - a.created
        : prefs.sortBy === 'oldestActivity'
          ? a.time - b.time
          : b.time - a.time) ||
      i18n.compareText(a.title, b.title);
    for (const p of state.parents) {
      const id = projectKey(p), title = id === 'none' ? tr('common.noProject') : p.projectName || p.projectRoot || id,
        root = p.projectRoot;
      if (!allProjects.has(id))
        allProjects.set(id, {
          id,
          title,
          path: root || title,
          parents: [],
          count: 0,
          wait: 0,
          live: false,
          time: 0,
          created: 0,
        });
      const g = allProjects.get(id),
        all = byParent.get(p.id) || [];
      const time =
        stamp(p.lastActivityAt) ||
        all.reduce(
          (m, t) => Math.max(m, stamp(t.updatedAt || t.createdAt)),
          all.length ? 0 : stamp(p.createdAt),
        );
      const day = time ? dayKey(new Date(time)) : '',
        wait = all.filter((t) => ui.isPendingTask(t)).length;
      g.count += all.length;
      g.wait += wait;
      g.live ||= all.some((t) => t.status === 'running');
      g.time = Math.max(g.time, time);
      g.created = Math.max(g.created, stamp(p.createdAt));
      if (
        prefs.dateFilter !== 'all' &&
        (!day ||
          (prefs.dateFilter === 'today'
            ? day !== today
            : prefs.dateFilter === 'custom'
              ? (prefs.dateFrom && day < prefs.dateFrom) || (prefs.dateTo && day > prefs.dateTo)
              : day < dayKey(since) || day > today))
      )
        continue;
      const full = match(title, p.title, p.locateText, p.id),
        kids = all.filter(
          (t) =>
            (full || match(t.id, t.title, t.summary, t.prompt)) &&
            (prefs.viewTab === 'all' ||
              (prefs.viewTab === 'active' ? active(t) : ui.isPendingTask(t))),
        );
      if (!kids.length && (!full || prefs.viewTab !== 'all')) continue;
      g.parents.push({
        ...p,
        title: p.title || p.id,
        count: all.length,
        time,
        created: stamp(p.createdAt),
        wait,
        kids,
      });
    }
    const groups = [...allProjects.values()].filter((g) => g.parents.length).sort(compare);
    const ids = [...allProjects.keys()],
      parents = state.parents.map((p) => p.id);
    const closed = ids.length > 0 && ids.every((id) => foldIds('collapsedProjects').includes(id));
    $('fold-all').disabled = !ids.length;
    put($('fold-all'), closed ? tr('directory.expandAll') : tr('directory.foldAll'));
    $('fold-all').onclick = () =>
      changeFold({ collapsedProjects: closed ? [] : ids, collapsedParents: closed ? [] : parents });
    $('clear-q').hidden = !q;
    put($('parent-count'), tr('directory.parentCount', { count: num(state.parents.length) }));
    put($('todo'), num(state.tasks.filter(ui.isPendingTask).length));
    paintFilters();
    for (const id of ['dateFrom', 'dateTo'])
      if ($(id).value !== prefs[id]) $(id).value = prefs[id];
    fold($('range'), prefs.dateFilter === 'custom');
    [...document.querySelectorAll('[data-tab]')].forEach((n, i) => {
      const yes = n.dataset.tab === prefs.viewTab;
      n.setAttribute('aria-pressed', yes);
      if (yes) n.parentNode.style.setProperty('--hud-index', i);
    });
    const unpaged = !!q || prefs.viewTab !== 'all';
    reconcile(
      $('tree'),
      groups,
      (g) => g.id,
      (g) => branch('project', g.id),
      (n, g) => {
        paintBranch(n, g, 'project');
        const extra = projectMore.get(g.id) || 0;
        const max = unpaged || !prefs.projectPageSize ? 0 : prefs.projectPageSize + extra;
        const pin = (p) => p.id === parentId || p.runningCount > 0 || p.waitingCount > 0 ||
          p.reviewCount > 0 || p.kids.some((task) => ui.isLiveTask(task) || ui.isPendingTask(task));
        const page = ui.clipPinned(g.parents.sort(compare), max, pin, true);
        const base = ui.clipPinned(g.parents, prefs.projectPageSize, pin, true);
        pageControls(n.pager, page.hidden, !!max && extra > 0 && base.hidden > 0,
          tr('directory.showMoreParents', { count: num(page.hidden) }),
          () => { projectMore.set(g.id, page.visible.length + 10 - prefs.projectPageSize); renderTree(); },
          () => { projectMore.delete(g.id); renderTree(); });
        reconcile(
          n.items,
          page.visible,
          (p) => p.id,
          (p) => branch('parent', p.id),
          (pn, p) => {
            paintBranch(pn, p, 'parent');
            const extraTasks = taskMore.get(p.id) || 0;
            const tasks = p.kids.sort((a, b) =>
              stamp(b.createdAt) - stamp(a.createdAt) || stamp(b.updatedAt) - stamp(a.updatedAt));
            const pinTask = (t) => t.id === taskId || active(t) || ui.isPendingTask(t);
            const page = ui.clipPinned(tasks, unpaged ? 0 : 6 + extraTasks, pinTask);
            pageControls(pn.pager, page.hidden, !unpaged && extraTasks > 0 &&
              ui.clipPinned(tasks, 6, pinTask).hidden > 0,
              tr('directory.showMoreTasks', { count: num(page.hidden) }),
              () => { taskMore.set(p.id, page.visible.length + 10 - 6); renderTree(); },
              () => { taskMore.delete(p.id); renderTree(); });
            reconcile(
              pn.items,
              page.visible,
              (t) => t.id,
              (t) => {
                const b = btn('', 'task-row', () => choose(b.task.parentId, b.task.id));
                const footer = el('span', 'task-footer');
                const refs = b.refs = { name: el('strong'), tag: el('span'), summary: el('small', 'task-row-summary'),
                  time: el('time'), model: el('span', 'task-model'), quiet: el('span', 'task-quiet'),
                  usage: el('span', 'usage task-usage') };
                // 上下文用量和耗时作为一个整体折行，不让时间单独掉到下一行。
                const readings = el('span', 'task-readings');
                readings.append(refs.usage, refs.time);
                footer.append(refs.model, readings);
                b.append(refs.name, refs.tag, refs.summary, footer, refs.quiet);
                menu.bind(b, () => {
                  const task = b.task;
                  return [
                    { label: tr('menu.viewTask'), action: () => choose(task.parentId, task.id) },
                    { label: tr('menu.copyTaskId'), action: async () => toast(await copy(task.id) ? tr('menu.taskIdCopied') : tr('menu.taskIdCopyFailed')) },
                    active(task) ? { label: tr('menu.stopTask'), danger: true, action: () => askCancel(task) } :
                      { label: tr('menu.redispatchTask'), action: () => redispatch(task) },
                  ];
                });
                return b;
              },
              (b, t) => {
                b.task = t;
                const { name, tag, summary, time, model, usage } = b.refs;
                paintUsage(usage, t);
                paintModel(model, t);
                tag.title = ui.needsReview(t) ? tr('review.banner') : t.waitingReason ? tr('waiting.' + t.waitingReason) : '';
                put(name, taskTitle(t));
                put(summary, ui.needsReview(t) ? tr('review.banner') : taskSummary(t) || stripMarkdown(t.prompt).slice(0, 140));
                summary.hidden = !summary.textContent;
                summary.classList.toggle('animate-shimmer-text', t.status === 'running' && !t.stopRequested);
                const st = taskState(t);
                tag.className = 'status-tag state-' + st;
                paintTaskTag(tag, t);
                put(
                  time,
                  ui.isLiveTask(t)
                    ? ''
                    : t.finishedAt || t.priorDurationMs
                      ? dur(ui.taskDuration(t).total)
                      : t.updatedAt || t.createdAt
                        ? relative(stamp(t.updatedAt || t.createdAt))
                        : '',
                );
                time.hidden = !time.textContent;
                b.classList.toggle('selected', t.id === taskId);
                b.setAttribute('aria-current', t.id === taskId ? 'true' : 'false');
              },
            );
          },
        );
      },
    );
    let empty = $('tree-empty');
    if (groups.length) {
      empty?.remove();
      return;
    }
    if (!empty) {
      empty = el('div');
      empty.id = 'tree-empty';
      $('tree').after(empty);
    }
    const k = !received ? (bridgeUnavailable ? 'offline' : 'load') :
      state.parents.length ? 'filtered' : inConversation ? 'no-history' : 'new';
    const emptyKey = k + ':' + i18n.getLocale();
    if (empty.dataset.mode !== emptyKey) {
      empty.dataset.mode = emptyKey;
      if (k === 'filtered')
        empty.replaceChildren(
          el('h2', '', tr('directory.emptyFiltered')),
          btn(tr('directory.clearFilters'), 'outline', clearFilters),
        );
      else if (k === 'no-history') empty.replaceChildren(el('p', 'hint', tr('directory.emptyNoHistory')));
      else empty.replaceChildren(k === 'load' ? skeleton('welcome.loadingTitle') : welcome());
    }
  }
  // 未上报窗口不绘制。两处额度共用同一计算，进度节点原位缩放，不会在轮询时从零播放。
  function remaining(w) {
    return Number.isFinite(w?.remainingPercent)
      ? w.remainingPercent
      : Number.isFinite(w?.usedPercent)
        ? Math.max(0, Math.min(100, Math.round((100 - w.usedPercent) * 10) / 10))
        : null;
  }
  function renderLimits() {
    const l = state.limits || {},
      windows = [
        ['fiveHour', 'quota.fiveHourShort'],
        ['weekly', 'quota.weeklyShort'],
      ].filter(([key]) => l[key]);
    for (const [area, detail] of [
      [$('limits'), false],
      [$('meters'), true],
    ]) {
      reconcile(
        area,
        windows,
        ([key]) => key,
        () => {
          const n = el('span', 'meter'),
            bar = el('span', 'meter-track'), label = el('span', 'meter-name');
          bar.append(el('i'));
          if (!detail) label.append(el('span'), el('span', 'meter-remain', tr('quota.remainTag')));
          n.append(
            label,
            el('strong'),
            bar,
            el('small', 'health'),
            el('small', 'reset'),
          );
          return n;
        },
        (n, [key, name]) => {
          const w = l[key],
            v = remaining(w),
            level = v == null ? 'unknown' : v > 30 ? 'good' : v > 15 ? 'low' : 'critical';
          n.dataset.level = level;
          const [label, num, bar, health, reset] = n.children;
          if (detail) put(label, key === 'weekly' ? tr('quota.weeklyFull') : tr('quota.fiveHourFull'));
          else {
            put(label.firstChild, tr(name));
            put(label.lastChild, tr('quota.remainTag'));
          }
          put(num, (detail ? tr('quota.remainPrefix') : '') + (v == null ? tr('common.unknown') : i18n.formatPercent(v / 100)));
          bar.hidden = v == null;
          bar.firstChild.style.transform = 'scaleX(' + Math.max(0, Math.min(1, v / 100)) + ')';
          put(
            health,
            detail ? { good: tr('quota.level.good'), low: tr('quota.level.low'), critical: tr('quota.level.critical'), unknown: tr('quota.level.unknown') }[level] : '',
          );
          const d = date(w.resetsAt),
            m = d ? Math.max(0, Math.ceil((d - Date.now()) / 60000)) : 0;
          put(
            reset,
            detail && d
              ? tr('quota.resetAfter', { remaining: i18n.formatResetRemaining(m), at: dateTime(d) })
              : '',
          );
        },
      );
      area.dataset.empty = windows.length
        ? ''
        : l.status === 'error'
          ? tr('quota.unavailable')
          : l.status === 'ready'
            ? tr('quota.empty')
            : tr('quota.loading');
    }
    // 套餐名、说明和权益分别更新，快照文本不会被解析为 HTML。
    const weeklyOnly = !l.fiveHour && !!l.weekly;
    const plan =
      weeklyOnly && l.planType
        ? /^pro[-_ ]?lite$/i.test(l.planType)
          ? 'Pro Lite'
          : l.planType
        : '';
    put($('plan-tag'), plan);
    put(
      $('plan-note'),
      weeklyOnly
        ? plan
          ? tr('quota.weeklyOnlyFree')
          : tr('quota.weeklyOnlyGeneral')
        : '',
    );
    $('quota-note').hidden = !weeklyOnly;
    put(
      $('credits'),
      l.resetCreditsCount > 0 ? tr('quota.resetCredits', { count: num(l.resetCreditsCount) }) : '',
    );
    $('quota-foot').hidden = !weeklyOnly && !(l.resetCreditsCount > 0);
    put(
      $('quota-at'),
      (l.status === 'error' ? tr('quota.refreshFailed') : '') +
        (l.updatedAt ? tr('quota.updatedAt', { time: at(l.updatedAt) }) : ''),
    );
  }
  // 骨架只占首帧或明细等待区，真实内容到达后立即替换。
  function skeleton(label, lines = 3) {
    const node = el('div', 'skeleton');
    node.setAttribute('role', 'status');
    node.setAttribute('aria-label', tr(label));
    for (let i = 0; i < lines; i++) node.append(el('i'));
    return node;
  }
  function diagram() {
    return $('first-use-art').content.firstElementChild.cloneNode(true);
  }
  function welcome() {
    const n = el('section', 'welcome');
    n.append(
      diagram(),
      el(
        'h1',
        '',
        received ? tr('welcome.readyTitle') : connected ? tr('welcome.loadingTitle') : tr('welcome.connectingTitle'),
      ),
      el(
        'p',
        '',
        received
          ? tr('welcome.readyBody')
          : connected
            ? tr('welcome.loadingBody')
            : tr('welcome.connectingBody'),
      ),
    );
    if (received)
      n.append(
        btn(
          tr('welcome.copySample'),
          'outline',
          async () => {
            const sample =
              tr('welcome.samplePrompt');
            if (await copy(sample)) toast(tr('welcome.sampleCopied'));
            else showText(tr('welcome.sampleDialogTitle'), sample);
          },
          'copy',
        ),
      );
    return n;
  }
  function section(title, count) {
    const n = el('div', 'section-title');
    n.append(el('h2', '', title));
    if (count != null) n.append(el('span', 'counter', num(count)));
    return n;
  }
  function locate(p) {
    return async () => {
      const term = p?.locateText || p?.id;
      toast((await copy(term)) ? tr('toast.locateCopied') : tr('toast.locateCopyFailed'));
    };
  }
  // 工具摘要只是阅读提示，不解析或执行命令。完整原文始终留给展开区和复制按钮。
  function summarizeToolTitle(rawTitle) {
    const title = String(rawTitle ?? '').trim(), caption = translateEventTitle({ kind: 'tool', title });
    if (caption !== title) return caption;
    // 可执行文件可能是带引号的绝对路径，也可能是日志打印的、没有引号的 Windows 路径。
    const exe = title.match(
      /^(?:&\s+)?(?:"([^"\r\n]+)"|'([^'\r\n]+)'|((?:[a-z]:[\\/][^\r\n]*?[\\/])?(?:pwsh|powershell|cmd|bash|sh)(?:\.exe)?|[^\s]+))(?=[ \t])/i,
    );
    const basename =
      exe &&
      (exe[1] || exe[2] || exe[3])
        .split(/[\\/]/)
        .pop()
        .replace(/\.exe$/i, '')
        .toLowerCase();
    const flags = {
      pwsh: /(?:^|\s)-(?:command|c)\s+/i,
      powershell: /(?:^|\s)-(?:command|c)\s+/i,
      cmd: /(?:^|\s)\/c\s+/i,
      bash: /(?:^|\s)-[a-z]*c\s+/i,
      sh: /(?:^|\s)-[a-z]*c\s+/i,
    };
    const args = exe ? title.slice(exe[0].length) : '';
    const marker = Object.hasOwn(flags, basename) && flags[basename].exec(args);
    let body = marker ? args.slice(marker.index + marker[0].length).trim() : title;
    if (marker && /^(['"])[\s\S]*\1$/.test(body)) body = body.slice(1, -1);
    // 跳过脚本前的空行、注释和只含花括号的包装行；不删命令中有意义的参数引号。
    const lines = body.split(/\r\n?|\n/).map((s) => s.trim());
    const first =
      lines.find((s) => s && !/^(?:#|(?:&\s*)?[{}]$)/.test(s)) || lines.find(Boolean) || '';
    const text =
      ((marker ? basename + ' · ' : '') + first).replace(/\s+/g, ' ').trim() || tr('kind.tool');
    return text.length > 90 ? text.slice(0, 89).trimEnd() + '…' : text;
  }
  const toolOpen = new Map(),
    promptOpen = new Set(), fullOpen = new Set();
  let eventRegionId = 0;
  // 保留同一个 Text 对象。只有快照确实追加了内容才追加字符，不重新赋值整段输出。
  function streamText(node, value) {
    const text = node.firstChild;
    if (!text) node.append(document.createTextNode(value));
    else if (value.startsWith(text.data)) text.appendData(value.slice(text.length));
    else text.replaceData(0, text.length, value);
  }
  function copyButton(label, read) {
    const button = btn(
      tr('common.copy'),
      'event-copy',
      async () => {
        toast((await copy(read())) ? tr('common.copied', { label }) : tr('common.copyFailed', { label }));
      },
      'copy',
    );
    button.setAttribute('aria-label', tr('common.copyLabel', { label }));
    return button;
  }
  // 每块都拥有独立的滚动区和复制入口。读取当前 DOM 文本，避免复制到旧快照。
  function toolBlock(name, cls) {
    const block = el('section', 'tool-block'),
      bar = el('div', 'block-head'),
      pre = el('pre', 'raw ' + cls);
    const copy = copyButton(name, () => pre.textContent);
    if (cls === 'output-text') pre.dataset.empty = tr('common.noOutput');
    pre.tabIndex = 0;
    pre.setAttribute('aria-label', name);
    bar.append(el('strong', '', name), copy);
    block.append(bar, pre);
    return { block, pre, copy };
  }
  function buildTool(body, head, key) {
    const panel = el('div', 'fold'),
      wrap = el('div', 'fold-inner');
    const command = toolBlock(tr('stage.fullCommand'), 'command-text'),
      output = toolBlock(tr('stage.outputResult'), 'output-text');
    wrap.append(command.block, output.block);
    panel.append(wrap);
    body.append(panel);
    panel.id = 'event-region-' + ++eventRegionId;
    head.setAttribute('aria-controls', panel.id);
    const show = (open) => {
      fold(panel, open);
      head.setAttribute('aria-expanded', open);
    };
    head.onclick = () => {
      pauseReading();
      const open = !toolOpen.get(key);
      toolOpen.set(key, open);
      show(open);
    };
    show(!!toolOpen.get(key));
    let lastTitle, lastOutput;
    return (e, raw) => {
      const title = String(e.title ?? '');
      if (title !== lastTitle) {
        const summary = summarizeToolTitle(title);
        put(head.querySelector('strong'), summary);
        command.block.hidden = !title;
        put(command.pre, title);
        lastTitle = title;
      }
      if (raw !== lastOutput) {
        streamText(output.pre, raw);
        output.copy.disabled = !raw;
        lastOutput = raw;
      }
    };
  }
  // 按真实排版高度折叠：标题、表格和字体缩放不能用原文行数来估计。
  // 宽度变化后统一批量测量，不在每一个流式快照里强制读取布局。
  let promptMeasureFrame = 0;
  function measurePromptsSoon() {
    if (promptMeasureFrame) return;
    promptMeasureFrame = requestAnimationFrame(() => {
      promptMeasureFrame = 0;
      const checks = [...document.querySelectorAll('.prompt-scroll, .reply-scroll')]
        .filter(node => node.clientWidth > 0).map(node => {
          const height = node.firstChild.getBoundingClientRect().height;
          const reply = node.classList.contains('reply-scroll');
          const limit = reply ? Math.max(240, Math.min(420, innerHeight * .46)) : 260;
          return [node, height > parseFloat(getComputedStyle(node).lineHeight) * 3 + 1, height > limit + .5,
            height - node.scrollTop > limit + 2];
        });
      for (const [node, long, tall, below] of checks) node.setSize(long, tall, below);
      settleReading();
    });
  }
  // 只把人类答复事件里符合后端协议的「题目 ID → 字符串数组」转为问答列表。
  function answerHistory(event, raw) {
    if (!i18n.isAnswerEvent(event) || !raw.trimStart().startsWith('{')) return null;
    let answers;
    try { answers = Object.entries(JSON.parse(raw)); } catch { return null; }
    if (!answers.length || !answers.every(([id, values]) => id.trim() &&
      Array.isArray(values) && values.every((value) => typeof value === 'string'))) return null;
    const list = el('dl', 'answer-history');
    for (const [id, values] of answers) {
      const answer = el('dd');
      if (values.length) for (const value of values) answer.append(renderMarkdown(value, markdownOptions));
      else answer.append(el('span', 'hint', tr('stage.notFilled')));
      list.append(el('dt', '', id), answer);
    }
    return list;
  }
  // 预览、限高阅读、全文是三种状态；恢复只退出全文，不会清空「已展开」。
  // 限高滚动和切换按钮都在正文外，只改样式，不卸载选区、代码块或表格。
  function readingControls(body, area, key, reply) {
    let long = false, tall = false, savedScroll = 0, below = false;
    const toggle = btn('', 'prompt-toggle', () => {
      pauseReading();
      if (promptOpen.has(key)) {
        promptOpen.delete(key);
        area.scrollTop = savedScroll = 0;
      } else promptOpen.add(key);
      paint();
    }, 'go');
    const caption = el('span');
    toggle.append(caption);
    const full = btn('', 'full-toggle', () => {
      pauseReading();
      const restore = fullOpen.has(key);
      if (restore) fullOpen.delete(key);
      else {
        savedScroll = area.scrollTop;
        fullOpen.add(key);
      }
      const y = area.getBoundingClientRect().top;
      paint();
      if (restore) {
        area.scrollTop = savedScroll;
        shade();
      }
      // 长回复从底部恢复时避免整个气泡落到视口上方。
      if (restore && y < scrolling.getBoundingClientRect().top && area.getBoundingClientRect().bottom < scrolling.getBoundingClientRect().top)
        area.scrollIntoView({ block:'center' });
    });
    const fullCaption = el('span');
    full.append(fullCaption, ico('down'));
    for (const button of [toggle, full]) {
      button.setAttribute('aria-controls', area.id);
      button.hidden = true;
    }
    body.append(area);
    if (!reply) body.append(toggle);
    body.append(full);
    function shade() {
      below = bottomGap(area) > 2;
      area.classList.toggle('more-below', reply && tall && !fullOpen.has(key) && below);
    }
    function paint() {
      const expanded = reply || (long && promptOpen.has(key));
      const entire = expanded && tall && fullOpen.has(key);
      body.classList.toggle('foldable', !reply && long);
      body.classList.toggle('reading', expanded);
      body.classList.toggle('full', entire);
      toggle.hidden = !long || entire;
      toggle.setAttribute('aria-expanded', expanded);
      put(caption, tr(expanded ? 'common.collapse' : 'common.expand'));
      full.hidden = !expanded || !tall;
      full.setAttribute('aria-expanded', entire);
      put(fullCaption, tr(entire ? 'stage.restore' : 'stage.full'));
      if (expanded && tall && !entire) area.tabIndex = 0;
      else area.removeAttribute('tabindex');
      area.classList.toggle('inner-scroll', expanded && tall && !entire);
      if (reply) area.classList.toggle('more-below', tall && !entire && below);
    }
    area.onscroll = shade;
    area.setSize = (preview, capped, more) => {
      below = more;
      long = preview;
      tall = capped;
      paint();
    };
  }
  function buildPrompt(body, head, key) {
    const area = el('div', 'prompt-scroll'),
      text = el('div', 'prompt-text'),
      markdown = el('div');
    let lastRaw, lastTitle;
    area.id = 'event-region-' + ++eventRegionId;
    area.setAttribute('aria-label', tr('stage.promptBodyAria'));
    area.append(text);
    text.append(markdown);
    const copyText = copyButton(tr('stage.promptLabel'), () => lastRaw);
    head.append(copyText);
    readingControls(body, area, key, false);
    return (e, raw) => {
      // 任务说明、继续任务和人工答复保留各自事件标题；复制总是包含整段原文。
      put(
        head.querySelector('strong'),
        ['steer', 'review_rejected'].includes(e.subtype) ? translateEventTitle(e) :
          i18n.isPromptEvent(e) ? tr('stage.promptLabel') : tr('eventTitle.promptWith', { title: translateEventTitle(e) }),
      );
      if (raw === lastRaw && e.title === lastTitle) return;
      area.hidden = copyText.hidden = !raw.trim();
      if (area.hidden) area.setSize(false, false, false);
      const answers = answerHistory(e, raw);
      if (answers) text.replaceChildren(answers);
      else {
        patchMarkdown(markdown, raw, markdownOptions);
        if (text.firstChild !== markdown) text.replaceChildren(markdown);
      }
      lastRaw = raw;
      lastTitle = e.title;
      measurePromptsSoon();
    };
  }
  // 图片只从受控 ID 或本地待发 File 创建，不把模型提供的字符串当 URL。
  function iconButton(name, icon, action, cls = '') {
    const button = btn('', 'icon-btn ' + cls, action, icon);
    button.title = name;
    button.setAttribute('aria-label', name);
    return button;
  }
  function pathButton(path) {
    const button = iconButton(tr('md.copyPathAria', { path }), 'copy', async () => {
      const ok = await copy(path);
      button.title = tr(ok ? 'md.pathCopied' : 'md.pathCopyFailed');
      button.replaceChildren(ico(ok ? 'check' : 'error'));
      setTimeout(() => {
        button.title = tr('md.copyPathAria', { path });
        button.replaceChildren(ico('copy'));
      }, 1500);
    }, 'copy-path');
    return button;
  }
  const dimensions = item => item.width && item.height ? item.width + ' × ' + item.height : '';
  const imageBlob = (item, variant) => item.file || b.fetchMedia(item.request.mediaId ?
    { ...item.request, variant } : item.request);

  // 缩略图只在阅读窗口附近缓存。IO 离开预取区、分页卸载和任务切换共用同一释放路径；
  // 代号防止慢请求在旧节点回收后创建无人持有的 Blob URL。
  const thumbnails = new Set();
  function releaseThumb(button) {
    button.generation++;
    if (button.url) URL.revokeObjectURL(button.url);
    button.url = null;
    button.querySelector('img')?.remove();
  }
  async function loadThumb(button) {
    const version = ++button.generation;
    const valid = () => version === button.generation && button.isConnected;
    try {
      const blob = await imageBlob(button.item, 'thumbnail');
      if (!valid()) return;
      const img = new Image();
      img.alt = '';
      img.src = button.url = URL.createObjectURL(blob);
      await img.decode();
      if (valid()) button.querySelector('.thumb-frame').append(img);
    } catch {
      if (!valid()) return;
      releaseThumb(button);
      button.disabled = true;
      button.title = tr('media.failed');
      button.querySelector('.media-info').append(el('span', 'media-error', button.title));
    }
  }
  const mediaObserver = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!thumbnails.has(target)) continue;
      if (!isIntersecting) releaseThumb(target);
      else if (!target.disabled && !target.url) void loadThumb(target);
    }
  }, { root:$('content'), rootMargin:'160px 0px' });
  function pruneThumbnails() {
    for (const button of thumbnails) if (!button.isConnected) {
      mediaObserver.unobserve(button);
      releaseThumb(button);
      thumbnails.delete(button);
    }
  }
  function thumbnail(item, draft = false) {
    const button = btn('', 'thumbnail', () => {
      // 点击时才确定本组可读图片，排除已经移除或解码失败的项。
      const group = button.closest('.media-grid, .file-strip');
      const gallery = [...group.querySelectorAll('.thumbnail:not(:disabled)')].map(node => node.item);
      lightbox(gallery, item, button);
    });
    button.item = item;
    const frame = el('span', 'thumb-frame'), info = el('span', 'media-info');
    frame.append(ico('image'));
    info.append(el('strong', '', item.name));
    if (dimensions(item)) info.append(el('span', '', dimensions(item)));
    if (item.path) info.append(el('span', 'media-path', item.path));
    button.title = item.path || item.name;
    button.setAttribute('aria-label', tr('media.preview', { name:item.name }));
    button.append(frame, info);
    if (item.available === false) {
      info.append(el('span', 'media-error', tr('media.unavailable')));
      button.disabled = true;
    } else if (draft) {
      const img = new Image();
      img.alt = '';
      img.onload = () => frame.append(img);
      img.src = item.url;
    } else {
      button.generation = 0;
      thumbnails.add(button);
      mediaObserver.observe(button);
    }
    return button;
  }
  function galleryGrid(items, grid = el('div', 'media-grid')) {
    // 后续连续查看只增加新的格子，已经解码的图片和正在预览的焦点入口都不重建。
    reconcile(grid, items, item => JSON.stringify(item), item => thumbnail(item), () => {});
    return grid;
  }
  function paintImages(row, events) {
    const body = row.querySelector('.event-body');
    const items = events.flatMap(event => (event.media?.length ? event.media :
      [{ available:false, name:event.text || tr('media.unavailable') }]).map(media => ({
        ...media, request:{ taskId, eventId:event.id, mediaId:media.id },
      })));
    const notes = events.filter(e => e.text && e.media?.some(m => m.source !== 'imageView')).map(e => e.text);
    const key = JSON.stringify([items, notes]);
    if (row.signature === key) return;
    row.signature = key;
    put(body.querySelector('strong'), tr('media.images', { count:num(items.length) }));
    const grid = galleryGrid(items, body.querySelector('.media-grid') || undefined);
    if (!grid.parentElement) body.append(grid);
    body.querySelector('.image-note')?.remove();
    if (notes.length) body.append(el('p', 'image-note', notes.join('\n')));
  }
  function paintAttachments(body, files) {
    if (!files.length && !body.files) return;
    const key = JSON.stringify(files);
    if (key === body.files) return;
    body.files = key;
    body.querySelector('.attachments')?.remove();
    if (!files.length) return;
    const wrap = el('div', 'attachments');
    const images = files.filter(f => f.previewable).map(f => ({ ...f, request:{ attachmentId:f.id } }));
    if (images.length) wrap.append(galleryGrid(images));
    for (const file of files) if (!file.previewable) {
      const chip = el('span', 'file-chip');
      chip.title = file.mime || file.name;
      chip.append(ico('report'), el('span', '', file.name), el('small', '', diffSize(file.size)));
      wrap.append(chip);
    }
    body.append(wrap);
  }

  // 原生模态框可叠在派单对话框之上。大图单独持有 URL，不依赖缩略图缓存是否仍在。
  function lightbox(gallery, selected, opener) {
    const box = $('lightbox'), header = el('header'), title = el('strong'), size = el('span');
    const stage = el('div', 'image-stage'), bar = el('footer'), path = el('div', 'image-origin');
    let index = gallery.indexOf(selected), generation = 0, url, image, scale;
    title.id = 'image-name';
    header.append(title, size, iconButton(tr('common.close'), 'cross', () => box.close()));
    function zoom(value) {
      if (!image) return;
      const previous = image.getBoundingClientRect();
      const x = (stage.scrollLeft + stage.clientWidth / 2) / Math.max(previous.width, stage.clientWidth);
      const y = (stage.scrollTop + stage.clientHeight / 2) / Math.max(previous.height, stage.clientHeight);
      scale = value == null ? null : Math.min(12, Math.max(.01, value));
      image.style.width = scale == null ? '' : image.naturalWidth * scale + 'px';
      image.classList.toggle('fitted', scale == null);
      stage.scrollLeft = x * image.clientWidth - stage.clientWidth / 2;
      stage.scrollTop = y * image.clientHeight - stage.clientHeight / 2;
    }
    const adjust = factor => image && zoom((scale ?? image.clientWidth / image.naturalWidth) * factor);
    const step = delta => {
      if (gallery.length < 2) return;
      index = (index + delta + gallery.length) % gallery.length;
      void show();
    };
    const prev = iconButton(tr('media.prev'), 'go', () => step(-1), 'prev');
    const next = iconButton(tr('media.next'), 'go', () => step(1), 'next');
    prev.hidden = next.hidden = gallery.length < 2;
    const actual = btn('100%', 'actual', () => zoom(1));
    actual.title = tr('media.actual');
    actual.setAttribute('aria-label', actual.title);
    bar.append(prev, iconButton(tr('media.out'), 'minus', () => adjust(1 / 1.35)), actual,
      iconButton(tr('media.in'), 'plus', () => adjust(1.35)), iconButton(tr('media.fit'), 'fit', () => zoom(null)), next);
    function release() {
      generation++;
      if (url) URL.revokeObjectURL(url);
      image = url = null;
    }
    async function show() {
      release();
      const item = gallery[index], version = generation;
      const valid = () => box.open && generation === version;
      put(title, item.name);
      title.title = item.name;
      put(size, dimensions(item));
      if (path.contains(document.activeElement)) header.querySelector('button').focus({ preventScroll:true });
      path.replaceChildren();
      path.hidden = !item.path;
      if (item.path) path.append(el('span', '', item.path), pathButton(item.path));
      stage.replaceChildren(el('span', '', tr('common.loading')));
      try {
        const blob = await imageBlob(item, 'original');
        if (!valid()) return;
        const img = new Image();
        img.alt = item.name;
        img.src = url = URL.createObjectURL(blob);
        await img.decode();
        if (!valid()) return;
        image = img;
        put(size, dimensions({ width:img.naturalWidth, height:img.naturalHeight }));
        stage.replaceChildren(img);
        zoom(null);
      } catch {
        if (valid()) {
          release();
          stage.replaceChildren(el('span', '', tr('media.failed')));
        }
      }
    }
    box.replaceChildren(header, stage, path, bar);
    box.onclick = e => { if (e.target === box || e.target === stage) box.close(); };
    box.onkeydown = e => {
      if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        step(e.key === 'ArrowLeft' ? -1 : 1);
      }
    };
    box.onclose = () => {
      release();
      box.replaceChildren();
      box.onclick = box.onkeydown = box.onclose = null;
      if (opener.isConnected) opener.focus({ preventScroll:true });
      if (opening) measurePromptsSoon();
      if (prefs.locale !== i18n.getPref()) render();
    };
    box.showModal();
    void show();
  }
  function paintReport(body, head, event) {
    const report = scrolling.task.reports?.find(r => r.id === event.reportId);
    const key = JSON.stringify([event.reportId, event.title, event.text, report]);
    if (body.reportKey === key) return;
    body.reportKey = key;
    put(head.querySelector('strong'), report?.title || event.title || tr('kind.report'));
    body.querySelector('.report-card')?.remove();
    const card = el('div', 'report-card'), id = taskId;
    card.append(el('span', '', report?.name || event.text));
    if (report) card.append(el('small', '', diffSize(report.size)), pathButton(report.path),
      btn(tr('report.view'), 'view-report', () => openReport(id, report)));
    else card.append(el('small', 'hint', tr('report.failed')));
    body.append(card);
  }
  async function openReport(id, report) {
    const reader = el('article', 'report-reader', tr('common.loading'));
    openDialog(report.title || report.name, reader);
    const valid = () => dialog.open && reader.isConnected;
    try {
      const result = await b.fetchReport(id, report.id);
      if (valid()) reader.replaceChildren(renderMarkdown(result.content, markdownOptions));
    } catch {
      if (valid()) put(reader, tr('report.failed'));
    }
  }
  // 一个 taskId 下事件 ID 唯一。输出追加时沿用原 Text 节点，浏览器选区不会因替换 pre 而消失。
  function makeEvent(e) {
    const kind = ui.isImage(e) ? 'image' : kinds.has(e.kind) ? e.kind : 'progress';
    const tool = kind === 'tool', row = el('li', 'event kind-' + kind);
    const glyph = el('span', 'glyph'),
      body = el('div', 'event-body'),
      head = el(tool ? 'button' : 'div', 'event-title');
    glyph.append(ico(kind));
    head.append(el('strong'), el('small'), el('time'));
    if (tool) head.prepend(ico('go'));
    if (e.kind === 'message') {
      // 回复图标放进标题行；轨道仍使用与其它事件相同的列宽。
      head.prepend(glyph);
      row.append(body);
    } else row.append(glyph, body);
    body.append(head);
    const key = JSON.stringify([taskId, e.id]);
    if (kind === 'image') row.paintBody = (_, raw, images) => paintImages(row, images);
    else if (kind === 'report') row.paintBody = event => paintReport(body, head, event);
    else if (tool) row.paintBody = buildTool(body, head, key);
    else if (e.kind === 'user') row.paintBody = buildPrompt(body, head, key);
    else {
      const markdown = el('div');
      let lastRaw;
      if (e.kind === 'message') {
        head.append(copyButton(tr('stage.replyLabel'), () => lastRaw));
        const area = el('div', 'reply-scroll');
        area.id = 'event-region-' + ++eventRegionId;
        area.setAttribute('aria-label', tr('stage.replyLabel'));
        area.append(markdown);
        readingControls(body, area, key, true);
      } else body.append(markdown);
      row.paintMarkdown = (raw) => {
        if (raw === lastRaw) return;
        const stream = streaming && (kind === 'message' || row.subtype === 'commentary');
        patchMarkdown(markdown, raw, { ...markdownOptions, stream });
        if (kind === 'message') measurePromptsSoon();
        lastRaw = raw;
      };
    }
    return row;
  }
  function paintEvent(n, e, images) {
    const body = n.lastChild,
      head = body.firstChild;
    if (!n.paintBody)
      put(
        head.querySelector('strong'),
        translateEventTitle(e),
      );
    // 送达回执会原位变化；单独更新徽标，不重建用户输入正文。
    const subtype = e.subtype === 'steer' || e.subtype === 'review_rejected' ? e.subtype : i18n.progressSubtype(e);
    if (subtype === 'steer') {
      const badge = head.querySelector('small');
      badge.dataset.delivery = e.deliveryStatus || '';
      put(badge, e.deliveryStatus ? tr('delivery.' + e.deliveryStatus, null, e.deliveryStatus) : '');
    }
    if (n.subtype !== subtype) {
      if (n.subtype) n.classList.remove('subtype-' + n.subtype);
      if (subtype) n.classList.add('subtype-' + subtype);
      n.subtype = subtype;
    }
    n.event = e;
    n.clock = head.querySelector('time');
    if (e.kind === 'tool') {
      const { live } = ui.eventClock(e, $('content').task);
      put(head.querySelector('small'), live ? tr('status.executing') :
        ui.isRunningEvent(e) ? tr('status.ended') :
          e.status ? statusLabel(e.status) : '');
    }
    paintEventTime(n);
    let raw = String(e.text ?? '');
    if (subtype === 'goal') raw = goalStatus(e.goalStatus || raw);
    else if (e.kind === 'error' && raw) raw = fail(raw);
    // 只翻译后端生成的固定验收句，保留主脑亲写的验收说明。
    else if (subtype === 'review_approved' && raw === '第 ' + e.turnNumber + ' 轮已验收通过。')
      raw = turnLabel(e.turnNumber) + ' · ' + tr('review.approved');
    if (n.paintBody) n.paintBody(e, raw, images);
    else n.paintMarkdown(raw);
    if (e.kind === 'user') paintAttachments(body, e.attachments || []);
  }
  function paintEventTime(node, now = Date.now()) {
    const e = node.event, { live, elapsed } = ui.eventClock(e, $('content').task, now);
    node.toggleAttribute('data-event-clock', live);
    put(node.clock, dur(elapsed) || at(e.time));
  }
  // 概览是一条真实的按钮。组键和组内事件键分开，展开中的输出继续沿用原文本节点。
  const stepOpen = new Map();
  function makeStepGroup(group) {
    const row = el('li', 'event step-group'), body = el('div', 'event-body'),
      glyph = el('span', 'glyph'), panel = el('div', 'fold'), wrap = el('div'),
      head = btn('', 'step-summary', () => {
        pauseReading();
        stepOpen.set(row.groupKey, head.getAttribute('aria-expanded') !== 'true');
        showStepGroup(row);
      }, 'go');
    row.groupKey = JSON.stringify([taskId, group.key]);
    row.caption = el('span', 'step-caption');
    row.stat = el('span', 'step-stat');
    row.head = head;
    row.panel = panel;
    row.glyph = glyph;
    row.list = el('ol', 'step-events');
    glyph.append(ico('tool'));
    head.append(el('i', 'step-dot'), row.caption, row.stat);
    panel.id = 'event-region-' + ++eventRegionId;
    head.setAttribute('aria-controls', panel.id);
    wrap.append(row.list);
    panel.append(wrap);
    body.append(head, panel);
    row.append(glyph, body);
    return row;
  }
  function showStepGroup(row) {
    const open = stepOpen.get(row.groupKey) ?? !prefs.collapseSteps;
    row.head.setAttribute('aria-expanded', open);
    fold(row.panel, open);
    if (open) paintStepChildren(row);
  }
  function paintStepChildren(row) {
    // 收起时不为长命令和日志创建 DOM；已展开的节点保留以支持过渡和之后复用。
    if (row.painted === row.steps) return;
    reconcile(row.list, row.steps, ui.eventKey, makeEvent, paintEvent);
    row.painted = row.steps;
  }
  function paintStepSummary(row, now = Date.now()) {
    const t = $('content').task;
    const { current, completed, tools, thoughts, compactions, elapsed } = ui.stepStats(row.steps, t, now);
    row.toggleAttribute('data-live', !!current && working(t));
    row.caption.classList.toggle('animate-shimmer-text', !!current && working(t));
    const mix = [['Tools', tools], ['Thoughts', thoughts], ['Compactions', compactions]]
      .filter(([, count]) => count).map(([kind, count]) => tr('stage.step' + kind, { count: num(count) })).join(' · ');
    const caption = current ? tr('stage.stepRunning', {
      caption: current.kind === 'tool' ? summarizeToolTitle(current.title) : translateEventTitle(current),
    }) : tr('stage.stepDone', { count: num(row.steps.length), mix });
    const stat = current ? tr('stage.stepStatRunning', { completed: num(completed), elapsed: dur(elapsed) }) :
      tr('stage.stepStatDone', { elapsed: dur(elapsed) });
    // 窄栏优先保留右侧秒表，长命令仅截断左侧标题。
    put(row.caption, caption);
    put(row.stat, stat);
    row.head.title = caption + stat;
  }
  function paintTimelineItem(row, entry) {
    if (entry.pager) return;
    if (!entry.steps) {
      paintEvent(row, entry.images?.at(-1) || entry.event, entry.images);
      return;
    }
    row.steps = entry.steps;
    paintStepSummary(row);
    showStepGroup(row);
    // 收起后只更新 steps；重新展开时才用最新快照调和子节点。
  }

  // 一次进入只消费一次定位。rAF 和 ResizeObserver 都读取最新目标，不捕获旧任务，
  // 即使 A → B → A 中途返回了另一个任务的摘要，也不会把首次定位用在骨架上。
  let readingId = null, opening = null, savedReading = null, unread = false, streaming = false;
  const bottomGap = c => c.scrollHeight - c.scrollTop - c.clientHeight;
  const working = t => t?.status === 'running' && !t.stopRequested && !stopping.has(t.id);
  function beginReading(id) {
    readingId = id;
    opening = id ? { id, latest: prefs.taskOpenPosition !== 'top' } : null;
    followLive = unread = false;
    savedReading = null;
    eventMax = ui.TIMELINE_PAGE;
    scrollIntentUntil = 0;
    scrolling.scrollTop = 0;
    $('top').hidden = $('bottom').hidden = true;
  }
  function pauseReading() {
    opening = null;
    followLive = false;
    scrollIntentUntil = 0;
  }
  function settleReading() {
    const t = scrolling.task;
    if (!t || !scrolling.clientHeight || !settingsView.hidden || $('lightbox').open) return;
    if (opening) {
      if (opening.id !== t.id || !Array.isArray(t.events) ||
          (state.detailTaskId != null && state.detailTaskId !== t.id)) return;
      scrolling.scrollTop = opening.latest ? scrolling.scrollHeight : 0;
      followLive = opening.latest && working(t);
      opening = null;
    } else if (followLive && !window.getSelection()?.toString()) {
      scrolling.scrollTop = scrolling.scrollHeight;
      if (!working(t)) followLive = false;
    } else if (savedReading != null) scrolling.scrollTop = savedReading;
    savedReading = null;
    lastTop = scrolling.scrollTop;
    syncBottom();
  }
  function syncBottom() {
    const c = $('content'), top = $('top'), down = $('bottom'), crumb = $('crumb-status');
    const range = c.scrollHeight - c.clientHeight;
    if (!c.task || !c.clientHeight || range < 2) {
      top.hidden = down.hidden = crumb.hidden = true;
      return;
    }
    // 长内容使用 65px、回差 6px；只有几十像素溢出时，仍留一条可用的导航路径。
    const near = (button, gap) => gap < Math.min(range / 2, button.hidden ? 65 : 59);
    top.hidden = near(top, c.scrollTop);
    down.hidden = near(down, bottomGap(c));
    crumb.hidden = $('task-head').getBoundingClientRect().bottom > c.getBoundingClientRect().top;
    if (down.hidden) unread = false;
    down.toggleAttribute('data-unread', unread);
    down.title = tr(unread ? 'nav.unread' : 'nav.latest');
    down.setAttribute('aria-label', down.title);
  }
  // 目标用量来自协议快照，不自己推算。未给预算时只显示已用量，不能画成 0%。
  function goalStatus(value) {
    const aliases = { complete: 'completed', budget_limited: 'budgetLimited', usage_limited: 'usageLimited',
      budget_exhausted: 'budgetLimited', canceled: 'cancelled' };
    return tr('goal.' + (aliases[value] || value), null, value || tr('common.unknown'));
  }
  function paintTaskInfo(head, t) {
    const notice = head.querySelector('.task-notice'), review = ui.needsReview(t);
    notice.classList.toggle('review-banner', review);
    const blockers = (t.blockedByTaskIds || []).map(id => taskIndex.get(id))
      .filter(Boolean).map(taskTitle);
    const message = review ? tr('review.banner') : taskState(t) === 'approval' ? tr('composer.approvalTitle') :
      t.waitingReason ? tr('waiting.' + t.waitingReason, null, '') :
      t.requireReview ? tr('review.' + (['approved','changes_requested'].includes(t.reviewStatus) ? t.reviewStatus : 'required')) : '';
    const waiting = t.status === 'queued' && blockers.length ? tr('scope.blocked', { tasks: blockers.join(' · ') }) : '';
    notice.hidden = !message && !waiting;
    put(notice, [waiting, message].filter(Boolean).join(' '));
    const card = head.querySelector('.goal-card'), goal = t.goal;
    card.hidden = !goal;
    if (!goal) return;
    const key = JSON.stringify(goal);
    if (card.dataset.key === key) return;
    card.dataset.key = key;
    const objective = el('p', '', goal.objective);
    objective.title = goal.objective;
    const used = tr(goal.tokenBudget == null ? 'goal.tokens' : 'goal.budget',
      { value: num(goal.tokensUsed), budget: goal.tokenBudget == null ? '' : num(goal.tokenBudget) });
    card.replaceChildren(el('strong', '', tr('eventTitle.goal')), el('span', 'goal-state', goalStatus(goal.status)),
      objective, el('span', '', used), el('time', '', dur(goal.timeUsedSeconds * 1000)));
    if (goal.tokenBudget > 0) {
      const meter = el('progress');
      meter.max = goal.tokenBudget;
      meter.value = goal.tokensUsed;
      meter.setAttribute('aria-label', used);
      card.append(meter);
    }
  }

  // 文件、命令、补丁都是外部内容。仅用 textContent 构建，不经 Markdown 解析器。
  const diffSize = (bytes) => bytes < 1024 ? num(bytes) + ' B' : num(Math.round(bytes / 102.4) / 10) + ' KiB';
  function evidenceStats(summary) {
    const stats = el('span', 'evidence-stats');
    if (!summary) return stats;
    for (const key of ['fileCount','declinedFileCount','commandCount','failedCommandCount']) {
      const count = summary[key] || 0;
      const warn = count && (key === 'declinedFileCount' || key === 'failedCommandCount');
      stats.append(el('span', warn ? 'evidence-warn' : '', tr('evidence.' + key, {count:num(count)})));
    }
    stats.append(el('span', '', 'Diff ' + diffSize(summary.diffBytes || 0) + (summary.diffTruncated ? '+' : '')));
    if (summary.scopeDeviationCount) stats.append(el('span', 'evidence-warn',
      tr('evidence.scopeDeviationCount', {count:num(summary.scopeDeviationCount)})));
    return stats;
  }
  function evidenceBody(data) {
    const body = el('div', 'evidence-body');
    const group = (title, rows) => {
      const list = el('ul');
      body.append(el('h3', '', tr('evidence.' + title)), list);
      if (!rows.length) list.append(el('li', 'hint', tr('evidence.empty')));
      return list;
    };
    const deviations = data.scopeDeviations || [];
    if (deviations.length) body.append(el('p', 'evidence-warn',
      tr('evidence.scopeDeviationCount', {count:num(deviations.length)}) + ' · ' + deviations.join(' · ')));
    const files = group('files', data.files || []);
    for (const file of data.files || []) {
      const row = el('li'), kind = file.movePath ? 'move' : file.kind;
      const path = file.path + (file.movePath ? ' → ' + file.movePath : '');
      row.append(el('code', '', path), el('span', file.status === 'applied' ? 'evidence-ok' : 'evidence-warn',
        tr('evidence.' + kind, null, kind) + ' · ' + tr('evidence.' + file.status, null, file.status)));
      files.append(row);
    }
    const commands = group('commands', data.commands || []);
    for (const cmd of data.commands || []) {
      const row = el('li');
      const failed = cmd.status === 'failed' || (cmd.exitCode != null && cmd.exitCode !== 0);
      const outcome = [cmd.status ? statusLabel(cmd.status) : '',
        tr('evidence.exitCode', { value: cmd.exitCode ?? '—' }),
        cmd.durationMs == null ? '' : cmd.durationMs < 1000 ? num(cmd.durationMs) + ' ms' : dur(cmd.durationMs)];
      row.append(el('code', '', cmd.command), el('span', failed ? 'evidence-warn' : '', outcome.filter(Boolean).join(' · ')));
      commands.append(row);
    }
    const title = tr('evidence.diff'), bar = el('div', 'evidence-toolbar');
    bar.append(el('h3', '', title));
    body.append(bar);
    if (data.diffTruncated) body.append(el('p', 'evidence-warn',
      tr('evidence.truncated', {size:diffSize(data.diffBytes)})));
    if (data.diff) {
      const frame = el('div', 'evidence-frame'), pre = el('pre', 'evidence-diff', data.diff);
      pre.tabIndex = 0;
      pre.setAttribute('aria-label', title);
      bar.append(copyButton(title, () => pre.textContent));
      frame.append(pre);
      body.append(frame);
    } else body.append(el('p', 'hint', tr('evidence.empty')));
    body.append(el('p', 'hint', (data.legacy ? tr('evidence.legacy') + ' ' : '') + tr('evidence.coverage')));
    return body;
  }

  // 关闭或切轮即失效旧请求。展开时按后端游标拼回所有已保存分片，复制不只取第一页。
  function createEvidence() {
    const panel = el('details', 'evidence'), summary = el('summary'), heading = el('strong');
    const tools = el('div', 'evidence-toolbar'), content = el('div');
    const turns = createSelect(tr('evidence.turn'), [], '', load, 'evidence-turn');
    const stale = el('p', 'evidence-warn', tr('evidence.changed'));
    stale.hidden = true;
    tools.append(turns.el, btn(tr('common.refresh'), '', load, 'reload'));
    summary.append(ico('evidence'), heading, ico('down'), evidenceStats());
    panel.append(summary, tools, stale, content);
    let generation = 0, lastTurn, task, signature;
    function currentSignature() {
      return JSON.stringify([task.status, task.artifactSummary]);
    }
    // 查看历史时，标题、统计和明细都指向同一轮；新快照不改写历史轮的统计。
    function paintSummary(number, stats) {
      const older = number !== task.turnNumber;
      const queued = !task.artifactSummary && task.turnStartedAt == null && task.status !== 'completed';
      put(heading, older || queued ? tr('evidence.history') + ' · ' + turnLabel(number) : tr('evidence.title'));
      summary.lastChild.replaceWith(evidenceStats(stats));
    }
    async function load() {
      if (!panel.open || !panel.isConnected) return;
      const version = ++generation, number = Number(turns.value);
      const valid = () => version === generation && panel.isConnected && panel.open;
      const query = {taskId:task.id, turnNumber:number, includeDiff:true, diffLimit:64000, messageLimit:1};
      const before = currentSignature();
      paintSummary(number, number === task.turnNumber ? task.artifactSummary : null);
      stale.hidden = true;
      content.replaceChildren(el('p', 'hint', tr('evidence.loading')));
      try {
        const data = await act('inspect', query);
        if (!valid()) return;
        let offset = data.nextDiffOffset, diff = data.diff || '';
        while (offset != null) {
          const next = await act('inspect', {...query, diffOffset:offset});
          if (!valid()) return;
          // 运行中累计补丁可能被整体替换，不能把两个版本串成一份证据。
          if (next.diffLength !== data.diffLength || next.diffOffset !== offset ||
              (next.nextDiffOffset != null && next.nextDiffOffset <= offset) ||
              (number === task.turnNumber && before !== currentSignature())) throw Error(tr('evidence.changed'));
          diff += next.diff;
          offset = next.nextDiffOffset;
        }
        paintSummary(number, data.artifactSummary);
        content.replaceChildren(evidenceBody({...data,diff}));
        stale.hidden = number !== task.turnNumber || before === currentSignature();
      } catch (error) {
        if (valid()) content.replaceChildren(el('p', 'error', fail(error)));
      }
    }
    panel.ontoggle = () => {
      if (panel.open) void load();
      else {
        generation++;
        content.replaceChildren();
        turns.setValue(String(task.turnNumber));
        paintSummary(task.turnNumber, task.artifactSummary);
      }
    };
    panel.paint = (next) => {
      task = next;
      const number = next.turnNumber || 0;
      panel.hidden = !number;
      if (!number) return;
      if (lastTurn !== number) {
        generation++;
        panel.open = false;
        lastTurn = number;
        signature = null;
        turns.setOptions(Array.from({length:number}, (_, i) =>
          ({label:turnLabel(number - i), value:String(number - i)})), String(number));
      }
      const key = currentSignature();
      if (signature !== key) {
        signature = key;
        if (!panel.open) paintSummary(number, next.artifactSummary);
        else if (Number(turns.value) === number) stale.hidden = false;
      }
    };
    return panel;
  }

  function renderMain(p, t, fromSnapshot = false) {
    const c = $('content'),
      key = t ? 'task:' + t.id : 'idle:' + received + ':' + bridgeUnavailable + ':' + !!p,
      changed = key !== view;
    if ((t?.id ?? null) !== readingId) beginReading(t?.id ?? null);
    c.task = t;
    if (changed) {
      view = key;
      if (c.querySelector('.inner')) readingObserver.unobserve(c.querySelector('.inner'));
      if (!t) {
        c.replaceChildren(
          !received && !bridgeUnavailable ? skeleton('welcome.loadingTitle') :
            el('p', 'aside-msg', p ? tr('stage.selectTaskHint') : tr('stage.emptyDetailHint')),
        );
        pruneThumbnails();
        $('task-actions').replaceChildren();
        put($('crumb-text'), tr('stage.workbench'));
        syncBottom();
        return;
      }
      const inner = el('div', 'inner'), head = el('section', 'detail-head'),
        meta = el('div', 'meta'), run = el('details', 'runtime');
      const elapsed = el('span'), quiet = el('span', 'task-quiet');
      elapsed.id = 'elapsed';
      quiet.id = 'detail-quiet';
      meta.append(el('span', 'status-tag'), elapsed, el('span', 'turn-number'), quiet);
      const identity = el('div', 'identity');
      identity.append(el('h1'), meta);
      const disclosure = el('summary', '', tr('stage.runtimeInfo'));
      disclosure.prepend(ico('go'));
      run.append(disclosure, el('div', 'context'));
      const collaboration = el('details', 'task-context-tags');
      collaboration.id = 'task-context-tags';
      collaboration.append(el('summary'), el('div', 'scope-groups'));
      head.append(identity, el('div', 'detail-model'), el('div', 'usage detail-usage'),
        el('div', 'task-notice'), el('section', 'goal-card'), collaboration);
      head.id = 'task-head';
      const result = el('div', 'result-preview');
      result.id = 'result';
      result.append(el('h2', '', tr('stage.taskSummary')), el('p'));
      // 轨道和列表并排叠放，不把提示当作事件参与分页、节点调和或末项追随。
      const track = el('div', 'timeline-track'), rail = el('div', 'timeline-rail');
      rail.title = tr('nav.scrollRail');
      rail.setAttribute('aria-hidden', 'true');
      const list = el('ol', 'timeline');
      list.id = 'timeline';
      track.append(rail, list);
      const empty = el('div', 'aside-msg');
      empty.id = 'event-empty';
      empty.append(el('p'), skeleton('stage.loadingTimeline', 2));
      head.append(result, createEvidence(), run);
      const indicator = el('div', 'work-status');
      indicator.id = 'work-status';
      indicator.setAttribute('role', 'status');
      indicator.append(el('i'), el('span'));
      inner.append(head, section(tr('stage.timeline')), track, empty, indicator);
      readingObserver.observe(inner);
      c.replaceChildren(inner);
      const stop = btn(tr('stage.stop'), 'danger', () => askCancel(taskIndex.get(taskId)));
      stop.id = 'stop-task';
      const repeat = btn(tr('stage.redispatch'), '', () => redispatch(taskIndex.get(taskId)));
      repeat.id = 'redispatch-task';
      repeat.title = tr('stage.redispatchTip');
      const copyLocate = btn(tr('stage.copyLocate'), '', () => locate(selectedParent())());
      const sibling = btn(tr('stage.dispatchSibling'), '', () => dispatch(selectedParent()));
      for (const [button, icon] of [[copyLocate,'copy'], [stop,'stop'], [repeat,'reload'], [sibling,'plus']]) {
        button.title ||= button.textContent;
        button.prepend(ico(icon));
      }
      $('task-actions').replaceChildren(copyLocate, stop, repeat, sibling);
    }
    if (!t) return;
    const old = c.scrollTop;
    put($('crumb-text'), p?.title || tr('stage.sessionDetail'));
    const head = $('task-head'),
      tag = head.querySelector('.status-tag'),
      st = taskState(t);
    put(head.querySelector('h1'), taskTitle(t));
    put(head.querySelector('.turn-number'), t.turnNumber ? turnLabel(t.turnNumber) : '');
    put(tag, statusLabel(st));
    tag.className = 'status-tag state-' + st;
    const stop = $('stop-task');
    stop.hidden = !active(t);
    stop.disabled = st === 'stopping';
    $('redispatch-task').hidden = active(t);
    $('redispatch-task').disabled = !connected;
    stop.title = stop.disabled ? tr('stage.stopping') : tr('stage.stop');
    stop.lastChild.data = stop.title;
    paintModel(head.querySelector('.detail-model'), t, true);
    paintTaskInfo(head, t);
    head.querySelector('.evidence').paint(t);
    // 窗口、累计计费量、持久目标预算是三个独立读数；后两者不参与窗口预警。
    const detailUsage = head.querySelector('.detail-usage');
    paintUsage(detailUsage, t, 'detail');
    paintCrumb(t, st, detailUsage);
    const context = head.querySelector('.context'), total = t.context?.total;
    const ctxKey = JSON.stringify([t.cwd, total]);
    if (context.dataset.key !== ctxKey) {
      context.dataset.key = ctxKey;
      context.parentElement.hidden = !t.cwd && !Number.isFinite(total);
      context.replaceChildren();
      if (t.cwd) context.append(el('code', 'workdir', t.cwd));
      if (Number.isFinite(total)) context.append(el('span', '', tr('stage.total', { total: num(total) })));
    }
    // 只从当前轮兜底取回复，避免上轮成功内容混进新一轮失败摘要。
    const eventsForSummary = t.events || [];
    const last = !active(t) && eventsForSummary.findLast((e) => e.kind === 'message' ||
      (e.kind === 'user' && ['任务说明', '继续任务'].includes(e.title)));
    const summary = !active(t) && (taskSummary(t) ||
      (last?.kind === 'message' ? stripMarkdown(last.text).slice(0, 140) : ''));
    $('result').hidden = !summary;
    put($('result').lastChild, summary || '');
    paintContextTags(p, t);
    const events = t.events || [],
      log = $('timeline');
    $('event-empty').hidden = events.length > 0;
    put(
      $('event-empty').firstChild,
      !t.events
        ? tr('stage.loadingTimeline')
        : t.status === 'queued'
          ? tr(ui.waitsForDeps(t, taskIndex) ? 'stage.waitingDepsHint' : 'stage.queuedHint')
          : tr('stage.waitingTimeline'),
    );
    $('event-empty').lastChild.hidden = !!t.events;
    // 首屏和补页都不是直播。只有同一详情已渲染过完整 events，才能给新内容加动效。
    const updating = fromSnapshot && log.ready && !opening && Array.isArray(t.events);
    streaming = updating && working(t) && !!c.clientHeight && !document.hidden;
    const lastEvent = events.at(-1);
    if (updating && (lastEvent?.id !== log.tailId || lastEvent?.text !== log.tailText)) {
      // 看大图也是在阅读历史；有新内容时原地留未读提示，不移动弹窗背后的时间线。
      if ($('lightbox').open) pauseReading();
      if (!followLive) unread = true;
    }
    log.ready = Array.isArray(t.events);
    log.tailId = lastEvent?.id;
    log.tailText = lastEvent?.text;
    const page = ui.pageTimeline(ui.groupTimeline(events), eventMax);
    const pageEntry = { key: 'pager', pager: true };
    reconcile(log, [...page.before, ...(page.hidden ? [pageEntry] : []), ...page.after],
      (entry) => entry.key,
      (entry) => {
        if (entry.steps) return makeStepGroup(entry);
        if (!entry.pager) return makeEvent(entry.event);
        const row = el('li', 'timeline-pager');
        const older = btn(tr('stage.loadOlder'), 'load', () => {
          const anchor = row.nextElementSibling, y = anchor?.getBoundingClientRect().top;
          pauseReading();
          eventMax += ui.TIMELINE_PAGE;
          renderMain(p, c.task);
          if (anchor?.isConnected) c.scrollTop += anchor.getBoundingClientRect().top - y;
        });
        older.id = 'earlier';
        row.append(older);
        return row;
      }, paintTimelineItem);
    streaming = false;
    pruneThumbnails();
    paintWork(t);
    if (!opening && old !== c.scrollTop) {
      c.scrollTop = old;
      // 乱序快照可能暂时只剩骨架，浏览器会把位置压到 0。若同帧又恢复正文，
      // 延迟到达的 scroll 不代表用户向上滚动，须以实际能恢复的位置为准。
      lastTop = c.scrollTop;
    }
    syncBottom();
  }

  // 独立尾标不进入列表，分页、步骤计数和复制均只处理真实事件。
  function paintWork(t, now = Date.now()) {
    const node = $('work-status'), log = $('timeline');
    const offline = !connected || ['disconnected','error'].includes(state.connection?.codex?.status);
    const quiet = ui.quietMinutes(t, now);
    const running = working(t), pulse = running && !offline && !quiet;
    const last = t.events?.at(-1);
    let text = '';
    if (taskState(t) === 'stopping') text = tr('stage.stopping');
    else if (running) {
      let action = 'busy';
      if (offline) action = 'offline';
      else if (quiet) action = 'quiet';
      else if (!t.turnId) action = 'start';
      else if (last?.kind === 'message' && !last.phase && !last.status &&
          (!last.time || !t.turnStartedAt || last.time >= t.turnStartedAt)) action = 'reply';
      else if (last && ui.eventClock(last, t, now).live) {
        if (ui.isImage(last)) action = 'image';
        else if (last.kind === 'message' || i18n.progressSubtype(last) === 'commentary') action = 'reply';
        else if (i18n.progressSubtype(last) === 'reasoning') action = 'think';
        else if (i18n.progressSubtype(last) === 'compaction') action = 'compact';
        else if (last.kind === 'tool') action = 'command';
      }
      text = tr('work.' + action, { minutes:num(quiet) });
    } else if (active(t) || ui.isPendingTask(t)) text = statusLabel(taskState(t));
    node.hidden = !text;
    node.toggleAttribute('data-working', pulse);
    put(node.lastChild, text);
    const glyph = pulse ? log.lastElementChild?.querySelector('.glyph') : null;
    if (log.activeGlyph !== glyph) {
      log.activeGlyph?.classList.remove('working');
      glyph?.classList.add('working');
      log.activeGlyph = glyph;
    }
  }
  const dialog = $('dialog');
  const drafts = new Map();
  let dialogToken = 0;
  function openDialog(title, body) {
    ui.closePopup();
    importFocus = document.activeElement;
    dialog.dataset.token = ++dialogToken;
    $('dialog-title').textContent = title;
    $('dialog-body').replaceChildren(body);
    if (!dialog.open) dialog.showModal();
  }
  function showText(title, text, hint, id) {
    const n = el('div');
    if (hint) n.append(el('p', 'form-context', hint));
    const field = el('textarea');
    field.readOnly = true;
    field.value = text;
    field.setAttribute('aria-label', title);
    const wrapper = el('div', 'field');
    wrapper.append(field);
    n.append(wrapper);
    if (id) {
      const row = el('details', 'disclosure');
      row.append(el('summary', '', tr('settings.sessionId')), el('code', 'workdir', id));
      n.append(row);
    }
    openDialog(title, n);
    field.select();
  }
  function field(name, ctrl, hint) {
    const n = el(ctrl.getAttribute('role') === 'combobox' ? 'div' : 'label', 'field');
    n.append(el('span', '', name), ctrl);
    if (hint) n.append(el('small', 'hint', hint));
    return n;
  }
  function createSelect(label, values, value, onChange, id, prefix) {
    const options = Array.isArray(values) ? values :
      Object.entries(values).map(([value, label]) => ({ value, label }));
    return ui.createCustomSelect({ id, label, prefix, options, value, onChange });
  }
  // 三个入口只从当前模型目录构造可选项；未来新增的协议 ID 无需前端发版。
  const modelChoices = () => [{value:'', label:tr('settings.modelDefault')}, ...state.models.map((m) => ({
    value:m.id, label:label(m), hint:m.id !== label(m) ? m.id : '',
  }))];
  function levelChoices(model) {
    const effort = [{value:'', label:tr('settings.effortDefault')}];
    for (const item of model?.efforts || []) {
      const value = val(item);
      effort.push({value, label:effortName(value), hint:value});
    }
    const serviceTier = [{value:'', label:tr('tier.default')}];
    for (const tier of model?.serviceTiers || []) {
      const value = val(tier);
      if (value && value !== 'default') serviceTier.push({value, label:tierName(value, model), hint:value});
    }
    return {effort, serviceTier};
  }
  // setOptions 会关闭菜单；仅在目录变化时替换，避免轮询打断正在搜索的用户。
  function syncChoices(control, choices, wanted = '') {
    if (!choices.some((o) => o.value === wanted)) {
      choices.push({value:wanted, label:tr('settings.customSet', {value:wanted})});
    }
    const key = JSON.stringify(choices);
    if (key !== control.signature) {
      control.signature = key;
      control.setOptions(choices, wanted);
    } else control.setValue(wanted);
  }
  function config(form, initial, defaults, onEdit) {
    const permissionHint = (value) => tr('permission.help.' + value, null, '');
    const name = tr(defaults ? 'settings.defaultModel' : 'settings.model');
    const model = createSelect(name, [], initial.model, () => {
      const changed = ['model'];
      // 显式切换模型时才重置已不支持的档位。单纯刷新目录保留旧库或自定义值。
      for (const [key, choices] of Object.entries(levelChoices(modelById(model.value)))) {
        const control = levels[key], supported = choices.some((o) => o.value === control.value);
        if (!supported) changed.push(key);
        syncChoices(control, choices, supported ? control.value : '');
      }
      onEdit?.(...changed);
    });
    const levels = {
      effort:createSelect(tr('settings.effort'), [], initial.effort, () => onEdit?.('effort')),
      serviceTier:createSelect(tr('settings.serviceTier'), [], initial.serviceTier, () => onEdit?.('serviceTier')),
    };
    const help = el('p', 'permission-note');
    const permission = createSelect(tr('settings.permission'), permissions.map((value) =>
      ({value, label:tr('permission.' + value), hint:permissionHint(value)})), initial.permission,
      (value) => { put(help, permissionHint(value)); onEdit?.('permission'); });
    function paint(values) {
      syncChoices(model, modelChoices(), values.model);
      for (const [key, choices] of Object.entries(levelChoices(modelById(model.value)))) {
        syncChoices(levels[key], choices, values[key]);
      }
      permission.setValue(values.permission);
      put(help, permissionHint(permission.value));
    }
    paint(initial);
    const row = el('div', 'fields-row'), access = el('div', 'fields-row access-row');
    row.append(field(name, model.el), field(tr('settings.effort'), levels.effort.el));
    access.append(field(tr('settings.serviceTier'), levels.serviceTier.el),
      field(tr('settings.permission'), permission.el));
    form.append(row, access, help);
    return {paint, read:() => ({model:model.value, effort:levels.effort.value,
      serviceTier:levels.serviceTier.value, permission:permission.value})};
  }

  // 续聊三个选择器均有独立「保持」值，未触碰的字段不能被序列化成清空指令。
  function nextTurnBar(form, key) {
    const bar = el('div', 'next-turn'), fields = {};
    let draft = drafts.get(key) || {};
    const keep = '\u0000keep';
    const labels = {model:'settings.model', effort:'composer.effort', serviceTier:'composer.speed'};
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', tr('composer.next'));
    bar.append(el('strong', '', tr('composer.next')));
    const remember = (name, value) => {
      if (value === keep) delete draft[name];
      else draft[name] = value;
      drafts.set(key, draft);
    };
    for (const [name, item] of Object.entries(labels)) {
      const label = tr(item);
      const field = fields[name] = createSelect(tr('composer.next') + ' · ' + label, [],
        draft[name] ?? keep, (value) => {
          remember(name, value);
          paint(taskIndex.get(taskId), name === 'model');
        }, 'next-' + name);
      bar.append(field.el);
    }
    form.append(bar);
    function paint(task, changedModel = false) {
      const current = runtime(task);
      const id = draft.model ?? task.model;
      const hints = {model:current.model, effort:effortName(current.effort), serviceTier:current.speed || tr('tier.default')};
      const options = {model:modelChoices(), ...levelChoices(modelById(id))};
      for (const [name, choices] of Object.entries(options)) {
        if (name !== 'serviceTier') choices[0].label = tr('composer.default');
        if (changedModel && name !== 'model' && !choices.some((o) => o.value === draft[name])) remember(name, keep);
        // 触发器显示本轮实值；省略字段时后端继承原请求，重路由后两者可能不同。
        const next = { model:modelName(task.model), effort:effortName(task.effort),
          serviceTier:tierName(task.serviceTier, modelById(task.model)) }[name];
        const label = tr('composer.keep') + ' · ' + next;
        const hint = hints[name] === next ? '' : tr('composer.routed', { actual:hints[name], next });
        choices.unshift({value:keep, label, shortLabel:hints[name], hint});
        fields[name].el.toggleAttribute('data-changed', name in draft);
        syncChoices(fields[name], choices, draft[name] ?? keep);
        if (!(name in draft)) fields[name].el.title = hint || label;
      }
    }
    form.paintChoices = paint;
    form.resetChoices = () => { draft = {}; paint(taskIndex.get(taskId)); };
    paint(taskIndex.get(taskId));
    return () => ({...draft});
  }

  function submitForm(form, caption, perform, { modal = null, cancel } = {}) {
    const actions = el('div', 'form-actions'),
      ok = el('button', 'primary', caption);
    ok.type = 'submit';
    if (modal || cancel) actions.append(btn(tr('common.back'), 'bare', cancel || (() => modal.close())));
    actions.append(ok);
    const err = el('p', 'error');
    err.setAttribute('role', 'alert');
    form.append(err, actions);
    let busy = false;
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      ok.disabled = true;
      ok.textContent = tr('common.submitting');
      err.textContent = '';
      // 异步结果只能关闭它自己的弹窗，即使同一个 dialog 元素已经被复用。
      const token = modal?.dataset.token;
      try {
        await perform();
        if (modal?.open && modal.dataset.token === token) modal.close();
      } catch (e) {
        err.textContent = fail(e);
      } finally {
        busy = false;
        ok.disabled = false;
        ok.textContent = caption;
      }
    });
  }

  // 确认框独立于编辑器，取消确认不会把派发或资料板的内容清空。
  const confirmation = $('confirm-dialog');
  function confirmAction(title, message, caption, perform) {
    const form = el('form');
    form.append(el('p', 'subtext', message));
    submitForm(form, caption, perform, { modal: confirmation });
    put($('confirm-title'), title);
    $('confirm-body').replaceChildren(form);
    confirmation.dataset.token = ++dialogToken;
    confirmation.showModal();
  }
  const settingsView = $('settings-view'), settingsContent = $('settings-content'),
    settingsNav = settingsView.querySelector('[role="tablist"]');
  const settingsTabs = [
    ['codex', codexPanel], ['connection', connectionPanel],
    ['interface', interfacePanel], ['collaboration', collaborationPanel],
  ];
  let settingsFocus;
  const tabPanels = new Map();
  // 四个 tabpanel 先占好位置，aria-controls 永远有目标；只有内容按需初始化。
  for (const [i, [id, build]] of settingsTabs.entries()) {
    const tab = btn(tr('settings.tab.' + id), '', () => selectSettingsTab(id)), panel = el('div', 'settings-panel');
    tab.id = 'tab-' + id;
    panel.id = 'settings-' + id;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panel.id);
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    panel.hidden = true;
    settingsNav.append(tab);
    settingsContent.append(panel);
    tabPanels.set(id, { panel, build });
    tab.onkeydown = (e) => {
      const target = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: settingsTabs.length - 1 }[e.key];
      if (target === undefined) return;
      e.preventDefault();
      const next = settingsTabs[(target + settingsTabs.length) % settingsTabs.length][0];
      selectSettingsTab(next);
      $('tab-' + next).focus({ preventScroll: true });
    };
  }
  let localeReady = false, restoreLocaleFocus = false;
  // 只在有效语言改变时重建有专用文案的视图；任务选择、输入草稿和显式折叠状态保持不变。
  function syncLocale() {
    if (localeReady && (dialog.open || confirmation.open || $('lightbox').open)) return false;
    const changed = i18n.setLocale(prefs.locale);
    if (localeReady && !changed) return false;
    localeReady = true;
    $('toast').hidden = true;
    restoreLocaleFocus = document.activeElement?.id === 'display-language';
    ui.closePopup(false);
    i18n.applyDom();
    view = composerKey = '';
    for (const [id, entry] of tabPanels) {
      put($('tab-' + id), tr('settings.tab.' + id));
      entry.panel.replaceChildren();
      entry.paint = null;
    }
    return true;
  }
  function selectSettingsTab(id) {
    ui.closePopup(false);
    if (prefs.settingsTab !== id) changePrefs({ settingsTab: id });
    else renderSettings();
  }
  function openSettings(id, opener) {
    dismissReceipt();
    if (settingsView.hidden) settingsFocus = opener;
    if ($('quota-pop').matches(':popover-open')) $('quota-pop').hidePopover();
    if (settingsView.hidden && !opening && scrolling.clientHeight) savedReading = scrolling.scrollTop;
    $('layout').hidden = true;
    settingsView.hidden = false;
    if (id) selectSettingsTab(id);
    else renderSettings();
    $('tab-' + settingsTab()).focus({ preventScroll: true });
  }
  function settingsTab() {
    return settingsTabs.some(([id]) => id === prefs.settingsTab) ? prefs.settingsTab : 'codex';
  }
  function renderSettings() {
    document.documentElement.dataset.density = prefs.density;
    if (document.documentElement.dataset.fontScale !== prefs.fontScale) {
      document.documentElement.dataset.fontScale = prefs.fontScale;
      measurePromptsSoon();
    }
    if (settingsView.hidden) return;
    const activeTab = settingsTab();
    for (const [i, [id]] of settingsTabs.entries()) {
      const tab = $('tab-' + id), selected = id === activeTab;
      tab.setAttribute('aria-selected', selected);
      tab.tabIndex = selected ? 0 : -1;
      if (selected) settingsNav.style.setProperty('--hud-index', i);
      tabPanels.get(id).panel.hidden = !selected;
    }
    const active = tabPanels.get(activeTab);
    active.paint ??= active.build(active.panel);
    active.paint();
  }
  function settingGroup(title, desc) {
    const group = el('section', 'settings-group');
    group.append(el('h2', '', title));
    if (desc) group.append(el('p', 'subtext', desc));
    return group;
  }
  function numberInput(min, max, value) {
    const n = el('input');
    Object.assign(n, { type: 'number', min, max, step: 1, value, required: true });
    return n;
  }
  // 设置语言时可重建表单；尚未保存的 Codex 字段不随 DOM 一起丢失。
  const settingsDraft = new Map();
  function codexPanel(root) {
    const form = el('form'), editable = el('fieldset', 'settings-fields'),
      defaults = settingGroup(tr('settings.defaultsGroup'), tr('settings.defaultsHint')),
      current = () => ({ model: '', effort: '', serviceTier: '', permission: 'danger-full-access',
        maxConcurrent: 3, defaultWaitCapSec: 600, ...state.settings }),
      s = { ...current(), ...Object.fromEntries(settingsDraft) }, fields = config(defaults, s, true, track),
      concurrency = numberInput(1, 12, s.maxConcurrent),
      wait = numberInput(60, 1800, s.defaultWaitCapSec),
      limits = settingGroup(tr('settings.limitsGroup'), tr('settings.limitsHint')),
      row = el('div', 'fields-row'), presets = el('div', 'wait-presets'),
      details = el('details', 'disclosure capability-list'), inventory = el('ul', 'inventory');
    const read = () => ({ ...fields.read(), maxConcurrent: concurrency.valueAsNumber, defaultWaitCapSec: wait.valueAsNumber });
    // 脏字段属于本次编辑，其余字段归快照；失败不清草稿，也不提交其他面板刚改的值。
    function track(...keys) {
      const values = read(), remote = current();
      for (const key of keys) {
        if (Object.is(values[key], remote[key])) settingsDraft.delete(key);
        else settingsDraft.set(key, values[key]);
      }
    }
    row.append(field(tr('settings.concurrency'), concurrency), field(tr('settings.waitCap'), wait));
    const paintPresets = () => {
      for (const n of presets.children) n.setAttribute('aria-pressed', Number(n.dataset.seconds) === wait.valueAsNumber);
    };
    for (const minutes of [5, 10, 15, 30]) {
      const button = btn(tr('settings.waitPreset', { minutes: num(minutes) }), '', () => {
        wait.value = minutes * 60;
        track('defaultWaitCapSec');
        paintPresets();
      });
      button.dataset.seconds = minutes * 60;
      presets.append(button);
    }
    wait.oninput = () => { track('defaultWaitCapSec'); paintPresets(); };
    concurrency.oninput = () => track('maxConcurrent');
    limits.append(row, presets, el('p', 'hint', tr('settings.waitHint')));
    editable.append(defaults, limits);
    form.append(editable);
    submitForm(form, tr('settings.save'), async () => {
      const values = read(), remote = current();
      const keys = [...settingsDraft.keys()].filter((key) => !Object.is(values[key], remote[key]));
      if (!keys.length) { settingsDraft.clear(); toast(tr('settings.noChanges')); return; }
      ui.closePopup(false);
      editable.disabled = true;
      try {
        const saved = await act('settings', Object.fromEntries(keys.map((key) => [key, values[key]])));
        for (const key of keys) state.settings[key] = saved[key];
        settingsDraft.clear();
        renderSettings();
        toast(tr('settings.saved'));
      } finally { editable.disabled = false; }
    });
    details.append(el('summary', '', tr('settings.capabilities')), inventory);
    root.append(form, details);
    let previous;
    return () => {
      const remote = current();
      const value = (key) => settingsDraft.has(key) ? settingsDraft.get(key) : remote[key];
      fields.paint({ model: value('model'), effort: value('effort'), serviceTier: value('serviceTier'), permission: value('permission') });
      if (!settingsDraft.has('maxConcurrent') && concurrency.valueAsNumber !== remote.maxConcurrent) concurrency.value = remote.maxConcurrent;
      if (!settingsDraft.has('defaultWaitCapSec') && wait.valueAsNumber !== remote.defaultWaitCapSec) wait.value = remote.defaultWaitCapSec;
      paintPresets();
      const caps = state.capabilities || {}, key = JSON.stringify(caps);
      if (key === previous) return;
      previous = key;
      const items = [['skills', tr('settings.cap.skills')], ['plugins', tr('settings.cap.plugins')], ['tools', tr('settings.cap.tools')]].map(([id, title]) => {
        const group = el('details'), li = el('li'), values = caps[id] || [];
        group.append(el('summary', '', title + ' · ' + num(values.length)),
          el('p', '', values.length ? i18n.formatList(values.map(label)) : tr('settings.cap.none')));
        li.append(group);
        return li;
      });
      for (const [id, msg] of Object.entries(caps.errors || {})) items.push(el('li', 'error', tr('diag.result', { label: id, error: fail(msg) })));
      inventory.replaceChildren(...items);
    };
  }
  function dateTime(ms) {
    return i18n.formatDateTime(ms) || tr('common.unknown');
  }
  function connectionPanel(root) {
    const cards = el('div', 'diagnostic-grid'),
      actions = el('div', 'diagnostic-actions'), restart = el('div', 'restart-actions');
    const card = (title, items) => {
      const group = settingGroup(title), dl = el('dl', 'diagnostic-data'), fields = {};
      group.classList.add('diagnostic-card');
      for (const [key, name] of items) {
        const row = el('div'), value = el('dd');
        value.dataset.diagnostic = key;
        row.append(el('dt', '', name), value);
        dl.append(row);
        fields[key] = value;
      }
      group.append(dl);
      cards.append(group);
      return (values) => {
        for (const [key, value] of Object.entries(values)) put(fields[key], value ?? tr('common.unknown'));
      };
    };
    const bridge = card(tr('diag.bridge'), [['state', tr('diag.state')], ['mode', tr('diag.hostMode')]]);
    const daemon = card(tr('diag.daemon'), [['state', tr('diag.state')], ['pid', tr('diag.pid')], ['uptime', tr('diag.uptime')], ['version', tr('diag.version')]]);
    const codex = card(tr('diag.codex'), [['state', tr('diag.state')], ['binary', tr('diag.binary')], ['kind', tr('diag.kind')],
      ['retries', tr('diag.retries')], ['error', tr('diag.lastError')], ['sandbox', tr('diag.sandbox')]]);
    const titles = card(tr('diag.titles'), [['endpoint', tr('diag.endpoint')], ['state', tr('diag.syncState')],
      ['last', tr('diag.lastSync')], ['error', tr('diag.errorInfo')]]);
    function consume(patch) {
      if (patch) { Object.assign(state, patch); render(); }
    }
    function operation(label, name, feedback) {
      const button = btn(label, '', async () => {
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        try {
          toast(feedback(await act(name, {})));
        } catch (e) { toast(fail(e)); }
        finally { button.disabled = false; button.removeAttribute('aria-busy'); }
      });
      return button;
    }
    const codexFeedback = (connection, success, operation) => {
      const service = connection.codex;
      if (service.status === 'connected') return success;
      return tr('diag.result', { label: operation, error: service.lastError ? fail(service.lastError) : codexDescription(service.status, 'diag.codexStatusUnknown') });
    };
    const connect = operation(tr('diag.reconnectCodex'), 'reconnectCodex', (connection) => {
      consume({ connection });
      return codexFeedback(connection, tr('topbar.codexConnectedTip'), tr('diag.reconnectResult'));
    });
    const health = operation(tr('diag.healthCheck'), 'healthCheck', (snapshot) => {
      consume(snapshot);
      return codexFeedback(snapshot.connection, tr('diag.healthOk'), tr('diag.healthResult'));
    });
    const quota = operation(tr('diag.refreshQuota'), 'refreshLimits', (limits) => {
      consume({ limits });
      return limits.status === 'ready' ? tr('diag.quotaRefreshed') : tr('diag.quotaRefreshFailed', { error: limits.error ? fail(limits.error) : tr('diag.quotaNotFetched') });
    });
    const reconnectBridge = btn(tr('diag.reconnectBridge'), '', async () => {
      reconnectBridge.disabled = true;
      try {
        await b.reconnect();
        toast(connected ? tr('diag.bridgeReconnected') : tr('diag.bridgeStillOffline'));
      } catch (e) { toast(fail(e)); }
      finally { reconnectBridge.disabled = false; }
    });
    actions.append(connect, health, quota, btn(tr('diag.syncAllTitles'), '', () => syncTitles()), reconnectBridge);
    restart.append(el('p', 'hint', tr('diag.normalReconnectHint')),
      btn(tr('diag.forceRestart'), 'danger', () => confirmAction(tr('diag.forceRestartTitle'),
        tr('diag.forceRestartDesc'),
        tr('diag.forceRestartConfirm'), async () => {
          const connection = await act('reconnectCodex', { force: true });
          consume({ connection });
          toast(codexFeedback(connection, tr('diag.restarted'), tr('diag.restartResult')));
        })));
    root.append(cards, actions, restart);
    return () => {
      const c = state.connection || {}, d = c.daemon, service = c.codex, title = c.antigravity;
      const mode = String(b?.mode || '').toLowerCase();
      bridge({ state: connected ? tr('topbar.connected') : tr('topbar.reconnecting'), mode: mode.includes('sidecar') ? 'Sidecar' : tr('diag.notReported') });
      daemon({ state: d?.ok ? (connected ? tr('diag.normal') : tr('diag.lastNormal')) : tr('diag.unavailable'), pid: d?.pid == null ? null : num(d.pid),
        uptime: d?.startedAt ? dur(Math.max(0, Date.now() - d.startedAt)) : tr('common.unknown'), version: d?.version });
      codex({ state: codexDescription(service?.status, 'diag.unavailable'),
        binary: service?.binaryPath, kind: { store: tr('diag.kind.store'), standalone: tr('diag.kind.standalone'), custom: tr('diag.kind.custom') }[service?.binaryKind],
        retries: service?.reconnectCount == null ? null : num(service.reconnectCount), error: service?.lastError ?
          [fail(service.lastError), service.lastErrorAt && dateTime(service.lastErrorAt)].filter(Boolean).join(' · ') : tr('common.none'),
        sandbox: (service?.sandboxWarning || state.capabilities?.sandboxNotice) ? fail(service?.sandboxWarning || state.capabilities?.sandboxNotice) :
          (service?.binaryKind === 'store' ? tr('diag.sandboxStoreHint') : tr('common.unknown')) });
      titles({ endpoint: title?.endpointReady ? tr('diag.endpointFound') : title ? tr('diag.endpointMissing') : tr('diag.endpointUnchecked'),
        state: title?.titleSyncOk == null ? tr('diag.syncNotTried') : title.titleSyncOk ? tr('diag.syncOk') : tr('diag.syncFailed'),
        last: dateTime(title?.lastSyncedAt), error: title?.lastError ? fail(title.lastError) : tr('common.none') });
      reconnectBridge.hidden = connected || typeof b?.reconnect !== 'function';
    };
  }
  function switchRow(title, hint, control) {
    const row = el('div', 'setting-switch-row'), copy = el('div');
    copy.append(el('strong', '', title), el('p', 'hint', hint));
    row.append(copy, control);
    return row;
  }
  function interfacePanel(root) {
    const directory = settingGroup(tr('iface.directoryGroup')),
      appearance = settingGroup(tr('iface.appearanceGroup'), tr('iface.appearanceHint'));
    const localeTitle = tr('iface.language'), automatic = i18n.detectSystemLocale();
    const locale = createSelect(localeTitle, {
      auto: tr('iface.language.auto', { resolved: tr('iface.language.' + automatic) }),
      ...localOptions('iface.language.', i18n.SUPPORTED_LOCALES),
    }, prefs.locale, (locale) => changePrefs({ locale }), 'display-language');
    appearance.append(field(localeTitle, locale.el));
    const rows = [
      [directory, 'taskOpenPosition', tr('iface.position'), localOptions('iface.position.', ['latest', 'top']), String],
      [directory, 'projectPageSize', tr('iface.pageSize'), localOptions('iface.pageSize.', [5, 10, 20, 0]), Number],
      [appearance, 'density', tr('iface.density'), localOptions('iface.density.', ['comfortable', 'compact']), String],
      [appearance, 'fontScale', tr('iface.fontScale'), localOptions('iface.fontScale.', ['sm', 'md', 'lg']), String],
    ].map(([group, key, title, options, convert]) => {
      const control = createSelect(title, options, prefs[key], (v) => {
        if (key === 'projectPageSize') projectMore.clear();
        changePrefs({ [key]: convert(v) });
      });
      group.append(field(title, control.el));
      return [key, control];
    });
    rows.push(['locale', locale]);
    const foldSteps = ui.createToggleSwitch(tr('iface.collapseSteps'), prefs.collapseSteps,
      (collapseSteps) => changePrefs({ collapseSteps }));
    directory.append(switchRow(tr('iface.collapseSteps'), tr('iface.collapseStepsHint'), foldSteps.el));
    const metadata = settingGroup(tr('iface.taskList'));
    const toggles = Object.entries({ showTaskModel: 'iface.modelName', showTaskEffort: 'settings.effort',
      showTaskSpeed: 'settings.serviceTier', showTaskContext: 'stage.contextUsageAria' }).map(([key, label]) => {
      const control = ui.createToggleSwitch(tr(label), prefs[key], value => changePrefs({ [key]: value }));
      control.el.id = key;
      metadata.append(switchRow(tr(label), '', control.el));
      return [key, control];
    });
    root.append(directory, metadata, appearance);
    return () => {
      rows.forEach(([key, control]) => control.setValue(prefs[key]));
      toggles.forEach(([key, control]) => control.setChecked(prefs[key]));
      foldSteps.setChecked(prefs.collapseSteps);
    };
  }
  // 更新状态独立于调度快照：后台只读缓存，手动请求期间不让迟到的缓存覆盖用户操作。
  const updateButton = $('update-notice'), noticeIcon = ico('update');
  updateButton.prepend(noticeIcon);
  let updateView = { status: 'not_checked' }, updateFeedback = null, updateOperation = '',
    statusReading = false, statusReadAt = -Infinity, updateEpoch = 0, startupStatusRead;
  function paintUpdate() {
    const notice = ui.updateNotice(updateView.status);
    if (notice) {
      if (updateButton.title !== notice.label) {
        noticeIcon.firstChild.setAttribute('href', updateView.status === 'update_available' ? '#icon-update' : '#icon-reload');
        put(updateButton.lastElementChild, notice.text);
        updateButton.setAttribute('aria-label', notice.label);
        updateButton.title = notice.label;
      }
    } else if (document.activeElement === updateButton) $('settings').focus({ preventScroll: true });
    updateButton.hidden = !notice;
    renderSettings();
  }
  async function refreshUpdateStatus() {
    if (!connected || updateOperation || statusReading || Date.now() - statusReadAt < 2_000) return;
    statusReading = true;
    statusReadAt = Date.now();
    const epoch = updateEpoch;
    try {
      const status = await act('updateStatus');
      if (epoch === updateEpoch) {
        updateView = status;
        paintUpdate();
      }
    } catch { /* 后台读取失败保留上次状态，不打断用户。 */ }
    finally { statusReading = false; }
  }
  async function runUpdate(name, candidate) {
    if (updateOperation) return;
    ++updateEpoch;
    updateOperation = name;
    updateFeedback = null;
    paintUpdate();
    try {
      const result = await act(name, candidate ? { commit: candidate.commit } : {});
      // 任务忙或安装失败时，后端仍保留原候选；让用户可以原地重试。
      if (result.status === 'busy' ||
        (candidate && result.status === 'error' && result.candidate?.commit === candidate.commit)) {
        updateFeedback = { status: result.status, message: result.message };
      } else updateView = result;
    } catch (e) {
      updateFeedback = { key: candidate ? 'about.installFailed' : 'about.checkFailed', error: e };
    } finally {
      updateOperation = '';
      paintUpdate();
    }
  }
  function aboutLink(text, url) {
    const link = el('a', 'about-link', text);
    Object.assign(link, { href: url, target: '_blank', rel: 'noopener noreferrer' });
    link.append(ico('send'));
    if (b?.openLink) link.addEventListener('click', (e) => {
      e.preventDefault();
      void openLink(url);
    });
    return link;
  }
  function aboutPanel() {
    const about = el('section', 'about-intro'), brand = el('div', 'about-brand'),
      identity = el('div', 'release-identity'), links = el('div', 'about-links');
    about.setAttribute('aria-label', tr('about.aria'));
    const commit = panelMeta?.commit;
    if (panelMeta?.version) identity.append(el('span', 'release-version', 'v' + panelMeta.version));
    if (commit) identity.append(el('code', 'release-commit', commit.slice(0, 8)));
    brand.append(el('h2', '', tr('app.brand')), identity);
    links.append(aboutLink(tr('about.author'), 'https://space.bilibili.com/315312'),
      aboutLink(tr('about.github'), 'https://github.com/AsaMisogi/antigravity-summon-hud'));
    about.append(brand, el('p', 'about-tagline', tr('app.tagline')), links);
    return about;
  }
  function updatePanel() {
    const card = settingGroup(tr('about.updateGroup')), header = el('div', 'update-header'),
      copy = el('div', 'update-copy'), message = el('p', 'update-state'),
      checked = el('p', 'hint'), stamp = el('time'), feedback = el('p', 'update-feedback'),
      details = el('div', 'update-candidate'), version = el('strong'), commit = el('code', 'release-commit'),
      title = el('p', 'subtext'), revision = el('div', 'release-identity');
    card.id = 'version-update';
    card.tabIndex = -1;
    card.firstChild.id = 'version-update-title';
    card.setAttribute('aria-labelledby', card.firstChild.id);
    message.setAttribute('role', 'status');
    feedback.setAttribute('role', 'status');
    const check = btn(tr('about.checkUpdate'), '', () => runUpdate('checkUpdate'));
    const install = btn(tr('about.installUpdate'), 'primary', () => runUpdate('applyUpdate', updateView.candidate));
    revision.append(version, commit);
    details.append(revision, title, install);
    checked.append(tr('about.lastChecked'), stamp);
    copy.append(card.firstChild, message, checked);
    header.append(copy, check);
    card.append(header, details, feedback);
    return { card, paint() {
      const { status, candidate, checkedAt, message: explanation } = updateView;
      const checking = updateOperation === 'checkUpdate', installing = updateOperation === 'applyUpdate';
      const label = checking ? tr('about.checkingRepo') : installing ? ui.updateLabels.updating :
        ['error', 'busy'].includes(status) && explanation ? fail(explanation) : (ui.updateLabels[status] || tr('update.error'));
      put(message, label);
      if (checkedAt) stamp.dateTime = checkedAt;
      else stamp.removeAttribute('datetime');
      put(stamp, checkedAt ? dateTime(checkedAt) : tr('about.neverChecked'));
      const disabled = !connected || Boolean(updateOperation) || status === 'updating';
      check.disabled = install.disabled = disabled;
      put(check, checking ? tr('about.checking') : tr('about.checkUpdate'));
      put(install, installing ? tr('about.installing') : tr('about.installUpdate'));
      details.hidden = status !== 'update_available' || !candidate;
      if (!details.hidden) {
        put(version, 'v' + candidate.version);
        put(commit, candidate.shortCommit || candidate.commit.slice(0, 8));
        put(title, candidate.title);
      }
      const note = !updateFeedback ? '' : updateFeedback.key ? tr(updateFeedback.key, { error: fail(updateFeedback.error) }) :
        updateFeedback.message ? fail(updateFeedback.message) : ui.updateLabels[updateFeedback.status];
      put(feedback, note);
      feedback.hidden = !updateFeedback;
    } };
  }
  function rewardPanel() {
    const group = settingGroup(tr('about.rewardTitle')), copy = el('div'),
      frame = el('div', 'reward-frame'), img = el('img');
    group.classList.add('reward-card');
    copy.append(group.firstChild, el('p', 'subtext', tr('about.rewardDesc')));
    Object.assign(img, {
      src: panelMeta?.rewardSrc || '/assets/wechat-reward.jpg',
      alt: tr('about.rewardAlt'), width: 1024, height: 920,
    });
    frame.append(img);
    group.append(copy, frame);
    return group;
  }
  function collaborationPanel(root) {
    const shared = settingGroup(tr('about.collabGroup')), keys = settingGroup(tr('about.shortcutsGroup')), release = updatePanel();
    const toggle = ui.createToggleSwitch(tr('about.sharedContext'), state.settings.sharedContextEnabled ?? true,
      async (value) => {
        toggle.el.disabled = true;
        try {
          const saved = await act('settings', { sharedContextEnabled: value });
          state.settings.sharedContextEnabled = saved.sharedContextEnabled;
          toast(value ? tr('about.sharedContextOn') : tr('about.sharedContextOff'));
        } catch (e) { toast(fail(e)); }
        finally { toggle.el.disabled = false; toggle.setChecked(state.settings.sharedContextEnabled ?? true); }
      });
    shared.append(switchRow(tr('about.sharedContext'),
      tr('about.sharedContextHint'), toggle.el));
    for (const [key, text] of [[tr('about.shortcut.menuKey'), tr('about.shortcut.menuDesc')],
      [tr('about.shortcut.sendKey'), tr('about.shortcut.sendDesc')], [tr('about.shortcut.locateKey'), tr('about.shortcut.locateDesc')]]) {
      const row = el('div', 'shortcut');
      row.append(el('kbd', '', key), el('span', '', text));
      keys.append(row);
    }
    root.append(aboutPanel(), release.card, rewardPanel(), shared, keys);
    return () => {
      if (!toggle.el.disabled) toggle.setChecked(state.settings.sharedContextEnabled ?? true);
      release.paint();
    };
  }
  // 附件跟随文字草稿键，而非当前选中任务。异步回调只更新原条目和仍在展示该键的表单。
  // File 用于本地预览和失败重试；提交协议中只出现后端返回的附件 ID。
  const fileDrafts = new Map();
  let fileSequence = 0;
  function currentFiles(key) {
    return [...document.querySelectorAll('form')].find(f => f.filesKey === key);
  }
  function clearFiles(key) {
    const list = fileDrafts.get(key);
    if (!list) return;
    for (const item of list) {
      item.controller?.abort();
      if (item.url) URL.revokeObjectURL(item.url);
    }
    list.length = 0;
    fileDrafts.delete(key);
    currentFiles(key)?.paintFiles();
  }
  function attachFiles(form, key, meta, editor, actions) {
    const list = fileDrafts.get(key) || [];
    form.filesKey = key;
    const input = el('input'), strip = el('div', 'file-strip'), warning = el('div', 'file-warning');
    input.type = 'file';
    input.multiple = input.hidden = true;
    input.setAttribute('aria-label', tr('file.add'));
    warning.setAttribute('role', 'alert');
    const add = iconButton(tr('file.add'), 'attach', () => input.click(), 'attach');
    actions.prepend(add);
    form.dataset.drop = tr('file.drop');
    if (editor.parentElement === form) editor.before(strip, warning, input);
    else editor.parentElement.after(strip, warning, input);
    const locked = () => editor.disabled || submitting.has(key);
    function remove(item) {
      if (locked()) return;
      item.controller?.abort();
      if (item.url) URL.revokeObjectURL(item.url);
      list.splice(list.indexOf(item), 1);
      if (!list.length) fileDrafts.delete(key);
      warning.textContent = '';
      form.paintFiles();
    }
    // 上传完成不重建已展示的缩略图，避免焦点、横滚位置或正打开的大图入口丢失。
    form.paintFiles = () => {
      reconcile(strip, list, item => item.key, item => {
        const card = el('div', 'draft-file'), details = el('div', 'file-info');
        card.title = item.name;
        card.statusLine = el('span');
        details.append(el('strong', '', item.name), card.statusLine);
        card.retry = iconButton(tr('common.retry'), 'reload', () => upload(item), 'retry-file');
        card.append(item.url ? thumbnail(item, true) : ico('report'), details, card.retry,
          iconButton(tr('file.remove', { name:item.name }), 'cross', () => remove(item), 'remove-file'));
        return card;
      }, (card, item) => {
        card.dataset.status = item.state;
        card.retry.hidden = item.state !== 'error';
        put(card.statusLine, diffSize(item.file.size) + ' · ' + tr('file.' + item.state));
      });
    };
    async function upload(item) {
      if (locked()) return;
      const retry = item.state === 'error';
      item.state = 'uploading';
      item.controller = new AbortController();
      if (retry) form.paintFiles();
      try {
        item.attachment = await b.uploadAttachment(item.file, { ...meta, signal:item.controller.signal });
        item.state = 'ready';
      } catch {
        item.state = 'error';
      }
      if (!item.controller.signal.aborted) currentFiles(key)?.paintFiles();
    }
    function accept(files) {
      if (locked()) return;
      const errors = [], pending = [];
      for (const file of files) {
        const name = file.name;
        if (file.size > 20 * 1024 * 1024 || list.length >= 10) {
          errors.push(tr(file.size > 20 * 1024 * 1024 ? 'file.large' : 'file.limit', { name }));
          continue;
        }
        const image = /^image\/(png|jpeg|webp|gif)$/i.test(file.type) || (!file.type && /\.(png|jpe?g|gif|webp)$/i.test(name));
        const item = { key:++fileSequence, name, file, state:'uploading', url:image ? URL.createObjectURL(file) : null };
        list.push(item);
        pending.push(item);
      }
      warning.textContent = errors.join('\n');
      if (pending.length) {
        fileDrafts.set(key, list);
        form.paintFiles();
        pending.forEach(upload);
        strip.scrollLeft = strip.scrollWidth;
      }
    }
    input.onchange = () => { accept(input.files); input.value = ''; };
    form.onpaste = e => {
      if (!e.clipboardData?.files.length) return;
      e.preventDefault();
      accept(e.clipboardData.files);
    };
    form.ondragover = form.ondragenter = e => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      form.toggleAttribute('data-dragging', !locked());
    };
    form.ondragleave = e => {
      if (!form.contains(e.relatedTarget)) form.removeAttribute('data-dragging');
    };
    form.ondrop = e => {
      form.removeAttribute('data-dragging');
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      accept(e.dataTransfer.files);
    };
    form.paintFiles();
    return () => {
      if (!editor.value.trim() && !list.length) throw Error(tr('composer.empty'));
      if (list.some(item => item.state !== 'ready')) throw Error(tr('file.wait'));
      return list.length ? { attachmentIds:list.map(item => item.attachment.id) } : {};
    };
  }
  function sendShortcut(form) {
    // 部分输入法结束候选词时只触发组合事件，不一定正确填入 KeyboardEvent.isComposing。
    let composing = false;
    form.addEventListener('compositionstart', () => { composing = true; });
    form.addEventListener('compositionend', () => { composing = false; });
    form.addEventListener('submit', e => {
      if (composing) { e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
    form.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !composing && !e.isComposing && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
  }

  function redispatch(task) {
    if (!task || active(task)) return;
    const parent = state.currentParent?.id === task.parentId ? state.currentParent :
      state.parents.find((p) => p.id === task.parentId);
    if (parent) dispatch(parent, parent.id === state.currentParent?.id, task);
  }
  function dispatch(parent, current = parent?.id === state.currentParent?.id, original) {
    if (!parent) return;
    const form = el('form'),
      prompt = el('textarea'),
      title = el('input'), details = el('details', 'disclosure'),
      collaboration = el('details', 'disclosure dispatch-context'), contexts = el('div');
    // 重派是一张可编辑的新单；不复制依赖、发布键或旧任务的回复。
    const draftKey = original ? 'redispatch:' + original.id : 'new:' + parent.id;
    title.maxLength = 160;
    title.value = original?.title || '';
    title.placeholder = tr('dispatch.titlePlaceholder');
    prompt.id = 'dispatch-prompt';
    prompt.maxLength = 150000;
    prompt.placeholder = tr('dispatch.promptPlaceholder');
    prompt.disabled = submitting.has(draftKey);
    prompt.value = drafts.get(draftKey) ?? original?.prompt ?? '';
    prompt.addEventListener('input', () => drafts.set(draftKey, prompt.value));
    form.append(
      el('p', 'form-context', tr(current ? 'dispatch.currentParent' : 'dispatch.parent', { title: parent.title || parent.id })),
      field(tr('dispatch.titleLabel'), title),
      field(tr('dispatch.promptLabel'), prompt),
    );
    const fileActions = el('div', 'dispatch-files');
    form.append(fileActions);
    const attachments = attachFiles(form, draftKey, { parentId:parent.id }, prompt, fileActions);
    fileActions.querySelector('.attach').append(el('span', '', tr('file.add')));
    sendShortcut(form);
    let workspace;
    if (!parent.cwd && parent.workspacePaths?.length > 1) {
      workspace = el('select');
      workspace.required = true;
      const placeholder = el('option','',tr('dispatch.workspacePlaceholder'));
      placeholder.value = '';
      workspace.append(placeholder);
      for (const root of parent.workspacePaths) {
        const leaf = root.split(/[\\/]/).filter(Boolean).at(-1);
        const option = el('option','',leaf && leaf !== root ? `${leaf} — ${root}` : root);
        option.value = root;
        workspace.append(option);
      }
      const selectedPath = el('p','hint workspace-path');
      workspace.value = parent.workspacePaths.includes(original?.cwd) ? original.cwd : '';
      const paintPath = () => {
        put(selectedPath,workspace.value);
        selectedPath.hidden = !workspace.value;
      };
      workspace.addEventListener('change', paintPath);
      paintPath();
      form.append(field(tr('dispatch.workspaceLabel'),workspace),selectedPath);
    }
    details.append(el('summary', '', tr('dispatch.taskSettings')));
    // 新单默认由后端在提交时继承设置；仅用户手选权限才构成当轮显式授权。
    const edited = new Set();
    const controls = config(details, original ? {
      model: original.model ?? '', effort: original.effort ?? '', serviceTier: original.serviceTier ?? '',
      permission: original.permission ?? state.settings.permission,
    } : state.settings, false, (...keys) => keys.forEach((key) => edited.add(key)));
    const paths = el('textarea', 'write-paths'), review = el('input'), reviewRow = el('label', 'choice require-review');
    paths.id = 'write-paths';
    paths.rows = 2;
    paths.placeholder = 'ui/\ntest/ui-browser.cjs';
    paths.value = (original?.writePaths || []).join('\n');
    review.type = 'checkbox';
    review.id = 'require-review';
    review.checked = !!original?.requireReview;
    reviewRow.append(review, el('span', '', tr('dispatch.requireReview')));
    details.append(field(tr('dispatch.writePaths'), paths, tr('dispatch.scopeHint')),
      reviewRow, el('p', 'hint', tr('dispatch.reviewHint')));
    details.open = !!original;
    const siblings = state.tasks.filter((task) => task.parentId === parent.id);
    // 来源冻结当前交付版本；前置可以继续等待执行中或尚待验收的任务。
    const completed = siblings.filter(ui.isDeliverable);
    const eligible = siblings.filter((task) => active(task) || ui.needsReview(task) || ui.isDeliverable(task));
    const byTitle = (item) => item.title || item.id;
    const from = choiceList(tr('dispatch.fromTasks'), completed, byTitle, tr('dispatch.noCompletedTasks')),
      dependencies = choiceList(tr('dispatch.dependsOn'), eligible, byTitle, tr('dispatch.noEligibleTasks')),
      publishKey = el('input');
    publishKey.maxLength = 160;
    publishKey.placeholder = tr('dispatch.publishKeyPlaceholder');
    collaboration.append(el('summary', '', tr('dispatch.collabSection')), contexts, from.el, dependencies.el,
      field(tr('dispatch.publishKeyLabel'), publishKey, tr('dispatch.publishKeyHint')));
    const selected = () => [...contexts.querySelectorAll('input:checked')].map((n) => n.value);
    let loading = false, loaded = false;
    async function loadContexts() {
      if (!collaboration.open || loaded || loading) return;
      loading = true;
      contexts.replaceChildren(el('p', 'hint', tr('dispatch.loadingContexts')));
      try {
        const items = await act('listContext', { parentId: parent.id });
        contexts.replaceChildren(choiceList(tr('dispatch.selectContexts'), items, byTitle, tr('dispatch.noContexts')).el);
        loaded = true;
      } catch (e) {
        contexts.replaceChildren(el('p', 'error', fail(e)), btn(tr('dispatch.retryContexts'), '', loadContexts));
      } finally { loading = false; }
    }
    collaboration.addEventListener('toggle', loadContexts);
    form.append(details, collaboration);
    submitForm(form, tr('dispatch.submit'), async () => {
      if (current && state.currentParent?.id !== parent.id) throw Error(tr('dispatch.parentSwitched'));
      const settings = Object.entries(controls.read()).filter(([key]) => original || edited.has(key));
      const writePaths = paths.value.split(/\r?\n/).map((path) => path.trim()).filter(Boolean);
      const files = attachments();
      if (submitting.has(draftKey)) throw Error(tr('common.submitting'));
      submitting.add(draftKey);
      prompt.disabled = true;
      let res;
      try {
        res = await act('dispatch', {
          parentId: parent.id, prompt: prompt.value, ...files, ...(title.value.trim() ? { title: title.value.trim() } : {}),
          ...(current ? {useCurrentConversation:true} : {}), ...(workspace ? {workspaceRoot:workspace.value} : {}),
          ...Object.fromEntries(settings), writePaths, requireReview:review.checked,
          contextIds: selected(), fromTaskIds: from.read(), dependsOn: dependencies.read(),
          publishKey: publishKey.value.trim() || null,
        });
      } finally {
        submitting.delete(draftKey);
        const current = currentFiles(draftKey);
        if (current) current.querySelector('#dispatch-prompt').disabled = false;
      }
      clearFiles(draftKey);
      drafts.delete(draftKey);
      choose(parent.id, res.taskId);
      toast(tr('dispatch.success'));
    }, { modal: dialog });
    openDialog(tr(original ? 'dispatch.redispatchTitle' : 'dispatch.dialogTitle'), form);
    prompt.focus();
  }

  function choiceList(title, items, caption, empty) {
    const group = el('fieldset', 'collab-choices'), choices = el('div', 'collab-choice-list');
    group.append(el('legend', '', title));
    for (const item of items) {
      const l = el('label', 'choice'), check = el('input');
      check.type = 'checkbox';
      check.value = item.id;
      l.append(check, el('span', '', caption(item)));
      choices.append(l);
    }
    group.append(items.length ? choices : el('p', 'hint', empty));
    return { el: group, read: () => [...choices.querySelectorAll('input:checked')].map((n) => n.value) };
  }
  const contextKinds = ['note', 'decision', 'artifact', 'task_summary', 'file_ref'];
  const contextKind = (kind) => tr('context.kind.' + kind, null, kind);
  // 折叠标题只显示非空计数。明细的跳转按同父会话校验，绝不把失效引用画成链接。
  function paintContextTags(parent, task) {
    const wrap = $('task-context-tags'), count = contextCount(parent);
    const paths = task.scopeMode === 'paths' || task.scopeMode === 'workspace' ? task.effectiveWritePaths || [] : [];
    const { dependsOn = [], fromTaskIds = [], contextIds = [], publishKey, reports = [] } = task;
    const target = id => taskIndex.get(id)?.parentId === task.parentId ? taskIndex.get(id) : null;
    const key = JSON.stringify([paths, task.scopeMode, count, dependsOn, fromTaskIds, contextIds, publishKey, reports,
      [...dependsOn, ...fromTaskIds].map(id => target(id) && taskTitle(target(id)))]);
    if (wrap.signature === key) return;
    wrap.signature = key;
    const summary = wrap.querySelector('summary'), groups = wrap.querySelector('.scope-groups');
    const labels = [];
    groups.replaceChildren();
    function group(label, children) {
      if (!children.length) return;
      labels.push(label);
      const block = el('div', 'scope-group');
      block.append(el('strong', '', label), ...children);
      groups.append(block);
    }
    const title = (key, size) => tr('scope.' + key, { count:num(size) });
    group(scopeLabel(task), paths.map(path => {
      const line = el('div', 'scope-path');
      line.append(el('code', '', path), pathButton(path));
      return line;
    }));
    for (const [ids, tag, label] of [[dependsOn, 'stage.tagDepends', 'depends'], [fromTaskIds, 'stage.tagFromTask', 'from']]) {
      group(title(label, ids.length), ids.map(id => {
        if (!target(id)) return el('span', 'context-tag', id);
        const name = taskTitle(target(id));
        const chip = btn(tr(tag, { title:name }), 'context-tag context-jump', () => choose(task.parentId, id));
        chip.title = tr('stage.jumpTaskTip', { title:name });
        return chip;
      }));
    }
    group(title('notes', contextIds.length), contextIds.map(id => el('span', 'context-tag', id)));
    if (count || contextIds.length) {
      const board = btn(tr('stage.contextBoard'), 'context-tag context-board-btn', () => contextBoard(selectedParent()));
      board.id = 'context-board-btn';
      if (count) {
        board.title = title('boardTip', count);
        group(title('board', count), [board]);
      } else groups.lastChild.append(board);
    }
    if (publishKey) group(tr('scope.key'), [el('span', 'context-tag', tr('stage.tagPublish', { key:publishKey }))]);
    group(title('reports', reports.length), reports.map(report =>
      btn(report.title || report.name, 'context-tag context-jump', () => openReport(task.id, report), 'report')));
    wrap.hidden = !labels.length;
    const caption = paths.length && labels.length === 1 ? tr('runtime.scope') : labels.join(' · ');
    // 摘要与证据入口共享图标和标题的起始列，只有报告时直接标识文档。
    summary.replaceChildren(ico(reports.length && labels.length === 1 ? 'report' : 'folder'),
      el('span', '', caption), ico('go'));
  }
  function contextBoard(parent) {
    const root = el('div', 'context-board'), heading = el('div', 'board-heading'),
      count = el('span', 'hint', tr('common.loading')), list = el('div', 'context-list'),
      editor = el('div');
    let items = [];
    const create = btn(tr('context.create'), 'primary', () => edit());
    create.disabled = true;
    heading.append(el('strong', '', parent.title || parent.id), count, create);
    root.append(heading, editor, list);
    function paint() {
      put(count, tr('context.count', { count: num(items.length) }));
      state.contextCounts = { ...state.contextCounts, [parent.id]: items.length };
      render();
      create.disabled = items.length >= 100;
      list.replaceChildren(...items.map((item) => {
        const details = el('details', 'context-item'), title = el('summary', '', item.title),
          meta = el('p', 'hint', [contextKind(item.kind), item.key && tr('context.keyPrefix', { key: item.key }), dateTime(item.updatedAt)].filter(Boolean).join(' · ')),
          actions = el('div', 'form-actions');
        actions.append(copyButton(tr('context.bodyLabel'), () => item.content), btn(tr('common.edit'), '', () => edit(item)),
          btn(tr('common.delete'), 'danger', () => confirmAction(tr('context.deleteTitle'), item.title, tr('context.deleteConfirm'), async () => {
            const result = await act('deleteContext', { parentId: parent.id, id: item.id });
            items = items.filter((x) => x.id !== item.id);
            if (editor.dataset.id === item.id) editor.replaceChildren();
            paint();
            toast(result.deleted ? tr('context.deleted') : tr('context.notFound'));
          })));
        const source = taskIndex.get(item.sourceTaskId);
        if (source?.parentId === parent.id) {
          const jump = btn(tr('context.sourceTask'), 'context-tag context-jump', () => {
            dialog.close();
            choose(parent.id, source.id);
          }, 'go');
          jump.title = tr('stage.jumpTaskTip', { title: taskTitle(source) });
          actions.prepend(jump);
        }
        const text = el('div', 'context-text');
        text.append(renderMarkdown(item.content, markdownOptions));
        details.append(title, meta, text, actions);
        return details;
      }));
      if (!items.length) list.append(el('p', 'aside-msg', tr('context.empty')));
    }
    function edit(item) {
      const form = el('form', 'context-editor'), title = el('input'), content = el('textarea'), key = el('input');
      title.required = content.required = true;
      title.maxLength = key.maxLength = 160;
      content.maxLength = 24000;
      title.value = item?.title || '';
      content.value = item?.content || '';
      key.value = item?.key || '';
      key.readOnly = !!item?.key;
      const kind = createSelect(tr('context.kindLabel'), localOptions('context.kind.', contextKinds), item?.kind || 'note');
      const copying = !!item && !item.key;
      form.append(el('h3', '', item ? tr('context.editTitle') : tr('context.create')));
      if (copying) form.append(el('p', 'hint', tr('context.legacyHint')));
      form.append(field(tr('context.titleLabel'), title), field(tr('context.kindLabel'), kind.el),
        field(tr('context.keyLabel'), key, item?.key ? tr('context.keyHintEdit') : tr('context.keyHintNew')),
        field(tr('context.bodyLabel'), content));
      // 给编辑器新建的资料分配稳定键；旧的无键条目不能用后端契约原地更新。
      const generatedKey = 'note-' + crypto.getRandomValues(new Uint32Array(3)).join('-');
      submitForm(form, copying ? tr('context.saveAsNew') : tr('context.save'), async () => {
        const next = key.value.trim() || generatedKey;
        if (items.some((other) => other.key === next && other.id !== item?.id))
          throw Error(tr('context.duplicateKey'));
        const saved = await act('publishContext', { parentId: parent.id, title: title.value.trim(),
          kind: kind.value, content: content.value, key: next, ...(item?.tags ? { tags: item.tags } : {}) });
        items = [saved, ...items.filter((x) => x.id !== saved.id)];
        editor.replaceChildren();
        paint();
        toast(tr('context.saved'));
      }, { cancel: () => { editor.replaceChildren(); create.focus(); } });
      editor.dataset.id = item?.id || '';
      editor.replaceChildren(form);
      title.focus();
    }
    async function load() {
      list.replaceChildren(el('p', 'hint', tr('context.loading')));
      try {
        items = await act('listContext', { parentId: parent.id, full: true });
        if (root.isConnected) paint();
      } catch (e) {
        put(count, tr('context.loadFailed'));
        list.replaceChildren(el('p', 'error', fail(e)), btn(tr('common.retry'), '', load));
      }
    }
    openDialog(tr('context.boardTitle'), root);
    void load();
  }
  function askCancel(t) {
    if (!active(t) || t.stopRequested || stopping.has(t.id)) return;
    confirmAction(tr('cancel.title', { title: t.title || tr('cancel.fallbackTitle') }),
      t.status === 'queued' ? tr('cancel.queuedDesc') :
        tr('cancel.liveDesc'),
      tr('menu.stopTask'), async () => {
      stopping.add(t.id);
      render();
      try {
        await act('cancel', { taskId: t.id });
      } catch (e) {
        stopping.delete(t.id);
        render();
        throw e;
      }
      toast(tr('cancel.submitted'));
    });
  }
  const stoppable = (pid) => state.tasks.filter((task) =>
    task.parentId === pid && active(task) && !task.stopRequested && !stopping.has(task.id));
  function askCancelBatch(parent) {
    const ids = stoppable(parent.id).map((task) => task.id);
    if (!connected || !ids.length) return;
    confirmAction(tr('cancel.batchTitle', { count: num(ids.length) }), tr('cancel.batchDesc'),
      tr('cancel.batchConfirm'), async () => {
        // 确认后只停止当时列入的任务，迟来的新派单不受影响。
        for (const id of ids) stopping.add(id);
        render();
        let result;
        try {
          result = await act('cancelBatch', { parentId: parent.id, taskIds: ids });
        } catch (e) {
          for (const id of ids) stopping.delete(id);
          render();
          throw e;
        }
        for (const item of result.results) if (!item.ok) stopping.delete(item.taskId);
        render();
        const { cancelledCount, failedCount } = result;
        toast(failedCount ? tr('cancel.batchPartial', { ok: num(cancelledCount), failed: num(failedCount) }) :
          tr('cancel.batchDone', { count: num(cancelledCount) }));
      });
  }
  // 结构键只含影响提交契约的状态，不含 revision 和流式正文。切轮、换题或停止
  // 都会作废旧表单；同一轮的纠偏草稿可以在执行与等待之间接续，但不能变成答案。
  const submitting = new Set();
  function renderComposer(t) {
    const box = $('composer'), q = ui.needsHumanInput(t) ? t.pending : null;
    const mode = !t || t.status === 'queued' ? '' : ui.needsReview(t) ? 'review' :
      q ? (q.kind === 'approval' ? 'approval' : 'answer') : ui.isLiveTask(t) ? 'steer' :
        ['completed','cancelled','failed','interrupted'].includes(t.status) ? 'followup' : '';
    const stopped = !!(t?.stopRequested || stopping.has(t?.id));
    const key = JSON.stringify([t?.id, t?.turnNumber, t?.turnId, mode, q?.requestId, stopped]);
    if (key === composerKey) {
      box.querySelector('form')?.paintChoices?.(t);
      return;
    }
    composerKey = key;
    box.replaceChildren();
    box.dataset.mode = mode;
    if (!mode) return;
    if (mode === 'review') {
      box.append(el('p', 'review-hint', tr('review.hint')));
      return;
    }
    box.append(composeForm(t, mode, q, stopped));
    if (q) {
      // 纠偏单独提交，不携带 requestId，也绝不能把 Enter 路由给审批按钮。
      const extra = el('details', 'extra-steer');
      extra.append(el('summary', '', tr('composer.steerExtra')),
        el('p', '', tr('composer.steerHint')), composeForm(t, 'steer', null, stopped));
      box.append(extra);
    }
  }
  function composeForm(t, mode, q, stopped) {
    const steer = mode === 'steer', form = el('form', 'compose compose-' + mode);
    const err = el('p', 'error');
    err.setAttribute('role', 'alert');
    const draftKey = JSON.stringify([t.id, t.turnNumber ?? 0, mode, q?.requestId ?? null]);
    const locked = steer && (!t.turnId || stopped);
    let read;
    const buttons = [],
      row = el('div', 'compose-actions'),
      submit = el('button', 'primary', tr(steer ? 'composer.steerSend' : q ? 'composer.submitReply' : 'composer.continueTask'));
    submit.type = 'submit';
    submit.append(ico('send'));
    const text = el('textarea');
    text.rows = 1;
    text.maxLength = 150000;
    text.value = drafts.get(draftKey) || '';
    text.addEventListener('input', () => drafts.set(draftKey, text.value));
    text.id = steer ? 'steer-text' : 'followup-text';
    let attachments;
    const useText = (where, caption) => {
      const lab = el('label', '', caption);
      lab.htmlFor = text.id;
      where.append(lab, text);
      read = () => ({ text: text.value });
    };
    let run;
    const pending = q ? el('div', 'pending-card') : null;
    if (q) {
      pending.append(el('h3', '', q.kind === 'approval' ? tr('composer.approvalTitle') : tr('composer.questionTitle')));
      form.append(pending);
      if (q.kind === 'approval') {
        pending.classList.add('approval');
        pending.append(renderMarkdown(q.text || q.reason, markdownOptions));
        if (q.command) pending.append(el('pre', 'raw', q.command));
        const choices = el('div', 'options');
        const translations = {
          accept: tr('composer.approval.accept'),
          decline: tr('composer.approval.decline'),
          cancel: tr('composer.approval.cancel'),
          acceptForSession: tr('composer.approval.acceptForSession'),
        };
        for (const o of q.options || []) {
          const value = val(o);
          const button = btn(translations[value] || label(o), 'option', () => run({ text: value }));
          buttons.push(button);
          choices.append(button);
        }
        pending.append(choices);
      } else if (q.questions?.length && (q.humanOnly || q.questions.length > 1 || q.questions[0].options?.length)) {
        // 老版后端把题干附在说明末尾；题干已有 legend，避免在表单上重复朗读。
        const questionsText = q.questions.map((item) => item.text).join('\n');
        const intro = q.text === questionsText ? '' : q.text?.endsWith('\n' + questionsText)
          ? q.text.slice(0, -questionsText.length - 1) : q.text;
        if (intro?.trim()) pending.append(renderMarkdown(intro, markdownOptions));
        // 自由输入与单选值分别记录。后台暂时切走问题、随后恢复时也能接着填。
        const readers = [],
          answersDraft = drafts.get(draftKey + ':answers') || new Map();
        for (const [idx, item] of q.questions.entries()) {
          const f = el('fieldset', 'question'),
            name = 'answer-' + idx;
          f.append(
            el(
              'legend',
              '',
              stripMarkdown(item.text || item.question || item.id) + (item.optional ? tr('common.optional') : ''),
            ),
          );
          const input = el('input');
          input.type = 'text';
          input.maxLength = 150000;
          input.setAttribute('aria-label', tr('composer.customAnswerAria', { question: item.text || item.id }));
          input.placeholder = item.options?.length ? tr('composer.otherAnswerPlaceholder') : tr('composer.inputAnswerPlaceholder');
          const saved = answersDraft.get(item.id);
          if (saved?.free) input.value = saved.free;
          const remember = (v) => {
            answersDraft.set(item.id, v);
            drafts.set(draftKey + ':answers', answersDraft);
          };
          const radios = [];
          for (const o of item.options || []) {
            const l = el('label', 'choice'),
              r = el('input');
            r.type = 'radio';
            r.name = name;
            r.value = val(o);
            r.checked = saved?.choice === r.value;
            r.addEventListener('change', () => {
              input.value = '';
              remember({ choice: r.value });
            });
            radios.push(r);
            l.append(r, el('span', '', label(o)));
            f.append(l);
          }
          input.addEventListener('input', () => {
            remember({ free: input.value });
            if (input.value.trim()) for (const r of radios) r.checked = false;
          });
          f.append(input);
          pending.append(f);
          readers.push(() => {
            const a = input.value.trim() || radios.find((r) => r.checked)?.value;
            if (!a && item.optional) return [item.id, []];
            if (!a) {
              input.focus();
              throw Error(tr('composer.answerRequired', { question: item.text || item.id }));
            }
            return [item.id, [a]];
          });
        }
        read = () => ({ answers: Object.fromEntries(readers.map((fn) => fn())) });
        row.append(submit);
      } else {
        pending.append(renderMarkdown(q.text || q.questions?.[0]?.text, markdownOptions));
        if (q.options?.length) {
          const options = el('div', 'options');
          for (const o of q.options) {
            const c = btn(label(o), 'option', () => {
              text.value = val(o);
              text.dispatchEvent(new Event('input'));
              text.focus();
            });
            options.append(c);
          }
          pending.append(options);
        }
        text.placeholder = tr('composer.replyPlaceholder');
        useText(pending, tr('composer.yourReply'));
        row.append(submit);
      }
    } else if (steer) {
      // 不能只靠占位文字或旧 CSS 隐藏的 hint 传达「纠偏」模式。
      const bar = el('div', 'steer-mode');
      bar.append(ico('steer'), el('strong', '', tr('composer.steer')));
      if (locked) bar.append(el('span', '', tr(stopped ? 'composer.steerStopping' : 'composer.steerStarting')));
      form.append(bar);
      text.placeholder = tr('composer.steerPlaceholder');
      useText(form, tr('composer.steer'));
      row.append(submit);
    } else {
      const config = nextTurnBar(form, draftKey + ':config');
      text.placeholder = tr('composer.followupPlaceholder');
      useText(form, tr('composer.followupLabel'));
      read = () => ({text:text.value, ...config()});
      row.append(el('span', 'hint', tr('composer.ctrlEnterHint')), submit);
    }
    if (form.contains(text) && !q?.humanOnly)
      attachments = attachFiles(form, draftKey, { taskId:t.id, parentId:t.parentId }, text, row);
    form.append(err, row);
    buttons.push(submit);
    // 发送期间即使切走再切回，也不能重发或让迟到的成功回执清空另一轮的输入。
    form.draftKey = draftKey;
    form.syncBusy = () => {
      const disabled = locked || submitting.has(draftKey);
      text.disabled = disabled;
      for (const button of buttons) button.disabled = disabled;
      for (const control of form.querySelectorAll('input, .select-trigger, .options button, .attach, .remove-file, .retry-file')) control.disabled = disabled;
    };
    form.syncBusy();
    run = async (payload) => {
      if (locked || submitting.has(draftKey) || !form.isConnected) return;
      dismissReceipt();
      submitting.add(draftKey);
      form.syncBusy();
      err.textContent = '';
      try {
        const result = await act(steer ? 'steer' : 'reply', {
          taskId: t.id, ...(steer ? { turnId:t.turnId } : q ? { requestId:q.requestId } : {}), ...payload,
        });
        // unknown 不是明确拒绝：保留草稿供核对，不自动重试，也不提示「已接收」。
        if (steer && result.deliveryStatus === 'unknown') {
          const message = tr('delivery.unknown');
          err.textContent = message;
          if (!form.isConnected) toast(message);
          return;
        }
        clearFiles(draftKey);
        drafts.delete(draftKey);
        drafts.delete(draftKey + ':answers');
        drafts.delete(draftKey + ':config');
        // 返回时可能已切到另一张表单，只有同一份草稿才可清空。
        for (const current of $('composer').querySelectorAll('form')) {
          if (current.draftKey !== draftKey) continue;
          const input = current.querySelector('textarea');
          if (input) input.value = '';
          current.resetChoices?.();
        }
        toast(tr(steer ? 'delivery.' + result.deliveryStatus : 'composer.submitted'), { receipt: true });
      } catch (e) {
        err.textContent = fail(e);
        if (!form.isConnected) toast(err.textContent);
      } finally {
        submitting.delete(draftKey);
        for (const current of $('composer').querySelectorAll('form')) current.syncBusy();
      }
    };
    if (read) sendShortcut(form);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!read || locked) return;
      try { run({ ...read(), ...attachments?.() }); }
      catch (e) { err.textContent = fail(e); }
    });
    return form;
  }
  $('settings').append(ico('settings'));
  $('settings').onclick = () => openSettings(null, $('settings'));
  updateButton.onclick = () => {
    openSettings('collaboration', updateButton);
    const card = $('version-update');
    card.scrollIntoView({ block: 'nearest' });
    card.focus({ preventScroll: true });
  };
  $('connection').onclick = () => openSettings('connection', $('connection'));
  $('settings-back').prepend(ico('go'));
  $('settings-back').onclick = () => {
    ui.closePopup(false);
    settingsView.hidden = true;
    $('layout').hidden = false;
    measurePromptsSoon();
    (settingsFocus?.hidden ? $('settings') : settingsFocus)?.focus({ preventScroll: true });
    syncBottom();
  };
  $('close').append(ico('cross'));
  $('close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (document.activeElement !== $('content') && importFocus?.isConnected)
      importFocus.focus({ preventScroll: true });
    if (prefs.locale !== i18n.getPref()) render();
  });
  confirmation.addEventListener('close', () => {
    if (prefs.locale !== i18n.getPref()) render();
  });
  $('search-label').prepend(ico('search'));
  // 只有主动导航播放入场；快照渲染不修改动画类。宿主内的显式主题优先。
  function enter(node) {
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
      node.animate(
        [
          { opacity: 0.65, transform: 'translate3d(0,4px,0)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 180, easing: 'cubic-bezier(.16,1,.3,1)' },
      );
  }
  const media = matchMedia('(prefers-color-scheme: light)');
  if (window.parent === window && !document.documentElement.dataset.colorScheme && !document.documentElement.dataset.theme) {
    const sync = () =>
      (document.documentElement.dataset.colorScheme = media.matches ? 'light' : 'dark');
    sync();
    media.addEventListener('change', sync);
  }
  $('search').oninput = renderTree;
  $('clear-q').onclick = () => {
    $('search').value = '';
    renderTree();
    $('search').focus();
  };
  for (const id of ['dateFrom', 'dateTo'])
    $(id).onchange = () => {
      if (
        $('dateFrom').value &&
        $('dateTo').value &&
        $('dateFrom').value > $('dateTo').value
      ) {
        toast(tr('directory.dateRangeInvalid'));
        $(id).value = prefs[id];
        return;
      }
      changePrefs({ [id]: $(id).value });
    };
  $('reset-date').onclick = () => changePrefs({ dateFilter: 'all', dateFrom: '', dateTo: '' });
  document
    .querySelectorAll('[data-tab]')
    .forEach((n) => (n.onclick = () => changePrefs({ viewTab: n.dataset.tab })));
  // Esc 会让浏览器把焦点还给触发器。在同一按钮上再次点按不一定触发 blur，
  // 因此区分最近的指针操作和键盘导航；不主动移焦，也不影响读屏或 Tab 键顺序。
  const quotaButton = $('quota-btn');
  quotaButton.addEventListener('pointerdown', () => {
    quotaButton.dataset.pointer = '';
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' || (e.target === quotaButton && ['Enter', ' '].includes(e.key))) {
      delete quotaButton.dataset.pointer;
    }
  });
  $('refresh').onclick = async () => {
    const button = $('refresh');
    button.disabled = true;
    try {
      const limits = await act('refreshLimits', {});
      state.limits = limits;
      renderLimits();
    } catch (e) {
      toast(tr('quota.manualRefreshFailed', { error: fail(e) }));
    } finally {
      button.disabled = false;
    }
  };
  $('back').prepend(ico('back'));
  $('back').onclick = () => {
    toggleDirectory(true);
    enter(document.querySelector('.directory'));
    (document.querySelector('.task-row.selected') || $('search')).focus({ preventScroll: true });
  };
  const scrolling = $('content');
  let scrollIntentUntil = 0, lastTop = 0;
  $('top').append(ico('jump'));
  $('bottom').append(ico('jump'));
  $('top').onclick = $('crumb-status').onclick = () => {
    pauseReading();
    scrolling.scrollTop = 0;
    syncBottom();
  };
  $('bottom').onclick = () => {
    pauseReading();
    followLive = working(scrolling.task);
    scrolling.scrollTop = scrolling.scrollHeight;
    syncBottom();
  };
  function scrollIntent(e) {
    // 内层阅读、代码横滚和工具输出不改变外层跟随意图。
    if (e.target.closest('.inner-scroll, pre, .table-scroll, .media-grid')) return;
    scrollIntentUntil = Date.now() + 500;
    if (e.deltaY < 0 || ['ArrowUp', 'PageUp', 'Home'].includes(e.key)) followLive = false;
    if (e.deltaY > 0 && bottomGap(scrolling) < 2 && working(scrolling.task)) followLive = true;
  }
  for (const name of ['wheel', 'touchmove', 'pointerdown'])
    scrolling.addEventListener(name, scrollIntent, { passive:true });
  scrolling.addEventListener('keydown', e => {
    if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(e.key)) scrollIntent(e);
  });
  scrolling.addEventListener('scroll', () => {
    if (scrolling.scrollTop < lastTop && !opening && bottomGap(scrolling) > 1) followLive = false;
    else if (Date.now() <= scrollIntentUntil && scrolling.scrollTop > lastTop)
      followLive = working(scrolling.task) && bottomGap(scrolling) < 2;
    lastTop = scrolling.scrollTop;
    syncBottom();
  });
  const readingObserver = new ResizeObserver(() => {
    syncBottom();
    measurePromptsSoon();
  });
  readingObserver.observe(scrolling);
  window.addEventListener('resize', measurePromptsSoon);
  document.addEventListener('keydown', (e) => {
    const tag = e.target.localName;
    if (
      e.key === '/' &&
      !e.defaultPrevented &&
      !dialog.open &&
      !confirmation.open && !$('lightbox').open &&
      settingsView.hidden &&
      !['input', 'textarea'].includes(tag) &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey
    ) {
      e.preventDefault();
      toggleDirectory(true);
      $('search').focus();
    }
  });
  function paintTaskTag(node, task, now = Date.now()) {
    const status = taskState(task);
    const time = ui.isLiveTask(task) ? ' · ' + dur(ui.taskDuration(task, now).turn) : '';
    put(node, (statusLabel(status)) + time);
    node.parentElement.toggleAttribute('data-task-clock', !!time);
  }
  function paintQuiet(node, task, now) {
    const minutes = ui.quietMinutes(task, now);
    node.hidden = !minutes || stopping.has(task.id);
    if (node.hidden) return;
    const duration = tr('time.resetMin', { m: num(minutes) });
    put(node, tr('stage.quietHint', { duration }));
    node.title = tr('stage.quietTip', { duration });
  }
  // 统一时钟只改时钟文本；不重建 DOM，不丢焦点和中文输入法组合状态。
  function tick() {
    const now = Date.now(), task = $('content').task, out = $('elapsed');
    renderOverview(now);
    if (task && out) {
      paintQuiet($('detail-quiet'), task, now);
      paintWork(task, now);
      const { turn, total } = ui.taskDuration(task, now);
      put(out, task.priorDurationMs ? tr('stage.turnTotal', { turn: dur(turn), total: dur(total) }) :
        task.turnStartedAt || ui.isLiveTask(task) ? dur(turn) : '');
    }
    for (const row of $('tree').querySelectorAll('.task-row')) {
      if (row.hasAttribute('data-task-clock')) paintTaskTag(row.refs.tag, row.task, now);
      paintQuiet(row.refs.quiet, row.task, now);
    }
    if (ui.isLiveTask(task)) {
      for (const row of $('content').querySelectorAll('[data-event-clock]')) paintEventTime(row, now);
      for (const row of $('content').querySelectorAll('.step-group[data-live]')) paintStepSummary(row, now);
    }
    if (!settingsView.hidden && settingsTab() === 'connection' && state.connection?.daemon?.startedAt) {
      const out = $('settings-connection')?.querySelector('[data-diagnostic="uptime"]');
      if (out) put(out, dur(Math.max(0, now - state.connection.daemon.startedAt)));
    }
    if ($('quota-pop').matches(':popover-open')) renderLimits();
  }
  setInterval(tick, 1000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { tick(); void refreshUpdateStatus(); }
  });
  window.addEventListener('focus', () => { if (!document.hidden) void refreshUpdateStatus(); });
  render();
  if (!b || typeof b.subscribe !== 'function') {
    connection(false);
    toast(tr('toast.bridgeMissing'));
    return;
  }
  try {
    b.subscribe(update, connection);
  } catch (e) {
    connection(false);
    toast(fail(e));
  }
})();
