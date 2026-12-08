/* 模块地图：时间线、分页、Markdown 纯逻辑 → Markdown DOM、图标 → 下拉、菜单与开关。 */
(() => {
  'use strict';

  const i18n = typeof module === 'object' && module.exports ? require('./i18n.js') : window.summonI18n;
  const { t, progressSubtype, formatNumber, dateValue } = i18n;
  const isPendingTask = (task) => task?.status === 'waiting' || task?.status === 'approval';
  const isLiveTask = (task) => task?.status === 'running' || isPendingTask(task);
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
  // 历史数据的中文标题由 i18n 识别；压缩上下文和思考分别计数。
  const isStep = (e) => e.kind === 'tool' || ['reasoning', 'compaction'].includes(progressSubtype(e));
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
    let elapsed = 0, tools = 0, thoughts = 0, compactions = 0, completed = 0, current;
    for (const step of steps) {
      if (step.kind === 'tool') tools++;
      else if (progressSubtype(step) === 'compaction') compactions++;
      else if (progressSubtype(step) === 'reasoning') thoughts++;
      const timing = eventClock(step, task, now);
      if (timing.live) current = step;
      else completed++;
      elapsed += timing.elapsed ?? 0;
    }
    return { current, completed, tools, thoughts, compactions, elapsed };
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

  // 读取时翻译，换语言后不会留下模块加载时的更新状态文案。
  const updateLabels = {};
  for (const key of Object.keys(i18n.messages.en).filter((key) => key.startsWith('update.') && !key.startsWith('update.badge')))
    Object.defineProperty(updateLabels, key.slice(7), { enumerable: true, get: () => t(key) });
  function updateNotice(status) {
    if (status === 'update_available') return { text: t('update.badgeAvailable'), label: t('update.badgeAvailableTip') };
    if (status === 'updated_pending_reload') return { text: t('update.badgeReload'), label: t('update.badgeReloadTip') };
    return null;
  }

  // 新快照直接提供依赖状态；旧快照用已完成标记和任务索引判断。
  function waitsForDeps(task, byId) {
    return task.status === 'queued' && (task.waitingOnDeps ?? task.dependsOn?.some((id) => {
      const dependency = byId.get(id);
      return dependency?.status !== 'completed' && !dependency?.completedOnce;
    }) ?? false);
  }
  function quietMinutes(task, now = Date.now()) {
    if (task.status !== 'running' || task.stopRequested) return 0;
    // 本轮刚开始运行时不沿用排队前的旧事件时间，避免刚启动就误报静默。
    const last = dateValue(task.lastEventAt)?.getTime() || 0;
    const turn = dateValue(task.turnStartedAt)?.getTime() || 0;
    const base = Math.max(last, turn) || dateValue(task.updatedAt)?.getTime() || 0;
    const elapsed = base ? now - base : 0;
    return elapsed > 180_000 ? Math.floor(elapsed / 60_000) : 0;
  }
  function taskOverview(tasks, now = Date.now(), byId = new Map(tasks.map((task) => [task.id, task]))) {
    const counts = { running: 0, queued: 0, blocked: 0, waiting: 0, quiet: 0 };
    for (const task of tasks) {
      if (isPendingTask(task)) counts.waiting++;
      else if (task.status === 'running') counts.running++;
      else if (task.status === 'queued') counts[waitsForDeps(task, byId) ? 'blocked' : 'queued']++;
      if (quietMinutes(task, now)) counts.quiet++;
    }
    return counts;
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

  /* ==================== 受控 Markdown 解析与渲染引擎 ====================
   * 零外部依赖、纯 DOM 构建（禁用 innerHTML），提供：
   * 1. parseMarkdown(source)：块级 + 行内状态机解析，输出结构化 AST；
   * 2. stripMarkdown(source)：剥离 MD 语法用于目录与任务摘要纯文本预览；
   * 3. patchMarkdown / renderMarkdown：按顶级块签名增量复用 DOM，保住选区与滚动。
   * ===================================================================== */
  const mdEscape = /[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/;
  const unescapeMarkdown = (text) => text.replace(/\\(.)/g, (match, c) => mdEscape.test(c) ? c : match);
  const runsOf = (s, i, c) => {
    let end = i + 1;
    while (s[end] === c) end++;
    return end;
  };
  function codeSpan(s, i) {
    const start = runsOf(s, i, '\x60'), size = start - i;
    for (let j = s.indexOf('\x60', start); j !== -1;) {
      const end = runsOf(s, j, '\x60');
      if (end - j === size) return { start, stop: j, end };
      j = s.indexOf('\x60', end);
    }
    return null;
  }
  const htmlTag = (tail) => tail.match(/^(?:<!--[\s\S]*?-->|<\/?[a-z][\w:-]*(?:[ \t\n]+(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>)/i)?.[0];
  // 一次配对所有文案方括号；未闭合的流式片段不会为每个左括号反复扫到末尾。
  function labelEnds(s) {
    const pending = [], ends = new Map();
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\' && mdEscape.test(s[i + 1] || '')) i++;
      else if (s[i] === '\x60') i = (codeSpan(s, i)?.end ?? runsOf(s, i, '\x60')) - 1;
      else if (s[i] === '<') i += (htmlTag(s.slice(i))?.length ?? 1) - 1;
      else if (s[i] === '[') pending.push(i);
      else if (s[i] === ']' && pending.length) ends.set(pending.pop(), i);
    }
    return ends;
  }
  function linkSpan(s, start, i) {
    if (i == null) return null;
    if (s[i + 1] !== '(') return null;
    const label = s.slice(start, i);
    let from = i + 2, url;
    while (s[from] === ' ' || s[from] === '\t') from++;
    if (s[from] === '<') {
      const end = s.indexOf('>', from + 1);
      if (end < 0 || /[\r\n<>]/.test(s.slice(from + 1, end))) return null;
      url = s.slice(from + 1, end);
      i = end + 1;
    } else {
      let depth = 0;
      for (i = from; i < s.length; i++) {
        const c = s[i];
        if (c === '\\' && mdEscape.test(s[i + 1] || '')) i++;
        else if (c === '(') depth++;
        else if (c === ')') {
          if (!depth) break;
          depth--;
        } else if (/\s/.test(c)) break;
      }
      url = s.slice(from, i);
      if (depth) return null;
    }
    while (s[i] === ' ' || s[i] === '\t') i++;
    if (s[i] === ')') return { label, url: unescapeMarkdown(url), end: i + 1 };
    return null;
  }
  const mdSpace = (c) => !c || /\s/.test(c);
  const mdPunctuation = (c) => !!c && /[\p{P}\p{S}]/u.test(c);
  const inlineText = (text) => ({ type: 'text', text });
  const inlineNodes = (parts) => {
    const nodes = [];
    for (const part of parts) {
      if (part.marker || part.type === 'text') {
        const text = part.marker ? part.marker.repeat(part.count) : part.text;
        if (nodes.at(-1)?.type === 'text') nodes.at(-1).text += text;
        else nodes.push(inlineText(text));
      } else nodes.push(part);
    }
    return nodes;
  };
  // 先识别不可拆的代码、链接与 HTML 字面量，再按左右边界配对强调符。
  function parseInline(s, inLink = false, flatSummary = false) {
    const parts = [], openers = [];
    let text = '', labels;
    const flush = () => {
      if (text) parts.push(inlineText(text));
      text = '';
    };
    const push = (node) => { flush(); parts.push(node); };
    for (let i = 0; i < s.length;) {
      const c = s[i];
      if (c === '\\' && mdEscape.test(s[i + 1] || '')) {
        text += s[i + 1]; i += 2; continue;
      }
      // 目录只有压平后的摘要时，去掉移到句中的标题标记，代码和转义字符不受影响。
      if (flatSummary && c === '#' && mdSpace(s[i - 1])) {
        const end = runsOf(s, i, c);
        if (end - i <= 6 && mdSpace(s[end])) { i = end; continue; }
      }
      if (c === '\x60') {
        const span = codeSpan(s, i);
        if (span) {
          let code = s.slice(span.start, span.stop).replace(/\n/g, ' ');
          if (/^ .* $/.test(code) && /\S/.test(code)) code = code.slice(1, -1);
          push({ type: 'inlineCode', text: code });
          i = span.end;
        } else {
          const end = runsOf(s, i, c);
          text += s.slice(i, end); i = end;
        }
        continue;
      }
      const image = c === '!' && s[i + 1] === '[';
      if (image || (c === '[' && !inLink)) {
        const open = i + (image ? 1 : 0);
        labels ??= labelEnds(s);
        const link = linkSpan(s, open + 1, labels.get(open));
        if (link) {
          push({ type: image ? 'image' : 'link', url: link.url, children: parseInline(link.label, true) });
          i = link.end;
          continue;
        }
      }
      if (c === '<') {
        const tail = s.slice(i);
        const auto = !inLink && tail.match(/^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i);
        if (auto) {
          push({ type: 'link', url: auto[1], children: [inlineText(auto[1])] });
          i += auto[0].length;
          continue;
        }
        const html = htmlTag(tail);
        if (html) {
          text += html; i += html.length; continue;
        }
      }
      if (c === '*' || c === '_' || c === '~') {
        const end = runsOf(s, i, c), size = end - i;
        if (c === '~' && size !== 2) {
          text += s.slice(i, end); i = end; continue;
        }
        const left = s[i - 1], right = s[end];
        const opens = !mdSpace(right) && (!mdPunctuation(right) || mdSpace(left) || mdPunctuation(left));
        const closes = !mdSpace(left) && (!mdPunctuation(left) || mdSpace(right) || mdPunctuation(right));
        const canOpen = opens && (c !== '_' || !closes || mdPunctuation(left));
        const canClose = closes && (c !== '_' || !opens || mdPunctuation(right));
        flush();
        let count = size;
        while (canClose && count) {
          const index = openers.findLastIndex((d) => d.marker === c && (c === '~' ||
            (!(d.canClose || canOpen) || (d.size + size) % 3 !== 0 || (d.size % 3 === 0 && size % 3 === 0))));
          if (index < 0) break;
          const opener = openers[index], use = count >= 2 && opener.count >= 2 ? 2 : 1;
          const children = inlineNodes(parts.splice(opener.index + 1));
          count -= use;
          opener.count -= use;
          openers.length = index + (opener.count ? 1 : 0);
          if (!opener.count) parts.pop();
          parts.push({ type: c === '~' ? 'del' : use === 2 ? 'strong' : 'em', children });
        }
        if (count) {
          const delimiter = { marker: c, count, size, canClose, index: parts.length };
          if (canOpen) openers.push(delimiter);
          parts.push(delimiter);
        }
        i = end;
        continue;
      }
      text += c;
      i++;
    }
    flush();
    return inlineNodes(parts);
  }

  // 表格只在代码跨度之外识别列边界；\| 在单元格内始终是字面管道符。
  function tableRow(line) {
    const s = line.trim(), cells = [];
    let cell = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\' && mdEscape.test(s[i + 1] || '')) cell += c + s[++i];
      else if (c === '\x60') {
        const end = codeSpan(s, i)?.end ?? runsOf(s, i, c);
        cell += s.slice(i, end).replace(/\\\|/g, '|');
        i = end - 1;
      } else if (c === '|') {
        cells.push(cell.trim());
        cell = '';
      } else cell += c;
    }
    const hasPipe = cells.length > 0;
    const trailingPipe = s.endsWith('|') && !cell;
    if (!trailingPipe) cells.push(cell.trim());
    if (s.startsWith('|')) cells.shift();
    return { cells, hasPipe, framed: s.startsWith('|') || trailingPipe };
  }
  function tableHeader(line, next) {
    if (!line.includes('|') || !next || !next.includes('-')) return null;
    const { cells, hasPipe } = tableRow(line);
    const rule = tableRow(next).cells;
    if (!hasPipe || !cells.length || cells.length !== rule.length || !rule.every((c) => /^:?-{3,}:?$/.test(c)))
      return null;
    return {
      type: 'table', head: cells.map((c) => parseInline(c)), rows: [],
      align: rule.map((c) => c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : c.startsWith(':') ? 'left' : null),
    };
  }
  const headingMark = (s) => s.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/);
  const fenceMark = (s) => {
    const m = s.match(/^( {0,3})(\x60{3,}|~{3,})(.*)$/);
    return m && (m[2][0] !== '\x60' || !m[3].includes('\x60')) ? m : null;
  };
  const quoteMark = (s) => s.match(/^ {0,3}>[ \t]?(.*)$/);
  const thematic = (s) => /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(s);
  function listMark(s) {
    const m = s.match(/^( {0,3})([-+*]|\d{1,9}[.)])(?:([ \t]+)(.*)|$)/);
    if (!m) return null;
    const [, indent, marker, gap = '', text = ''] = m;
    const ordered = marker.length > 1;
    const at = indent.length + marker.length, padding = indentWidth(gap, at);
    return { marker: marker.at(-1), ordered, start: ordered ? Number(marker.slice(0, -1)) : null,
      indent: indent.length, width: at + (padding > 4 ? 1 : padding || 1),
      text: padding > 4 ? gap.slice(1) + text : text };
  }
  const blockStart = (line) => headingMark(line) || fenceMark(line) || quoteMark(line) || thematic(line) || listMark(line);
  function indentWidth(line, col = 0) {
    const start = col;
    for (const c of line) {
      if (c !== ' ' && c !== '\t') break;
      col += c === '\t' ? 4 - col % 4 : 1;
    }
    return col - start;
  }
  function unindent(line, width) {
    if (!width) return line;
    let col = 0, i = 0;
    while (col < width && (line[i] === ' ' || line[i] === '\t')) col += line[i++] === '\t' ? 4 - col % 4 : 1;
    return ' '.repeat(Math.max(0, col - width)) + line.slice(i);
  }
  // 子块重用同一套规则；列表续行按标记的内容列退缩进，再识别嵌套结构。
  function parseList(lines, start, first) {
    const sameList = (m) => m?.indent === first.indent && m.marker === first.marker;
    const block = { type: 'list', ordered: first.ordered, start: first.start, items: [] };
    let i = start;
    while (i < lines.length && !thematic(lines[i])) {
      const m = listMark(lines[i]);
      if (!sameList(m)) break;
      i++;
      const task = m.text.match(/^\[([ xX])\](?:[ \t]+|$)/);
      const body = [task ? m.text.slice(task[0].length) : m.text];
      let lazy = !!body[0].trim() && !blockStart(body[0]);
      while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) {
          let next = i + 1;
          while (next < lines.length && !lines[next].trim()) next++;
          if (next < lines.length && indentWidth(lines[next]) >= m.width) {
            body.push(''); i = next; lazy = false; continue;
          }
          if (next < lines.length && sameList(listMark(lines[next])) && !thematic(lines[next])) i = next;
          break;
        }
        if (indentWidth(line) >= m.width) {
          const child = unindent(line, m.width);
          body.push(child);
          if (blockStart(child)) lazy = false;
        } else if (lazy && !blockStart(line) && !tableHeader(line, lines[i + 1])) body.push(line);
        else break;
        i++;
      }
      block.items.push({ checked: task ? task[1] !== ' ' : null, children: parseBlocks(body) });
    }
    return { block, end: i };
  }
  function parseBlocks(lines, flatSummary = false) {
    const blocks = [];
    for (let i = 0; i < lines.length;) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const fence = fenceMark(line), heading = headingMark(line), quote = quoteMark(line);
      if (fence) {
        const [ , indent, marker, info ] = fence, code = [];
        const closes = new RegExp('^ {0,3}' + marker[0] + '{' + marker.length + ',}[ \\t]*$');
        for (i++; i < lines.length && !closes.test(lines[i]); i++) code.push(unindent(lines[i], indent.length));
        const closed = i < lines.length;
        if (closed) i++;
        blocks.push({ type: 'code', lang: info.trim().split(/\s+/, 1)[0], text: code.join('\n'), closed });
      } else if (heading) {
        const text = (heading[2] || '').replace(/(?:^|[ \t]+)#+[ \t]*$/, '').trim();
        blocks.push({ type: 'heading', level: heading[1].length, children: parseInline(text, false, flatSummary) });
        i++;
      } else if (quote) {
        const inner = [quote[1]];
        let next;
        for (i++; i < lines.length && (next = quoteMark(lines[i])); i++) inner.push(next[1]);
        blocks.push({ type: 'blockquote', children: parseBlocks(inner) });
      } else if (thematic(line)) {
        blocks.push({ type: 'hr' }); i++;
      } else {
        const marker = listMark(line);
        if (marker) {
          const list = parseList(lines, i, marker);
          blocks.push(list.block); i = list.end;
          continue;
        }
        const table = tableHeader(line, lines[i + 1]);
        if (table) {
          for (i += 2; i < lines.length && !blockStart(lines[i]); i++) {
            const { cells, hasPipe, framed } = tableRow(lines[i]);
            // 裸行须与表头列数吻合，避免把偶然出现一个管道符的正文吞进去。
            if (!hasPipe || (!framed && cells.length !== table.align.length)) break;
            table.rows.push(table.align.map((_, j) => parseInline(cells[j] || '')));
          }
          blocks.push(table);
          continue;
        }
        const para = [line];
        for (i++; i < lines.length && lines[i].trim() &&
          !blockStart(lines[i]) && !tableHeader(lines[i], lines[i + 1]); i++) para.push(lines[i]);
        blocks.push({ type: 'paragraph', children: parseInline(para.join('\n'), false, flatSummary) });
      }
    }
    return blocks;
  }
  /** 解析整段 Markdown 文本为顶级块 AST 数组（供单测与渲染复用）。 */
  function parseMarkdown(source) {
    return parseBlocks(String(source ?? '').split(/\r\n?|\n/));
  }
  const inlinePlain = (nodes) => nodes.map((n) => n.text ?? inlinePlain(n.children)).join('');
  /** 剥离 Markdown 标记，压缩为适合目录、标题与摘要展示的单行纯文本。 */
  function stripMarkdown(source, flatSummary = false) {
    const plain = (blocks) => blocks.map((b) => {
      if (b.type === 'code') return b.text.split('\n', 1)[0];
      if (b.type === 'hr') return '';
      if (b.type === 'table') return [...b.head, ...b.rows.flat()].map(inlinePlain).join(' ');
      if (b.type === 'list') return b.items.map((item) => plain(item.children)).join(' ');
      return b.type === 'blockquote' ? plain(b.children) : inlinePlain(b.children);
    }).join(' ');
    const blocks = flatSummary ? parseBlocks(String(source ?? '').split(/\r\n?|\n/), true) : parseMarkdown(source);
    return plain(blocks).replace(/\s+/g, ' ').trim();
  }

  // 只认显式白名单；文件地址只提取路径，绝不作为导航目标。
  function markdownLinkTarget(url) {
    if (!/^(?:https?|mailto|file):/i.test(url)) return null;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'file:') return { href: parsed.href };
      const path = decodeURIComponent(parsed.pathname);
      if (parsed.hostname) return { path: '\\\\' + parsed.hostname + path.replace(/\//g, '\\') };
      return { path: /^\/[a-z]:\//i.test(path) ? path.slice(1).replace(/\//g, '\\') : path };
    } catch { return null; }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { isLiveTask, isActiveTask, taskDuration, isRunningEvent, eventClock,
      eventDuration, taskOverview, quietMinutes, waitsForDeps, isPendingTask, eventKey, groupTimeline, stepStats, pageTimeline, clipPinned, TIMELINE_PAGE,
      updateLabels, updateNotice, defaultSelection, parseMarkdown, stripMarkdown, markdownLinkTarget };
    return;
  }

  const el = (tag, cls, str) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (str != null) n.textContent = str;
    return n;
  };

  const codeLanguages = { js: 'JavaScript', javascript: 'JavaScript', ts: 'TypeScript', typescript: 'TypeScript',
    pwsh: 'PowerShell', ps1: 'PowerShell', powershell: 'PowerShell', py: 'Python', python: 'Python',
    sh: 'Shell', bash: 'Bash', json: 'JSON', html: 'HTML', css: 'CSS', sql: 'SQL', md: 'Markdown',
    text: '', txt: '', plaintext: '' };
  function renderInline(parent, nodes, state) {
    for (const node of nodes) {
      const { type, text, children, url } = node;
      if (type === 'text') parent.append(document.createTextNode(text));
      else if (type === 'inlineCode') parent.append(el('code', '', text));
      else {
        let n;
        if (type === 'image') {
          // 保留替代文字，不下载图片，也不把图片 URL 放进 DOM。
          n = el('span', 'md-image-ref', t('md.imageRef', { alt: inlinePlain(children) || t('md.unnamedImage') }));
        } else if (type === 'link') {
          const dest = markdownLinkTarget(url);
          if (dest?.href) {
            n = el('a', 'md-link');
            Object.assign(n, { href: dest.href, title: url, target: '_blank', rel: 'noopener noreferrer' });
            n.onclick = (e) => {
              if (!state.options.onLinkClick) return;
              e.preventDefault();
              state.options.onLinkClick(dest.href);
            };
          } else if (dest?.path && state.options.onCopyPath) {
            n = el('button', 'md-file-ref', inlinePlain(children) || dest.path);
            n.type = 'button';
            n.title = dest.path;
            n.setAttribute('aria-label', t('md.copyPathAria', { path: dest.path }));
            n.onclick = () => state.options.onCopyPath?.(dest.path);
          } else n = el('span', dest?.path ? 'md-file-ref' : '');
          if (!n.textContent) {
            if (children.length) renderInline(n, children, state);
            else n.textContent = dest?.path || url;
          }
        } else {
          n = el(type);
          renderInline(n, children, state);
        }
        parent.append(n);
      }
    }
  }
  function renderBlock(block, state) {
    if (block.type === 'code') {
      const code = el('div', 'code-block'), head = el('div', 'code-head');
      const lang = (Object.hasOwn(codeLanguages, block.lang.toLowerCase()) ? codeLanguages[block.lang.toLowerCase()] : block.lang) || t('md.plainText');
      const pre = el('pre');
      pre.append(el('code', '', block.text));
      pre.tabIndex = 0;
      pre.setAttribute('aria-label', t('md.codeAria', { lang }));
      head.append(el('span', 'code-lang', lang));
      const copy = el('button', 'event-copy', t('md.copyCode'));
      copy.type = 'button';
      copy.disabled = !state.options.onCopyCode;
      copy.onclick = () => state.options.onCopyCode?.(block.text);
      head.append(copy);
      code.append(head, pre);
      return code;
    }
    if (block.type === 'table') {
      const wrap = el('div', 'table-scroll'), table = el('table');
      const head = el('thead'), body = el('tbody');
      wrap.tabIndex = 0;
      wrap.setAttribute('role', 'region');
      wrap.setAttribute('aria-label', t('md.tableAria'));
      const row = (cells, tag) => {
        const tr = el('tr');
        cells.forEach((content, i) => {
          const cell = el(tag, block.align[i] ? 'md-align-' + block.align[i] : '');
          if (tag === 'th') cell.scope = 'col';
          renderInline(cell, content, state);
          tr.append(cell);
        });
        return tr;
      };
      head.append(row(block.head, 'th'));
      for (const cells of block.rows) body.append(row(cells, 'td'));
      table.append(head, body);
      wrap.append(table);
      return wrap;
    }
    if (block.type === 'list') {
      const list = el(block.ordered ? 'ol' : 'ul');
      if (block.ordered) list.start = block.start;
      for (const item of block.items) {
        const li = el('li', item.checked == null ? '' : 'md-task');
        if (item.checked == null) li.append(...item.children.map((b) => renderBlock(b, state)));
        else {
          const check = el('input', 'md-check');
          Object.assign(check, { type: 'checkbox', checked: item.checked, disabled: true });
          check.setAttribute('aria-label', item.checked ? t('md.taskDone') : t('md.taskTodo'));
          const content = el('div', 'md-task-body');
          content.append(...item.children.map((b) => renderBlock(b, state)));
          li.append(check, content);
        }
        list.append(li);
      }
      return list;
    }
    if (block.type === 'hr') return el('hr');
    if (block.type === 'blockquote') {
      const quote = el('blockquote');
      quote.append(...block.children.map((b) => renderBlock(b, state)));
      return quote;
    }
    const n = el(block.type === 'heading' ? 'h' + block.level : 'p');
    renderInline(n, block.children, state);
    return n;
  }
  /**
   * 将 Markdown 增量补丁更新到指定容器：
   * 仅替换/追加尾部发生变化的顶级块，稳定前缀节点原地保留，避免流式输出重置选区与滚动条。
   */
  const markdownState = new WeakMap();
  function patchMarkdown(container, source, options = {}) {
    source = String(source ?? '');
    let state = markdownState.get(container);
    if (!state) {
      state = { options, signatures: [] };
      markdownState.set(container, state);
      container.classList.add('prose');
      container.replaceChildren();
    }
    const sameControls = !!state.options.onCopyCode === !!options.onCopyCode &&
      !!state.options.onCopyPath === !!options.onCopyPath;
    state.options = options;
    if (state.source === source && sameControls) return container;
    const blocks = parseMarkdown(source), signatures = blocks.map((b) => JSON.stringify(b));
    // 不重挂稳定前缀：保留浏览器管理的选区、焦点与代码/表格滚动位置。
    let keep = 0;
    while (sameControls && keep < signatures.length && signatures[keep] === state.signatures[keep]) keep++;
    while (container.children.length > keep) container.lastElementChild.remove();
    const tail = document.createDocumentFragment();
    for (let i = keep; i < blocks.length; i++) tail.append(renderBlock(blocks[i], state));
    container.append(tail);
    state.source = source;
    state.signatures = signatures;
    return container;
  }
  function renderMarkdown(source, options) {
    return patchMarkdown(el('div'), source, options);
  }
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
      list = el('div', 'select-options'), empty = el('p', 'select-empty', t('common.noMatchOption'));
    list.id = 'select-list-' + ++selectId;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', label);
    trigger.setAttribute('aria-controls', list.id);
    search.type = 'search';
    search.placeholder = t('common.searchOptions');
    search.setAttribute('role', 'combobox');
    search.setAttribute('aria-label', t('common.searchField', { label }));
    search.setAttribute('aria-autocomplete', 'list');
    search.setAttribute('aria-expanded', 'true');
    search.setAttribute('aria-controls', list.id);
    menu.append(search, list, empty);
    const popup = createPopup(menu);
    let all = options, visible = [], index = 0;
    value = String(value);
    function paintValue() {
      const text = all.find((o) => String(o.value) === value)?.label ?? t('common.selectOption');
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
        menu.setAttribute('aria-label', t('common.actionMenu'));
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
    taskOverview, quietMinutes, waitsForDeps, isPendingTask, parseMarkdown, stripMarkdown, renderMarkdown, patchMarkdown,
    closePopup: (restore) => activePopup?.(restore) };
})();
