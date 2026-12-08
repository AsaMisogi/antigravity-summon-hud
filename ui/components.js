/* 模块地图：时间线、分页与更新文案等纯逻辑 → 图标 → 下拉、菜单与开关。纯逻辑也供 Node 测试。 */
(() => {
  'use strict';

  const isLiveTask = (t) => t?.status === 'running' || t?.status === 'waiting';
  const isActiveTask = (t) => isLiveTask(t) || t?.status === 'queued';
  function taskDuration(task, now = Date.now()) {
    const start = task.turnStartedAt || (isLiveTask(task) ? task.startedAt ?? task.createdAt : null);
    const turn = start == null ? 0 : Math.max(0, (task.finishedAt ?? now) - start);
    return { turn, total: (task.priorDurationMs || 0) + turn };
  }
  function isRunningEvent(event) {
    const running = ['started', 'running', 'inProgress', 'in_progress'];
    return event.phase === 'completed' ? false : running.includes(event.phase) || running.includes(event.status);
  }
  function eventDuration(event, now = Date.now(), stopAt) {
    if (!isRunningEvent(event)) return event.durationMs ?? null;
    const start = event.startedAt ?? event.time;
    return start == null ? null : Math.max(0, (stopAt ?? now) - start);
  }
  // 断线可能让旧事件保留 started；续聊后只让属于当前轮的事件继续走时。
  function eventClock(event, task, now = Date.now()) {
    const running = isRunningEvent(event), start = event.startedAt ?? event.time;
    const previousTurn = task?.turnStartedAt != null && start != null && start < task.turnStartedAt;
    const live = running && !previousTurn && isLiveTask(task);
    const elapsed = running && !live && (previousTurn || task?.finishedAt == null)
      ? event.durationMs ?? null
      : eventDuration(event, now, live ? undefined : task?.finishedAt);
    return { live, elapsed };
  }
  const isStep = (e) => e.kind === 'tool' ||
    (e.kind === 'progress' && (e.title === '思考摘要' || !String(e.text ?? '').trim()));
  // 同一条流式事件可原地更新；结构类别变了才重建，不能把旧工具按钮用来画正文。
  const eventKey = (e) => JSON.stringify([e.id, e.kind]);

  // 以第一条步骤 ID 锚定分组：追加成员或变更运行状态不会改变组键。
  function groupTimeline(events) {
    const groups = [];
    for (const event of events) {
    if (!isStep(event)) groups.push({ key: 'event:' + eventKey(event), event });
      else if (groups.at(-1)?.steps) groups.at(-1).steps.push(event);
      else groups.push({ key: 'steps:' + event.id, steps: [event] });
    }
    return groups;
  }
  function stepStats(steps, task, now = Date.now()) {
    let elapsed = 0, tools = 0, completed = 0, current;
    for (const step of steps) {
      if (step.kind === 'tool') tools++;
      const timing = eventClock(step, task, now);
      if (timing.live) current = step;
      else completed++;
      elapsed += timing.elapsed ?? 0;
    }
    return { current, completed, tools, thoughts: steps.length - tools, elapsed };
  }
  const TIMELINE_PAGE = 240;
  function pageTimeline(groups, limit = TIMELINE_PAGE) {
    if (groups.length <= limit) return { before: [], after: groups, hidden: 0 };
    const after = groups.slice(-limit);
    const prompt = groups.find((g) => g.event?.kind === 'user');
    const before = prompt && !after.includes(prompt) ? [prompt] : [];
    if (before.length) after.shift();
    return { before, after, hidden: groups.length - before.length - after.length };
  }
  // 只对会话置顶；子任务维持新到旧顺序。两者都允许必保项超过上限。
  function clipPinned(items, limit, pinned, pinFirst = false) {
    if (limit === 0 && !pinFirst) return { visible: items, hidden: 0 };
    const keep = [], rest = [];
    for (const item of items) (pinned(item) ? keep : rest).push(item);
    const page = [...keep, ...(limit === 0 ? rest : rest.slice(0, Math.max(0, limit - keep.length)))];
    const kept = new Set(page);
    const visible = pinFirst ? page : items.filter((item) => kept.has(item));
    return { visible, hidden: items.length - visible.length };
  }

  const updateLabels = {
    not_checked: '尚未检查更新',
    up_to_date: '当前已是最新版本',
    update_available: '发现可用更新',
    updating: '正在安装更新…',
    updated_pending_reload: '更新已安装，请重启或重载 Antigravity 生效',
    access_required: '无法访问 Git 仓库，请确认当前 Git 身份有读取权限',
    offline: '暂时离线，无法检查更新',
    timeout: '连接 Git 仓库超时，请稍后重试',
    git_unavailable: '未找到 Git，无法检查更新',
    ref_missing: '更新来源中没有配置的 Git 引用',
    busy: '正在检查或安装更新，请稍后再试',
    error: '暂时无法获取更新，请稍后重试',
  };
  function updateNotice(status) {
    if (status === 'update_available') return { text: '有更新', label: '有更新，查看版本与更新' };
    if (status === 'updated_pending_reload') return { text: '待重启', label: '更新待重启，查看版本与更新' };
    return null;
  }

  // 没有可用的当前对话时，右栏等待宿主；只有全局工作台默认选历史。
  function defaultSelection({currentConversationStatus,currentParent,parents,tasks,detailTaskId}) {
    if (currentConversationStatus != null) {
      const id = currentParent?.id ?? null;
      return {parentId:id,taskId:id ? tasks.find(t => t.parentId === id)?.id ?? null : null};
    }
    const selected = tasks.find(t => t.id === detailTaskId) || tasks[0];
    return {parentId:selected?.parentId ?? parents[0]?.id ?? null,taskId:selected?.id ?? null};
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { isLiveTask, isActiveTask, taskDuration, isRunningEvent, eventClock,
      eventDuration, eventKey, groupTimeline, stepStats, pageTimeline, clipPinned, TIMELINE_PAGE,
      updateLabels, updateNotice, defaultSelection };
    return;
  }

  const el = (tag, cls, str) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (str != null) n.textContent = str;
    return n;
  };
  function symbol(id) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg'), use = document.createElementNS(ns, 'use');
    svg.setAttribute('class', id === 'go' ? 'ico chevron' : 'ico');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('viewBox', '0 0 24 24');
    use.setAttribute('href', '#icon-' + id);
    svg.append(use);
    return svg;
  }

  // 顶层浮窗不受目录、设置页和 modal 的滚动裁切。只在打开期间监听外部事件。
  let activePopup;
  function createPopup(node) {
    node.popover = 'manual';
    let listeners, opener, onClose;
    function close(restore = true) {
      if (!listeners) return;
      listeners.abort();
      listeners = null;
      node.hidePopover();
      node.remove();
      activePopup = null;
      onClose?.();
      if (restore && opener.isConnected && opener.getClientRects().length)
        opener.focus({ preventScroll: true });
    }
    function open(anchor, { point, keyboard = false, closed } = {}) {
      activePopup?.(false);
      opener = anchor;
      onClose = closed;
      activePopup = close;
      listeners = new AbortController();
      const { signal } = listeners;
      node.toggleAttribute('data-keyboard', keyboard);
      (anchor.closest('dialog[open]') || document.getElementById('hud-shell')).append(node);
      node.showPopover();
      // 先量自然尺寸，再在可用的一侧限高；菜单内容自己滚动。
      const margin = 8, gap = 5;
      const root = document.documentElement;
      const width = root.clientWidth, height = root.clientHeight;
      const a = anchor.getBoundingClientRect();
      node.style.minWidth = Math.min(point ? 202 : Math.max(a.width, 174), width - 2 * margin) + 'px';
      node.style.maxWidth = Math.max(0, width - 2 * margin) + 'px';
      node.style.maxHeight = 'min(360px, calc(100dvh - 16px))';
      const naturalHeight = node.offsetHeight;
      const below = point ? point.y : a.bottom + gap, above = point ? point.y : a.top - gap;
      const flip = height - margin - below < naturalHeight && above - margin > height - margin - below;
      const space = flip ? above - margin : height - margin - below;
      node.style.maxHeight = Math.max(0, Math.min(360, space)) + 'px';
      const w = node.offsetWidth, h = node.offsetHeight;
      const left = Math.max(margin, Math.min(point?.x ?? a.left, width - margin - w));
      const top = Math.max(margin, Math.min(flip ? above - h : below, height - margin - h));
      node.style.left = left + 'px';
      node.style.top = top + 'px';
      node.style.setProperty('--hud-popup-origin', Math.max(0, Math.min(w, (point?.x ?? a.left + a.width / 2) - left)) + 'px ' + (flip ? 'bottom' : 'top'));
      document.addEventListener('pointerdown', (e) => {
        if (!node.contains(e.target) && !anchor.contains(e.target)) close(node.contains(document.activeElement));
      }, { capture: true, signal });
      document.addEventListener('focusin', (e) => {
        if (!node.contains(e.target) && !anchor.contains(e.target)) close(false);
      }, { signal });
      // 忽略打开前已排队的 scroll 事件；只要锚点的滚动容器后来移动，就关闭菜单。
      const scrollPositions = new Map();
      for (let parent = anchor.parentElement; parent; parent = parent.parentElement)
        scrollPositions.set(parent, [parent.scrollLeft, parent.scrollTop]);
      document.addEventListener('scroll', (e) => {
        const scroller = e.target === document ? document.scrollingElement : e.target;
        const position = scrollPositions.get(scroller);
        if (position && (position[0] !== scroller.scrollLeft || position[1] !== scroller.scrollTop))
          close();
      }, { capture: true, signal });
      document.addEventListener('wheel', (e) => {
        if (!node.contains(e.target)) close();
      }, { capture: true, passive: true, signal });
      window.addEventListener('resize', () => close(), { signal });
      anchor.closest('dialog')?.addEventListener('close', () => close(false), { signal });
    }
    return { open, close, get opened() { return !!listeners; } };
  }

  let selectId = 0;
  function createCustomSelect({ id, label, prefix, options, value = '', onChange }) {
    const trigger = el('button', 'select-trigger');
    trigger.type = 'button';
    if (id) trigger.id = id;
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-label', label);
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    const current = el('span', 'select-value'), arrow = symbol('down');
    arrow.classList.add('select-arrow');
    if (prefix) trigger.append(el('span', 'select-prefix', prefix));
    trigger.append(current, arrow);
    const menu = el('div', 'ui-overlay select-menu'), search = el('input', 'select-search'),
      list = el('div', 'select-options'), empty = el('p', 'select-empty', '没有匹配的选项');
    list.id = 'select-list-' + ++selectId;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', label);
    trigger.setAttribute('aria-controls', list.id);
    search.type = 'search';
    search.placeholder = '搜索选项…';
    search.setAttribute('role', 'combobox');
    search.setAttribute('aria-label', '搜索' + label);
    search.setAttribute('aria-autocomplete', 'list');
    search.setAttribute('aria-expanded', 'true');
    search.setAttribute('aria-controls', list.id);
    menu.append(search, list, empty);
    const popup = createPopup(menu);
    let all = options, visible = [], index = 0;
    value = String(value);
    function paintValue() {
      const text = all.find((o) => String(o.value) === value)?.label ?? '请选择';
      current.textContent = text;
      trigger.title = text;
    }
    function highlight(next, scroll = true) {
      index = visible.length ? (next + visible.length) % visible.length : -1;
      [...list.children].forEach((n, i) => n.toggleAttribute('data-active', i === index));
      const opt = list.children[index];
      for (const n of [trigger, search]) {
        if (opt) n.setAttribute('aria-activedescendant', opt.id);
        else n.removeAttribute('aria-activedescendant');
      }
      // 只调整浮层内部列表，避免 scrollIntoView 连带滚动底下的工作台。
      if (scroll && opt) {
        const bounds = list.getBoundingClientRect(), item = opt.getBoundingClientRect();
        if (item.top < bounds.top) list.scrollTop -= bounds.top - item.top;
        else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
      }
    }
    function setValue(next) {
      const v = String(next);
      if (v !== value) { value = v; paintValue(); }
    }
    function select(i) {
      if (!visible[i]) return;
      const next = String(visible[i].value), changed = value !== next;
      setValue(next);
      popup.close();
      if (changed) onChange?.(value);
    }
    function paintOptions() {
      const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      visible = all.filter((o) => terms.every((term) =>
        [o.label, o.hint, o.value].join(' ').toLowerCase().includes(term)));
      list.replaceChildren(...visible.map((o, i) => {
        const row = el('div', 'select-option'), copy = el('span', 'select-option-copy');
        row.id = list.id + '-' + i;
        row.setAttribute('role', 'option');
        const selected = String(o.value) === value;
        row.setAttribute('aria-selected', selected);
        copy.append(el('span', '', o.label));
        if (o.hint) copy.append(el('small', '', o.hint));
        row.append(copy);
        if (selected) row.append(symbol('check'));
        row.addEventListener('pointerdown', (e) => e.preventDefault());
        row.onclick = () => select(i);
        return row;
      }));
      empty.hidden = !!visible.length;
      highlight(Math.max(0, visible.findIndex((o) => String(o.value) === value)), false);
    }
    function open(keyboard, start) {
      search.value = '';
      search.hidden = all.length < 7;
      paintOptions();
      trigger.setAttribute('aria-expanded', 'true');
      popup.open(trigger, { keyboard, closed: () => {
        trigger.setAttribute('aria-expanded', 'false');
        trigger.removeAttribute('aria-activedescendant');
      } });
      (search.hidden ? trigger : search).focus({ preventScroll: true });
      highlight(start === 'last' ? visible.length - 1 : start === 'first' ? 0 : index);
    }
    function keydown(e) {
      if (e.isComposing) return;
      const key = e.key;
      if (key === 'Tab' && popup.opened) {
        popup.close();
        return;
      }
      if (key === ' ' && e.target === search) return;
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'Escape'].includes(key)) return;
      if (!popup.opened && key === 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (!popup.opened) return open(true, key === 'Home' ? 'first' : key === 'End' ? 'last' : undefined);
      if (key === 'Escape') popup.close();
      else if (key === 'Enter' || key === ' ') select(index);
      else highlight(key === 'Home' ? 0 : key === 'End' ? visible.length - 1 :
        index + (key === 'ArrowDown' ? 1 : -1));
    }
    trigger.onclick = (e) => popup.opened ? popup.close() : open(e.detail === 0);
    trigger.addEventListener('keydown', keydown);
    search.addEventListener('keydown', keydown);
    search.oninput = paintOptions;
    paintValue();
    return { el: trigger, setValue, get value() { return value; }, setOptions(next, wanted = value) {
      popup.close(false);
      all = next;
      value = String(wanted);
      paintValue();
    } };
  }

  // 右键菜单用真正的按钮和 roving tabindex，键盘与鼠标共享同一组选项。
  function createContextMenu() {
    const menu = el('div', 'ui-overlay context-menu');
    menu.setAttribute('role', 'menu');
    const popup = createPopup(menu);
    let rows = [], index = 0;
    function focus(i) {
      index = (i + rows.length) % rows.length;
      rows.forEach((row, j) => row.tabIndex = j === index ? 0 : -1);
      const row = rows[index];
      if (!row) return;
      row.focus({ preventScroll: true });
      if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop;
      else if (row.offsetTop + row.offsetHeight > menu.scrollTop + menu.clientHeight)
        menu.scrollTop = row.offsetTop + row.offsetHeight - menu.clientHeight;
    }
    menu.addEventListener('keydown', (e) => {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'Escape', 'Tab'].includes(e.key)) return;
      if (e.key !== 'Tab') e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape' || e.key === 'Tab') popup.close();
      else focus(e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 :
        index + (e.key === 'ArrowDown' ? 1 : -1));
    });
    function bind(anchor, getItems) {
      anchor.setAttribute('aria-haspopup', 'menu');
      anchor.setAttribute('aria-keyshortcuts', 'Shift+F10 ContextMenu');
      function show(e, keyboard) {
        e.preventDefault();
        popup.close(false);
        rows = getItems().map(({ label, action, badge, danger }) => {
          const row = el('button', danger ? 'menu-item danger' : 'menu-item');
          row.type = 'button';
          row.setAttribute('role', 'menuitem');
          row.append(el('span', '', label));
          if (badge != null) row.append(el('span', 'count', String(badge)));
          row.onclick = () => { popup.close(); action(); };
          return row;
        });
        menu.replaceChildren(...rows);
        menu.setAttribute('aria-label', '操作菜单');
        const a = anchor.getBoundingClientRect();
        popup.open(anchor, { keyboard, point: keyboard ?
          { x: a.left + 12, y: a.bottom } : { x: e.clientX, y: e.clientY } });
        focus(0);
      }
      anchor.addEventListener('contextmenu', (e) => show(e, e.button !== 2 && !e.clientX && !e.clientY));
      anchor.addEventListener('keydown', (e) => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) show(e, true);
      });
    }
    return { bind, close: popup.close };
  }

  function createToggleSwitch(label, checked, onChange) {
    const control = el('button', 'toggle-switch');
    control.type = 'button';
    control.setAttribute('role', 'switch');
    control.setAttribute('aria-label', label);
    const setChecked = (value) => control.setAttribute('aria-checked', !!value);
    setChecked(checked);
    control.onclick = () => {
      const next = control.getAttribute('aria-checked') !== 'true';
      setChecked(next);
      onChange(next);
    };
    return { el: control, setChecked };
  }

  window.summonUI = { symbol, createCustomSelect, createContextMenu, createToggleSwitch, isLiveTask,
    isActiveTask, taskDuration, isRunningEvent, eventClock, groupTimeline, stepStats,
    eventKey, pageTimeline, clipPinned, TIMELINE_PAGE, updateLabels, updateNotice, defaultSelection,
    closePopup: (restore) => activePopup?.(restore) };
})();
