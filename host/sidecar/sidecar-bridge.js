/* 模块地图：宿主主题 → 当前对话与同源快照 → 面板操作与外链。 */
(() => {
  'use strict';
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const subscriber = new Set();
  let taskId = null, revision = null, latest = null, connected = null;
  let timer, request = null, failures = 0, again = false, generation = 0;
  const host = window.sidecar;
  // 右栏还没拿到会话 ID 时明确传 null，仍可浏览已有历史。
  const conversation = {id:host?.conversationId || null,
    ...(!host?.getWorkspaceUris && !host?.onWorkspaceChange ? {workspaceUris:[]} : {})};
  function updateWorkspace(uris) {
    if (!Array.isArray(uris)) return;
    const paths = uris.filter(uri => typeof uri === 'string').slice(0,16);
    if (JSON.stringify(paths) === JSON.stringify(conversation.workspaceUris)) return;
    conversation.workspaceUris = paths;
    invalidate();
  }
  if (conversation.id) {
    // 工作区推送可能比第一张快照晚，不阻塞 UI。SDK 支持时订阅后续变化。
    if (host.onWorkspaceChange) host.onWorkspaceChange(updateWorkspace);
    else if (host.getWorkspaceUris) void Promise.resolve(host.getWorkspaceUris()).then(updateWorkspace,()=>{});
  }

  // 宿主从 preload.js 把主题变量写进根节点的内联样式。有些版本只给背景色，
  // 没有明确的 color-scheme；此时用宿主背景判断，不被面板自己的默认 CSS 干扰。
  function backgroundScheme(value) {
    const hex = value.trim().match(/^#([\da-f]{3}|[\da-f]{6})$/i)?.[1];
    const digits = hex?.length === 3 ? [...hex].map(c => c + c).join('') : hex;
    const rgb = digits ? digits.match(/../g).map(c => parseInt(c,16)) :
      value.match(/^rgba?\(\s*([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)/i)?.slice(1).map(Number);
    return rgb ? (rgb[0]*0.2126 + rgb[1]*0.7152 + rgb[2]*0.0722 < 128 ? 'dark' : 'light') : null;
  }
  function syncTheme() {
    const style = name => root.style.getPropertyValue(name).trim();
    const scheme = style('color-scheme') || style('--color-scheme');
    const theme = /^(dark|light)(?:\s+only)?$/.test(scheme) ? scheme.split(' ')[0] :
      backgroundScheme(style('--background') || style('--color-background-primary') || style('--vscode-editor-background'))
      || (media.matches ? 'dark' : 'light');
    root.dataset.theme = theme;
    root.dataset.colorScheme = theme; // 旧样式仍使用此属性。
  }
  new MutationObserver(syncTheme).observe(root, {attributes:true, attributeFilter:['style']});
  media.addEventListener('change',syncTheme);
  syncTheme();

  function signal(on) {
    if (connected === on) return;
    connected = on;
    for (const s of subscriber) s.onConnection(on);
  }
  async function post(url, body, signal, uploadHeaders) {
    const options = {method:'POST', mode:'same-origin', headers:uploadHeaders || {'Content-Type':'application/json'},
      body:uploadHeaders ? body : JSON.stringify(body), signal};
    // preload 提供同源 fetch 封装，自动附带宿主令牌；离线预览用原生 fetch。
    const response = await (window.sidecar?.fetch ? window.sidecar.fetch(url,options) : window.fetch(url,options));
    if (response.ok && url === '/api/media') return response.blob();
    const data = await response.json();
    // bridge.js 先于词典加载；请求发出时再读取当前语言。
    if (!response.ok) {
      const i18n = window.summonI18n;
      throw Error(i18n.translateSystemError(data.error || i18n.t('error.daemonUnreachable')));
    }
    return data;
  }
  function schedule(delay) {
    clearTimeout(timer);
    if (subscriber.size) timer = setTimeout(refresh,delay);
  }
  function nextDelay() {
    if (document.hidden) return 8000;
    if (failures) return Math.min(4000,1500 * 2 ** (failures-1));
    // 排队、执行和等待人工输入仍会变化；待主脑验收已释放执行槽，使用普通间隔。
    return latest?.tasks.some(t => ['queued','running','waiting'].includes(t.status)) ? 750 : 2200;
  }
  async function refresh() {
    clearTimeout(timer);
    if (!subscriber.size) return;
    if (request) { again = true; return; }
    const current = new AbortController(), version = generation;
    request = current;
    try {
      const state = await post('/api/snapshot',{
        ...(!latest ? {panelOpened:true} : {}), ...(taskId ? {taskId} : {}),
        conversation,
        ...(revision == null ? {} : {since:revision,...(latest.currentKey ? {currentKey:latest.currentKey} : {})})
      },current.signal);
      if (request !== current || version !== generation) return;
      failures = 0;
      if (!state.unchanged) {
        latest = state;
        revision = state.revision;
        for (const s of subscriber) s.onState(state);
      }
      signal(true);
    } catch {
      if (request === current && version === generation) { failures++; signal(false); }
    } finally {
      if (request === current) {
        request = null;
        const delay = again ? 0 : nextDelay();
        again = false;
        schedule(delay);
      }
    }
  }
  function invalidate() {
    revision = null;
    generation++;
    if (request) again = true; else schedule(0);
  }
  function abortRefresh() {
    request?.abort();
    request = null;
    again = false;
    clearTimeout(timer);
  }
  function selectTask(id) {
    if (id === taskId) return;
    taskId = id || null;
    invalidate();
  }
  document.addEventListener('visibilitychange',() => schedule(document.hidden ? 8000 : 0));
  window.summonBridge = {
    mode:'sidecar',
    subscribe(onState,onConnection) {
      const entry = {onState,onConnection};
      subscriber.add(entry);
      if (connected != null) onConnection(connected);
      if (latest) onState(latest);
      if (subscriber.size === 1) schedule(0);
      return () => { subscriber.delete(entry); if (!subscriber.size) abortRefresh(); };
    },
    selectTask,
    uploadAttachment(file,meta={}) {
      const headers = {'Content-Type':'application/octet-stream',
        'X-Attachment-Name':encodeURIComponent(file.name || 'attachment'),
        'X-Attachment-Mime':encodeURIComponent(file.type || 'application/octet-stream')};
      if (meta.taskId) headers['X-Task-Id'] = encodeURIComponent(meta.taskId);
      const parentId = meta.parentId || (!meta.taskId && conversation.id);
      if (parentId) headers['X-Parent-Id'] = encodeURIComponent(parentId);
      return post('/api/attachments/upload',file,meta.signal,headers);
    },
    // 返回 Blob；创建 ObjectURL 的视图负责在替换或销毁时 revoke。
    fetchMedia(params) { return post('/api/media',params); },
    fetchReport(taskId,reportId) { return post('/api/report',{taskId,reportId}); },
    async action(name,payload={}) {
      if (name === 'dispatch' && payload.useCurrentConversation) {
        const {useCurrentConversation:unused,...rest} = payload;
        if (!conversation.id || rest.parentId !== conversation.id) throw Error(window.summonI18n.t('dispatch.parentSwitched'));
        payload = {...rest,conversation};
      }
      const data = await post('/api/action',{action:name,payload});
      // 只读操作和独立更新引擎都不改变调度快照。
      if (!['snapshot','inspect','locate','listContext','updateStatus','checkUpdate','applyUpdate'].includes(name)) invalidate();
      return data;
    },
    openLink(url) {
      if (typeof url !== 'string' || !url.startsWith('https://')) return {opened:false};
      try {
        new URL(url);
        // noopener 下标准浏览器可能不返回窗口句柄；未能确认时可复制链接。
        const win = window.open(url,'_blank','noopener,noreferrer');
        return {opened:Boolean(win)};
      } catch { return {opened:false}; }
    },
    reconnect() {
      abortRefresh();
      failures = 0;
      revision = null;
      generation++;
      return refresh();
    }
  };
})();
