/* 模块地图：桥接和快照 → 目录、额度与时间线 → 设置与更新 → 派发、协作与回复。
 * 渲染器不持有 Codex 权限和凭证；业务操作统一经过宿主注入的 summonBridge。 */
(() => {
  'use strict';
  const ui = window.summonUI;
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
  const statuses = {
    queued: '排队中',
    running: '进行中',
    waiting: '待回复',
    completed: '已完成',
    failed: '失败',
    interrupted: '已中断',
    cancelled: '已取消',
  };
  const kinds = {
    user: '任务指令',
    message: 'Codex 回复',
    tool: '工具调用',
    plan: '执行计划',
    progress: '进度更新',
    question: '需要回复',
    error: '出错',
  };
  const permissions = {
    'danger-full-access': '完整权限',
    'workspace-write': '工作区可写',
    'read-only': '只读',
  };
  const efforts = {
    minimal: '最低',
    low: '低',
    medium: '中',
    high: '高',
    xhigh: '很高',
    max: '最高',
    ultra: '极高',
  };
  const state = { parents: [], tasks: [], models: [], settings: {}, limits: {}, capabilities: {} };
  const b = window.summonBridge;
  let connected = false,
    received = false,
    parentId = null,
    taskId = null,
    view = '',
    composerKey = '',
    eventMax = ui.TIMELINE_PAGE,
    followLive = false,
    manualPick = false,
    importFocus = null,
    toastTimer;
  const mono = Intl.NumberFormat('zh-CN'),
    clock = Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  function date(t) {
    if (t == null || t === '') return null;
    const d = new Date(typeof t === 'number' && t > 0 && t < 1e11 ? t * 1000 : t);
    return Number.isNaN(d.valueOf()) ? null : d;
  }
  function at(t) {
    const d = date(t);
    return d ? clock.format(d) : '';
  }
  function dur(ms) {
    if (ms == null || !Number.isFinite(+ms) || +ms < 0) return '';
    const s = Math.floor(ms / 1000);
    return s < 60
      ? s + ' 秒'
      : s < 3600
        ? Math.floor(s / 60) + ' 分 ' + String(s % 60).padStart(2, '0') + ' 秒'
        : Math.floor(s / 3600) + ' 小时 ' + Math.floor((s % 3600) / 60) + ' 分 ' + String(s % 60).padStart(2, '0') + ' 秒';
  }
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
  function toast(message) {
    clearTimeout(toastTimer);
    $('toast').textContent = message;
    $('toast').hidden = false;
    toastTimer = setTimeout(() => ($('toast').hidden = true), 5200);
  }
  function fail(error) {
    return error?.message || String(error || '请求失败');
  }
  async function act(name, data) {
    if (!b) throw Error('宿主桥未加载，请从反重力重新打开调度台。');
    if (!connected) throw Error('面板已断开连接，请在重新连接后重试。');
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
      (dialog.open ? $('dialog-body') : document.body).append(n);
      n.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {}
      n.remove();
      return ok;
    }
  }
  function toggleDirectory(open) {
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
    if (tid) requestDetail(tid);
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
    const previousContext = state.currentKey;
    received = true;
    Object.assign(state, s);
    if (s.uiPrefs && JSON.stringify(s.uiPrefs) !== lastRemote) {
      lastRemote = JSON.stringify(s.uiPrefs);
      Object.assign(prefs, s.uiPrefs, patch);
    }
    // 服务端确认 stopRequested 后交回显示权；后续停止失败回滚时，按钮才能重新启用。
    for (const id of stopping) {
      const t = state.tasks.find((t) => t.id === id);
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
    render(true);
    if ((first || previousContext !== state.currentKey) && taskId && taskId !== state.detailTaskId) requestDetail(taskId);
  }
  function connection(on) {
    const becameReady = on && !connected;
    connected = !!on;
    renderConnection();
    renderCurrentConversation();
    renderSettings();
    if (!received) render();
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
    idle: ['已连接', 'online', 'Codex 待命'],
    connected: ['已连接', 'online', 'Codex 已连接'],
    connecting: ['连接中', 'connecting', '正在连接 Codex'],
    disconnected: ['Codex 离线', 'offline', 'Codex 离线'],
    error: ['Codex 异常', 'offline', 'Codex 异常'],
  };
  function renderConnection() {
    const [caption, style, description] = connected ?
      codexStates[state.connection?.codex?.status] || ['已连接', 'online', '面板桥接已连接'] :
      ['重连中', 'offline', '面板桥接已断开，正在重连'];
    const button = $('connection');
    button.className = 'connection ' + style;
    button.title = description;
    put(button, caption);
  }
  function render(fromSnapshot = false) {
    const p = state.currentParent?.id === parentId ? state.currentParent : state.parents.find((p) => p.id === parentId),
      t = state.tasks?.find((t) => t.id === taskId);
    renderCurrentConversation();
    renderTree();
    renderLimits();
    renderMain(p, t, fromSnapshot);
    renderComposer(t);
    renderConnection();
    renderSettings();
    tick();
  }
  function renderCurrentConversation() {
    const status = state.currentConversationStatus, p = state.currentParent;
    $('current-conversation').hidden = status == null;
    if (status == null) return;
    const hint = p ? [p.titleSource !== 'fallback' ? p.title : p.projectName !== '无项目' ? p.projectName : '',
      p.taskCount ? `${p.taskCount} 个任务` : '尚未有任务'].filter(Boolean).join(' · ') : {
      no_conversation: '先在这条对话里发送一条消息，再来派任务。',
      unverified: '正在等反重力确认当前对话。确认后就能派任务。',
      workspace_pending: '正在读取当前对话的工作目录。',
      subagent: '请回到父会话派任务。',
    }[status];
    put($('current-conversation-description'),hint);
    const action = $('dispatch-current');
    action.hidden = !p;
    action.disabled = !connected;
    put(action,p?.taskCount ? '在当前对话派任务' : '派发第一单');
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
  let savingPrefs = false;
  function savePrefsSoon() {
    clearTimeout(prefTimer);
    if (!connected || savingPrefs) return;
    prefTimer = setTimeout(async () => {
      const outgoing = patch;
      savingPrefs = true;
      try {
        await act('uiPrefs', outgoing);
        patch = Object.fromEntries(Object.entries(patch).filter(([key, value]) => outgoing[key] !== value));
      } catch (e) {
        toast('界面偏好尚未保存：' + fail(e));
        return;
      } finally {
        savingPrefs = false;
      }
      if (Object.keys(patch).length) savePrefsSoon();
    }, 220);
  }
  const stamp = (t) => date(t)?.getTime() || 0;
  const dayKey = (d) =>
    [
      d.getFullYear(),
      String(d.getMonth() + 1).padStart(2, '0'),
      String(d.getDate()).padStart(2, '0'),
    ].join('-');
  function relative(t) {
    if (!t) return '—';
    const d = new Date(t),
      minutes = Math.floor((Date.now() - t) / 60000);
    if (minutes < 1) return '刚刚';
    if (minutes < 60) return minutes + '分钟前';
    return dayKey(d) === dayKey(new Date()) ? '今天 ' + at(t) : dayKey(d).slice(5);
  }
  const active = ui.isActiveTask;
  const stopping = new Set();
  const taskState = (t) =>
    active(t) && (t.stopRequested || stopping.has(t.id))
      ? 'stopping'
      : t.status === 'waiting' && t.pending?.kind === 'approval'
        ? 'approval'
        : t.status;
  Object.assign(statuses, { stopping: '正在停止', approval: '待审批' });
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
      return status?.titleSyncOk === false ? status.lastError || '未能同步会话标题' :
        p && !res?.parents?.some((parent) => parent.id === p.id && parent.titleSource === 'antigravity') ?
          '尚未取得已命名标题，保留当前名称' : '标题同步检查已完成';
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
        { label: '派发新任务', action: () => dispatch(n.data) },
        { label: '复制会话定位词', action: locate(n.data) },
        { label: '同步会话标题', action: () => syncTitles(n.data) },
        { label: '管理协作资料', badge: contextCount(n.data), action: () => contextBoard(n.data) },
        { label: n.classList.contains('expanded') ? '折叠子任务' : '展开子任务', action: () => toggleBranch(kind, id) },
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
    const source = { antigravity: '反重力已同步', user_input: '首条输入', fallback: '会话 ID' };
    head.title = kind === 'parent' ?
      data.title + '\n' + (source[data.titleSource] || '会话名称') + ' · 定位词：' + (data.locateText || data.id) :
      data.path || data.title;
    head.setAttribute('aria-expanded', open);
    put(head.querySelector('.name'), data.title);
    put(head.querySelector('.count'), data.count);
    const meta = head.querySelector('.activity');
    put(meta, kind === 'parent' ? relative(data.time) : data.wait ? data.wait + ' 待办' : '');
    meta.classList.toggle('live', kind === 'project' && data.live);
    n.classList.toggle('expanded', open);
    fold(n.children[1], open);
  }
  function clearFilters() {
    $('search').value = '';
    changePrefs({ viewTab: 'all', dateFilter: 'all', dateFrom: '', dateTo: '' });
  }
  const sorting = createSelect('排序', {
    lastActivity: '最近活跃', createdAt: '创建时间', status: '待处理优先', oldestActivity: '最早活动',
  }, prefs.sortBy, (sortBy) => changePrefs({ sortBy }), 'sortBy', '排序');
  const dates = createSelect('日期筛选', {
    all: '全部日期', today: '今天', '7d': '近 7 天', '30d': '近 30 天', custom: '自定义',
  }, prefs.dateFilter, (dateFilter) => changePrefs({ dateFilter }), 'dateFilter', '日期');
  document.querySelector('.filter-selects').append(sorting.el, dates.el);

  function pageControls(container, hidden, expanded, moreLabel, increase, reset) {
    if (!container.firstChild) {
      container.append(btn('', 'page-more', () => container.increase()),
        btn('收起', 'page-less', () => container.reset()));
    }
    container.increase = increase;
    container.reset = reset;
    const [more, less] = container.children;
    put(more, moreLabel);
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
      a.title.localeCompare(b.title);
    for (const p of state.parents) {
      const { projectKey: id, projectName: title, projectRoot: root } = p;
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
        wait = all.filter((t) => t.status === 'waiting').length;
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
              (prefs.viewTab === 'active' ? active(t) : t.status === 'waiting')),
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
    put($('fold-all'), closed ? '全部展开' : '全部折叠');
    $('fold-all').onclick = () =>
      changeFold({ collapsedProjects: closed ? [] : ids, collapsedParents: closed ? [] : parents });
    $('clear-q').hidden = !q;
    put($('parent-count'), state.parents.length + ' 个会话');
    put($('todo'), state.tasks.filter((t) => t.status === 'waiting').length);
    sorting.setValue(prefs.sortBy);
    dates.setValue(prefs.dateFilter);
    for (const id of ['dateFrom', 'dateTo'])
      if ($(id).value !== prefs[id]) $(id).value = prefs[id];
    fold($('range'), prefs.dateFilter === 'custom');
    [...document.querySelectorAll('[data-tab]')].forEach((n, i) => {
      const yes = n.dataset.tab === prefs.viewTab;
      n.setAttribute('aria-pressed', yes);
      if (yes) n.parentNode.style.setProperty('--index', i);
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
          p.kids.some(ui.isLiveTask);
        const page = ui.clipPinned(g.parents.sort(compare), max, pin, true);
        const base = ui.clipPinned(g.parents, prefs.projectPageSize, pin, true);
        pageControls(n.pager, page.hidden, !!max && extra > 0 && base.hidden > 0,
          '显示更多（还有 ' + page.hidden + ' 个会话）',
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
            const pinTask = (t) => t.id === taskId || active(t);
            const page = ui.clipPinned(tasks, unpaged ? 0 : 6 + extraTasks, pinTask);
            pageControls(pn.pager, page.hidden, !unpaged && extraTasks > 0 &&
              ui.clipPinned(tasks, 6, pinTask).hidden > 0,
              '显示更多任务（还有 ' + page.hidden + ' 个）',
              () => { taskMore.set(p.id, page.visible.length + 10 - 6); renderTree(); },
              () => { taskMore.delete(p.id); renderTree(); });
            reconcile(
              pn.items,
              page.visible,
              (t) => t.id,
              (t) => {
                const b = btn('', 'task-row', () => choose(b.task.parentId, b.task.id));
                b.append(el('strong'), el('span'), el('small'), el('time'));
                menu.bind(b, () => {
                  const task = b.task;
                  return [
                    { label: '查看任务详情', action: () => choose(task.parentId, task.id) },
                    { label: '复制任务 ID', action: async () => toast(await copy(task.id) ? '任务 ID 已复制' : '未能复制任务 ID') },
                    ...(active(task) ? [{ label: '停止任务', danger: true, action: () => askCancel(task) }] : []),
                  ];
                });
                return b;
              },
              (b, t) => {
                b.task = t;
                const [name, tag, summary, time] = b.children;
                put(name, t.title || t.prompt || t.id);
                put(summary, t.summary || t.prompt || '');
                summary.hidden = !summary.textContent;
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
    const k = state.parents.length ? 'filtered' : inConversation ? 'no-history' : received ? 'new' : 'load';
    if (empty.dataset.mode !== k) {
      empty.dataset.mode = k;
      if (k === 'filtered')
        empty.replaceChildren(
          el('h2', '', '没有匹配的会话'),
          btn('清除筛选', 'outline', clearFilters),
        );
      else if (k === 'no-history') empty.replaceChildren(el('p', 'hint', '已派任务或有协作资料的会话会出现在这里。'));
      else empty.replaceChildren(welcome());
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
        ['fiveHour', '5h'],
        ['weekly', '周'],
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
          if (!detail) label.append(el('span'), el('span', 'meter-remain', ' 剩'));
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
          if (detail) put(label, key === 'weekly' ? '7 天周额度' : '5 小时额度');
          else put(label.firstChild, name);
          put(num, (detail ? '剩余 ' : '') + (v == null ? '—' : v + '%'));
          bar.hidden = v == null;
          bar.firstChild.style.transform = 'scaleX(' + Math.max(0, Math.min(1, v / 100)) + ')';
          put(
            health,
            detail ? { good: '充足', low: '偏低', critical: '紧张', unknown: '未提供' }[level] : '',
          );
          const d = date(w.resetsAt),
            m = d ? Math.max(0, Math.ceil((d - Date.now()) / 60000)) : 0;
          put(
            reset,
            detail && d
              ? (m >= 1440
                  ? Math.floor(m / 1440) + '天 ' + Math.floor((m % 1440) / 60) + '小时'
                  : m >= 60
                    ? Math.floor(m / 60) + '小时 ' + (m % 60) + '分钟'
                    : m + '分钟') +
                  '后重置 · ' +
                  d.toLocaleString('zh-CN')
              : '',
          );
        },
      );
      area.dataset.empty = windows.length
        ? ''
        : l.status === 'error'
          ? '额度暂不可用'
          : l.status === 'ready'
            ? '暂无额度信息'
            : '额度获取中';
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
          ? '仅返回 7 天周窗口，无 5 小时独立限额。'
          : '本次服务端仅返回周额度，未返回 5 小时窗口。'
        : '',
    );
    $('quota-note').hidden = !weeklyOnly;
    put(
      $('credits'),
      l.resetCreditsCount > 0 ? '含 ' + l.resetCreditsCount + ' 次免费额度重置权益' : '',
    );
    $('quota-foot').hidden = !weeklyOnly && !(l.resetCreditsCount > 0);
    put(
      $('quota-at'),
      (l.status === 'error' ? '刷新失败 · ' : '') +
        (l.updatedAt ? '更新于 ' + at(l.updatedAt) : ''),
    );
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
        received ? '从反重力派出第一个任务' : connected ? '正在读取会话' : '正在连接调度台',
      ),
      el(
        'p',
        '',
        received
          ? '在反重力的对话里说明要交给 Codex 的工作。派发后，这里会显示任务进度、工具调用和回复。'
          : connected
            ? '面板会显示当前会话及已保存的历史。'
            : '如果长时间未连接，在反重力的工具列表中检查 agy召唤符 是否已启用。',
      ),
    );
    if (received)
      n.append(
        btn(
          '复制示例指令',
          'outline',
          async () => {
            const sample =
              '使用 agy召唤符 把这个任务派给 Codex：只读分析当前项目，并用三句话说明它的用途。';
            if (await copy(sample)) toast('已复制，可粘贴到反重力对话');
            else showText('示例指令', sample);
          },
          'copy',
        ),
      );
    return n;
  }
  function section(title, count) {
    const n = el('div', 'section-title');
    n.append(el('h2', '', title));
    if (count != null) n.append(el('span', 'counter', count));
    return n;
  }
  function locate(p) {
    return async () => {
      const term = p?.locateText || p?.id;
      toast((await copy(term)) ? '定位词已复制，在反重力按 Ctrl+K 粘贴' : '未能复制定位词');
    };
  }
  // 简单富文本只解析排版，不解释模型输出的 HTML、图片或可执行的链接。
  function inline(n, str) {
    for (const part of str.split(/(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*)/g)) {
      const tag =
        part.startsWith('\x60') && part.endsWith('\x60') && part.length > 2
          ? 'code'
          : part.startsWith('**') && part.endsWith('**') && part.length > 4
            ? 'strong'
            : '';
      n.append(
        tag
          ? el(tag, '', part.slice(tag === 'code' ? 1 : 2, tag === 'code' ? -1 : -2))
          : el('span', '', part),
      );
    }
  }

  // Markdown 只产生受控元素。原始 HTML、地址和脚本都作为普通文字显示。
  function prose(value) {
    const box = el('div', 'prose'),
      lines = String(value ?? '').split(/\r?\n/);
    const cells = (s) =>
      s
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((v) => v.trim());
    let para = [],
      list = null;
    const flush = () => {
      if (para.length) {
        const p = el('p');
        inline(p, para.join('\n'));
        box.append(p);
        para = [];
      }
    };
    for (let i = 0; i < lines.length; i++) {
      const s = lines[i],
        h = s.match(/^(#{1,6})\s+(.+)/),
        li = s.match(/^\s*([-*]|\d+\.)\s+(.+)/);
      if (/^\s*\x60{3}/.test(s)) {
        flush();
        list = null;
        const code = [];
        while (++i < lines.length && !/^\s*\x60{3}/.test(lines[i])) code.push(lines[i]);
        const raw = code.join('\n'),
          section = el('div', 'code-block');
        section.append(
          btn('复制代码', '', async () => toast((await copy(raw)) ? '代码已复制' : '未能复制代码')),
          el('pre', '', raw),
        );
        box.append(section);
      } else if (
        s.includes('|') &&
        lines[i + 1]?.includes('-') &&
        cells(lines[i + 1]).every((c) => /^:?-{3,}:?$/.test(c))
      ) {
        flush();
        list = null;
        const wrap = el('div', 'table-scroll'),
          table = el('table');
        const row = (s, tag) => {
          const tr = el('tr');
          for (const v of cells(s)) {
            const c = el(tag);
            inline(c, v);
            tr.append(c);
          }
          table.append(tr);
        };
        row(s, 'th');
        i++;
        while (lines[i + 1]?.includes('|')) row(lines[++i], 'td');
        wrap.append(table);
        box.append(wrap);
      } else if (li) {
        flush();
        const tag = /\d/.test(li[1]) ? 'ol' : 'ul';
        if (list?.localName !== tag) {
          list = el(tag);
          box.append(list);
        }
        const n = el('li');
        inline(n, li[2]);
        list.append(n);
      } else if (h || /^>\s?/.test(s)) {
        flush();
        list = null;
        const n = el(h ? 'h' + Math.max(2, Math.min(4, h[1].length)) : 'blockquote');
        inline(n, h ? h[2] : s.replace(/^>\s?/, ''));
        box.append(n);
      } else if (!s.trim()) {
        flush();
        list = null;
      } else {
        list = null;
        para.push(s);
      }
    }
    flush();
    return box;
  }
  // 工具摘要只是阅读提示，不解析或执行命令。完整原文始终留给展开区和复制按钮。
  function summarizeToolTitle(rawTitle) {
    const title = String(rawTitle ?? '').trim();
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
      ((marker ? basename + ' · ' : '') + first).replace(/\s+/g, ' ').trim() || '工具调用';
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
      '复制',
      'event-copy',
      async () => {
        toast((await copy(read())) ? label + '已复制' : '未能复制' + label);
      },
      'copy',
    );
    button.setAttribute('aria-label', '复制' + label);
    return button;
  }
  // 每块都拥有独立的滚动区和复制入口。读取当前 DOM 文本，避免复制到旧快照。
  function toolBlock(name, cls) {
    const block = el('section', 'tool-block'),
      bar = el('div', 'block-head'),
      pre = el('pre', 'raw ' + cls);
    const copy = copyButton(name, () => pre.textContent);
    pre.tabIndex = 0;
    pre.setAttribute('aria-label', name);
    bar.append(el('strong', '', name), copy);
    block.append(bar, pre);
    return { block, pre, copy };
  }
  function buildTool(body, head, key) {
    const panel = el('div', 'fold'),
      wrap = el('div', 'fold-inner');
    const command = toolBlock('完整命令', 'command-text'),
      output = toolBlock('输出结果', 'output-text');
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
  // 超过三行或 120 字符才折叠；短文本在窄栏自动折成四行时也应出现开关。
  // 宽度变化后统一批量测量，不在每一个流式快照里强制读取布局。
  let promptMeasureFrame = 0;
  function measurePromptsSoon() {
    if (promptMeasureFrame) return;
    promptMeasureFrame = requestAnimationFrame(() => {
      promptMeasureFrame = 0;
      const checks = [...document.querySelectorAll('.prompt-scroll[data-short]')].map((node) => [
        node,
        node.clientWidth > 0 &&
          node.firstChild.getBoundingClientRect().height >
            parseFloat(getComputedStyle(node).lineHeight) * 3 + 1,
      ]);
      for (const [node, long] of checks) node.setLong(long);
    });
  }
  function buildPrompt(body, head, key) {
    const area = el('div', 'prompt-scroll'),
      text = el('div', 'prompt-text');
    area.id = 'event-region-' + ++eventRegionId;
    area.setAttribute('aria-label', '任务说明正文');
    area.append(text);
    head.append(copyButton('任务说明', () => text.textContent));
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
    body.append(area, toggle);
    function show(long) {
      const open = long && promptOpen.has(key);
      body.classList.toggle('foldable', long);
      body.classList.toggle('reading', open);
      toggle.hidden = !long;
      toggle.setAttribute('aria-expanded', open);
      put(caption, open ? '收起' : '展开');
      if (open) area.tabIndex = 0;
      else area.removeAttribute('tabindex');
    }
    area.setLong = show;
    let lastText;
    return (e, raw) => {
      // 任务说明、继续任务和人工答复保留各自事件标题；复制总是包含整段原文。
      put(
        head.querySelector('strong'),
        e.title && e.title !== '任务说明' ? '任务说明 · ' + e.title : '任务说明',
      );
      if (raw === lastText) return;
      streamText(text, raw);
      lastText = raw;
      const long = raw.length > 120 || raw.split(/\r\n?|\n/, 4).length > 3;
      area.toggleAttribute('data-short', !long);
      show(long);
      if (!long) measurePromptsSoon();
    };
  }
  // 一个 taskId 下事件 ID 唯一。输出追加时沿用原 Text 节点，浏览器选区不会因替换 pre 而消失。
  function makeEvent(e) {
    const tool = e.kind === 'tool',
      row = el('li', 'event kind-' + (Object.hasOwn(kinds, e.kind) ? e.kind : 'progress'));
    const glyph = el('span', 'glyph'),
      body = el('div', 'event-body'),
      head = el(tool ? 'button' : 'div', 'event-title');
    glyph.append(ico(Object.hasOwn(kinds, e.kind) ? e.kind : 'progress'));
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
    return row;
  }
  function paintEvent(n, e) {
    const body = n.lastChild,
      head = body.firstChild;
    if (!n.paintBody)
      put(
        head.querySelector('strong'),
        e.kind === 'message' ? 'Codex 回复' : e.title || kinds[e.kind],
      );
    n.event = e;
    n.clock = head.querySelector('time');
    if (e.kind === 'tool') {
      const { live } = ui.eventClock(e, $('content').task);
      put(head.querySelector('small'), live ? '执行中' :
        ui.isRunningEvent(e) ? '已结束' :
          statuses[e.status] || { done: '已完成', success: '成功', declined: '已拒绝' }[e.status] || e.status || '');
    }
    paintEventTime(n);
    const raw = String(e.text ?? '');
    if (n.paintBody) n.paintBody(e, raw);
    else if (n.raw !== raw) {
      const p = prose(raw);
      if (body.children[1]) body.children[1].replaceWith(p);
      else body.append(p);
      n.raw = raw;
    }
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
    const { current, completed, tools, thoughts, elapsed } =
      ui.stepStats(row.steps, t, now);
    row.toggleAttribute('data-live', !!current);
    const mix = [tools && tools + ' 次命令', thoughts && thoughts + ' 次思考摘要'].filter(Boolean).join(' · ');
    const caption = current ?
      '正在执行：' + (current.kind === 'tool' ? summarizeToolTitle(current.title) : current.title || '思考摘要') :
      '已执行 ' + row.steps.length + ' 项操作（' + mix + '）';
    const stat = current ? '（已完成 ' + completed + ' 项 · ' + dur(elapsed) + '）' : ' · ' + dur(elapsed);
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
    if (row.painted) paintStepChildren(row);
  }

  // 不因正文太短或脚本滚到末尾就开始跟随；必须收到用户主动滚动的意图。
  const bottomGap = (c) => c.scrollHeight - c.scrollTop - c.clientHeight;
  function syncBottom() {
    const c = $('content');
    $('bottom').hidden = !taskId || !c.clientHeight || bottomGap(c) < 65;
  }
  function renderMain(p, t, fromSnapshot = false) {
    const c = $('content'),
      key = t ? 'task:' + t.id : 'idle:' + received + ':' + !!p,
      changed = key !== view;
    c.task = t;
    if (changed) {
      view = key;
      followLive = false;
      if (!t) {
        c.replaceChildren(
          el(
            'p',
            'aside-msg',
            p ? '从目录选择一个子任务，或在会话下派发任务。' : '任务详情将在这里显示。',
          ),
        );
        $('task-actions').replaceChildren();
        put($('crumb-text'), '工作台');
        syncBottom();
        return;
      }
      const inner = el('div', 'inner'),
        head = el('section', 'detail-head'),
        meta = el('div', 'meta'),
        run = el('details', 'runtime');
      const elapsed = el('span');
      elapsed.id = 'elapsed';
      const board = btn('协作资料', 'context-tag context-board-btn', () => {
        const parent = state.parents.find((p) => p.id === $('content').task?.parentId);
        if (parent) contextBoard(parent);
      });
      board.id = 'context-board-btn';
      meta.append(el('span', 'status-tag'), elapsed, board);
      const disclosure = el('summary', '', '运行信息');
      disclosure.prepend(ico('go'));
      run.append(disclosure, el('div', 'context'));
      const collaboration = el('div', 'task-context-tags');
      collaboration.id = 'task-context-tags';
      head.append(el('h1'), meta, run, collaboration);
      head.id = 'task-head';
      const pending = el('div');
      pending.id = 'pending-slot';
      const result = el('div', 'result-preview');
      result.id = 'result';
      result.append(el('h2', '', '任务摘要'), el('p'));
      const list = el('ol', 'timeline');
      list.id = 'timeline';
      const empty = el('p', 'aside-msg');
      empty.id = 'event-empty';
      head.append(result);
      inner.append(head, pending, section('执行时间线'), list, empty);
      c.replaceChildren(inner);
      const stop = btn('停止', 'danger', () => askCancel(state.tasks.find((x) => x.id === taskId)));
      stop.id = 'stop-task';
      $('task-actions').replaceChildren(
        btn('复制定位词', '', locate(p)),
        stop,
        btn('+ 同会话派发', '', () => dispatch(p)),
      );
    }
    if (!t) return;
    const near = bottomGap(c) < 65,
      old = c.scrollTop;
    put($('crumb-text'), p?.title || '会话详情');
    const head = $('task-head'),
      tag = head.querySelector('.status-tag'),
      st = taskState(t);
    put(head.firstChild, t.title || t.prompt || t.id);
    put(tag, statuses[st] || st);
    tag.className = 'status-tag state-' + st;
    const stop = $('stop-task');
    stop.hidden = !active(t);
    stop.disabled = st === 'stopping';
    put(stop, stop.disabled ? '正在停止…' : '停止');
    const context = head.querySelector('.context'),
      ctx = [
        t.actualModel || t.model,
        efforts[t.effort] || t.effort,
        permissions[t.permission] || t.permission,
        t.context?.used,
        t.context?.limit,
      ];
    if (context.dataset.key !== JSON.stringify(ctx)) {
      context.dataset.key = JSON.stringify(ctx);
      context.replaceChildren(
        el('span', '', ctx.slice(0, 3).filter(Boolean).join(' · ') || '尚无运行参数'),
      );
      if (Number.isFinite(ctx[3])) {
        context.append(
          el(
            'span',
            '',
            '上下文 ' +
              mono.format(ctx[3]) +
              ' / ' +
              (Number.isFinite(ctx[4]) ? mono.format(ctx[4]) : '—') +
              ' tokens',
          ),
        );
        if (ctx[4] > 0) {
          const bar = el('progress');
          bar.max = ctx[4];
          bar.value = ctx[3];
          bar.setAttribute('aria-label', '上下文占用');
          context.append(bar);
        }
      }
    }
    const summary =
      t.summary ||
      (!active(t) &&
        t.events
          ?.findLast((e) => e.kind === 'message')
          ?.text?.replace(/\s+/g, ' ')
          .slice(0, 140));
    $('result').hidden = !summary || active(t);
    put($('result').lastChild, summary || '');
    paintContextTags(p, t);
    const events = t.events || [],
      log = $('timeline');
    $('event-empty').hidden = events.length > 0;
    put(
      $('event-empty'),
      !t.events
        ? '正在读取执行记录…'
        : t.status === 'queued'
          ? '任务已进入队列。'
          : '等待执行记录。',
    );
    const page = ui.pageTimeline(ui.groupTimeline(events), eventMax);
    const pageEntry = { key: 'pager', pager: true };
    reconcile(log, [...page.before, ...(page.hidden ? [pageEntry] : []), ...page.after],
      (entry) => entry.key,
      (entry) => {
        if (entry.steps) return makeStepGroup(entry);
        if (!entry.pager) return makeEvent(entry.event);
        const row = el('li', 'timeline-pager');
        const older = btn('加载更早记录', 'load', () => {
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
  function openDialog(title, body) {
    ui.closePopup();
    importFocus = document.activeElement;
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
      row.append(el('summary', '', '会话 ID'), el('code', 'workdir', id));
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
  // 新任务和偏好设置复用同一组字段；空模型/空强度交给 Codex 默认配置决定。
  function config(form, initial, defaults, onEdit) {
    const permissionHints = {
      'read-only': '只读取项目，适合分析和审阅。',
      'workspace-write': '可修改工作区；超出范围的操作可能需要你确认。',
      'danger-full-access': '可在本机读取、修改文件并执行命令。只对你信任的任务使用。',
    };
    const model = createSelect(defaults ? '默认模型' : '模型', [], initial.model, () => {
        const previous = effort.value;
        updateEff(previous, false);
        onEdit?.('model', ...(effort.value !== previous ? ['effort'] : []));
      }),
      effort = createSelect('推理强度', [], initial.effort, () => onEdit?.('effort')),
      help = el('p', 'permission-note'),
      permission = createSelect('访问权限', Object.entries(permissions).map(([value, label]) =>
        ({ value, label, hint: permissionHints[value] })), initial.permission,
        (value) => { put(help, permissionHints[value]); onEdit?.('permission'); }),
      row = el('div', 'fields-row');
    let modelSignature, effortSignature;
    function updateEff(wanted, preserveUnknown) {
      const opts = state.models?.find((m) => m.id === model.value)?.efforts || Object.keys(efforts);
      const choices = [{ value: '', label: '模型默认' }, ...opts.map((e) => ({
        value: val(e), label: efforts[val(e)] || label(e), hint: val(e),
      }))];
      if (wanted && !choices.some((e) => e.value === wanted)) {
        if (preserveUnknown) choices.push({ value: wanted, label: wanted + '（已设置）' });
        else wanted = '';
      }
      const signature = JSON.stringify(choices);
      if (signature !== effortSignature) {
        effortSignature = signature;
        effort.setOptions(choices, wanted);
      } else effort.setValue(wanted);
    }
    const read = () => ({ model: model.value, effort: effort.value, permission: permission.value });
    function paint(values) {
      const choices = [{ value: '', label: 'Codex 默认模型' }, ...state.models.map((m) => ({
        value: m.id, label: m.name || m.id, hint: m.id !== m.name ? m.id : '',
      }))];
      if (values.model && !choices.some((o) => o.value === values.model))
        choices.push({ value: values.model, label: values.model + '（已设置）' });
      const signature = JSON.stringify(choices);
      if (signature !== modelSignature) {
        modelSignature = signature;
        model.setOptions(choices, values.model);
      } else model.setValue(values.model);
      updateEff(values.effort, true);
      permission.setValue(values.permission);
      put(help, permissionHints[permission.value]);
    }
    paint(initial);
    row.append(field(defaults ? '默认模型' : '模型', model.el), field('推理强度', effort.el));
    form.append(row, field('访问权限', permission.el), help);
    return { paint, read };
  }
  function submitForm(form, caption, perform, { modal = null, cancel } = {}) {
    const actions = el('div', 'form-actions'),
      ok = el('button', 'primary', caption);
    ok.type = 'submit';
    if (modal || cancel) actions.append(btn('返回', 'bare', cancel || (() => modal.close())));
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
      ok.textContent = '提交中…';
      err.textContent = '';
      try {
        await perform();
        if (modal?.open) modal.close();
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
    confirmation.showModal();
  }
  const settingsView = $('settings-view'), settingsContent = $('settings-content'),
    settingsNav = settingsView.querySelector('[role="tablist"]');
  const settingsTabs = [
    ['codex', 'Codex', codexPanel], ['connection', '连接与诊断', connectionPanel],
    ['interface', '界面与目录', interfacePanel], ['collaboration', '协作与关于', collaborationPanel],
  ];
  let settingsFocus;
  const tabPanels = new Map();
  // 四个 tabpanel 先占好位置，aria-controls 永远有目标；只有内容按需初始化。
  for (const [i, [id, title, build]] of settingsTabs.entries()) {
    const tab = btn(title, '', () => selectSettingsTab(id)), panel = el('div', 'settings-panel');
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
  function selectSettingsTab(id) {
    ui.closePopup(false);
    if (prefs.settingsTab !== id) changePrefs({ settingsTab: id });
    else renderSettings();
  }
  function openSettings(id, opener) {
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
    document.documentElement.dataset.fontScale = prefs.fontScale;
    if (settingsView.hidden) return;
    const activeTab = settingsTab();
    for (const [i, [id]] of settingsTabs.entries()) {
      const tab = $('tab-' + id), selected = id === activeTab;
      tab.setAttribute('aria-selected', selected);
      tab.tabIndex = selected ? 0 : -1;
      if (selected) settingsNav.style.setProperty('--index', i);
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
  function codexPanel(root) {
    const form = el('form'), editable = el('fieldset', 'settings-fields'), dirty = new Set(),
      defaults = settingGroup('派发默认值', '新任务默认采用这些设置，派发时可单独调整。'),
      current = () => ({ model: '', effort: '', permission: 'danger-full-access',
        maxConcurrent: 3, defaultWaitCapSec: 600, ...state.settings }),
      s = current(), fields = config(defaults, s, true, track),
      concurrency = numberInput(1, 12, s.maxConcurrent),
      wait = numberInput(60, 1800, s.defaultWaitCapSec),
      limits = settingGroup('调度与等待', '降低并发上限不会中断已运行的任务。'),
      row = el('div', 'fields-row'), presets = el('div', 'wait-presets'),
      details = el('details', 'disclosure capability-list'), inventory = el('ul', 'inventory');
    const read = () => ({ ...fields.read(), maxConcurrent: concurrency.valueAsNumber, defaultWaitCapSec: wait.valueAsNumber });
    // 脏字段属于本次编辑，其余字段归快照；失败不清草稿，也不提交其他面板刚改的值。
    function track(...keys) {
      const values = read(), remote = current();
      for (const key of keys) {
        if (Object.is(values[key], remote[key])) dirty.delete(key);
        else dirty.add(key);
      }
    }
    row.append(field('同时运行任务数', concurrency), field('默认等待检查上限（秒）', wait));
    const paintPresets = () => {
      for (const n of presets.children) n.setAttribute('aria-pressed', Number(n.dataset.seconds) === wait.valueAsNumber);
    };
    for (const minutes of [5, 10, 15, 30]) {
      const button = btn(minutes + ' 分', '', () => {
        wait.value = minutes * 60;
        track('defaultWaitCapSec');
        paintPresets();
      });
      button.dataset.seconds = minutes * 60;
      presets.append(button);
    }
    wait.oninput = () => { track('defaultWaitCapSec'); paintPresets(); };
    concurrency.oninput = () => track('maxConcurrent');
    limits.append(row, presets, el('p', 'hint', '超过此时间会先返回检查结果，Codex 仍可继续执行。'));
    editable.append(defaults, limits);
    form.append(editable);
    submitForm(form, '保存设置', async () => {
      const values = read(), remote = current();
      const keys = [...dirty].filter((key) => !Object.is(values[key], remote[key]));
      if (!keys.length) { dirty.clear(); toast('没有需要保存的更改'); return; }
      ui.closePopup(false);
      editable.disabled = true;
      try {
        const saved = await act('settings', Object.fromEntries(keys.map((key) => [key, values[key]])));
        for (const key of keys) state.settings[key] = saved[key];
        dirty.clear();
        renderSettings();
        toast('已保存调度设置');
      } finally { editable.disabled = false; }
    });
    details.append(el('summary', '', 'Codex 能力清单'), inventory);
    root.append(form, details);
    let previous;
    return () => {
      const values = read(), remote = current();
      const value = (key) => dirty.has(key) ? values[key] : remote[key];
      fields.paint({ model: value('model'), effort: value('effort'), permission: value('permission') });
      if (!dirty.has('maxConcurrent') && concurrency.valueAsNumber !== remote.maxConcurrent) concurrency.value = remote.maxConcurrent;
      if (!dirty.has('defaultWaitCapSec') && wait.valueAsNumber !== remote.defaultWaitCapSec) wait.value = remote.defaultWaitCapSec;
      paintPresets();
      const caps = state.capabilities || {}, key = JSON.stringify(caps);
      if (key === previous) return;
      previous = key;
      const items = [['skills', '技能'], ['plugins', '插件'], ['tools', 'MCP 工具']].map(([id, title]) => {
        const group = el('details'), li = el('li'), values = caps[id] || [];
        group.append(el('summary', '', title + ' · ' + values.length),
          el('p', '', values.length ? values.map(label).join('、') : '尚未列出'));
        li.append(group);
        return li;
      });
      for (const [id, msg] of Object.entries(caps.errors || {})) items.push(el('li', 'error', id + '：' + msg));
      inventory.replaceChildren(...items);
    };
  }
  function dateTime(ms) {
    return date(ms)?.toLocaleString('zh-CN') || '—';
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
        for (const [key, value] of Object.entries(values)) put(fields[key], value ?? '—');
      };
    };
    const bridge = card('面板桥接', [['state', '状态'], ['mode', '宿主模式']]);
    const daemon = card('本机调度器', [['state', '状态'], ['pid', '进程 PID'], ['uptime', '运行时长'], ['version', '版本']]);
    const codex = card('Codex 服务', [['state', '状态'], ['binary', '二进制路径'], ['kind', '类型'],
      ['retries', '重连次数'], ['error', '最近错误'], ['sandbox', '沙箱提示']]);
    const titles = card('反重力标题同步', [['endpoint', '端点发现'], ['state', '同步状态'],
      ['last', '最近同步'], ['error', '错误信息']]);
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
      return operation + '：' + (service.lastError || codexStates[service.status]?.[2] || '未取得 Codex 状态');
    };
    const connect = operation('立即重连 Codex', 'reconnectCodex', (connection) => {
      consume({ connection });
      return codexFeedback(connection, 'Codex 已连接', '重连结果');
    });
    const health = operation('健康检测', 'healthCheck', (snapshot) => {
      consume(snapshot);
      return codexFeedback(snapshot.connection, '健康检测：Codex 已连接', '健康检测结果');
    });
    const quota = operation('刷新额度', 'refreshLimits', (limits) => {
      consume({ limits });
      return limits.status === 'ready' ? '额度已刷新' : '额度未刷新：' + (limits.error || '未取得最新额度');
    });
    const reconnectBridge = btn('重新连接面板', '', async () => {
      reconnectBridge.disabled = true;
      try {
        await b.reconnect();
        toast(connected ? '面板已重新连接' : '面板仍未连接，将继续自动重试');
      } catch (e) { toast(fail(e)); }
      finally { reconnectBridge.disabled = false; }
    });
    actions.append(connect, health, quota, btn('同步全部标题', '', () => syncTitles()), reconnectBridge);
    restart.append(el('p', 'hint', '普通重连优先保留正在运行的任务。'),
      btn('强制重启 Codex', 'danger', () => confirmAction('强制重启 Codex？',
        '这会中断正在运行或等待回复的轮次，不会自动重放。已排队的任务将在握手完成后继续调度。',
        '确认强制重启', async () => {
          const connection = await act('reconnectCodex', { force: true });
          consume({ connection });
          toast(codexFeedback(connection, '已重启 Codex', '重启结果'));
        })));
    root.append(cards, actions, restart);
    return () => {
      const c = state.connection || {}, d = c.daemon, service = c.codex, title = c.antigravity;
      const mode = String(b?.mode || '').toLowerCase();
      bridge({ state: connected ? '已连接' : '重连中', mode: mode.includes('sidecar') ? 'Sidecar' :
        mode.includes('mcp') ? 'MCP App' : '未上报' });
      daemon({ state: d?.ok ? (connected ? '正常' : '上次正常') : '未取得状态', pid: d?.pid,
        uptime: d?.startedAt ? dur(Math.max(0, Date.now() - d.startedAt)) : '—', version: d?.version });
      codex({ state: service ? codexStates[service.status]?.[2] : '未取得状态',
        binary: service?.binaryPath, kind: { store: 'Windows 商店版', standalone: '独立发行版', custom: '自定义路径' }[service?.binaryKind],
        retries: service?.reconnectCount, error: service?.lastError ?
          [service.lastError, service.lastErrorAt && dateTime(service.lastErrorAt)].filter(Boolean).join(' · ') : '无',
        sandbox: service?.sandboxWarning || state.capabilities?.sandboxNotice ||
          (service?.binaryKind === 'store' ? 'Windows 商店版受应用沙箱限制；若本机访问受阻，可改用独立发行版。' : '—') });
      titles({ endpoint: title?.endpointReady ? '已发现' : title ? '未发现' : '未检查',
        state: title?.titleSyncOk == null ? '尚未尝试' : title.titleSyncOk ? '可用' : '失败',
        last: dateTime(title?.lastSyncedAt), error: title?.lastError || '无' });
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
    const directory = settingGroup('目录与时间线'),
      appearance = settingGroup('阅读外观', '更改会立即应用到整个面板。');
    const rows = [
      [directory, 'projectPageSize', '每项目默认显示会话数', { 5: '5 个', 10: '10 个', 20: '20 个', 0: '全部' }, Number],
      [appearance, 'density', '界面密度', { comfortable: '标准', compact: '紧凑' }, String],
      [appearance, 'fontScale', '字号缩放', { sm: '小', md: '标准', lg: '大' }, String],
    ].map(([group, key, title, options, convert]) => {
      const control = createSelect(title, options, prefs[key], (v) => {
        if (key === 'projectPageSize') projectMore.clear();
        changePrefs({ [key]: convert(v) });
      });
      group.append(field(title, control.el));
      return [key, control];
    });
    const foldSteps = ui.createToggleSwitch('默认折叠过程步骤', prefs.collapseSteps,
      (collapseSteps) => changePrefs({ collapseSteps }));
    directory.append(switchRow('默认折叠过程步骤', '把连续命令和思考摘要合并成一行。', foldSteps.el));
    root.append(directory, appearance);
    return () => {
      rows.forEach(([key, control]) => control.setValue(prefs[key]));
      foldSteps.setChecked(prefs.collapseSteps);
    };
  }
  // 更新状态独立于调度快照：后台只读缓存，手动请求期间不让迟到的缓存覆盖用户操作。
  const panelMeta = window.__SUMMON_PANEL_META__;
  const updateButton = $('update-notice'), noticeIcon = ico('update');
  updateButton.prepend(noticeIcon);
  let updateView = { status: 'not_checked' }, updateFeedback = '', updateOperation = '',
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
    updateFeedback = '';
    paintUpdate();
    try {
      const result = await act(name, candidate ? { commit: candidate.commit } : {});
      // 任务忙或安装失败时，后端仍保留原候选；让用户可以原地重试。
      if (result.status === 'busy' ||
        (candidate && result.status === 'error' && result.candidate?.commit === candidate.commit)) {
        updateFeedback = result.message || ui.updateLabels[result.status];
      } else updateView = result;
    } catch (e) {
      updateFeedback = (candidate ? '未能安装更新：' : '未能检查更新：') + fail(e);
    } finally {
      updateOperation = '';
      paintUpdate();
    }
  }
  function aboutLink(text, url) {
    const link = el('a', 'about-link', text);
    Object.assign(link, { href: url, target: '_blank', rel: 'noopener noreferrer' });
    link.append(ico('send'));
    if (b?.openLink) link.addEventListener('click', async (e) => {
      e.preventDefault();
      const { opened } = await b.openLink(url);
      if (!opened) toast(await copy(url) ? '链接已复制，可在浏览器中粘贴打开' : '无法复制，请右键链接复制地址');
    });
    return link;
  }
  function aboutPanel() {
    const about = el('section', 'about-intro'), brand = el('div', 'about-brand'),
      identity = el('div', 'release-identity'), links = el('div', 'about-links');
    about.setAttribute('aria-label', '关于 agy召唤符');
    const commit = panelMeta?.commit;
    if (panelMeta?.version) identity.append(el('span', 'release-version', 'v' + panelMeta.version));
    if (commit) identity.append(el('code', 'release-commit', commit.slice(0, 8)));
    brand.append(el('h2', '', 'agy召唤符'), identity);
    links.append(aboutLink('朝禊ASOGI', 'https://space.bilibili.com/315312'),
      aboutLink('GitHub 仓库', 'https://github.com/AsaMisogi/antigravity-summon-hud'));
    about.append(brand, el('p', 'about-tagline', '以此符召唤来自codex的灵体们，为你而战'), links);
    return about;
  }
  function updatePanel() {
    const card = settingGroup('版本与更新'), header = el('div', 'update-header'),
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
    const check = btn('检查更新', '', () => runUpdate('checkUpdate'));
    const install = btn('立即增量更新', 'primary', () => runUpdate('applyUpdate', updateView.candidate));
    revision.append(version, commit);
    details.append(revision, title, install);
    checked.append('上次检查：', stamp);
    copy.append(card.firstChild, message, checked);
    header.append(copy, check);
    card.append(header, details, feedback);
    return { card, paint() {
      const { status, candidate, checkedAt, message: explanation } = updateView;
      const checking = updateOperation === 'checkUpdate', installing = updateOperation === 'applyUpdate';
      const label = checking ? '正在检查 Git 仓库…' : installing ? ui.updateLabels.updating :
        ['error', 'busy'].includes(status) && explanation ? explanation : ui.updateLabels[status];
      put(message, label);
      if (checkedAt) stamp.dateTime = checkedAt;
      else stamp.removeAttribute('datetime');
      put(stamp, checkedAt ? dateTime(checkedAt) : '尚无记录');
      const disabled = !connected || Boolean(updateOperation) || status === 'updating';
      check.disabled = install.disabled = disabled;
      put(check, checking ? '检查中…' : '检查更新');
      put(install, installing ? '更新中…' : '立即增量更新');
      details.hidden = status !== 'update_available' || !candidate;
      if (!details.hidden) {
        put(version, 'v' + candidate.version);
        put(commit, candidate.shortCommit || candidate.commit.slice(0, 8));
        put(title, candidate.title);
      }
      put(feedback, updateFeedback);
      feedback.hidden = !updateFeedback;
    } };
  }
  function rewardPanel() {
    const group = settingGroup('微信赞赏'), copy = el('div'),
      frame = el('div', 'reward-frame'), img = el('img');
    group.classList.add('reward-card');
    copy.append(group.firstChild, el('p', 'subtext', '如果 agy召唤符 帮到了你，欢迎微信扫码赞赏支持作者。'));
    Object.assign(img, {
      src: panelMeta?.rewardSrc || '/assets/wechat-reward.jpg',
      alt: '朝禊ASOGI 微信赞赏码', width: 1024, height: 920,
    });
    frame.append(img);
    group.append(copy, frame);
    return group;
  }
  function collaborationPanel(root) {
    const shared = settingGroup('同会话协作'), keys = settingGroup('快捷操作'), release = updatePanel();
    const toggle = ui.createToggleSwitch('自动启用 Codex 协作工具', state.settings.sharedContextEnabled ?? true,
      async (value) => {
        toggle.el.disabled = true;
        try {
          const saved = await act('settings', { sharedContextEnabled: value });
          state.settings.sharedContextEnabled = saved.sharedContextEnabled;
          toast(value ? '已开启同会话协作' : '已关闭自动启用协作工具');
        } catch (e) { toast(fail(e)); }
        finally { toggle.el.disabled = false; toggle.setChecked(state.settings.sharedContextEnabled ?? true); }
      });
    shared.append(switchRow('自动启用 Codex 协作工具',
      '开启后，首个任务也能在同会话发布资料。关闭后，你仍可管理资料，派单时也可显式引用。', toggle.el));
    for (const [key, text] of [['右键 / Shift+F10', '打开会话或任务的操作菜单。'],
      ['Ctrl+Enter', '发送回复或续聊指令。'], ['Ctrl+K', '在反重力粘贴已复制的会话定位词。']]) {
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
  function dispatch(parent, current = parent?.id === state.currentParent?.id) {
    if (!parent) return;
    const form = el('form'),
      prompt = el('textarea'),
      title = el('input'), details = el('details', 'disclosure'),
      collaboration = el('details', 'disclosure dispatch-context'), contexts = el('div');
    title.maxLength = 160;
    title.placeholder = '留空时由任务说明生成';
    prompt.required = true;
    prompt.maxLength = 150000;
    prompt.placeholder = '说明需要 Codex 完成的工作，以及你期望的结果…';
    prompt.value = drafts.get('new:' + parent.id) || '';
    prompt.addEventListener('input', () => drafts.set('new:' + parent.id, prompt.value));
    form.append(
      el('p', 'form-context', (current ? '当前对话：' : '父会话：') + (parent.title || parent.id)),
      field('任务标题（选填）', title),
      field('任务说明', prompt),
    );
    let workspace;
    if (!parent.cwd && parent.workspacePaths?.length > 1) {
      workspace = el('select');
      workspace.required = true;
      const placeholder = el('option','','请选择目录');
      placeholder.value = '';
      workspace.append(placeholder);
      for (const root of parent.workspacePaths) {
        const leaf = root.split(/[\\/]/).filter(Boolean).at(-1);
        const option = el('option','',leaf && leaf !== root ? `${leaf} — ${root}` : root);
        option.value = root;
        workspace.append(option);
      }
      const selectedPath = el('p','hint workspace-path');
      selectedPath.hidden = true;
      workspace.addEventListener('change',()=>{
        put(selectedPath,workspace.value);
        selectedPath.hidden = !workspace.value;
      });
      form.append(field('本次任务的工作目录',workspace),selectedPath);
    }
    details.append(el('summary', '', '本次任务设置'));
    const controls = config(details, state.settings || {}, false);
    const siblings = state.tasks.filter((task) => task.parentId === parent.id);
    const completed = siblings.filter((task) => task.status === 'completed');
    const eligible = siblings.filter((task) => active(task) || task.status === 'completed');
    const byTitle = (item) => item.title || item.id;
    const from = choiceList('引用已完成任务的结论', completed, byTitle, '没有已完成的任务'),
      dependencies = choiceList('等待前置任务完成', eligible, byTitle, '没有可选的前置任务'),
      publishKey = el('input');
    publishKey.maxLength = 160;
    publishKey.placeholder = '例如 api-spec';
    collaboration.append(el('summary', '', '协作与依赖（按需）'), contexts, from.el, dependencies.el,
      field('完成后发布到资料键', publishKey, '成功后将最终回复发布到同会话资料板。'));
    const selected = () => [...contexts.querySelectorAll('input:checked')].map((n) => n.value);
    let loading = false, loaded = false;
    async function loadContexts() {
      if (!collaboration.open || loaded || loading) return;
      loading = true;
      contexts.replaceChildren(el('p', 'hint', '正在读取协作资料…'));
      try {
        const items = await act('listContext', { parentId: parent.id });
        contexts.replaceChildren(choiceList('引用协作资料', items, byTitle, '本会话还没有资料').el);
        loaded = true;
      } catch (e) {
        contexts.replaceChildren(el('p', 'error', fail(e)), btn('重试读取资料', '', loadContexts));
      } finally { loading = false; }
    }
    collaboration.addEventListener('toggle', loadContexts);
    form.append(details, collaboration);
    submitForm(form, '派发给 Codex', async () => {
      if (current && state.currentParent?.id !== parent.id) throw Error('当前对话已切换，请重新打开派发窗口。');
      const res = await act('dispatch', {
        parentId: parent.id, prompt: prompt.value, ...(title.value.trim() ? { title: title.value.trim() } : {}),
        ...(current ? {useCurrentConversation:true} : {}), ...(workspace ? {workspaceRoot:workspace.value} : {}),
        ...controls.read(), contextIds: selected(), fromTaskIds: from.read(), dependsOn: dependencies.read(),
        publishKey: publishKey.value.trim() || null,
      });
      drafts.delete('new:' + parent.id);
      choose(parent.id, res.taskId);
      toast('任务已派发');
    }, { modal: dialog });
    openDialog('派发 Codex 任务', form);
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
  const contextKinds = { note: '笔记', decision: '决策', artifact: '产物', task_summary: '任务结论', file_ref: '文件引用' };
  function paintContextTags(parent, task) {
    const wrap = $('task-context-tags'), count = contextCount(parent), chips = [
      task.dependsOn?.length && '依赖 ' + task.dependsOn.length + ' 项',
      task.contextIds?.length && '引用 ' + task.contextIds.length + ' 份资料',
      task.fromTaskIds?.length && '引用 ' + task.fromTaskIds.length + ' 项任务结论',
      task.publishKey && '发布到 ' + task.publishKey,
    ].filter(Boolean);
    const board = $('context-board-btn');
    board.hidden = !parent;
    put(board, '协作资料' + (count ? ' ' + count : ''));
    const key = JSON.stringify(chips);
    if (wrap.dataset.key === key) return;
    wrap.dataset.key = key;
    wrap.replaceChildren(...chips.map((text) => el('span', 'context-tag', text)));
    wrap.hidden = !wrap.childElementCount;
  }
  function contextBoard(parent) {
    const root = el('div', 'context-board'), heading = el('div', 'board-heading'),
      count = el('span', 'hint', '正在读取…'), list = el('div', 'context-list'),
      editor = el('div');
    let items = [];
    const create = btn('新建资料', 'primary', () => edit());
    create.disabled = true;
    heading.append(el('strong', '', parent.title || parent.id), count, create);
    root.append(heading, editor, list);
    function paint() {
      put(count, items.length + ' 条资料');
      state.contextCounts = { ...state.contextCounts, [parent.id]: items.length };
      render();
      create.disabled = items.length >= 100;
      list.replaceChildren(...items.map((item) => {
        const details = el('details', 'context-item'), title = el('summary', '', item.title),
          meta = el('p', 'hint', [contextKinds[item.kind], item.key && '键：' + item.key, dateTime(item.updatedAt)].filter(Boolean).join(' · ')),
          actions = el('div', 'form-actions');
        actions.append(btn('编辑', '', () => edit(item)),
          btn('删除', 'danger', () => confirmAction('删除这份资料？', item.title, '确认删除', async () => {
            const result = await act('deleteContext', { parentId: parent.id, id: item.id });
            items = items.filter((x) => x.id !== item.id);
            if (editor.dataset.id === item.id) editor.replaceChildren();
            paint();
            toast(result.deleted ? '资料已删除' : '资料已不存在');
          })));
        details.append(title, meta, el('div', 'context-text', item.content), actions);
        return details;
      }));
      if (!items.length) list.append(el('p', 'aside-msg', '暂无资料。可把决定、说明或任务结论存到这里。'));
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
      const kind = createSelect('资料类型', contextKinds, item?.kind || 'note');
      const copying = !!item && !item.key;
      form.append(el('h3', '', item ? '编辑资料' : '新建资料'));
      if (copying) form.append(el('p', 'hint', '这条旧资料没有键。另存为新资料可保留原条目和已有任务的引用。'));
      form.append(field('资料标题', title), field('资料类型', kind.el),
        field('资料键', key, item?.key ? '编辑时保留原键和资料 ID。' : '留空会自动分配一个键，之后可以原地更新。'),
        field('资料正文', content));
      // 给编辑器新建的资料分配稳定键；旧的无键条目不能用后端契约原地更新。
      const generatedKey = 'note-' + crypto.getRandomValues(new Uint32Array(3)).join('-');
      submitForm(form, copying ? '另存新资料' : '保存资料', async () => {
        const next = key.value.trim() || generatedKey;
        if (items.some((other) => other.key === next && other.id !== item?.id))
          throw Error('此资料键已存在，请修改对应资料或使用其他键。');
        const saved = await act('publishContext', { parentId: parent.id, title: title.value.trim(),
          kind: kind.value, content: content.value, key: next, ...(item?.tags ? { tags: item.tags } : {}) });
        items = [saved, ...items.filter((x) => x.id !== saved.id)];
        editor.replaceChildren();
        paint();
        toast('资料已保存');
      }, { cancel: () => { editor.replaceChildren(); create.focus(); } });
      editor.dataset.id = item?.id || '';
      editor.replaceChildren(form);
      title.focus();
    }
    async function load() {
      list.replaceChildren(el('p', 'hint', '正在读取资料…'));
      try {
        items = await act('listContext', { parentId: parent.id, full: true });
        if (root.isConnected) paint();
      } catch (e) {
        put(count, '读取失败');
        list.replaceChildren(el('p', 'error', fail(e)), btn('重试', '', load));
      }
    }
    openDialog('协作资料板', root);
    void load();
  }
  function askCancel(t) {
    if (!active(t) || t.stopRequested || stopping.has(t.id)) return;
    confirmAction('停止「' + (t.title || '当前任务') + '」？',
      t.status === 'queued' ? '这条任务将从队列移除，历史仍会保留。' :
        '将停止本轮执行。已经完成的操作不会撤销，稍后可以继续这个会话。',
      '停止任务', async () => {
      stopping.add(t.id);
      render();
      try {
        await act('cancel', { taskId: t.id });
      } catch (e) {
        stopping.delete(t.id);
        render();
        throw e;
      }
      toast('已提交停止请求');
    });
  }
  // 输入区只在任务状态或提问标识改变时替换；模型流式输出不会清空尚未发送的答复。
  function renderComposer(t) {
    const q = t?.status === 'waiting' ? t.pending : null;
    const box = q ? $('pending-slot') : $('composer'),
      key = t ? [t.id, t.status, q?.requestId, JSON.stringify(q ?? null)].join(':') : '';
    if (key === composerKey) return;
    composerKey = key;
    $('composer').replaceChildren();
    $('pending-slot')?.replaceChildren();
    if (!t || (active(t) && !q)) return;
    const form = el('form', 'compose'),
      err = el('p', 'error');
    err.setAttribute('role', 'alert');
    const draftKey = t.id + ':' + (q?.requestId ?? 'followup');
    let read;
    const buttons = [],
      row = el('div', 'compose-actions'),
      submit = el('button', 'primary', q ? '提交回复' : '继续任务');
    submit.type = 'submit';
    submit.append(ico('send'));
    const text = el('textarea');
    text.rows = 1;
    text.maxLength = 150000;
    text.value = drafts.get(draftKey) || '';
    text.addEventListener('input', () => drafts.set(draftKey, text.value));
    text.id = 'followup-text';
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
      pending.append(el('h3', '', q.kind === 'approval' ? '需要你确认权限' : 'Codex 正在等回复'));
      form.append(pending);
      if (q.kind === 'approval') {
        pending.classList.add('approval');
        pending.append(el('p', '', q.text || q.reason));
        if (q.command) pending.append(el('pre', 'raw', q.command));
        const choices = el('div', 'options');
        const translations = {
          accept: '允许',
          decline: '拒绝',
          cancel: '取消',
          acceptForSession: '在本会话允许',
        };
        for (const o of q.options || []) {
          const value = val(o);
          const button = btn(translations[value] || label(o), 'option', () => run({ text: value }));
          buttons.push(button);
          choices.append(button);
        }
        pending.append(choices);
      } else if (q.questions?.length) {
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
              (item.text || item.question || item.id) + (item.optional ? '（选填）' : ''),
            ),
          );
          const input = el('input');
          input.type = 'text';
          input.maxLength = 150000;
          input.setAttribute('aria-label', '自定义回答：' + (item.text || item.id));
          input.placeholder = item.options?.length ? '或输入其他回答' : '输入回答';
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
              throw Error('请回答：' + (item.text || item.id));
            }
            return [item.id, [a]];
          });
        }
        read = () => ({ answers: Object.fromEntries(readers.map((fn) => fn())) });
        row.append(submit);
      } else {
        pending.append(el('p', '', q.text));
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
        text.placeholder = '写下给 Codex 的回答…';
        useText(pending, '你的答复');
        row.append(submit);
      }
    } else {
      text.placeholder = '给 Codex 下一条指令…';
      useText(form, '续聊');
      row.append(el('span', 'hint', 'Ctrl + Enter 发送'), submit);
    }
    form.append(err, row);
    box.append(form);
    let busy = false;
    buttons.push(submit);
    run = async (payload) => {
      if (busy) return;
      busy = true;
      for (const v of buttons) v.disabled = true;
      err.textContent = '';
      try {
        await act('reply', { taskId: t.id, ...(q ? { requestId: q.requestId } : {}), ...payload });
        drafts.delete(draftKey);
        drafts.delete(draftKey + ':answers');
        text.value = '';
        toast('已提交给 Codex');
      } catch (e) {
        err.textContent = fail(e);
      } finally {
        busy = false;
        for (const v of buttons) v.disabled = false;
      }
    };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!read) return;
      try {
        run(read());
      } catch (e) {
        err.textContent = fail(e);
      }
    });
    form.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && (e.ctrlKey || e.metaKey) && read) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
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
    if (importFocus?.isConnected) importFocus.focus({ preventScroll: true });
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
        toast('开始日期不能晚于结束日期');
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
      toast('未能手动刷新：' + fail(e));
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
    put(node, (statuses[status] || status) + time);
    node.parentElement.toggleAttribute('data-task-clock', !!time);
  }
  // 统一时钟只改时钟文本；不重建 DOM，不丢焦点和中文输入法组合状态。
  function tick() {
    const now = Date.now(), task = $('content').task, out = $('elapsed');
    if (task && out) {
      const { turn, total } = ui.taskDuration(task, now);
      put(out, task.priorDurationMs ? '本轮 ' + dur(turn) + ' · 累计 ' + dur(total) :
        task.turnStartedAt || ui.isLiveTask(task) ? dur(turn) : '');
    }
    for (const row of $('tree').querySelectorAll('[data-task-clock]')) paintTaskTag(row.children[1], row.task, now);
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
    toast('面板桥未加载，请从反重力重新打开 agy召唤符');
    return;
  }
  try {
    b.subscribe(update, connection);
  } catch (e) {
    connection(false);
    toast(fail(e));
  }
})();
