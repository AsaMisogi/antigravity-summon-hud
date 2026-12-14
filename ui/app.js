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
  const kinds = new Set(['user', 'message', 'tool', 'plan', 'progress', 'question', 'error']);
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
  // 目录只给持久和加速加微标，普通任务保持一行。详情再补齐推理、权限和轮号。
  function paintModel(node, t, detail = false) {
    const { model, effort, permission, speed } = runtime(t);
    const key = JSON.stringify([model, effort, speed, permission, t.turnNumber, i18n.getLocale()]);
    if (node.dataset.key === key) return;
    node.dataset.key = key;
    const name = el('span', 'model-name', model);
    name.title = model;
    node.replaceChildren(name);
    if (effort === 'persistent') node.append(el('span', 'mode-flag', effortName(effort)));
    else if (detail) node.append(el('span', '', tr('runtime.effort', { value: effortName(effort) })));
    if (speed) node.append(el('span', 'mode-flag acceleration', speed));
    if (detail && permission) node.append(el('span', '', tr('permission.' + permission, null, permission)));
    if (detail && t.turnNumber > 0) node.append(el('span', 'turn-number', turnLabel(t.turnNumber)));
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
      (dialog.open ? $('dialog-body') : $('hud-shell')).append(n);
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
    eventMax = ui.TIMELINE_PAGE;
    followLive = false;
    if (view !== 'task:' + tid) composerKey = '';
    toggleDirectory(false);
    enter($('stage'));
    render();
    $('content').scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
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
      scroller.scrollTop = oldScroll;
      followLive = oldFollow;
      syncBottom();
      if (restoreLocaleFocus) $('display-language')?.focus({ preventScroll: true });
    }
    tick();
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
    put(waitingAction, tr('overview.jumpWaiting'));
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
                b.append(el('strong'), el('span'), el('small', 'task-row-summary'), el('time'),
                  el('span', 'task-model'), el('span', 'task-quiet'));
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
                const [name, tag, summary, time, model] = b.children;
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
    promptOpen = new Set();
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
      const checks = [...document.querySelectorAll('.prompt-scroll')].map((node) => [
        node,
        node.clientWidth > 0 &&
          node.firstChild.getBoundingClientRect().height >
            parseFloat(getComputedStyle(node).lineHeight) * 3 + 1,
      ]);
      for (const [node, long] of checks) node.setLong(long);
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
  function buildPrompt(body, head, key) {
    const area = el('div', 'prompt-scroll'),
      text = el('div', 'prompt-text'),
      markdown = el('div');
    let lastRaw, lastTitle;
    area.id = 'event-region-' + ++eventRegionId;
    area.setAttribute('aria-label', tr('stage.promptBodyAria'));
    area.append(text);
    text.append(markdown);
    head.append(copyButton(tr('stage.promptLabel'), () => lastRaw));
    const caption = el('span'),
      toggle = btn(
        '',
        'prompt-toggle',
        () => {
          if (promptOpen.has(key)) {
            promptOpen.delete(key);
            area.scrollTop = 0;
          } else promptOpen.add(key);
          show(!toggle.hidden);
        },
        'go',
      );
    toggle.append(caption);
    toggle.setAttribute('aria-controls', area.id);
    toggle.hidden = true;
    body.append(area, toggle);
    function show(long) {
      const open = long && promptOpen.has(key);
      body.classList.toggle('foldable', long);
      body.classList.toggle('reading', open);
      toggle.hidden = !long;
      toggle.setAttribute('aria-expanded', open);
      put(caption, open ? tr('common.collapse') : tr('common.expand'));
      if (open) area.tabIndex = 0;
      else area.removeAttribute('tabindex');
    }
    area.setLong = show;
    return (e, raw) => {
      // 任务说明、继续任务和人工答复保留各自事件标题；复制总是包含整段原文。
      put(
        head.querySelector('strong'),
        ['steer', 'review_rejected'].includes(e.subtype) ? translateEventTitle(e) :
          i18n.isPromptEvent(e) ? tr('stage.promptLabel') : tr('eventTitle.promptWith', { title: translateEventTitle(e) }),
      );
      if (raw === lastRaw && e.title === lastTitle) return;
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
  // 一个 taskId 下事件 ID 唯一。输出追加时沿用原 Text 节点，浏览器选区不会因替换 pre 而消失。
  function makeEvent(e) {
    const tool = e.kind === 'tool',
      row = el('li', 'event kind-' + (kinds.has(e.kind) ? e.kind : 'progress'));
    const glyph = el('span', 'glyph'),
      body = el('div', 'event-body'),
      head = el(tool ? 'button' : 'div', 'event-title');
    glyph.append(ico(kinds.has(e.kind) ? e.kind : 'progress'));
    head.append(el('strong'), el('small'), el('time'));
    if (tool) head.prepend(ico('go'));
    if (e.kind === 'message') {
      // 回复图标放进标题行；轨道仍使用与其它事件相同的列宽。
      head.prepend(glyph);
      row.append(body);
    } else row.append(glyph, body);
    body.append(head);
    const key = JSON.stringify([taskId, e.id]);
    if (tool) row.paintBody = buildTool(body, head, key);
    else if (e.kind === 'user') row.paintBody = buildPrompt(body, head, key);
    else {
      const markdown = el('div');
      let lastRaw;
      if (e.kind === 'message') head.append(copyButton(tr('stage.replyLabel'), () => lastRaw));
      body.append(markdown);
      row.paintMarkdown = (raw) => {
        patchMarkdown(markdown, raw, markdownOptions);
        lastRaw = raw;
      };
    }
    return row;
  }
  function paintEvent(n, e) {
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
    if (n.paintBody) n.paintBody(e, raw);
    else n.paintMarkdown(raw);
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
    row.toggleAttribute('data-live', !!current);
    row.caption.classList.toggle('animate-shimmer-text', !!current);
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
    if (!entry.steps) { paintEvent(row, entry.event); return; }
    row.steps = entry.steps;
    paintStepSummary(row);
    showStepGroup(row);
    // 收起后只更新 steps；重新展开时才用最新快照调和子节点。
  }

  // 不因正文太短或脚本滚到末尾就开始跟随；必须收到用户主动滚动的意图。
  const bottomGap = (c) => c.scrollHeight - c.scrollTop - c.clientHeight;
  function syncBottom() {
    const c = $('content');
    $('bottom').hidden = !taskId || !c.clientHeight || bottomGap(c) < 65;
  }
  // 目标用量来自协议快照，不自己推算。未给预算时只显示已用量，不能画成 0%。
  function goalStatus(value) {
    const aliases = { complete: 'completed', budget_limited: 'budgetLimited', usage_limited: 'usageLimited',
      budget_exhausted: 'budgetLimited', canceled: 'cancelled' };
    return tr('goal.' + (aliases[value] || value), null, value || tr('common.unknown'));
  }
  function paintTaskInfo(head, t) {
    const scope = head.querySelector('.write-scope'), notice = head.querySelector('.task-notice');
    const paths = t.writePaths?.join(' · ');
    scope.hidden = !paths;
    put(scope, paths ? tr('runtime.scope') + ' · ' + paths : '');
    scope.title = t.writePaths?.join('\n') || '';
    const review = ui.needsReview(t);
    notice.classList.toggle('review-banner', review);
    const message = review ? tr('review.banner') : t.waitingReason ? tr('waiting.' + t.waitingReason, null, '') :
      t.requireReview ? tr('review.' + (['approved','changes_requested'].includes(t.reviewStatus) ? t.reviewStatus : 'required')) : '';
    notice.hidden = !message;
    put(notice, message);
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
    c.task = t;
    if (changed) {
      view = key;
      followLive = false;
      if (!t) {
        c.replaceChildren(
          !received && !bridgeUnavailable ? skeleton('welcome.loadingTitle') :
            el('p', 'aside-msg', p ? tr('stage.selectTaskHint') : tr('stage.emptyDetailHint')),
        );
        $('task-actions').replaceChildren();
        put($('crumb-text'), tr('stage.workbench'));
        syncBottom();
        return;
      }
      const inner = el('div', 'inner'),
        head = el('section', 'detail-head'),
        meta = el('div', 'meta'),
        run = el('details', 'runtime');
      const elapsed = el('span');
      elapsed.id = 'elapsed';
      const board = btn(tr('stage.contextBoard'), 'context-tag context-board-btn', () => {
        const parent = state.parents.find((p) => p.id === $('content').task?.parentId);
        if (parent) contextBoard(parent);
      });
      board.id = 'context-board-btn';
      const quiet = el('span', 'task-quiet');
      quiet.id = 'detail-quiet';
      meta.append(el('span', 'status-tag'), elapsed, quiet, board);
      const disclosure = el('summary', '', tr('stage.runtimeInfo'));
      disclosure.prepend(ico('go'));
      run.append(disclosure, el('div', 'context'));
      const collaboration = el('div', 'task-context-tags');
      collaboration.id = 'task-context-tags';
      head.append(el('h1'), meta, run, el('div', 'detail-model'), el('div', 'write-scope'),
        collaboration, el('div', 'task-notice'), el('section', 'goal-card'));
      head.id = 'task-head';
      const result = el('div', 'result-preview');
      result.id = 'result';
      result.append(el('h2', '', tr('stage.taskSummary')), el('p'));
      const list = el('ol', 'timeline');
      list.id = 'timeline';
      const empty = el('div', 'aside-msg');
      empty.id = 'event-empty';
      empty.append(el('p'), skeleton('stage.loadingTimeline', 2));
      head.append(result, createEvidence());
      inner.append(head, section(tr('stage.timeline')), list, empty);
      c.replaceChildren(inner);
      const stop = btn(tr('stage.stop'), 'danger', () => askCancel(state.tasks.find((x) => x.id === taskId)));
      stop.id = 'stop-task';
      const repeat = btn(tr('stage.redispatch'), '', () => redispatch(taskIndex.get(taskId)));
      repeat.id = 'redispatch-task';
      repeat.title = tr('stage.redispatchTip');
      $('task-actions').replaceChildren(
        btn(tr('stage.copyLocate'), '', () => locate(selectedParent())()),
        stop, repeat,
        btn(tr('stage.dispatchSibling'), '', () => dispatch(selectedParent())),
      );
    }
    if (!t) return;
    const near = bottomGap(c) < 65,
      old = c.scrollTop;
    put($('crumb-text'), p?.title || tr('stage.sessionDetail'));
    const head = $('task-head'),
      tag = head.querySelector('.status-tag'),
      st = taskState(t);
    put(head.firstChild, taskTitle(t));
    put(tag, statusLabel(st));
    tag.className = 'status-tag state-' + st;
    const stop = $('stop-task');
    stop.hidden = !active(t);
    stop.disabled = st === 'stopping';
    $('redispatch-task').hidden = active(t);
    $('redispatch-task').disabled = !connected;
    put(stop, stop.disabled ? tr('stage.stopping') : tr('stage.stop'));
    paintModel(head.querySelector('.detail-model'), t, true);
    paintTaskInfo(head, t);
    head.querySelector('.evidence').paint(t);
    // 执行参数已常显；折叠区只保留目录与上下文占用，不重复列出模型。
    const context = head.querySelector('.context'), used = t.context?.used, limit = t.context?.limit;
    const ctxKey = JSON.stringify([t.cwd, used, limit]);
    if (context.dataset.key !== ctxKey) {
      context.dataset.key = ctxKey;
      context.parentElement.hidden = !t.cwd && !Number.isFinite(used);
      context.replaceChildren();
      if (t.cwd) context.append(el('code', 'workdir', t.cwd));
      if (Number.isFinite(used)) {
        context.append(el('span', '', tr('stage.contextUsage', {
          used: num(used), limit: Number.isFinite(limit) ? num(limit) : tr('common.unknown'),
        })));
        if (limit > 0) {
          const bar = el('progress');
          bar.max = limit;
          bar.value = used;
          bar.setAttribute('aria-label', tr('stage.contextUsageAria'));
          context.append(bar);
        }
      }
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
          eventMax += ui.TIMELINE_PAGE;
          renderMain(p, c.task);
          if (anchor?.isConnected) c.scrollTop += anchor.getBoundingClientRect().top - y;
        });
        older.id = 'earlier';
        row.append(older);
        return row;
      }, paintTimelineItem);
    if (changed) c.scrollTop = 0;
    else if (fromSnapshot && followLive && near && t.status === 'running' && !window.getSelection()?.toString())
      c.scrollTop = c.scrollHeight;
    else if (old !== c.scrollTop) c.scrollTop = old;
    syncBottom();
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
      const id = draft.model ?? (task.actualModel || task.model);
      const hints = {model:current.model, effort:effortName(current.effort), serviceTier:current.speed || tr('tier.default')};
      const options = {model:modelChoices(), ...levelChoices(modelById(id))};
      for (const [name, choices] of Object.entries(options)) {
        if (name !== 'serviceTier') choices[0].label = tr('composer.default');
        if (changedModel && name !== 'model' && !choices.some((o) => o.value === draft[name])) remember(name, keep);
        choices.unshift({value:keep, label:tr('composer.keep'), shortLabel:tr(labels[name]), hint:hints[name]});
        fields[name].el.toggleAttribute('data-changed', name in draft);
        syncChoices(fields[name], choices, draft[name] ?? keep);
        if (!(name in draft)) fields[name].el.title = tr('composer.keep') + ' · ' + hints[name];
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
    if (localeReady && (dialog.open || confirmation.open)) return false;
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
    root.append(directory, appearance);
    return () => {
      rows.forEach(([key, control]) => control.setValue(prefs[key]));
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
    prompt.required = true;
    prompt.maxLength = 150000;
    prompt.placeholder = tr('dispatch.promptPlaceholder');
    prompt.value = drafts.get(draftKey) ?? original?.prompt ?? '';
    prompt.addEventListener('input', () => drafts.set(draftKey, prompt.value));
    form.append(
      el('p', 'form-context', tr(current ? 'dispatch.currentParent' : 'dispatch.parent', { title: parent.title || parent.id })),
      field(tr('dispatch.titleLabel'), title),
      field(tr('dispatch.promptLabel'), prompt),
    );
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
      const res = await act('dispatch', {
        parentId: parent.id, prompt: prompt.value, ...(title.value.trim() ? { title: title.value.trim() } : {}),
        ...(current ? {useCurrentConversation:true} : {}), ...(workspace ? {workspaceRoot:workspace.value} : {}),
        ...Object.fromEntries(settings), writePaths, requireReview:review.checked,
        contextIds: selected(), fromTaskIds: from.read(), dependsOn: dependencies.read(),
        publishKey: publishKey.value.trim() || null,
      });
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
  function paintContextTags(parent, task) {
    const wrap = $('task-context-tags'), count = contextCount(parent), chips = [];
    for (const [ids, tag, fallback] of [
      [task.dependsOn, 'stage.tagDepends', 'stage.tagDependsCount'],
      [task.fromTaskIds, 'stage.tagFromTask', 'stage.tagFromTaskCount'],
    ]) {
      let missing = 0;
      for (const id of ids || []) {
        const target = taskIndex.get(id);
        if (target?.parentId === task.parentId) {
          const title = taskTitle(target);
          chips.push({ id, text: tr(tag, { title }), tip: tr('stage.jumpTaskTip', { title }) });
        } else missing++;
      }
      if (missing) chips.push({ text: tr(fallback, { count: num(missing) }) });
    }
    if (task.contextIds?.length) chips.push({ text: tr('stage.tagContextCount', { count: num(task.contextIds.length) }) });
    if (task.publishKey) chips.push({ text: tr('stage.tagPublish', { key: task.publishKey }) });
    const board = $('context-board-btn');
    board.hidden = !parent;
    put(board, tr('stage.contextBoard') + (count ? ' ' + num(count) : ''));
    const key = JSON.stringify(chips);
    if (wrap.dataset.key === key) return;
    wrap.dataset.key = key;
    wrap.replaceChildren(...chips.map(({ id, text, tip }) => {
      if (!id) return el('span', 'context-tag', text);
      const chip = btn(text, 'context-tag context-jump', () => choose(task.parentId, id));
      chip.title = tip;
      return chip;
    }));
    wrap.hidden = !wrap.childElementCount;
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
    text.required = true;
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
      } else if (q.questions?.length) {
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
        pending.append(renderMarkdown(q.text, markdownOptions));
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
    form.append(err, row);
    buttons.push(submit);
    // 发送期间即使切走再切回，也不能重发或让迟到的成功回执清空另一轮的输入。
    form.draftKey = draftKey;
    form.syncBusy = () => {
      const disabled = locked || submitting.has(draftKey);
      text.disabled = disabled;
      for (const button of buttons) button.disabled = disabled;
      for (const control of form.querySelectorAll('input, .select-trigger, .options button')) control.disabled = disabled;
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
    // 部分输入法结束候选词时只触发组合事件，不一定正确填入 KeyboardEvent.isComposing。
    let composing = false;
    form.addEventListener('compositionstart', () => { composing = true; });
    form.addEventListener('compositionend', () => { composing = false; });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!read || composing || locked) return;
      try { run(read()); }
      catch (e) { err.textContent = fail(e); }
    });
    form.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !composing && !e.isComposing && (e.ctrlKey || e.metaKey) && read) {
        e.preventDefault();
        form.requestSubmit();
      }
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
  $('back').prepend(ico('go'));
  $('back').onclick = () => {
    toggleDirectory(true);
    enter(document.querySelector('.directory'));
    (document.querySelector('.task-row.selected') || $('search')).focus({ preventScroll: true });
  };
  $('bottom').onclick = () => {
    followLive = $('content').task?.status === 'running';
    $('content').scrollTop = $('content').scrollHeight;
  };
  const scrolling = $('content');
  let scrollIntentUntil = 0;
  function scrollIntent() { scrollIntentUntil = Date.now() + 500; }
  for (const name of ['wheel', 'touchmove', 'pointerdown'])
    scrolling.addEventListener(name, scrollIntent, { passive: true });
  scrolling.addEventListener('keydown', (e) => {
    if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(e.key)) scrollIntent();
  });
  scrolling.addEventListener('scroll', () => {
    if (Date.now() <= scrollIntentUntil)
      followLive = scrolling.task?.status === 'running' && bottomGap(scrolling) < 65;
    else if (bottomGap(scrolling) >= 65) followLive = false;
    syncBottom();
  });
  // 已在最后一屏时向下滚动不一定产生 scroll 事件，仍算主动跟随。
  scrolling.addEventListener('wheel', (e) => {
    if (e.deltaY > 0 && scrolling.task?.status === 'running' && bottomGap(scrolling) < 65) followLive = true;
  }, { passive: true });
  // 侧栏宽度和续聊输入高度都会改变可读区域，即使没有新快照也要重算。
  new ResizeObserver(() => {
    syncBottom();
    measurePromptsSoon();
  }).observe($('content'));
  document.addEventListener('keydown', (e) => {
    const tag = e.target.localName;
    if (
      e.key === '/' &&
      !e.defaultPrevented &&
      !dialog.open &&
      !confirmation.open &&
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
      const { turn, total } = ui.taskDuration(task, now);
      put(out, task.priorDurationMs ? tr('stage.turnTotal', { turn: dur(turn), total: dur(total) }) :
        task.turnStartedAt || ui.isLiveTask(task) ? dur(turn) : '');
    }
    for (const row of $('tree').querySelectorAll('.task-row')) {
      if (row.hasAttribute('data-task-clock')) paintTaskTag(row.children[1], row.task, now);
      paintQuiet(row.lastChild, row.task, now);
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
