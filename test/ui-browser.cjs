'use strict';
/** 面板交互检查：用独立测试数据模拟宿主推送，绝不触发 Codex 调用。 */
const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  http = require('node:http'),
  os = require('node:os');
let chromium;
try {
  ({ chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright'));
} catch (e) {
  if (e.code !== 'MODULE_NOT_FOUND') throw e;
}
const root = path.join(__dirname, '..', 'ui');
const browserOptions = {skip:!chromium && '设置 PLAYWRIGHT_PATH 或提供 Playwright 后运行'};
const captureDir = () => {
  const dir=process.env.UI_CAPTURE_DIR || path.join(os.tmpdir(),'summon-hud-ui');
  fs.mkdirSync(dir,{recursive:true});
  return dir;
};

async function serveSidecar(t, options) {
  const {createSidecarHandlers}=await import('../host/sidecar/main.mjs');
  const handle=createSidecarHandlers(options);
  const server=http.createServer(async(req,res)=>{
    // Playwright 注入固定色板，宿主的 SDK 预加载由测试显式模拟。
    if(req.url==='/preload.js'){res.setHeader('content-type','application/javascript');return res.end('');}
    const r=await handle(req);
    res.writeHead(r.status,{'content-type':r.contentType,...r.headers});res.end(r.body);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  return 'http://127.0.0.1:'+server.address().port;
}

// Antigravity 2.38.0 Onyx 的 20 个基础变量。--muted 是半透明填色，不是灰字。
function onyxTokens(dark) {
  const translucent = (a, b) => dark ? `rgb(255 255 255 / ${a})` : `rgb(10 10 12 / ${b})`;
  const background = dark ? '#070708' : '#FFFFFF', primary = dark ? '#2F71E3' : '#2F75C3';
  return {
    '--background': background,
    '--content': background,
    '--foreground': dark ? '#FFFFFF' : '#0A0A0C',
    '--primary': primary,
    '--accent': primary,
    '--primary-foreground': '#FFFFFF',
    '--secondary': translucent(0.075, 0.06),
    '--secondary-foreground': dark ? '#BCBDC6' : '#3F3F46',
    '--muted': translucent(0.042, 0.038),
    '--muted-foreground': dark ? '#87888F' : '#71717A',
    '--placeholder': dark ? '#636470' : '#8E8E95',
    '--sidebar': dark ? '#111114' : '#FAFAFA',
    '--sidebar-secondary': translucent(0.09, 0.075),
    '--sidebar-muted': translucent(0.048, 0.042),
    '--card': dark ? '#131317' : '#FFFFFF',
    '--card-border': translucent(0.08, 0.07),
    '--border': translucent(0.06, 0.06),
    '--code-foreground': 'color-mix(in oklab, var(--secondary-foreground) 65%, var(--primary))',
    '--error': dark ? '#DE5555' : '#F05151',
    '--editor-font-family': '"Google Sans Code", ui-monospace, monospace',
  };
}

// 让浏览器按绘制顺序叠加计算色（包括 color-mix、rgba），再读出 sRGB 像素算相对亮度。
async function measureContrast(page, checks) {
  return page.evaluate((checks) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const backdrops = (el) => {
      const colors = [];
      for (let node = el; node; node = node.parentElement)
        colors.unshift(getComputedStyle(node).backgroundColor);
      return colors;
    };
    const luminance = (colors) => {
      ctx.clearRect(0, 0, 1, 1);
      for (const color of colors) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
      }
      const pixel = ctx.getImageData(0, 0, 1, 1).data;
      if (pixel[3] !== 255) throw Error('测试色板必须有不透明的画布底色');
      return [.2126, .7152, .0722].reduce((sum, weight, index) => {
        const s = pixel[index] / 255;
        return sum + weight * (s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4);
      }, 0);
    };
    return checks.flatMap(([label, selector, property = 'color', pseudo = null, outside = false, underlay]) => {
      const nodes = [...document.querySelectorAll(selector)].filter(n => n.checkVisibility());
      if (!nodes.length) throw Error('找不到可见的对比度检查对象：' + selector);
      return nodes.map(el => {
        const style = getComputedStyle(el, pseudo), fg = style[property];
        if (property === 'outlineColor' && (style.outlineStyle === 'none' || !el.matches(':focus-visible')))
          throw Error('没有可见的键盘焦点：' + selector);
        if (property === 'borderTopColor' && (style.borderTopStyle === 'none' || style.borderTopWidth === '0px'))
          throw Error('控件没有边界：' + selector);
        const bg = backdrops(outside ? el.parentElement : el);
        // 分段条的选中色是一块位于按钮下方的滑块，不是按钮的祖先。
        if (underlay) bg.splice(-1, 0, getComputedStyle(el.parentElement.querySelector(underlay)).backgroundColor);
        if (pseudo === '::placeholder' && style.opacity !== '1') throw Error('浏览器降低了占位字的不透明度');
        const a = luminance(bg), b = luminance([...bg, fg]);
        const threshold = property === 'color' ? 4.5 : 3;
        return { label, threshold, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
      });
    });
  }, checks);
}

async function checkHostThemes(t, browser, fixture) {
  for (const [name, pattern] of [
    ['style.css', /(--[\w-]+)\s*:/g],
    ['app.js', /\.style\.setProperty\(['"](--[\w-]+)/g],
    ['components.js', /\.style\.setProperty\(['"](--[\w-]+)/g],
  ]) {
    for (const [, token] of fs.readFileSync(path.join(root, name), 'utf8').matchAll(pattern))
      assert.match(token, /^--hud-/, `HUD 不能写宿主变量：${name} ${token}`);
  }
  const state = structuredClone(fixture);
  state.tasks[0].contextIds = ['fixture-note'];
  state.contextCounts = { [state.tasks[0].parentId]:2 };
  state.uiPrefs = { fontScale: 'lg' };
  state.revision = 1;
  const update = { status: 'update_available', checkedAt: '2026-12-07T08:00:00.000Z',
    candidate: { version: '2.2.0', commit: '0123abcd'.repeat(5), title: '改进任务时间线的可读性' } };
  let finishCheck, checkStarted;
  const base = await serveSidecar(t, { updater: {
    getUpdateStatus: () => update,
    checkForUpdates: () => new Promise(resolve => {
      finishCheck = () => resolve(update);
      checkStarted();
    }),
  }, call: async (action, payload) => {
    if (action === 'snapshot') {
      const detailTaskId = payload.taskId || state.detailTaskId;
      return { ...state, detailTaskId, tasks: state.tasks.map(({ events, ...task }) =>
        task.id === detailTaskId ? { ...task, events } : task) };
    }
    if (action === 'uiPrefs') return Object.assign(state.uiPrefs, payload);
    throw Error('未预期的色板测试操作：' + action);
  } });
  const page = await browser.newPage({ colorScheme: 'light', reducedMotion: 'reduce', locale: 'zh-CN' });
  await page.addInitScript(() => {
    // 色板断言用固定语言，不随测试机或 Sidecar 的系统语言改变。
    Object.defineProperty(window, '__SUMMON_PANEL_META__', {
      get: () => window.testPanelMeta, set: (meta) => { window.testPanelMeta = { ...meta, systemLocale: 'zh-CN' }; },
    });
  });
  t.after(async () => { finishCheck?.(); await page.close(); });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(base);
  await page.getByRole('heading', { name: state.tasks[0].title }).waitFor();
  for (const theme of ['dark', 'light']) {
    const dark = theme === 'dark';
    await page.setViewportSize({ width: 940, height: 760 });
    // 模拟实际 preload：根节点内联变量 + body 内联画布、前景和字体。
    await page.evaluate(tokens => {
      for (const [key, value] of Object.entries(tokens)) document.documentElement.style.setProperty(key, value);
      Object.assign(document.body.style, {
        margin: '0', padding: '0', background: 'var(--background, #fafafa)', color: 'var(--foreground, #333)',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      });
    }, onyxTokens(dark));
    await page.locator(`html[data-theme=${theme}]`).waitFor({state:'attached'});
    assert.deepEqual(await page.locator('.hud-shell').evaluate(n => {
      const hud = getComputedStyle(n), host = getComputedStyle(document.body);
      return [hud.backgroundColor, hud.color, hud.fontSize, hud.fontFamily !== host.fontFamily];
    }), [dark ? 'rgb(7, 7, 8)' : 'rgb(255, 255, 255)', dark ? 'rgb(255, 255, 255)' : 'rgb(10, 10, 12)', '16px', true]);
    const values = [];
    const measure = async checks => values.push(...await measureContrast(page, checks));
    const shot = name => page.screenshot({path:path.join(captureDir(), `onyx-${theme}-${name}.png`), animations:'disabled'});
    await page.locator('#task-context-tags').evaluate(n => { n.open = true; });
    await measure([
      ['已连接', '#connection.online'], ['会话计数', '.count'],
      ['已完成', '.status-tag.state-completed'], ['步骤摘要', '.step-summary'], ['步骤计时', '.step-stat'],
      ['搜索占位字', 'input[type=search]', 'color', '::placeholder'],
      ['资料标签', '.context-tag:not(.context-board-btn)'], ['蓝底资料按钮', '.context-board-btn'],
      ['搜索图标', '.search .ico', 'stroke'], ['搜索边框', '.search', 'borderTopColor', null, true],
      ['筛选箭头', '.select-trigger .select-arrow', 'stroke'],
      ['下拉边框', '.select-trigger', 'borderTopColor', null, true],
      ['计量条', '#limits .meter-track i', 'backgroundColor', null, true],
    ]);
    await shot('board');
    const search = page.getByRole('searchbox');
    await search.fill('分析应用');
    await measure([['搜索文字', 'input[type=search]'], ['搜索键盘焦点', '#search', 'outlineColor']]);
    await search.clear();
    await page.setViewportSize({ width: 520, height: 830 });
    await page.getByRole('button', { name:'调度设置' }).click();
    await page.getByRole('tab', { name:'Codex', exact:true }).click();
    await measure([
      ['返回工作台', '#settings-back'], ['辅助提示', '#settings-view .hint'], ['辅助说明', '#settings-view .subtext'],
      ['表单边框', '#settings-view input[type=number]', 'borderTopColor', null, true],
      ['主按钮', '#settings-view button.primary'],
    ]);
    await shot('settings');
    await page.getByRole('tab', { name:'界面与目录' }).click();
    const toggle = page.getByRole('switch', { name:'默认折叠过程步骤' });
    for (const checked of [true, false]) {
      if (await toggle.getAttribute('aria-checked') !== String(checked)) await toggle.click();
      const s = `.toggle-switch[aria-checked=${JSON.stringify(String(checked))}]`;
      await measure([
        [`开关描边 ${checked}`, s, 'borderTopColor', null, true],
        [`开关滑块 ${checked}`, s, 'backgroundColor', '::before'],
      ]);
    }
    await toggle.click(); // 还原默认折叠，下一张工作台截图保持同样的内容。
    await shot('interface');
    await page.getByRole('tab', { name:'协作与关于' }).click();
    const reward = page.getByAltText('朝禊ASOGI 微信赞赏码');
    await reward.evaluate(n => n.decode());
    assert.deepEqual(await reward.evaluate(n => [
      getComputedStyle(n.parentElement).backgroundColor, getComputedStyle(n).filter,
    ]), ['rgb(255, 255, 255)', 'none']);
    await measure([
      ['关于链接', '.about-link'], ['更新说明', '.update-candidate .subtext'], ['赞赏说明', '.reward-card .subtext'],
      ['选中设置页签', '#settings-view [role=tab][aria-selected=true]', 'color', null, false, 'i'],
    ]);
    await shot('about');
    const started = new Promise(resolve => { checkStarted = resolve; });
    await page.getByRole('button', { name:'检查更新', exact:true }).click();
    await started;
    const disabled = page.getByRole('button', { name:'立即增量更新' });
    assert(await disabled.isDisabled());
    assert.equal(await disabled.evaluate(n => getComputedStyle(n).opacity), '1');
    await measure([['禁用主按钮', '#version-update button.primary:disabled']]);
    finishCheck();
    finishCheck = undefined;
    await page.getByRole('button', { name:'检查更新', exact:true }).waitFor();
    await page.getByRole('button', { name:'返回工作台' }).click();
    for (const {label, ratio, threshold} of values)
      assert(ratio >= threshold, `${theme} ${label}: ${ratio.toFixed(2)}:1 < ${threshold}:1`);
    const minima = Object.fromEntries([...new Set(values.map(v => v.label))].map(label =>
      [label, Math.min(...values.filter(v => v.label === label).map(v => v.ratio)).toFixed(2)]));
    t.diagnostic(`Onyx ${theme} 对比度（同类元素最低值）：${JSON.stringify(minima)}`);
  }
  assert.deepEqual(errors, []);
}

test('真实 Sidecar 页面：新对话首单进入正确项目，右栏仍可浏览跨会话历史',browserOptions,async t=>{
  const {Desk}=require('../src/desk.cjs'), {Store}=require('../src/store.cjs');
  const {EventEmitter}=require('node:events'), {randomUUID}=require('node:crypto');
  const {pathToFileURL}=require('node:url');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'summon-first-task-ui-'));
  const roots=['工程甲','工程乙'].map(name=>path.join(dir,name));
  for(const cwd of roots)fs.mkdirSync(cwd);
  const ids=[randomUUID(),randomUUID()], child=randomUUID();
  const rows=new Map(ids.map((id,i)=>[id,{id,title:'新对话 '+(i+1),workspacePaths:[]} ]));
  rows.set(child,{id:child,parentConversationId:ids[0],nestingDepth:1});
  const store=new Store(dir);
  store.parent({id:'legacy-empty',title:'旧的空会话',createdAt:Date.now()});
  const codex=Object.assign(new EventEmitter(),{async connect(){},async open(){return {threadId:randomUUID()}},async turn(){return {turnId:'fixture'}},
    async limits(){return {}},async capabilities(){return {}},close(){}});
  const desk=new Desk(store,codex,{projectsDir:path.join(dir,'projects'),titleRetryMs:[],conversationReader:id=>rows.get(id)});
  t.after(async()=>{await desk.close();fs.rmSync(dir,{recursive:true,force:true});});
  await desk.call('registerParent',{id:'note-only',cwd:dir,title:'仅有资料的旧对话'});
  await desk.call('publishContext',{parentId:'note-only',title:'旧资料',content:'保留我'});
  const requests=[];
  const base=await serveSidecar(t,{updater:{getUpdateStatus:()=>({status:'up_to_date'})},call:(action,payload)=>{
    requests.push([action,payload]);return desk.call(action,payload);
  }});
  const browser=await chromium.launch({headless:true,executablePath:process.env.UI_CHROMIUM_PATH});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:365,height:650},colorScheme:'light',locale:'zh-CN'});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.addInitScript(uris=>{
    Object.defineProperty(window, '__SUMMON_PANEL_META__', {
      get: () => window.testPanelMeta, set: (meta) => { window.testPanelMeta = { ...meta, systemLocale: 'zh-CN' }; },
    });
    const p=new URLSearchParams(location.search);
    window.sidecar={conversationId:p.get('conv'),getWorkspaceUris:()=>{
      const roots=uris.slice(Number(p.get('root')||0));
      return p.has('wait') ? new Promise(resolve=>{window.sendWorkspace=()=>resolve(roots);}) : Promise.resolve(roots);
    }};
  },roots.map(dir=>pathToFileURL(dir).href));
  const current=page.locator('#current-conversation');
  for (const [i,id] of ids.entries()) {
    await page.goto(`${base}/?conv=${id}&root=${i}${i===0?'&wait':''}`);
    const send=current.getByRole('button',{name:'+ 派第一单'});
    if(i===0){
      await current.getByText('正在读取当前对话的工作目录…').waitFor();
      assert(await send.isHidden(),'工作区未到达不能派单到备用目录');
      await page.evaluate(()=>window.sendWorkspace());
    }
    await send.waitFor();
    assert.match(await current.getAttribute('title'),new RegExp(`^新对话 ${i+1}.* · 尚无任务$`));
    assert.equal(await page.locator('#tree').getByText('新对话 '+(i+1),{exact:true}).count(),0);
    assert(!store.parents().some(p=>p.id===id));
    if(i===0) await page.screenshot({path:path.join(captureDir(),'sidecar-current-first-task.png'),animations:'disabled'});
    await send.click();
    await page.getByLabel('任务说明',{exact:true}).fill('测试首单 '+(i+1));
    if(i===0) {
      await page.getByLabel('本次任务的工作目录').selectOption(roots[0]);
      assert.equal(await page.locator('.workspace-path').innerText(),roots[0]);
      await page.screenshot({path:path.join(captureDir(),'sidecar-multi-root-dispatch.png'),animations:'disabled'});
    }
    else assert.equal(await page.getByLabel('本次任务的工作目录').count(),0);
    await page.getByRole('button',{name:'派发给 Codex'}).click();
    await page.getByRole('heading',{name:'测试首单 '+(i+1)}).waitFor();
    const [task]=store.tasks().filter(row=>row.parentId===id);
    assert.deepEqual([task.parentId,task.cwd,task.prompt],[id,roots[i],'测试首单 '+(i+1)]);
    assert.equal(requests.findLast(([a])=>a==='dispatch')[1].conversation.id,id);
  }
  await page.goto(`${base}/?conv=${child}`);
  await current.getByText('当前为子代理会话，请回到父会话派任务。').waitFor();
  assert(await page.locator('#dispatch-current').isHidden());
  await page.goto(`${base}/`);
  await current.getByText('请先在当前对话发送消息，再派发任务。').waitFor();
  assert(await page.locator('#dispatch-current').isHidden());
  assert.equal(await page.locator('#task-actions').getByText('同会话派发').count(),0);
  await page.setViewportSize({width:1040,height:650});
  await page.goto(`${base}/?conv=${ids[0]}&root=0`);
  await page.locator('#tree').getByText('仅有资料的旧对话',{exact:true}).waitFor();
  assert.equal(await page.locator('#tree').getByText('旧的空会话').count(),0);
  for (const i of [1,2]) await page.locator('#tree').getByText('新对话 '+i,{exact:true}).waitFor();
  assert.equal(requests.findLast(([action])=>action==='snapshot')[1].conversation.id,ids[0]);
  assert.equal((await page.request.get(base+'/workspace')).status(),404);
  await t.test('主脑 codex_dispatch：删源后长说明折叠、展开和纯图均可从缩略图打开原图',async()=>{
    const {issue}=require('../host/binding.cjs'), {createServer}=require('../host/server.cjs');
    const {invoke}=createServer({dir,call:(action,payload)=>desk.call(action,payload)});
    const dispatch=async args=>{
      const hostBinding=issue({conversationId:ids[1],cwd:roots[1],toolCall:{id:randomUUID()}},'codex_dispatch',args,dir);
      return JSON.parse((await invoke('codex_dispatch',{...args,hostBinding})).content[0].text).taskId;
    };
    const upload=path.join(dir,'.user_uploaded');
    fs.mkdirSync(upload);
    const source=path.join(upload,'窄屏.png'), second=path.join(roots[1],'宽屏.png');
    fs.copyFileSync(path.join(root,'../docs/screenshots/sidepane-narrow.png'),source);
    fs.copyFileSync(path.join(root,'../docs/screenshots/workspace-wide.png'),second);
    const long=await dispatch({prompt:'对照截图检查布局\n'+'核对标题、按钮和输入框。\n'.repeat(20),attachments:[source,'宽屏.png']});
    const pure=await dispatch({attachments:[source]});
    fs.unlinkSync(source);
    fs.unlinkSync(second);
    await page.goto(base+'/?conv='+ids[1]+'&root=1');
    const select=async id=>page.locator('.task-row[data-key="'+id+'"]').click();
    const bubble=page.locator('.kind-user'), thumbs=bubble.locator('.attachments .thumbnail');
    const box=page.locator('#lightbox');
    const open=async()=>{
      const thumb=thumbs.first();
      await thumb.locator('img').waitFor();
      const dimensions=img=>[img.naturalWidth,img.naturalHeight];
      const size=await thumb.locator('img').evaluate(dimensions);
      assert(size.every(n=>n>0));
      await thumb.click();
      assert.deepEqual(await box.locator('img[alt="窄屏.png"]').evaluate(dimensions),size);
    };
    const close=async()=>{
      await page.keyboard.press('Escape');
      await box.waitFor({state:'hidden'});
    };
    await select(long);
    await bubble.locator('.foldable:not(.reading)').waitFor();
    await thumbs.nth(1).locator('img').waitFor();
    await page.screenshot({path:path.join(captureDir(),'sidecar-agent-folded.png'),animations:'disabled'});
    await open();
    await page.keyboard.press('ArrowRight');
    await box.locator('img[alt="宽屏.png"]').waitFor();
    await box.locator('.actual').click();
    assert(await box.locator('img').evaluate(n=>n.clientWidth===n.naturalWidth));
    await box.locator('[title="放大"]').click();
    assert(await box.locator('img').evaluate(n=>n.clientWidth>n.naturalWidth));
    await close();
    await bubble.locator('.prompt-toggle').click();
    await bubble.locator('.foldable.reading').waitFor();
    await open();
    await close();
    await select(pure);
    await page.getByRole('heading',{name:'窄屏.png'}).waitFor();
    assert.equal(await bubble.locator('.prompt-scroll:visible,.prompt-toggle:visible,.full-toggle:visible').count(),0);
    await thumbs.locator('img').waitFor();
    await page.screenshot({path:path.join(captureDir(),'sidecar-agent-image.png'),animations:'disabled'});
    await open();
    await close();
    const [{attachments}]=store.events(pure);
    const loads=requests.filter(([action,p])=>action==='resolveMedia' && p.attachmentId===attachments[0].id);
    assert(loads.length>=2 && loads.every(([,p])=>Object.keys(p).length===1));
  });
  assert.deepEqual(errors,[]);
});

test(
  '面板：宽/窄布局、实际父会话定位、流式刷新、回复、审批、派发与设置',
  { skip: !chromium && '设置 PLAYWRIGHT_PATH 或提供 Playwright 后运行' },
  async (ctx) => {
    const server = http.createServer((req, res) => {
      const files = { '/': 'index.html', '/components.js': 'components.js', '/app.js': 'app.js',
        '/style.css': 'style.css', '/assets/wechat-reward.jpg': 'assets/wechat-reward.jpg' };
      if (req.url === '/bridge.js') {
        res.setHeader('content-type', 'text/javascript');
        return res.end('');
      }
      const f = files[req.url];
      if (!f) {
        res.statusCode = 404;
        return res.end();
      }
      res.setHeader(
        'content-type',
        f.endsWith('.js')
          ? 'text/javascript'
          : f.endsWith('.css')
            ? 'text/css'
            : f.endsWith('.jpg') ? 'image/jpeg' : 'text/html; charset=utf-8',
      );
      res.end(fs.readFileSync(path.join(root, f)));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    ctx.after(() => server.close());
    const browser = await chromium.launch({ headless: true, executablePath: process.env.UI_CHROMIUM_PATH });
    ctx.after(() => browser.close());
    const page = await browser.newPage({
        viewport: { width: 1100, height: 750 },
        colorScheme: 'dark', locale: 'zh-CN',
      }),
      err = [];
    page.setDefaultTimeout(5500);
    page.on('pageerror', (e) => {
      err.push(e.message);
      console.error(e.message);
    });
    const t = new Date().setHours(0, 0, 0, 0),
      fixture = {
        parents: [
          { id: 'p', title: '梳理项目启动流程', titleSource: 'antigravity', locateText: '先梳理项目',
            cwd: 'E:\\Studio\\workspace', projectKey: 'cwd:e:\\studio\\workspace',
            projectName: 'workspace', projectRoot: 'E:\\Studio\\workspace' },
          { id: 'p2', title: '复核导入数据', projectKey: '__no_project__', projectName: '无项目',
            projectRoot: '', createdAt: t - 20 * 86400000 },
          {
            id: 'old',
            title: '历史会话',
            cwd: 'e:/studio/WORKSPACE/',
            projectKey: 'cwd:e:\\studio\\workspace',
            projectName: 'workspace',
            projectRoot: 'E:\\Studio\\workspace',
            createdAt: t - 2 * 86400000,
            lastActivityAt: t - 2 * 86400000,
          },
          {
            id: 'real',
            title: '校对文档',
            projectKey: 'project:docs',
            projectName: '产品手册',
            projectRoot: 'E:/Docs',
            createdAt: t,
          },
        ],
        settings: {
          model: 'gpt-test',
          effort: 'medium',
          permission: 'danger-full-access',
          maxConcurrent: 3,
          defaultWaitCapSec: 600,
          sharedContextEnabled: true,
        },
        limits: { fiveHour: { usedPercent: 26 }, weekly: { usedPercent: 18 } },
        connection: {
          daemon: { ok: true, pid: 3521, startedAt: Date.now() - 45_000, version: require('../package.json').version },
          codex: { status: 'idle', binaryKind: 'store', binaryPath: 'C:\\Program Files\\WindowsApps\\codex.exe', reconnectCount: 2 },
          antigravity: { endpointReady: true, titleSyncOk: true, lastSyncedAt: t },
        },
        models: [
          { id: 'gpt-test', name: 'Codex 测试模型', efforts: ['low', 'medium', 'high'] },
          ...Array.from({ length: 6 }, (_, i) => ({ id: 'analysis-' + i, name: '分析模型 ' + i, efforts: ['high'] })),
        ],
        capabilities: { skills: ['测试技能'], plugins: ['测试插件'], tools: ['测试工具'] },
        detailTaskId: 'a',
        uiPrefs: { taskOpenPosition:'top' },
        tasks: [
          {
            id: 'a',
            parentId: 'p',
            title: '分析应用启动时的依赖关系',
            createdAt: t,
            startedAt: t,
            turnStartedAt: t,
            updatedAt: t + 49000,
            finishedAt: t + 49000,
            summary: '首屏只需配置与路由，统计上报可以延后加载。',
            model: 'gpt-test',
            effort: 'medium',
            permission: 'read-only',
            status: 'completed',
            context: { used: 13320, limit: 128000 },
            events: [
              {
                id: '1',
                kind: 'user',
                title: '任务说明',
                time: t,
                text: '请梳理应用启动时的依赖关系，并指出能延后加载的模块。',
              },
              {
                id: '2',
                kind: 'progress',
                title: '阶段汇报',
                time: t + 1200,
                text: '先读取入口与配置，再按实际导入顺序整理。',
              },
              {
                id: '3',
                kind: 'tool',
                title: '读取启动入口',
                time: t + 6000,
                durationMs: 1420,
                status: 'completed',
                text: '读取 application.ts 与 bootstrap.ts',
              },
              {
                id: '4',
                kind: 'message',
                title: '分析结果',
                time: t + 41000,
                text: '启动分为两个阶段：配置加载与视图挂载。\\n\\n- 保留：应用配置与路由。\\n- 延后：统计上报可以在首屏出现后启动。'.replaceAll(
                  '\\n',
                  '\n',
                ),
              },
            ],
          },
          {
            id: 'b',
            parentId: 'p',
            title: '检查配置示例',
            summary: '等待可用运行名额。',
            status: 'queued',
            events: [],
          },
          { id: 'c', parentId: 'p2', title: '检查导入文件', status: 'completed', events: [] },
        ],
      };
    await page.addInitScript((s) => {
      window.fixture = s;
      window.calls = [];
      window.__SUMMON_PANEL_META__ = { version: '2.1.2', commit: '62ee39c8', rewardSrc: '/assets/wechat-reward.jpg' };
      window.updateStatus = { status: 'not_checked', checkedAt: null, candidate: null };
      let on;
      const snap = () => {
        const x = structuredClone(s);
        for (const task of x.tasks) if (task.id !== x.detailTaskId) delete task.events;
        on(x);
      };
      window.tick = snap;
      window.summonBridge = {
        mode: 'sidecar',
        subscribe(fn, status) {
          on = fn;
          window.link = status;
          status(true);
          snap();
        },
        selectTask(id) {
          window.calls.push(['selectTask', id]);
          s.detailTaskId = id;
          snap();
        },
        openLink(url) {
          window.calls.push(['openLink', url]);
          return { opened: !window.denyLinks };
        },
        async reconnect() { window.link(Boolean(window.bridgeReconnects)); },
        async action(k, p) {
          window.calls.push([k, p]);
          if (k === 'updateStatus') return window.updateStatus;
          if (k === 'checkUpdate' || k === 'applyUpdate') {
            if (window.holdUpdate === k) return new Promise((resolve) => { window.finishUpdate = resolve; });
            return window.updateStatus;
          }
          if (k === 'reply' && window.failReply) throw Error('回复暂未送达');
          if (k === 'uiPrefs') s.uiPrefs = { ...s.uiPrefs, ...p };
          if (k === 'dispatch') return { taskId: 'b' };
          if (k === 'settings') {
            if (window.failSettings) throw Error('暂时无法保存设置');
            return Object.assign(s.settings, p);
          }
          if (k === 'healthCheck') return { connection: s.connection, limits: s.limits };
          if (k === 'refreshLimits') return window.quotaResult || { ...s.limits, status: 'ready' };
          if (k === 'reconnectCodex') {
            s.connection.codex.status = window.reconnectStatus || 'connected';
            return s.connection;
          }
          if (k === 'syncTitles') return { parents: s.parents.filter((x) => !p.parentId || p.parentId === x.id), antigravity: s.connection.antigravity };
          if (k === 'listContext') return structuredClone(window.items.filter((x) => x.parentId === p.parentId));
          if (k === 'publishContext') {
            const old = window.items.find((x) => x.parentId === p.parentId && x.key === p.key);
            const item = { id: old?.id || 'ctx-' + (window.items.length + 1), ...p, updatedAt: Date.now() };
            window.items = [item, ...window.items.filter((x) => x.id !== item.id)];
            return item;
          }
          if (k === 'deleteContext') {
            window.items = window.items.filter((x) => x.id !== p.id);
            return { deleted: true };
          }
          return {};
        },
      };
      window.items = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true, value: { writeText: async (value) => { window.copied = value; } },
      });
    }, fixture);
    // 正常访问本地页面，只替换桥，不绕过页面自己的订阅、操作或 DOM 代码。
    await page.clock.install();
    await page.goto('http://127.0.0.1:' + server.address().port);
    assert.equal(await page.title(), 'agy召唤符 · Codex 调度台');
    assert.equal(await page.locator('.signature strong').textContent(), 'agy召唤符');
    await page.getByRole('heading', { name: fixture.tasks[0].title }).waitFor();
    const artifacts = process.env.UI_CAPTURE_DIR || path.join(os.tmpdir(), 'summon-hud-ui');
    fs.mkdirSync(artifacts, { recursive: true });
    // 两种栏宽使用同一组控件。按实际字体测量最长选项，而非只检查页面没有横向滚动。
    async function checkFilterRows() {
      const ok = await page.evaluate(() => {
        const glider = document.querySelector('.segmented').getBoundingClientRect();
        const [a, b] = [...document.querySelectorAll('.filter-selects [role=combobox]')];
        const rect = a.getBoundingClientRect(),
          other = b.getBoundingClientRect();
        return (
          rect.top >= glider.bottom &&
          rect.top === other.top &&
          Math.abs(rect.width - other.width) < 1 &&
          [a, b].every((n) => {
            const text = n.querySelector('.select-value'), arrow = n.querySelector('.select-arrow');
            return text.scrollWidth <= text.clientWidth &&
              text.getBoundingClientRect().right < arrow.getBoundingClientRect().left;
          })
        );
      });
      assert(ok, '分段条应独占上行，两个等宽下拉的文字区不得侵入箭头');
    }
    async function selectOption(trigger, name, on = page) {
      await trigger.click();
      await on.getByRole('option', { name, exact: true }).click();
    }
    await checkFilterRows();
    await page.screenshot({ path: path.join(artifacts, 'desktop.png'), animations: 'disabled' });
    await ctx.test('静默更新：启动与回前台读缓存，键盘直达更新卡，宽窄明暗主题都不溢出', async (sub) => {
      sub.after(async () => {
        await page.setViewportSize({ width: 1100, height: 750 });
        await page.emulateMedia({ colorScheme: 'dark' });
      });
      const notice = page.locator('#update-notice');
      const candidate = {
        version: '2.2.0', commit: '0123abcd'.repeat(5), shortCommit: '0123abcd',
        title: '减少协作面板首次打开时的等待，让长任务的状态更容易读',
      };
      const state = { status: 'update_available', checkedAt: '2026-12-07T08:00:00.000Z', candidate };
      const reads = () => page.evaluate(() => window.calls.filter(([k]) => k === 'updateStatus').length);
      assert.equal(await reads(), 1);
      assert(await notice.isHidden());
      await page.evaluate((state) => { window.updateStatus = state; }, state);
      await page.clock.fastForward(15_000);
      await notice.waitFor();
      assert.equal(await reads(), 2);
      assert(await page.locator('#toast').isHidden());
      const status = async (status) => {
        await page.clock.fastForward(2100);
        const before = await reads();
        await page.evaluate((status) => {
          window.updateStatus.status = status;
          document.dispatchEvent(new Event('visibilitychange'));
          window.dispatchEvent(new Event('focus'));
        }, status);
        assert.equal(await reads(), before + 1);
      };
      for (const value of ['up_to_date', 'not_checked', 'access_required', 'offline', 'timeout', 'git_unavailable', 'error']) {
        await status(value);
        assert(await notice.isHidden(), value);
      }
      await status('update_available');
      const card = page.getByRole('region', { name: '版本与更新' });
      const about = page.getByRole('region', { name: '关于 agy召唤符' });
      const reward = page.getByAltText('朝禊ASOGI 微信赞赏码');
      for (const width of [960, 365]) {
        for (const colorScheme of ['dark', 'light']) {
          await page.setViewportSize({ width, height: 740 });
          await page.emulateMedia({ colorScheme });
          await page.waitForFunction((theme) => document.documentElement.dataset.colorScheme === theme, colorScheme);
          assert.equal(await notice.locator('span').isVisible(), width === 960);
          assert.equal(await notice.locator('svg').isVisible(), true);
          assert.deepEqual(await page.evaluate(() => {
            const controls = [...document.querySelectorAll('.topbar > *, .signature > *')].filter((n) => n.clientWidth);
            return controls.filter((n) => n.getBoundingClientRect().right > innerWidth || n.scrollWidth > n.clientWidth + 1)
              .map((n) => [n.id || n.localName, n.clientWidth, n.scrollWidth, n.getBoundingClientRect().right]);
          }), []);
          await page.locator('#quota-btn').focus();
          await page.keyboard.press('Tab');
          assert(await notice.evaluate((n) => n === document.activeElement && n.matches(':focus-visible')));
          await page.screenshot({ path: path.join(artifacts, `update-bar-${width}-${colorScheme}.png`), animations: 'disabled' });
          await page.keyboard.press('Enter');
          assert(await card.evaluate((n) => n === document.activeElement &&
            n.getBoundingClientRect().top >= n.closest('.settings-panel').getBoundingClientRect().top));
          assert.equal(await page.getByRole('tab', { name: '协作与关于' }).getAttribute('aria-selected'), 'true');
          assert(await page.evaluate(() => [...document.querySelectorAll('[role=tab]')].every((n) =>
            document.getElementById(n.getAttribute('aria-controls'))?.getAttribute('role') === 'tabpanel')));
          await reward.evaluate((n) => n.decode());
          assert.deepEqual(await reward.evaluate((n) => {
            const frame = getComputedStyle(n.parentElement), img = getComputedStyle(n);
            const panel = n.closest('.settings-panel');
            return { loaded: n.naturalWidth > 0, frame: frame.backgroundColor, padding: frame.paddingTop,
              filter: img.filter, opacity: img.opacity, layout: getComputedStyle(n.closest('.reward-card')).flexDirection,
              fits: panel.scrollWidth === panel.clientWidth && document.documentElement.scrollWidth === innerWidth };
          }), { loaded: true, frame: 'rgb(255, 255, 255)', padding: '10px', filter: 'none', opacity: '1',
            layout: width === 365 ? 'column' : 'row', fits: true });
          await page.screenshot({ path: path.join(artifacts, `settings-about-${width}-${colorScheme}.png`), animations: 'disabled' });
          if (width === 365) {
            await reward.scrollIntoViewIfNeeded();
            await page.screenshot({ path: path.join(artifacts, `reward-${colorScheme}.png`), animations: 'disabled' });
          }
          await page.getByRole('button', { name: '返回工作台' }).click();
          assert(await notice.evaluate((n) => n === document.activeElement));
        }
      }
      await notice.click();
      assert.match(await about.innerText(), /agy召唤符[\s\S]*v2\.1\.2[\s\S]*62ee39c8[\s\S]*以此符召唤来自 Codex 的灵体们，为你而战/);
      const author = about.getByRole('link', { name: '朝禊ASOGI' });
      const repo = about.getByRole('link', { name: 'GitHub 仓库' });
      assert.equal(await author.getAttribute('href'), 'https://space.bilibili.com/315312');
      assert.equal(await repo.getAttribute('href'), 'https://github.com/AsaMisogi/antigravity-summon-hud');
      assert.equal(await repo.getAttribute('target'), '_blank');
      assert.equal(await repo.getAttribute('rel'), 'noopener noreferrer');
      await author.click();
      assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), ['openLink', 'https://space.bilibili.com/315312']);
      assert(await page.locator('#toast').isHidden());
      await page.evaluate(() => { window.denyLinks = true; });
      await repo.click();
      assert.equal(await page.evaluate(() => window.copied), 'https://github.com/AsaMisogi/antigravity-summon-hud');
      assert.match(await page.locator('#toast').textContent(), /链接已复制/);
      await page.evaluate(() => { document.querySelector('#toast').hidden = true; window.holdUpdate = 'checkUpdate'; });
      await card.getByRole('button', { name: '检查更新' }).click();
      assert(await card.getByRole('button', { name: '检查中…' }).isDisabled());
      assert(await card.getByRole('button', { name: '立即增量更新' }).isDisabled());
      await page.evaluate((state) => window.finishUpdate(state), state);
      await card.getByText('发现可用更新').waitFor();
      assert.match(await card.innerText(), /上次检查：[\s\S]*v2\.2\.0[\s\S]*0123abcd/);
      assert(await card.getByText(candidate.title, { exact: true }).isVisible());
      assert.equal(await page.locator('#version-update time').getAttribute('datetime'), state.checkedAt);

      const install = card.getByRole('button', { name: '立即增量更新' });
      await page.evaluate(() => { window.holdUpdate = 'applyUpdate'; });
      await install.click();
      assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), ['applyUpdate', { commit: candidate.commit }]);
      assert(await card.getByRole('button', { name: '更新中…' }).isDisabled());
      await page.evaluate(() => window.finishUpdate({ status: 'busy', message: '请等待运行中的任务结束后再更新' }));
      await card.getByText('请等待运行中的任务结束后再更新').waitFor();
      assert(await install.isEnabled());
      await install.click();
      await page.evaluate((candidate) => window.finishUpdate({ status: 'error', candidate, message: '未能切换，已恢复旧版' }), candidate);
      await card.getByText('未能切换，已恢复旧版').waitFor();
      assert(await install.isEnabled());
      await install.click();
      await page.evaluate(() => {
        window.updateStatus = { status: 'updated_pending_reload', checkedAt: window.updateStatus.checkedAt };
        window.finishUpdate(window.updateStatus);
      });
      await card.getByText('更新已安装，请重启或重载 Antigravity 生效').waitFor();
      assert.match(await notice.getAttribute('aria-label'), /待重启/);
      assert(await install.isHidden());
      assert.equal(await page.locator('dialog[open]').count(), 0);
      assert(await page.locator('#toast').isHidden());
      await page.getByRole('tab', { name: 'Codex', exact: true }).click();
      await page.getByRole('button', { name: '返回工作台' }).click();
      await status('up_to_date');
      assert(await notice.isHidden());
    });
    await ctx.test('真实 Sidecar：Antigravity 2.38.0 深浅主题对比度和字号隔离', {timeout:15000}, async (themeTest) => {
      await checkHostThemes(themeTest,browser,fixture);
    });
    await ctx.test('剩余窗口原位更新，支持单周套餐和手动刷新', async () => {
      // 检查两个窗口的数值和缩放，再用真实节点引用证明流式推送没有重建控件。
      const quota = page.locator('#limits');
      assert.match(await quota.innerText(), /74%/);
      assert.match(await quota.innerText(), /82%/);
      assert.equal(
        await quota
          .locator('.meter-track i')
          .first()
          .evaluate((n) => n.style.transform),
        'scaleX(0.74)',
      );
      await page.locator('#quota-btn').click();
      await page.evaluate(() => {
        window.meter = document.querySelector('#limits [data-key=weekly] i');
        window.fixture.limits = {
          status: 'ready',
          planType: 'prolite',
          weekly: { usedPercent: 72, resetsAt: Date.now() + 190000000 },
          updatedAt: Date.now(),
          resetCreditsCount: 1,
        };
        window.tick();
      });
      assert.equal(await quota.locator('.meter').count(), 1);
      assert.equal(await page.locator('#meters strong').innerText(), '剩余 28%');
      assert.equal(await page.locator('#meters .health').innerText(), '偏低');
      assert.match(await page.locator('#quota-note').innerText(), /Pro Lite/);
      assert(await page.evaluate(() => window.meter === document.querySelector('#limits i')));
      await page.locator('#refresh').click();
      assert.equal((await page.evaluate(() => window.calls.at(-1)))[0], 'refreshLimits');
      await page.screenshot({ path: path.join(artifacts, 'quota.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
    });
    await ctx.test('三级目录、排序与日期筛选', async () => {
      const project = page
        .locator('.project')
        .filter({ has: page.locator(':scope > .branch-line .name', { hasText: 'workspace' }) });
      assert.equal(await page.locator('.project').count(), 3);
      await page.getByRole('button', { name: /无项目/ }).click();
      assert.equal(
        await page.getByRole('button', { name: /无项目/ }).getAttribute('aria-expanded'),
        'false',
      );
      await project.locator('.branch-head').first().click();
      assert(await project.locator(':scope > .fold').evaluate((n) => n.inert));
      await project.locator('.branch-head').first().click();
      const parents = project.locator('.parent .branch-head .name');
      assert.equal(await parents.first().innerText(), '梳理项目启动流程');
      await selectOption(page.locator('#sortBy'), '最早活动');
      assert.equal(await parents.first().innerText(), '梳理项目启动流程');
      await selectOption(page.locator('#sortBy'), '最近活跃');
      await selectOption(page.locator('#dateFilter'), '今天');
      assert.equal(await parents.count(), 1);
      await selectOption(page.locator('#dateFilter'), '近 7 天');
      assert.equal(await parents.count(), 2);
      await selectOption(page.locator('#dateFilter'), '自定义');
      await page.locator('#dateFrom').fill('2099-01-01');
      assert(await page.locator('#directory-tools').isVisible());
      await page.getByRole('button', { name: '清除筛选' }).click();
      await selectOption(page.locator('#sortBy'), '创建时间');
      assert.equal(await parents.first().innerText(), '梳理项目启动流程');
      await selectOption(page.locator('#sortBy'), '最近活跃');
      const head = page.locator('.parent .branch-head').filter({ hasText: '梳理项目启动流程' });
      await head.click();
      assert.equal(await head.getAttribute('aria-expanded'), 'false');
      await head.click();
      await page.getByRole('button', { name: '全部折叠' }).click();
      await page.getByRole('button', { name: '全部展开' }).click();
      await page.locator('[data-tab=active]').click();
      assert.equal(await page.locator('.task-row').count(), 1);
      await page.locator('[data-tab=waiting]').click();
      await page.getByRole('button', { name: '清除筛选' }).click();
      await page.waitForFunction(() =>
        window.calls.some(([k, p]) => k === 'uiPrefs' && p.viewTab === 'all'),
      );
    });
    await ctx.test('事件 ID 不变时，只有结构类别改变才重建节点', async () => {
      await page.evaluate(() => {
        const progress = document.querySelector('.timeline > .kind-progress');
        const group = document.querySelector('.step-summary');
        window.eventNodes = { progress, group, events: structuredClone(window.fixture.tasks[0].events) };
        window.fixture.tasks[0].events[1].text = '同一条事件追加正文';
        window.tick();
      });
      assert(await page.locator('.timeline > .kind-progress').evaluate((n) => n === window.eventNodes.progress));
      await page.locator('.step-summary').click();
      await page.evaluate(() => {
        window.eventNodes.tool = document.querySelector('.step-events .kind-tool');
        window.fixture.tasks[0].events[1].kind = 'message';
        Object.assign(window.fixture.tasks[0].events[2], { kind: 'progress', title: '思考摘要' });
        window.tick();
      });
      assert(await page.getByText('同一条事件追加正文', { exact: true }).evaluate((n) =>
        n.closest('.kind-message') && !window.eventNodes.progress.isConnected));
      assert(await page.locator('.step-events .kind-progress .event-title').evaluate((n) =>
        n.tagName === 'DIV' && !window.eventNodes.tool.isConnected));
      assert(await page.locator('.step-summary').evaluate((n) => n === window.eventNodes.group));
      await page.locator('.step-summary').click();
      await page.evaluate(() => {
        window.fixture.tasks[0].events = window.eventNodes.events;
        window.tick();
      });
    });
    await ctx.test('流式工具、代码与表格、历史锚点及失败后的续聊草稿', async () => {
      await page.locator('.step-summary').click();
      await page.locator('.kind-tool .event-title').click();
      await page.evaluate(() => (window.tool = document.querySelector('.kind-tool button')));
      await page.locator('#followup-text').fill('继续核对');
      await page.evaluate(() => {
        window.fixture.tasks[0].events[2].text += '（已更新）';
        window.tick();
      });
      assert(
        await page.evaluate(
          () =>
            window.tool === document.querySelector('.kind-tool button') &&
            window.tool.getAttribute('aria-expanded') === 'true',
        ),
      );
      assert.equal(await page.locator('#followup-text').inputValue(), '继续核对');
      await page.evaluate(() => {
        window.failReply = true;
      });
      await page.locator('#followup-text').press('Control+Enter');
      await page.getByText('回复暂未送达', { exact: true }).waitFor();
      assert.equal(await page.locator('#followup-text').inputValue(), '继续核对');
      await page.evaluate(() => {
        window.failReply = false;
      });
      await page.locator('#followup-text').press('Control+Enter');
      assert.equal((await page.evaluate(() => window.calls.at(-1)))[1].text, '继续核对');
      // 先插入超过分页上限的历史，再检验展开后锚点与首条任务说明仍在。
      await page.evaluate(() => {
        const t = window.fixture.tasks[0];
        window.initialEvents = structuredClone(t.events);
        t.events.splice(1, 0,
          ...Array.from({ length: 280 }, (_, i) => ({
            id: 'history-' + i,
            kind: 'progress',
            text: '已处理节点 ' + i,
          })),
        );
        t.events.at(-1).text =
          '## 结论\n### 取舍\n#### 细节\n> 保留原文\n\n| 模块 | 状态 |\n| --- | --- |\n| 登录 | 完成 |\n\n' +
          String.fromCharCode(96).repeat(3) +
          'js\n<img src=x onerror=alert(1)>\n' +
          String.fromCharCode(96).repeat(3);
        window.tick();
      });
      assert.equal(await page.locator('#timeline > li:not(.timeline-pager)').count(), 240);
      assert(await page.locator('#timeline > li').first().evaluate((n) => n.classList.contains('kind-user')));
      assert.equal(await page.locator('.prose table th').count(), 2);
      assert.equal(await page.locator('.prose img').count(), 0);
      await page.locator('#earlier').scrollIntoViewIfNeeded();
      const anchor = await page.locator('#timeline > .timeline-pager + li').elementHandle(),
        before = await anchor.evaluate((n) => n.getBoundingClientRect().top);
      await page.locator('#earlier').click();
      assert(Math.abs((await anchor.evaluate((n) => n.getBoundingClientRect().top)) - before) < 2);
      await page.evaluate(() => {
        const t = window.fixture.tasks[0];
        t.status = 'running';
        window.tick();
        document.querySelector('#content').scrollTop = 175;
        t.events.push({ id: 'latest', kind: 'progress', text: '继续执行' });
        window.tick();
      });
      assert.equal(await page.locator('#content').evaluate((n) => n.scrollTop), 175);
      // 悬浮胶囊不改变内容视口高度，也不盖到输入区。
      await page.locator('#bottom').waitFor();
      assert(
        await page.evaluate(() => {
          const rect = (id) => document.getElementById(id).getBoundingClientRect();
          return (
            rect('bottom').top >= rect('content').top &&
            rect('bottom').bottom < rect('content').bottom &&
            rect('bottom').bottom <= rect('composer').top
          );
        }),
      );
      await page.locator('#bottom').click();
      await page.locator('#bottom').waitFor({ state: 'hidden' });
      await page.evaluate(() => {
        window.fixture.tasks[0].events = window.initialEvents;
        window.fixture.tasks[0].status = 'completed';
        window.tick();
      });
    });

    await ctx.test('Markdown：真实排版与原文复制，流式前缀保留选区、焦点和内滚动', async (sub) => {
      sub.after(async () => {
        await page.setViewportSize({ width: 1100, height: 750 });
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.evaluate(() => {
          window.fixture.tasks = window.beforeMarkdown;
          window.fixture.uiPrefs = window.beforeMarkdownPrefs;
          getSelection().removeAllRanges();
          window.tick();
        });
      });
      const fence = '\x60'.repeat(3);
      const prompt = [
        '# **验证任务**', '', '> 保留 **原文**', '', '7) 第一项', '   - [x] 已核对', '   - [ ] 等确认',
      ].join('\r\n');
      const code = Array.from({ length: 34 }, (_, i) => 'const route' + i + ' = "' + 'start/'.repeat(24) + '";').join('\n');
      const table = [
        '| 模块与启动路径 | 该项涉及的配置 | 初始化先后顺序 | 首屏执行情况 | 延后初始化建议 |',
        '| :--- | --- | :---: | ---: | --- |',
        '| \x60read|parse\x60 | 路由 | 1 | 运行 | 保留 |',
      ].join('\n');
      const reply = [
        '## 结论', '可选择的 **稳定正文**，继续查看代码与表格。', '', table, '',
        fence + 'javascript', code, fence, '',
        '[说明](https://example.test/docs) · [诊断](http://example.test/status) · [邮件](mailto:help@example.test)',
        '[本地文件](file:///C:/A%20B/entry.js) · [非法](javascript:alert(1)) · [数据](data:text/html,bad) · [脚本](vbscript:bad)',
        '![不加载的图](https://example.test/private.png) <img src=x onerror=alert(1)>',
        '', '还在写',
      ].join('\n');
      const answer = JSON.stringify({ format: ['**列表**'], locale: [] });
      await page.evaluate(({ prompt, reply, answer }) => {
        window.beforeMarkdown = structuredClone(window.fixture.tasks);
        window.beforeMarkdownPrefs = window.fixture.uiPrefs;
        const [task, other] = window.fixture.tasks;
        Object.assign(task, { title: '# **Markdown 说明**', summary: '',
          events: [
            { id: 'md-prompt', kind: 'user', title: '任务说明', text: prompt },
            { id: 'md-answer', kind: 'user', title: '你的答复', text: answer },
            { id: 'md-reply', kind: 'message', text: reply },
          ],
        });
        other.summary = '**当前进度** ## 1. 完成';
        window.tick();
      }, { prompt, reply, answer });
      const brief = page.locator('.kind-user').first(),
        history = page.locator('.kind-user').last(),
        message = page.locator('.kind-message'),
        body = message.locator('.prose'),
        pre = body.locator('pre'),
        grid = body.locator('.table-scroll');
      assert.equal(await page.locator('#task-head h1').textContent(), 'Markdown 说明');
      assert.match(await page.locator('#result p').textContent(), /^结论 可选择的 稳定正文/);
      assert.match(await page.locator('.task-row').filter({ hasText: '检查配置示例' }).locator('small').textContent(), /^当前进度 1\. 完成$/);
      assert.equal(await brief.locator('.prompt-text h1 strong').textContent(), '验证任务');
      await brief.locator('.prompt-toggle').click();
      assert.equal(await brief.locator('ol').getAttribute('start'), '7');
      assert.deepEqual(await brief.locator('.md-check').evaluateAll((boxes) => boxes.map((n) => [n.checked, n.disabled])),
        [[true, true], [false, true]]);
      await brief.getByRole('button', { name: '复制任务说明' }).click();
      assert.equal(await page.evaluate(() => window.copied), prompt);
      assert.deepEqual(await history.locator('dt').allTextContents(), ['format', 'locale']);
      assert.equal(await history.locator('dd strong').textContent(), '列表');
      assert.match(await history.locator('dd').last().textContent(), /未填写/);
      await history.getByRole('button', { name: '复制任务说明' }).click();
      assert.equal(await page.evaluate(() => window.copied), answer);

      assert.deepEqual(await body.locator('a').evaluateAll((links) => links.map((a) => [a.getAttribute('href'), a.rel])), [
        ['https://example.test/docs', 'noopener noreferrer'], ['http://example.test/status', 'noopener noreferrer'],
        ['mailto:help@example.test', 'noopener noreferrer'],
      ]);
      for (const [label, url] of [['说明', 'https://example.test/docs'], ['诊断', 'http://example.test/status'],
        ['邮件', 'mailto:help@example.test']]) {
        const link = body.getByRole('link', { name: label, exact: true });
        assert.equal(await link.getAttribute('title'), url);
        await link.click();
        assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), ['openLink', url]);
      }
      assert.match(await body.textContent(), /非法.*数据.*脚本/);
      assert.equal(await body.locator('img').count(), 0);
      assert.match(await body.locator('.md-image-ref').textContent(), /图片：不加载的图/);
      await body.getByRole('button', { name: /复制路径/ }).click();
      assert.equal(await page.evaluate(() => window.copied), 'C:\\A B\\entry.js');
      assert.equal(await pre.getAttribute('aria-label'), 'JavaScript 代码');
      assert.equal(await pre.getAttribute('tabindex'), '0');
      assert.equal(await grid.getAttribute('aria-label'), '数据表格');
      assert.equal(await grid.getAttribute('tabindex'), '0');
      assert.equal(await grid.locator('tbody td code').textContent(), 'read|parse');
      assert.equal(await grid.locator('thead th').nth(2).evaluate((n) => getComputedStyle(n).textAlign), 'center');
      await body.getByRole('button', { name: '复制代码' }).click();
      assert.equal(await page.evaluate(() => window.copied), code);
      await message.getByRole('button', { name: '复制回复内容' }).click();
      assert.equal(await page.evaluate(() => window.copied), reply);
      await message.locator('.event-title').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(artifacts, 'markdown-wide-dark.png'), animations: 'disabled' });

      await page.setViewportSize({ width: 365, height: 700 });
      await page.emulateMedia({ colorScheme: 'light' });
      if (!(await body.isVisible())) await page.locator('.task-row').filter({ hasText: 'Markdown 说明' }).click();
      const standardSize = await pre.evaluate((n) => parseFloat(getComputedStyle(n).fontSize));
      await page.evaluate(() => { window.fixture.uiPrefs = { ...window.fixture.uiPrefs, fontScale: 'lg' }; window.tick(); });
      assert((await pre.evaluate((n) => parseFloat(getComputedStyle(n).fontSize))) > standardSize);
      assert(await body.evaluate((n) => {
        const box = n.getBoundingClientRect(), head = n.querySelector('.code-head'), button = head.querySelector('button');
        return document.documentElement.scrollWidth <= innerWidth && n.scrollWidth <= n.clientWidth &&
          button.getBoundingClientRect().right <= head.getBoundingClientRect().right &&
          n.querySelector('.code-block').getBoundingClientRect().right <= box.right;
      }));
      await grid.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(artifacts, 'markdown-narrow-light.png'), animations: 'disabled' });
      assert(await body.evaluate((n) => {
        const [heading, paragraph, table, block] = n.children;
        const pre = block.querySelector('pre');
        pre.focus({ preventScroll: true });
        pre.scrollLeft = 105;
        pre.scrollTop = 42;
        table.scrollLeft = 64;
        const text = paragraph.querySelector('strong').firstChild;
        const selection = getSelection();
        selection.setBaseAndExtent(text, 0, text, text.length);
        const oldTail = n.lastElementChild;
        const event = window.fixture.tasks[0].events.at(-1);
        event.text += '后半段。\n\n### 新增块';
        window.tick();
        return n.children[0] === heading && n.children[1] === paragraph && n.children[2] === table &&
          n.children[3] === block && oldTail === n.lastElementChild.previousElementSibling && oldTail.textContent === '还在写后半段。' &&
          selection.anchorNode === text && selection.toString() === '稳定正文' &&
          document.activeElement === pre && pre.scrollLeft === 105 && pre.scrollTop === 42 && table.scrollLeft === 64 &&
          n.lastElementChild.textContent === '新增块';
      }));
      await message.getByRole('button', { name: '复制回复内容' }).click();
      assert.equal(await page.evaluate(() => window.copied), reply + '后半段。\n\n### 新增块');
    });
    await ctx.test('过程组、目录与详情在同一次快照后持续走秒，显式顶部偏好不自动跟随', async (sub) => {
      // 切换任务可能跨过多个整秒。固定快照时刻核对初值，再让页面自己的定时器更新原节点。
      await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 10_000)));
      sub.after(() => page.clock.resume());
      await page.evaluate(() => {
        window.beforeTimer = structuredClone(window.fixture.tasks);
        const [a, b] = window.fixture.tasks;
        const now = Date.now();
        Object.assign(a, { status: 'running', turnStartedAt: now - 12_000, finishedAt: null, priorDurationMs: 53_000 });
        Object.assign(b, { status: 'waiting', startedAt: null, createdAt: now - 18_000 });
        Object.assign(a.events[2], { phase: 'started', status: 'inProgress', startedAt: now - 3_000, durationMs: null });
        a.events.push(...Array.from({ length: 36 }, (_, i) => ({ id: 'live-' + i, kind: 'progress', text: '完成阶段 ' + i })));
        window.tick();
      });
      sub.after(() => page.evaluate(() => { window.fixture.tasks = window.beforeTimer; window.tick(); }));
      const a = page.getByRole('button', { name: /分析应用启动时的依赖关系/ });
      await page.getByRole('button', { name: /检查配置示例/ }).click();
      await a.click();
      await page.clock.runFor(20);
      assert.equal(await page.locator('#content').evaluate((n) => n.scrollTop), 0);
      assert.equal(await page.locator('#elapsed').textContent(), '本轮 12 秒 · 累计 1 分 05 秒');
      assert.match(await page.locator('.task-row .state-waiting').textContent(), /^待回复 · 18 秒/);
      assert.match(await page.locator('.step-summary').textContent(), /^正在执行：读取启动入口/);
      await page.evaluate(() => {
        const selectors = ['#elapsed', '.task-row .state-running', '.task-row .state-waiting',
          '.kind-tool time', '.step-stat'];
        window.timers = selectors.map((s) => document.querySelector(s).firstChild);
        window.timerText = window.timers.map((n) => n.data);
      });
      await page.clock.fastForward(1000);
      assert(await page.evaluate(() => window.timers.every((n, i) => n.isConnected && n.data !== window.timerText[i])));
      assert.equal(await page.locator('#elapsed').textContent(), '本轮 13 秒 · 累计 1 分 06 秒');
      assert.match(await page.locator('.task-row .state-waiting').textContent(), /^待回复 · 19 秒/);
      await page.evaluate(() => {
        window.fixture.tasks[0].events.push({ id: 'not-following', kind: 'progress', text: '顶部阅读时新到一条' });
        window.tick();
      });
      assert.equal(await page.locator('#content').evaluate((n) => n.scrollTop), 0);
      await page.locator('#bottom').click();
      await page.evaluate(() => {
        window.fixture.tasks[0].events.push({ id: 'following', kind: 'progress', text: '跟随底部时新到一条' });
        window.tick();
      });
      await page.clock.runFor(20);
      assert(await page.locator('#content').evaluate((n) => n.scrollHeight - n.clientHeight - n.scrollTop < 2));
    });
    await ctx.test('右键菜单、键盘返回、协作资料增改删与派发引用', async () => {
      const parent = page.locator('.parent .branch-head').filter({ hasText: '梳理项目启动流程' });
      assert.match(await parent.getAttribute('title'), /反重力已同步.*定位词：先梳理项目/s);
      assert.equal(await page.locator('.row-actions').count(), 0);
      const menu = page.getByRole('menu');
      await parent.press('Shift+F10');
      await menu.getByRole('menuitem', { name: '派发新任务' }).waitFor();
      await page.keyboard.press('ArrowDown');
      assert.equal(await page.evaluate(() => document.activeElement.textContent), '复制会话定位词');
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => window.copied), '先梳理项目');
      assert(await parent.evaluate((n) => n === document.activeElement));
      await parent.click({ button: 'right' });
      await page.getByRole('menuitem', { name: '同步会话标题' }).click();
      assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), ['syncTitles', { parentId: 'p' }]);
      await parent.click({ button: 'right' });
      await page.getByRole('menuitem', { name: /管理协作资料/ }).click();
      await page.getByRole('button', { name: '新建资料' }).click();
      await page.getByLabel('资料标题').fill('<b>接口约定</b>');
      await page.getByLabel(/资料键/).fill('api-spec');
      const contextRaw = '### 接口约定\n\n<img src=x> 由 **路由层** 提供';
      await page.getByLabel('资料正文', { exact: true }).fill(contextRaw);
      await page.getByRole('button', { name: '保存资料' }).click();
      const item = page.locator('.context-item');
      await item.locator('summary').click();
      assert.match(await item.locator('.context-text').textContent(), /<img src=x>/);
      assert.equal(await item.locator('b,img').count(), 0);
      assert.equal(await item.locator('.context-text .prose h3').textContent(), '接口约定');
      assert.equal(await item.locator('.context-text strong').textContent(), '路由层');
      await item.getByRole('button', { name: '复制资料正文' }).click();
      assert.equal(await page.evaluate(() => window.copied), contextRaw);
      await item.getByRole('button', { name: '编辑' }).click();
      await page.getByLabel('资料正文', { exact: true }).fill('更新为统一路由');
      await page.getByRole('button', { name: '保存资料' }).click();
      assert.equal(await page.evaluate(() => window.items[0].id), 'ctx-1');
      await page.locator('#close').click();
      await parent.press('ContextMenu');
      assert.match(await menu.getByRole('menuitem', { name: /管理协作资料/ }).textContent(), /1/);
      await menu.getByRole('menuitem', { name: '派发新任务' }).click();
      await page.getByLabel(/任务标题/).fill('实现接口');
      await page.getByLabel('任务说明', { exact: true }).fill('参考资料并等待配置检查');
      await page.getByText('本次任务设置', { exact: true }).click();
      // 确认 modal 里的菜单也在顶层，且可以用键盘退出并恢复焦点。
      const model = page.getByRole('combobox', { name: '模型', exact: true });
      await model.press('ArrowDown');
      await page.getByRole('combobox', { name: '搜索模型' }).fill('分析模型 4');
      await page.keyboard.press('Escape');
      assert(await model.evaluate((n) => n === document.activeElement));
      await page.getByText('协作与依赖（按需）').click();
      await page.getByRole('checkbox', { name: '<b>接口约定</b>' }).check();
      await page.getByRole('group', { name: '引用已完成任务的结论' }).getByRole('checkbox', { name: /分析应用/ }).check();
      await page.getByRole('group', { name: '等待前置任务完成' }).getByRole('checkbox', { name: '检查配置示例' }).check();
      await page.getByLabel(/完成后发布到资料键/).fill('api-output');
      await page.getByText('派发给 Codex', { exact: true }).click();
      const payload = await page.evaluate(() => window.calls.findLast(([name]) => name === 'dispatch')[1]);
      assert.deepEqual([payload.parentId, payload.title, payload.contextIds, payload.fromTaskIds, payload.dependsOn, payload.publishKey],
        ['p', '实现接口', ['ctx-1'], ['a'], ['b'], 'api-output']);
      await page.evaluate(() => {
        Object.assign(window.fixture.tasks[1], { dependsOn: ['a'], contextIds: ['ctx-1'], publishKey: 'api-output' });
        window.tick();
      });
      assert.match(await page.locator('#task-context-tags summary').innerText(), /依赖 1.*引用资料 1.*资料板 1.*发布键/);
      await page.locator('#task-context-tags summary').click();
      assert.match(await page.locator('.scope-groups').textContent(), /依赖：分析应用启动时的依赖关系.*ctx-1.*发布到 api-output/);
      await page.locator('#context-board-btn').click();
      await item.locator('summary').click();
      await item.getByRole('button', { name: '删除' }).click();
      await page.getByRole('button', { name: '确认删除' }).click();
      await page.getByText('暂无资料。可把决定、说明或任务结论存到这里。').waitFor();
      await page.locator('#close').click();
      const task = page.getByRole('button', { name: /检查配置示例/ });
      await task.click({ button: 'right' });
      await menu.getByRole('menuitem', { name: '复制任务 ID' }).click();
      assert.equal(await page.evaluate(() => window.copied), 'b');
      // 余下原有测试使用首条任务及自己的请求记录。
      await page.locator('.task-row[data-key=a]').click();
      await page.evaluate(() => { window.calls = window.calls.filter(([name]) => name !== 'dispatch'); });
    });
    await ctx.test('会话与任务按需展开，窄窗右下角菜单不溢出并随滚动关闭', async () => {
      await page.evaluate(() => {
        const s = window.fixture, now = Date.now(), projectKey = 'workspace-test';
        window.beforePaging = structuredClone({ parents: s.parents, tasks: s.tasks });
        Object.assign(s.parents[0], { projectKey, projectName: '分页项目', projectRoot: 'E:/Paging', lastActivityAt: now - 90_000 });
        s.parents.unshift(...Array.from({ length: 18 }, (_, i) => ({
          id: 'page-p' + i, title: '批量会话 ' + i, projectKey, projectName: '分页项目', projectRoot: 'E:/Paging',
          lastActivityAt: now - i * 1000, runningCount: i === 17 ? 1 : 0,
        })));
        s.tasks.push(...Array.from({ length: 9 }, (_, i) => ({
          id: 'page-t' + i, parentId: 'p', title: '分页任务 ' + i, status: 'completed', createdAt: now + i,
        })));
        window.tick();
      });
      const project = page.locator('.project[data-key=workspace-test]'), parents = project.locator('.parent');
      assert.equal(await parents.count(), 5);
      assert.deepEqual(await parents.evaluateAll((ns) => ns.slice(0, 2).map((n) => n.dataset.key)), ['page-p17', 'p']);
      await project.locator(':scope > .fold > .fold-inner > .tree-pager .page-more').click();
      assert.equal(await parents.count(), 15);
      await project.locator(':scope > .fold > .fold-inner > .tree-pager .page-less').click();
      assert.equal(await parents.count(), 5);
      const p = project.locator('.parent[data-key=p]');
      assert.equal(await p.locator('.task-row').count(), 6);
      assert.equal(await p.locator('.task-row[data-key=a]').count(), 1);
      await p.getByRole('button', { name: '显示更多任务（还有 5 个）' }).click();
      assert.equal(await p.locator('.task-row').count(), 11);
      await p.getByRole('button', { name: '收起', exact: true }).click();
      await page.setViewportSize({ width: 365, height: 420 });
      await page.getByRole('button', { name: '返回会话目录' }).click();
      await page.locator('#tree').evaluate((el) => { el.scrollTop = 0; });
      await p.locator('.branch-head').evaluate((row) => row.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, clientX: 363, clientY: 418, button: 2,
      })));
      const menu = page.getByRole('menu');
      await menu.waitFor();
      const rect = await menu.boundingBox();
      assert(rect.x > 0 && rect.y > 0 && Math.abs(rect.x + rect.width - 357) < 2 && rect.y + rect.height <= 420);
      await page.evaluate(() => { document.querySelector('#toast').hidden = true; });
      await page.screenshot({ path: path.join(artifacts, 'directory-menu.png'), animations: 'disabled' });
      await page.locator('#tree').evaluate((el) => { el.scrollTop = 30; });
      await menu.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: '调度设置' }).click();
      await page.evaluate(() => window.tick());
      await page.getByRole('button', { name: '返回工作台' }).click();
      assert.equal(await page.locator('#tree').evaluate((el) => el.scrollTop), 30);
      await page.locator('#search').fill('批量会话');
      assert.equal(await parents.count(), 18);
      await page.locator('#search').clear();
      await page.evaluate(() => { Object.assign(window.fixture, window.beforePaging); window.tick(); });
      await page.setViewportSize({ width: 1100, height: 750 });
    });
    await ctx.test('设置表单跟随其他面板的改动，只提交草稿字段，失败后仍能重试', async () => {
      await page.getByRole('button', { name: '调度设置' }).click();
      await page.getByRole('tab', { name: 'Codex', exact: true }).click();
      const edit = page.getByLabel('同时运行任务数'), wait = page.getByLabel('默认等待检查上限（秒）'),
        model = page.getByRole('combobox', { name: '默认模型' }), effort = page.getByRole('combobox', { name: '推理强度' }),
        permission = page.getByRole('combobox', { name: '访问权限' }), save = page.getByRole('button', { name: '保存设置' });
      await edit.fill('8');
      await page.getByRole('tab', { name: '界面与目录' }).click();
      await page.evaluate(() => {
        window.savedFixtureSettings = { ...window.fixture.settings };
        Object.assign(window.fixture.settings, { model: 'analysis-2', effort: 'high',
          permission: 'read-only', defaultWaitCapSec: 300, maxConcurrent: 5 });
        window.tick();
      });
      await page.getByRole('tab', { name: 'Codex', exact: true }).click();
      assert.equal(await edit.inputValue(), '8');
      assert.equal(await wait.inputValue(), '300');
      assert.match(await model.textContent(), /分析模型 2/);
      assert.match(await effort.textContent(), /高/);
      assert.match(await permission.textContent(), /只读/);
      await page.evaluate(() => { window.failSettings = true; });
      await save.click();
      await page.getByRole('alert').filter({ hasText: '暂时无法保存设置' }).waitFor();
      assert.equal(await edit.inputValue(), '8');
      await page.evaluate(() => {
        window.failSettings = false;
        window.fixture.settings.defaultWaitCapSec = 900;
        window.tick();
      });
      assert.equal(await wait.inputValue(), '900');
      await save.click();
      assert.deepEqual(await page.evaluate(() => window.calls.filter(([k]) => k === 'settings').slice(-2)),
        [['settings', { maxConcurrent: 8 }], ['settings', { maxConcurrent: 8 }]]);
      await page.evaluate(() => {
        window.fixture.settings = window.savedFixtureSettings;
        window.tick();
      });
      assert.equal(await edit.inputValue(), '3');
      await page.getByRole('button', { name: '返回工作台' }).click();
    });
    await ctx.test('窄栏诊断、顶部状态、设置页签、搜索下拉和偏好保存', async () => {
      await page.setViewportSize({ width: 365, height: 710 });
      const chip = page.locator('#connection');
      assert.equal(await chip.textContent(), '已连接');
      assert.match(await chip.getAttribute('title'), /待命/);
      for (const [status, text] of [['connecting', '连接中'], ['disconnected', 'Codex 离线'], ['error', 'Codex 异常']]) {
        await page.evaluate((status) => { window.fixture.connection.codex.status = status; window.tick(); }, status);
        assert.equal(await chip.textContent(), text);
      }
      await page.evaluate(() => window.link(false));
      assert.equal(await chip.textContent(), '重连中');
      await page.evaluate(() => window.link(true));
      await chip.click();
      const diag = page.getByRole('tabpanel', { name: '连接与诊断' });
      for (const heading of ['面板桥接', '本机调度器', 'Codex 服务', '反重力标题同步'])
        await diag.getByRole('heading', { name: heading }).waitFor();
      assert.match(await diag.innerText(), /Sidecar[\s\S]+3,521[\s\S]+Windows 商店版[\s\S]+应用沙箱/);
      await page.evaluate(() => { document.querySelector('#toast').hidden = true; });
      await page.screenshot({ path: path.join(artifacts, 'settings-diagnostics.png'), animations: 'disabled' });
      await diag.getByRole('button', { name: '健康检测', exact: true }).click();
      assert.equal((await page.evaluate(() => window.calls.at(-1)))[0], 'healthCheck');
      assert.match(await page.locator('#toast').textContent(), /健康检测结果：Codex 异常/);
      await page.evaluate(() => { window.quotaResult = { status: 'error', error: '账户额度暂不可用' }; });
      await diag.getByRole('button', { name: '刷新额度', exact: true }).click();
      assert.match(await page.locator('#toast').textContent(), /额度未刷新：账户额度暂不可用/);
      await page.evaluate(() => { delete window.quotaResult; window.link(false); });
      await diag.getByRole('button', { name: '重新连接面板' }).click();
      assert.match(await page.locator('#toast').textContent(), /面板仍未连接/);
      await page.evaluate(() => { window.bridgeReconnects = true; });
      await diag.getByRole('button', { name: '重新连接面板' }).click();
      assert.match(await page.locator('#toast').textContent(), /面板已重新连接/);
      await page.evaluate(() => { window.reconnectStatus = 'disconnected'; });
      await diag.getByRole('button', { name: '立即重连 Codex' }).click();
      assert.match(await page.locator('#toast').textContent(), /重连结果：Codex 离线/);
      await page.evaluate(() => { delete window.reconnectStatus; });
      await diag.getByRole('button', { name: '强制重启 Codex', exact: true }).click();
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => window.calls.some(([k, p]) => k === 'reconnectCodex' && p.force)), false);
      await diag.getByRole('button', { name: '强制重启 Codex', exact: true }).click();
      await page.getByRole('button', { name: '确认强制重启' }).click();
      assert(await page.evaluate(() => window.calls.some(([k, p]) => k === 'reconnectCodex' && p.force)));
      await page.getByRole('tab', { name: 'Codex', exact: true }).click();
      await page.getByRole('combobox', { name: '默认模型' }).click();
      const search = page.getByRole('combobox', { name: '搜索默认模型' });
      await search.fill('分析模型 4');
      assert.equal(await page.getByRole('option').count(), 1);
      await search.press('End');
      await search.press('Enter');
      assert.match(await page.getByRole('combobox', { name: '默认模型' }).textContent(), /分析模型 4/);
      assert.match(await page.getByRole('combobox', { name: '推理强度' }).textContent(), /模型默认/);
      await page.getByRole('combobox', { name: '推理强度' }).press('End');
      assert.equal(await page.getByRole('option').count(), 2);
      await page.keyboard.press('Space');
      assert.match(await page.getByRole('combobox', { name: '推理强度' }).textContent(), /高/);
      await page.getByRole('button', { name: '15 分' }).click();
      assert.equal(await page.getByLabel('默认等待检查上限（秒）').inputValue(), '900');
      await page.getByRole('tab', { name: '界面与目录' }).click();
      await selectOption(page.getByRole('combobox', { name: '界面密度' }), '紧凑');
      await selectOption(page.getByRole('combobox', { name: '字号缩放' }), '大');
      await page.getByRole('switch', { name: '默认折叠过程步骤' }).click();
      await page.waitForFunction(() => window.fixture.uiPrefs?.collapseSteps === false);
      assert.equal(await page.locator('html').getAttribute('data-density'), 'compact');
      assert.equal(await page.locator('html').getAttribute('data-font-scale'), 'lg');
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.getByRole('button', { name: '返回工作台' }).click();
      await page.getByRole('button', { name: '调度设置' }).click();
      assert.equal(await page.getByRole('tab', { name: '界面与目录' }).getAttribute('aria-selected'), 'true');
      await selectOption(page.getByRole('combobox', { name: '界面密度' }), '标准');
      await selectOption(page.getByRole('combobox', { name: '字号缩放' }), '标准');
      await page.getByRole('switch', { name: '默认折叠过程步骤' }).click();
      await page.getByRole('tab', { name: '协作与关于' }).click();
      const collaboration = page.getByRole('tabpanel', { name: '协作与关于' });
      assert.equal(await collaboration.getByRole('switch', { name: '自动启用 Codex 协作工具' }).getAttribute('aria-checked'), 'true');
      assert.match(await collaboration.innerText(), /首个任务也能在同会话发布资料/);
      await page.getByRole('tab', { name: 'Codex', exact: true }).click();
      await page.getByRole('button', { name: '返回工作台' }).click();
      await page.setViewportSize({ width: 1100, height: 750 });
      assert.equal(await page.locator('select').count(), 0);
    });
    await ctx.test('人工审批、选填题、设置、派发和停止请求', async () => {
      const q = {
        kind: 'approval',
        requestId: 'r',
        text: '允许在 **工作区外** 修改文件？\n\n~~~pwsh\nGet-Location\n~~~',
        options: ['accept', 'decline'],
      };
      await page.evaluate((q) => {
        Object.assign(window.fixture.tasks[0], { status: 'waiting', pending: q });
        window.tick();
      }, q);
      assert.equal(await page.locator('.approval .prose strong').textContent(), '工作区外');
      assert.equal(await page.locator('.approval .prose pre').getAttribute('aria-label'), 'PowerShell 代码');
      await page.getByRole('button', { name: '拒绝', exact: true }).click();
      assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), [
        'reply',
        { taskId: 'a', requestId: 'r', text: 'decline' },
      ]);
      await page.evaluate(() => {
        window.fixture.tasks[0].pending = {
          kind: 'question',
          requestId: 'q',
          text: '### 连接器说明\n请先阅读 **导出设置**。\n选择输出格式\n选择语言',
          questions: [
            { id: 'tone', text: '选择输出格式', options: ['表格', '列表'] },
            { id: 'language', text: '选择语言', optional: true },
          ],
        };
        window.tick();
      });
      assert.equal(await page.locator('.pending-card .prose h3').textContent(), '连接器说明');
      assert.equal(await page.locator('.pending-card .prose strong').textContent(), '导出设置');
      assert(!((await page.locator('.pending-card .prose').textContent()).includes('选择输出格式')));
      await page.getByLabel('列表', { exact: true }).check();
      await page.evaluate(() => window.tick());
      await page.getByText('提交回复', { exact: true }).click();
      assert.deepEqual((await page.evaluate(() => window.calls.at(-1)))[1].answers, {
        tone: ['列表'],
        language: [],
      });
      // 普通问答填建议而不代为发送；模拟流式推送后输入节点和光标仍在。
      await page.evaluate(() => {
        window.fixture.tasks[0].pending = {
          kind: 'question',
          requestId: 'free',
          text: '> **下一步**？',
          options: ['继续检查'],
        };
        window.tick();
      });
      assert.equal(await page.locator('.pending-card .prose blockquote strong').textContent(), '下一步');
      await page.getByRole('button', { name: '继续检查', exact: true }).click();
      await page.locator('#followup-text').press('End');
      await page.locator('#followup-text').pressSequentially('!');
      await page.evaluate(() => window.tick());
      assert.equal(await page.locator('#followup-text').inputValue(), '继续检查!');
      assert(await page.locator('#followup-text').evaluate((n) => n === document.activeElement));
      await page.getByRole('button', { name: '调度设置' }).click();
      await page.getByLabel('同时运行任务数').fill('4');
      await page.getByText('保存设置', { exact: true }).click();
      assert.equal((await page.evaluate(() => window.calls.at(-1)))[1].maxConcurrent, 4);
      await page.getByRole('button', { name: '返回工作台' }).click();
      await page.getByRole('button', { name: '+ 同会话派发', exact: true }).click();
      await page.getByLabel('任务说明', { exact: true }).fill('只读检查');
      await page.getByText('派发给 Codex').click();
      await page.getByRole('heading', { name: '检查配置示例' }).waitFor();
      assert.equal(
        (await page.evaluate(() => window.calls.find((x) => x[0] === 'dispatch')))[1].parentId,
        'p',
      );
      await page.getByRole('button', { name: '停止', exact: true }).click();
      await page.getByRole('button', { name: '停止任务', exact: true }).click();
      assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), ['cancel', { taskId: 'b' }]);
      await page.getByRole('button', { name: '正在停止…' }).waitFor();
      await page.evaluate(() => {
        window.fixture.tasks[1].stopRequested = true;
        window.tick();
      });
      assert(await page.locator('#stop-task').isDisabled());
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    });
    await ctx.test('窄栏明暗主题、返回目录与首次使用', async () => {
      assert.equal(await page.locator('html').getAttribute('data-color-scheme'), 'dark');
      await page.setViewportSize({ width: 365, height: 710 });
      await page.emulateMedia({ colorScheme: 'light' });
      await page.evaluate(() => {
        Object.assign(window.fixture.tasks[0], { status: 'completed', pending: null });
        window.fixture.currentParent = window.fixture.parents.find(p => p.id === 'p2');
        window.fixture.currentConversationStatus = 'ready';
        window.fixture.currentKey = 'ready:p2';
        window.tick();
      });
      await page.getByRole('heading', { name: '检查导入文件' }).waitFor();
      await page.getByRole('button', { name: '返回会话目录' }).click();
      await page.waitForFunction(() => document.documentElement.dataset.colorScheme === 'light');
      await page.evaluate(() => (document.querySelector('#toast').hidden = true));
      await checkFilterRows();
      await page.screenshot({
        path: path.join(artifacts, 'directory.png'),
        animations: 'disabled',
      });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.getByRole('searchbox').fill('分析应用');
      await page.getByRole('button', { name: /分析应用启动/ }).click();
      await page.evaluate(() => (document.querySelector('#toast').hidden = true));
      assert.equal(await page.locator('#content').evaluate((n) => n.scrollTop), 0);
      // 从时间线标题到底部输入区之间，至少留出整屏 55% 的空间用于阅读。
      const ratio = await page.evaluate(
        () =>
          (document.querySelector('#content').getBoundingClientRect().bottom -
            document.querySelector('.section-title').getBoundingClientRect().top) /
          innerHeight,
      );
      // 在断言前记录真实布局，便于定位窄栏中挤占时间线的控件。
      await page.screenshot({path:path.join(artifacts,'side-panel.png'), animations:'disabled'});
      assert(ratio > 0.55, '365px 详情页时间线应占首屏过半：' + ratio);
      ctx.diagnostic('365px 详情首屏时间线可用高度：' + (ratio * 100).toFixed(1) + '%');
      const gap = await page.locator('#content').evaluate((n) => n.scrollHeight - n.clientHeight);
      assert.equal(await page.locator('#bottom').isHidden(), gap < 65);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.getByRole('button', { name: '返回会话目录' }).click();
      assert.equal(await page.getByRole('searchbox').inputValue(), '分析应用');
      await page.getByRole('button', { name: '账户额度' }).click();
      await page.getByRole('heading', { name: '账户额度' }).waitFor();
      await page.keyboard.press('Escape');
      await page.evaluate(() => {
        window.fixture.parents = [];
        window.fixture.tasks = [];
        window.fixture.detailTaskId = null;
        window.fixture.currentParent = null;
        window.fixture.currentConversationStatus = null;
        window.fixture.currentKey = null;
        window.tick();
      });
      await page
        .locator('.directory')
        .getByRole('heading', { name: '从反重力派出第一个任务' })
        .waitFor();
      assert(await page.locator('#directory-tools').isHidden());
      assert.equal(await page.locator('#search').inputValue(), '');
      assert.equal(await page.getByRole('heading', { name: '没有匹配的会话' }).count(), 0);
      // 鼠标启闭不留轮廓；键盘用户仍能通过 Tab 明确定位焦点。
      await page.locator('#quota-btn').click();
      await page.locator('#quota-btn').click();
      assert(
        await page
          .locator('#quota-btn')
          .evaluate(
            (n) =>
              getComputedStyle(n).outlineStyle === 'none' &&
              getComputedStyle(n).boxShadow === 'none',
          ),
      );
      await page.screenshot({
        path: path.join(artifacts, 'first-use.png'),
        animations: 'disabled',
      });
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      assert(
        await page
          .locator('#quota-btn')
          .evaluate((n) => n.matches(':focus-visible') && getComputedStyle(n).outlineStyle === 'solid'),
      );
    });
    await ctx.test('365px：长命令与任务说明只在块内滚动，追加输出不打断复制和阅读', async () => {
      // 单独打开窄栏，测试里的命令只作为快照字符串传入，不启动 Shell 或真实任务。
      const narrow = await browser.newPage({
        viewport: { width: 365, height: 710 },
        colorScheme: 'light',
      });
      narrow.on('pageerror', (e) => err.push(e.message));
      try {
        const steps = [
          '检查入口与路由的加载顺序',
          '标记可延后初始化的组件',
          '核对配置与实际调用路径',
          '整理可以直接复用的验证步骤',
        ];
        const prompt = Array.from(
          { length: 20 },
          (_, i) => i + 1 + '. ' + steps[i % steps.length],
        ).join('\n');
        const command =
          '"C:\\Program Files\\WindowsApps\\OpenAI.CodexPrimaryRuntime_1.2.3\\pwsh.exe" -NoProfile -Command "' +
          [
            '# 校验浏览器界面',
            'node --test test/ui-browser.cjs',
            ...Array.from({ length: 18 }, (_, i) => 'Write-Output "检查 ' + (i + 1) + '"'),
          ].join('\r\n') +
          '"';
        const output = Array.from(
          { length: 24 },
          (_, i) => '✓ 检查 ' + String(i + 1).padStart(2, '0') + ' · 面板布局正常',
        ).join('\n');
        const scenario = structuredClone(fixture);
        scenario.tasks[0].events = [
          { id: 'brief', kind: 'user', title: '任务说明', time: t, text: prompt },
          {
            id: 'check',
            kind: 'tool',
            title: command,
            text: output,
            time: t,
            status: 'completed',
            durationMs: 1450,
          },
          {
            id: 'brief-short',
            kind: 'user',
            title: '继续任务',
            time: t,
            text: '请继续核对测试结果。',
          },
        ];
        await narrow.addInitScript((s) => {
          window.snapshot = s;
          window.summonBridge = {
            subscribe(fn, connected) {
              window.tick = () => fn(structuredClone(s));
              connected(true);
              window.tick();
            },
          };
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {
              writeText: async (v) => {
                window.copied = v;
              },
            },
          });
        }, scenario);
        await narrow.goto('http://127.0.0.1:' + server.address().port);
        await narrow.getByRole('button', { name: /分析应用启动/ }).click();
        const tool = narrow.locator('.kind-tool'),
          head = tool.locator('.event-title'),
          bubble = narrow.locator('.kind-user .event-body').first(),
          area = bubble.locator('.prompt-scroll'),
          toggle = bubble.locator('.prompt-toggle'),
          cmd = tool.locator('.command-text'),
          out = tool.locator('.output-text');
        const take = (name) =>
          narrow.screenshot({ path: path.join(artifacts, name + '.png'), animations: 'disabled' });
        const group = narrow.locator('.step-summary');
        assert.equal(await group.getAttribute('aria-expanded'), 'false');
        assert(await group.boundingBox());
        await take('timeline-preview');
        await group.click();
        assert.equal(
          await head.locator('strong').innerText(),
          'pwsh · node --test test/ui-browser.cjs',
        );
        assert.equal(await head.getAttribute('aria-expanded'), 'false');
        assert((await head.boundingBox()).height <= 36);
        assert.equal(
          await head.locator('strong').evaluate((n) => getComputedStyle(n).whiteSpace),
          'nowrap',
        );
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
        const preview = (await area.boundingBox()).height;
        assert(preview > 0 && preview < 70);
        assert(await narrow.locator('.kind-user .prompt-toggle').last().isHidden());

        // 展开后，分别从两块复制；包括双引号、回车和换行在内的原始内容必须不变。
        await head.click();
        assert.equal(await cmd.textContent(), command);
        assert.equal(await out.textContent(), output);
        for (const [pre, cap] of [
          [cmd, 130],
          [out, 240],
        ]) {
          assert(
            await pre.evaluate(
              (n, cap) =>
                n.clientHeight > 0 && n.clientHeight <= cap && n.scrollHeight > n.clientHeight,
              cap,
            ),
          );
        }
        for (const [label, expected] of [
          ['完整命令', command],
          ['输出结果', output],
        ]) {
          await tool.getByRole('button', { name: '复制' + label }).click();
          assert.equal(await narrow.evaluate(() => window.copied), expected);
        }
        // 对准工具行取景，让设计复验时能同时看到命令和输出，而不改变实际布局。
        await head.evaluate((n) => {
          const c = document.querySelector('#content');
          c.scrollTop += n.getBoundingClientRect().top - c.getBoundingClientRect().top - 8;
        });
        await narrow.evaluate(() => {
          document.querySelector('#toast').hidden = true;
        });
        await take('timeline-tool');
        await out.evaluate((n) => {
          n.scrollTop = 47;
          const range = document.createRange();
          range.setStart(n.firstChild, 2);
          range.setEnd(n.firstChild, 8);
          const sel = getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          window.selected = sel.toString();
          window.outputNode = n.firstChild;
          window.snapshot.tasks[0].events[1].text += '\n完成汇总';
          window.tick();
        });
        assert(
          await out.evaluate(
            (n) =>
              n.scrollTop === 47 &&
              n.firstChild === window.outputNode &&
              getSelection().toString() === window.selected &&
              window.selected.length === 6,
          ),
        );
        assert.equal(await head.getAttribute('aria-expanded'), 'true');
        await head.click();

        await toggle.click();
        await narrow.waitForFunction(
          () => document.querySelector('.kind-user .prompt-scroll').clientHeight === 260,
        );
        assert((await bubble.boundingBox()).height <= 360);
        assert(
          await area.evaluate(
            (n) => n.scrollHeight > n.clientHeight && getComputedStyle(n).overflowY === 'auto',
          ),
        );
        await bubble.getByRole('button', { name: '复制任务说明' }).click();
        assert.equal(await narrow.evaluate(() => window.copied), prompt);
        await area.evaluate((n) => {
          n.scrollTop = 77;
          window.bubbleNode = n;
          const events = window.snapshot.tasks[0].events;
          events[1].text += '\n通过';
          events.push({ id: 'done', kind: 'progress', text: '检查已完成' });
          window.tick();
        });
        assert(await area.evaluate((n) => n === window.bubbleNode && n.scrollTop === 77));
        assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
        await narrow.evaluate(() => {
          document.querySelector('#toast').hidden = true;
        });
        await take('timeline-instruction');
        await toggle.click();
        await narrow.waitForFunction(
          (h) =>
            Math.abs(
              document.querySelector('.kind-user .prompt-scroll').clientHeight - h,
            ) <= 1,
          preview,
        );
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false');

        // 同一行随快照变更标题：各类包装要去除，普通工具名保持原样。
        for (const [title, expected] of [
          ['powershell.exe -NoProfile -Command "Get-Location"', 'powershell · Get-Location'],
          ['cmd.exe /d /c "echo ready"', 'cmd · echo ready'],
          ["/usr/bin/bash -lc 'pwd'", 'bash · pwd'],
          ["sh -c 'echo ok'", 'sh · echo ok'],
          ['codex · list_mcp_resources', 'codex · list_mcp_resources'],
          ['读取启动入口', '读取启动入口'],
        ]) {
          await narrow.evaluate((title) => {
            window.snapshot.tasks[0].events[1].title = title;
            window.tick();
          }, title);
          assert.equal(await head.locator('strong').innerText(), expected);
        }
        assert(await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      } finally {
        await narrow.close();
      }
    });
    assert.deepEqual(err, []);
  },
);


test('v2.3 工作台：紧凑总览、即时换语言、协作与竞态', { ...browserOptions, timeout: 30_000 }, async (t) => {
  const now = Date.now(), parent = {
    id: '12345678-1234-1234-1234-123456789abc', title: 'Conversation with a deliberately long title for the narrow panel',
    titleSource: 'antigravity', projectKey: 'none', projectName: '无项目', taskCount: 5,
  };
  const task = (id, status, extra = {}) => ({
    id, status, parentId: parent.id, title: id, prompt: 'Original prompt for ' + id,
    updatedAt: now, createdAt: now, events: [], ...extra,
  });
  const run = task('Running', 'running', {
    lastEventAt: now - 245_000, turnStartedAt: now - 270_000, summary: 'Processing inputs',
    dependsOn: ['Old result'], fromTaskIds: ['Old result'],
    events: [
      { id: 'progress', kind: 'progress', subtype: 'commentary', title: '进展', text: 'Processing inputs', time: now },
      { id: 'cmd', kind: 'tool', title: 'echo test', text: '', time: now, phase: 'started' },
      { id: 'thought', kind: 'progress', subtype: 'reasoning', title: '思考摘要', text: '', time: now },
      { id: 'compact', kind: 'progress', subtype: 'compaction', title: '压缩上下文', text: '', time: now },
    ],
  });
  const completed = task('Old result', 'completed', { model: 'test-model', effort: 'high', permission: 'read-only' });
  const state = {
    parents: [parent], currentParent: parent, currentKey: 'p', currentConversationStatus: 'ready',
    revision: 1, connection: { codex: { status: 'connected' } },
    uiPrefs: { settingsTab: 'interface', locale: 'auto' }, contextCounts: { [parent.id]: 1 },
    models: [{ id: 'test-model', name: 'Fixture model', efforts: ['high'] }],
    settings: { model: '', effort: '', permission: 'workspace-write' },
    tasks: [
      run, task('Blocked', 'queued', { dependsOn: [run.id] }), task('Queued', 'queued'),
      task('Question', 'waiting', { pending: { kind: 'input', requestId: 'q', text: 'Continue?' } }), completed,
    ],
  };
  const calls = [];
  let releaseFirst, failPrefs, finishDispatch, beginPrefs, beginDispatch;
  const prefsStarted = new Promise((resolve) => { beginPrefs = resolve; });
  const dispatchStarted = new Promise((resolve) => { beginDispatch = resolve; });
  const first = new Promise((resolve) => { releaseFirst = resolve; });
  const base = await serveSidecar(t, { updater: { getUpdateStatus: () => ({ status: 'up_to_date' }) },
    call: async (action, payload) => {
      calls.push([action, payload]);
      if (action === 'snapshot') {
        await first;
        const detailTaskId = payload.taskId || run.id;
        return { ...state, detailTaskId, tasks: state.tasks.map(({ events, ...item }) =>
          item.id === detailTaskId ? { ...item, events } : item) };
      }
      if (action === 'uiPrefs') {
        if (payload.locale === 'en' && !failPrefs) await new Promise((_, reject) => { failPrefs = reject; beginPrefs(); });
        Object.assign(state.uiPrefs, payload);
        return state.uiPrefs;
      }
      if (action === 'listContext') return [
        { id: 'ctx', kind: 'task_summary', title: 'Related note', content: 'Details.', sourceTaskId: completed.id },
      ];
      if (action === 'dispatch') {
        await new Promise((resolve) => { finishDispatch = resolve; beginDispatch(); });
        return { taskId: completed.id };
      }
      if (action === 'cancelBatch') {
        for (const item of state.tasks) if (payload.taskIds.includes(item.id) && item.id !== 'Queued') item.status = 'cancelled';
        const results = payload.taskIds.map((taskId) => ({ taskId, ok: taskId !== 'Queued' }));
        return { results, cancelledCount: results.filter((r) => r.ok).length, failedCount: 1 };
      }
      throw Error('Unexpected fixture action: ' + action);
    } });
  const browser = await chromium.launch({ headless: true, executablePath: process.env.UI_CHROMIUM_PATH });
  t.after(() => { releaseFirst(); failPrefs?.(Error('Fixture ended')); finishDispatch?.(); return browser.close(); });
  const page = await browser.newPage({ viewport: { width: 365, height: 345 }, locale: 'en-US', colorScheme: 'dark' });
  page.setDefaultTimeout(5500);
  await page.addInitScript((id) => {
    Object.defineProperty(window, '__SUMMON_PANEL_META__', {
      get: () => window.testPanelMeta, set: (meta) => { window.testPanelMeta = { ...meta, systemLocale: 'ja-JP' }; },
    });
    window.sidecar = { conversationId: id };
  }, parent.id);
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto(base);
  await page.locator('#tree-empty .skeleton').waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'), 'ja');
  releaseFirst();
  const current = page.locator('#current-conversation');
  await current.locator('#dispatch-current').waitFor();
  assert.match(await current.getAttribute('title'), /deliberately long title.*5 件/);
  assert((await current.boundingBox()).height >= 40 && (await current.boundingBox()).height <= 46);
  assert((await current.locator('#dispatch-current').boundingBox()).height >= 28);
  assert.deepEqual(await page.locator('.overview-chip').evaluateAll((chips) => chips.map((n) => n.dataset.key)),
    ['running', 'queued', 'blocked', 'waiting', 'quiet']);
  assert(await page.locator('#tree').evaluate((n) => {
    if (n.clientHeight < 75 || n.scrollHeight <= n.clientHeight) return false;
    n.scrollTop = 20;
    return n.scrollTop > 0;
  }));
  await page.locator('#tree').evaluate((n) => { n.scrollTop = 0; });
  await page.screenshot({ path: path.join(captureDir(), 'v230-narrow-ja.png'), animations: 'disabled' });

  await page.setViewportSize({ width: 920, height: 650 });
  const commentary = page.locator('.subtype-commentary');
  await commentary.getByText('進捗', { exact: true }).waitFor();
  assert.equal(await commentary.locator('.glyph').evaluate((n) => getComputedStyle(n).color), 'rgb(56, 217, 169)');
  assert.match(await page.locator('#detail-quiet').innerText(), /4分/);
  const shimmer = page.locator('.step-group[data-live] .animate-shimmer-text');
  assert.equal(await shimmer.evaluate((n) => getComputedStyle(n, '::after').animationName), 'hud-live-shimmer');
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.locator('html[data-color-scheme="light"]').waitFor();
  assert.equal(await shimmer.evaluate((n) => getComputedStyle(n, '::after').animationName), 'none');
  assert.equal(await commentary.locator('.glyph').evaluate((n) => getComputedStyle(n).color), 'rgb(11, 135, 99)');
  const steps = page.locator('.step-summary'), tool = page.locator('.kind-tool .event-title');
  await steps.click();
  await tool.click();
  assert.equal(await page.locator('.output-text').getAttribute('data-empty'), '出力なし');
  await steps.click();
  run.events[1].text = 'New output while collapsed';
  run.events[1].phase = 'completed';
  state.revision++;
  await steps.getByText(/圧縮 1/).waitFor();
  assert.equal(await page.locator('.output-text').textContent(), '', '收起时不调和工具子节点');
  await steps.click();
  assert.equal(await page.locator('.output-text').textContent(), run.events[1].text);
  assert.equal(await page.locator('.subtype-compaction').count(), 1);
  assert.equal(await page.locator('.subtype-reasoning').count(), 1);

  // 会话键不变，外部派单推动默认选中项；最后一次快照必须带新 taskId。
  const fresh = task('External task', 'completed', { events: [{ id: 'new', kind: 'message', text: 'External detail' }] });
  state.tasks.unshift(fresh);
  state.revision++;
  await page.locator('#timeline').getByText('External detail', { exact: true }).waitFor();
  assert(calls.some(([action, payload]) => action === 'snapshot' && payload.taskId === fresh.id));
  await page.locator('.overview-waiting:is(button)').click();
  await page.getByRole('heading', { name: 'Question', exact: true }).waitFor();
  await page.locator('.task-row').filter({ hasText: run.id }).click();

  await page.locator('#settings').click();
  const select = async (trigger, caption) => {
    await trigger.click();
    await page.getByRole('option', { name: caption, exact: true }).click();
  };
  await select(page.locator('#display-language'), 'English');
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.match(await page.title(), /Codex Desk/);
  await prefsStarted;
  await select(page.getByRole('combobox', { name: 'Density' }), 'Compact');
  failPrefs(Error('Temporary preference store error'));
  await page.waitForResponse((response) => {
    if (!response.url().endsWith('/api/action')) return false;
    const { action, payload } = response.request().postDataJSON();
    return action === 'uiPrefs' && payload.density === 'compact' && response.ok();
  });
  assert.equal(state.uiPrefs.locale, 'en');
  assert.equal(state.uiPrefs.density, 'compact');
  await page.locator('#settings-back').click();
  assert.equal(await page.locator('#search').getAttribute('placeholder'), 'Search projects, chats, or tasks');
  assert.equal(await commentary.locator('.event-title strong').textContent(), 'Progress');
  await page.screenshot({ path: path.join(captureDir(), 'v230-wide-en.png'), animations: 'disabled' });

  const dep = page.locator('.task-context-tags .context-jump');
  assert.deepEqual(await dep.allTextContents(), ['Dep: Old result', 'From: Old result']);
  await page.locator('#task-context-tags summary').click();
  await dep.first().click();
  await page.getByRole('heading', { name: completed.title, exact: true }).waitFor();
  await page.locator('#redispatch-task').click();
  const modal = page.locator('#dialog');
  assert.equal(await modal.locator('input').first().inputValue(), completed.title);
  assert.equal(await modal.locator('#dispatch-prompt').inputValue(), completed.prompt);
  assert.equal(await modal.getByRole('combobox', { name: 'Model', exact: true }).innerText(), 'Fixture model');
  assert.equal(await modal.getByRole('combobox', { name: 'Reasoning Effort' }).innerText(), 'High');
  assert.equal(await modal.getByRole('combobox', { name: 'Permission Level' }).innerText(), 'Read-Only');
  assert.equal(calls.filter(([a]) => a === 'dispatch').length, 0);
  await modal.locator('button[type=submit]').click();
  await dispatchStarted;
  await modal.locator('#close').click();
  await page.locator('#task-context-tags summary').click();
  await page.locator('#context-board-btn').click();
  await modal.getByText('Related note', { exact: true }).click();
  const dispatched = page.waitForResponse((r) => r.url().endsWith('/api/action') && r.request().postDataJSON().action === 'dispatch');
  finishDispatch();
  await dispatched;
  await page.getByText('Task dispatched', { exact: true }).waitFor();
  assert(await modal.isVisible(), '旧派单结果不能关闭已打开的资料板');
  await modal.getByRole('button', { name: 'Source Task' }).click();
  assert(await modal.isHidden());
  await page.getByRole('heading', { name: completed.title, exact: true }).waitFor();

  await page.locator('.overview-stop').click();
  assert.equal(calls.filter(([a]) => a === 'cancelBatch').length, 0);
  await page.locator('#confirm-dialog').locator('button[type=submit]').click();
  await page.getByText('3 stop requests sent; 1 failed', { exact: true }).waitFor();
  const [batch] = calls.filter(([a]) => a === 'cancelBatch');
  assert.deepEqual(batch[1], { parentId: parent.id, taskIds: [run.id, 'Blocked', 'Queued', 'Question'] });
  assert(await page.locator('.overview-stop').isHidden());
  state.tasks.find((item) => item.id === 'Queued').status = 'cancelled';
  await page.locator('#overview').waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
});

// 走真实 HTTP Sidecar 和浏览器，只在 IPC 边界提供可控的按轮快照。所有写操作留在内存。
test('v2.4 三语窄栏与宽屏：按轮纠偏、独立验收、证据和动态配置', {...browserOptions, timeout:60000}, async t=>{
  const now = Date.now(), parent = {id:'p',title:'工作台改版',projectKey:'hud',projectName:'Summon HUD',taskCount:5};
  const model = {id:'astra',name:'GPT-6.3-Astra',isDefault:true,
    efforts:['low','medium','high','xhigh','max','ultra','persistent'],
    serviceTiers:[{id:'priority',name:'Fast'},{id:'ultrafast',name:'Ultra Fast'},{id:'burst',name:'Burst'}]};
  const item = (id,title,status,extra={})=>({id,parentId:'p',title,status,createdAt:now,updatedAt:now,
    model:'astra',permission:'workspace-write',events:[],...extra});
  const active = item('live','梳理启动流程，精简首屏依赖','running',{
    actualModel:'astra',model:'other',turnNumber:2,turnId:'r2',actualEffort:'persistent',actualServiceTier:'ultrafast',
    scopeMode:'paths',workMode:'write',effectiveWritePaths:['E:/Summon HUD/ui','E:/Summon HUD/test/ui-browser.cjs'],
    turnStartedAt:now-74000,summary:'逐一核对路由和配置加载顺序',cwd:'E:/Summon HUD',writePaths:['ui/','test/ui-browser.cjs'],
    goal:{objective:'保证首屏只加载必要模块，并验证三语布局。',status:'active',tokensUsed:3150,tokenBudget:9000,timeUsedSeconds:68},
    events:[{id:'g',kind:'progress',subtype:'goal',goalStatus:'active',title:'持久目标',text:'active'},
      {id:'s',kind:'user',subtype:'steer',title:'反重力纠偏',deliveryStatus:'sending',text:'请保留当前的兼容入口。'}],
  });
  const stats = {fileCount:4,appliedFileCount:2,commandCount:2,failedCommandCount:1,declinedFileCount:1,
    diffBytes:896,diffTruncated:true,scopeDeviationCount:1};
  const review = item('review','核验侧栏的加载顺序','review_pending',{turnNumber:2,turnId:'rr',requireReview:true,
    reviewStatus:'pending',artifactSummary:stats,turnStartedAt:now-63000,finishedAt:now-3000,actualEffort:'max',
    summary:'已验证脚本顺序和加载行为。',events:[{id:'r',kind:'user',subtype:'review_rejected',title:'继续任务',text:'补齐边界用例。'}]});
  const completed = item('done','统一控件样式','completed',{turnNumber:1,effort:'ultra',serviceTier:'priority',
    summary:'已统一按钮布局并检查明暗主题。',events:[{id:'a',kind:'progress',subtype:'review_approved',text:'确认交付。'}]});
  const state = {parents:[parent],tasks:[active,review,completed,
    item('lock','更新工作区配置','queued',{model:'',waitingReason:'scope_conflict'}),
    item('bad','复查旧版摘要','failed',{completedOnce:true,model:'unknown-model'})],
    models:[model,{id:'other',name:'Analysis Mini',efforts:['low','newEffort'],serviceTiers:[{id:'burst',name:'Burst'}]}],
    settings:{model:'astra',effort:'high',permission:'workspace-write',serviceTier:''},
    uiPrefs:{locale:'zh-CN'},connection:{codex:{status:'connected'}}};
  const calls=[], errors=[], sent = action => calls.filter(([a])=>a===action).map(([,p])=>p);
  const diff = '--- ui/app.js\n+++ ui/app.js\n+<img src=x onerror=alert(1)>\n+' + 'x'.repeat(125) + '\n+第二页 🧭';
  let revision=0, delivery='accepted', failReply=false, release, notifyPending;
  const base=await serveSidecar(t,{updater:{getUpdateStatus:()=>({status:'up_to_date'})},call:async(action,p)=>{
    if(action==='snapshot')return {...state,revision:++revision,detailTaskId:p.taskId || active.id};
    calls.push([action,p]);
    if(action==='steer')return {deliveryStatus:delivery};
    if(action==='reply'){if(failReply)throw Error('本轮发送失败');return {};}
    if(action==='uiPrefs'||action==='settings')return Object.assign(state[action],p);
    if(action==='listContext')return [];
    if(action==='dispatch')return {taskId:'done'};
    if(action==='inspect'){
      if(p.turnNumber===1){
        if(release===null)await new Promise(resolve=>{release=resolve;notifyPending();});
        return {files:[],commands:[],diff:'历史补丁',nextDiffOffset:null,artifactSummary:{fileCount:0}};
      }
      return {artifactSummary:stats,scopeDeviations:['docs/index.md'],diffBytes:896,diffTruncated:true,files:[
        {path:'ui/style.css',kind:'update',status:'applied'},
        {path:'ui/tmp.js',kind:'delete',status:'declined'},
        {path:'ui/new.js',kind:'add',status:'failed'},
        {path:'ui/help.md',kind:'update',status:'applied',movePath:'docs/index.md'}],
        commands:[{command:'npm test',exitCode:0,status:'completed',durationMs:12450},
          {command:'node --check ui/app.js',exitCode:1,status:'failed',durationMs:37}],
        diff:p.diffOffset ? diff.slice(42) : diff.slice(0,42),diffOffset:p.diffOffset || 0,
        nextDiffOffset:p.diffOffset ? null : 42,diffLength:diff.length};
    }
    throw Error('未预期的面板动作 '+action);
  }});
  const browser=await chromium.launch({headless:true,executablePath:process.env.UI_CHROMIUM_PATH});
  t.after(async()=>{release?.();await browser.close();});
  const page=await browser.newPage({viewport:{width:365,height:780},colorScheme:'dark',reducedMotion:'reduce'});
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}}));
  const $=selector=>page.locator(selector), row=id=>$('.task-row[data-key="'+id+'"]');
  const sync=()=>page.evaluate(()=>window.summonBridge.reconnect());
  const shot=async name=>{
    const overflow=await page.evaluate(()=>[...document.querySelectorAll(
      'html, .topbar, .crumb, #task-actions, .directory, #tree, .task-row, #stage, #content, #task-head, .evidence, #composer, .next-turn, #dialog-body, #settings-content'
    )].filter(n=>n.clientWidth && n.scrollWidth>n.clientWidth+1).map(n=>n.id||n.className||n.tagName));
    assert.deepEqual(overflow,[],name);
    if(await $('#back').isVisible()){
      const [back,...actions]=await $('.crumb button:visible').evaluateAll(nodes=>
        nodes.map(n=>n.getBoundingClientRect().top));
      assert.equal(back,actions[0],name+' 返回按钮应与首行对齐');
      if(name==='followup-en-wrap') assert(actions.at(-1)>back,'窄屏须覆盖折行场景');
    }
    await page.screenshot({path:path.join(captureDir(),'v240-'+name+'.png'),animations:'disabled'});
  };
  const checkToast=async()=>{
    await $('#toast').waitFor();
    const header=await $('.topbar').boundingBox(), toast=await $('#toast').boundingBox();
    assert(toast.y>=header.y+header.height,'提示不能遮挡顶栏');
    const [contrast]=await measureContrast(page,[['提示文字','#toast']]);
    assert(contrast.ratio>=contrast.threshold,'提示文字对比度不足');
    t.diagnostic(`顶栏下方间距 ${toast.y-header.y-header.height}px，提示文字对比度 ${contrast.ratio.toFixed(2)}:1`);
  };
  const select=async(trigger,option)=>{
    await trigger.click();
    await page.getByRole('option').filter({hasText:option}).first().click();
  };
  const action = async (name,fn)=>{
    const wait=page.waitForResponse(r=>r.url().endsWith('/api/action') && r.request().postDataJSON().action===name);
    await fn();await wait;
  };
  await page.goto(base);
  await row('live').waitFor();
  assert.match(await row('live').innerText(),/GPT-6.3-Astra.*持久模式.*Ultra Fast/s);
  assert.match(await row('lock').innerText(),/等范围.*默认模型/s);
  assert.match(await row('bad').innerText(),/unknown-model/);
  assert.equal(await $('.overview-review').textContent(),'1 待验收');
  assert.equal(await row('review').getAttribute('data-task-clock'),null);
  await shot('directory-zh-dark');
  await $('[data-tab=active]').click();
  assert.equal(await row('review').count(),0);
  await $('[data-tab=waiting]').click();
  assert.equal(await $('.task-row').count(),1);
  await row('review').click();
  await $('.review-banner').waitFor();
  assert(await $('#stop-task').isHidden());
  assert.equal(await $('#composer textarea, #composer button').count(),0);
  assert.match(await $('.subtype-review_rejected').innerText(),/主脑打回返工/);
  assert.equal(sent('inspect').length,0);
  assert.match(await $('.evidence summary').innerText(),/文件 4.*拒绝 1.*命令 2.*失败 1.*范围偏离 1/s);
  await shot('review-zh-dark');
  await $('.evidence summary').click();
  await $('.evidence-diff').waitFor();
  assert.deepEqual(sent('inspect').map(p=>p.diffOffset),[undefined,42]);
  assert.equal(await $('.evidence-diff').textContent(),diff);
  assert.equal(await $('.evidence img').count(),0);
  assert.match(await $('.evidence-body').innerText(),/已应用.*已拒绝.*失败.*移动.*退出码 0.*退出码 1.*37 ms/s);
  await $('.evidence .event-copy').click();
  assert.equal(await page.evaluate(()=>window.copied),diff);
  await checkToast();
  await $('.evidence-diff').scrollIntoViewIfNeeded();
  assert(await $('.evidence-diff').evaluate(n=>n.scrollWidth>n.clientWidth &&
    n.parentElement.getBoundingClientRect().right-n.getBoundingClientRect().right>=8),'长行滚动区域右侧应有留白');
  await shot('evidence-zh-dark');
  await select($('#evidence-turn'),'第 1 轮');
  await page.getByText('历史补丁',{exact:true}).waitFor();
  assert.match(await $('.evidence summary').innerText(),/历史证据.*第 1 轮.*文件 0/s);
  await select($('#evidence-turn'),'第 2 轮');
  await $('.evidence-diff').waitFor();
  // 模拟上一轮读取迟到；用户已经切回当前轮时，不能用旧版覆盖。
  release=null;
  const pending=new Promise(resolve=>{notifyPending=resolve;});
  await select($('#evidence-turn'),'第 1 轮');
  await pending;
  await page.getByText('正在读取证据…').waitFor();
  await select($('#evidence-turn'),'第 2 轮');
  await $('.evidence-diff').waitFor();
  const oldResponse=page.waitForResponse(r=>r.url().endsWith('/api/action')&&r.request().postDataJSON().payload.turnNumber===1);
  release();await oldResponse;
  assert.equal(await $('.evidence-diff').textContent(),diff);
  await $('#back').click();await $('[data-tab=all]').click();await row('live').click();
  assert.match(await $('.detail-model').innerText(),/GPT-6.3-Astra.*持久模式.*Ultra Fast.*工作区可写.*写入 2 处/s);
  assert.equal(await $('.identity .turn-number').innerText(),'第 2 轮');
  assert.match(await $('.goal-card').innerText(),/3,150 \/ 9,000/);
  await $('#task-context-tags summary').click();
  assert.match(await $('.scope-groups').innerText(),/test\/ui-browser/);
  await $('#task-context-tags summary').click();
  const steer=$('#steer-text');
  await steer.fill('先别改接口');
  await steer.evaluate(n=>{window.originalSteer=n;n.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));});
  await steer.press('Control+Enter');
  assert.equal(sent('steer').length,0);
  await steer.evaluate(n=>n.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));
  active.events[1].deliveryStatus='accepted';
  await sync();
  assert(await steer.evaluate(n=>n===window.originalSteer && n===document.activeElement));
  assert.equal(await steer.inputValue(),'先别改接口');
  await shot('steer-zh-dark');
  delivery='unknown';
  await action('steer',()=>steer.press('Control+Enter'));
  await $('#composer .error').filter({hasText:'未自动重发'}).waitFor();
  assert.deepEqual(sent('steer'),[{taskId:'live',turnId:'r2',text:'先别改接口'}]);
  assert.equal(await steer.inputValue(),'先别改接口');
  active.status='waiting';active.pending={requestId:0,kind:'question',text:'请确认输出格式。'};
  await sync();
  const reply=$('#followup-text');
  assert.equal(await reply.inputValue(),'');
  await reply.fill('列表');
  await $('.extra-steer summary').click();
  assert.equal(await steer.inputValue(),'先别改接口');
  delivery='accepted';
  await action('steer',()=>steer.press('Meta+Enter'));
  assert.equal(await reply.inputValue(),'列表');
  assert.equal(sent('reply').length,0);
  await action('reply',()=>reply.press('Control+Enter'));
  assert.deepEqual(sent('reply').at(-1),{taskId:'live',requestId:0,text:'列表'});
  active.pending={kind:'approval',text:'允许修改文件？',options:['accept','decline'],requestId:'approval'};
  await sync();await $('.extra-steer summary').click();await steer.fill('检查范围');
  await shot('approval-zh-dark');
  await action('steer',()=>steer.press('Control+Enter'));
  assert.equal(sent('reply').length,1);
  active.pending=null;active.status='running';active.stopRequested=true;
  await sync();assert(await steer.isDisabled());assert.match(await $('#composer').innerText(),/正在停止/);
  active.stopRequested=false;active.turnId=null;active.turnNumber=3;
  await sync();assert(await steer.isDisabled());assert.match(await $('#composer').innerText(),/正在启动/);
  active.turnId='r3';active.goal.tokenBudget=null;active.goal.status='paused';active.events[1].deliveryStatus='unknown';
  await sync();assert.equal(await steer.inputValue(),'');assert.equal(await $('.goal-card progress').count(),0);
  await page.emulateMedia({colorScheme:'light'});
  state.uiPrefs.locale='ja';await sync();
  assert.match(await $('.goal-card').innerText(),/一時停止中/);
  assert.match(await $('.subtype-steer').innerText(),/自動再送/);
  await shot('steer-ja-light');
  await $('#back').click();await row('done').click();
  await $('.next-turn').waitFor();await shot('followup-ja-light');
  state.uiPrefs.locale='en';await sync();
  await reply.fill('Continue');
  await action('reply',()=>reply.press('Control+Enter'));
  assert.deepEqual(sent('reply').at(-1),{taskId:'done',text:'Continue'});
  await checkToast();
  await shot('toast-en-light');
  await select($('#next-effort'),'Persistent');
  await select($('#next-serviceTier'),'Ultra Fast');
  await reply.fill('Check tests');failReply=true;
  await action('reply',()=>reply.press('Control+Enter'));
  await $('#composer .error').filter({hasText:'本轮发送失败'}).waitFor();
  assert.equal(await reply.inputValue(),'Check tests');
  assert.deepEqual(sent('reply').at(-1),{taskId:'done',text:'Check tests',effort:'persistent',serviceTier:'ultrafast'});
  assert(await $('#toast').isHidden(),'不能同时显示上次发送成功和本次失败');
  await shot('followup-en-light');
  await page.setViewportSize({width:320,height:780});
  await shot('followup-en-wrap');
  await page.setViewportSize({width:365,height:780});
  failReply=false;
  await select($('#next-model'),'Analysis Mini');
  await select($('#next-effort'),'newEffort');
  await select($('#next-serviceTier'),'Standard');
  await action('reply',()=>reply.press('Control+Enter'));
  assert.deepEqual(sent('reply').at(-1),{taskId:'done',text:'Check tests',model:'other',effort:'newEffort',serviceTier:''});
  // 成功后回到继承；只有明确选择默认值的字段才传空串。
  await page.waitForFunction(()=>!document.querySelector('.next-turn [data-changed]'));
  await select($('#next-model'),'Default');
  await select($('#next-effort'),'Default');
  await reply.fill('Reset');
  await action('reply',()=>reply.press('Control+Enter'));
  assert.deepEqual(sent('reply').at(-1),{taskId:'done',text:'Reset',model:'',effort:''});
  await page.setViewportSize({width:1120,height:800});
  await row('review').click();await $('.evidence summary').click();await $('.evidence-diff').waitFor();
  await shot('review-en-light');
  await page.setViewportSize({width:365,height:780});
  await $('#settings').click();await $('#tab-codex').click();
  const settings=$('#settings-codex');
  assert(await $('#toast').isHidden(),'设置页不应保留上一条续聊回执');
  await select(settings.getByRole('combobox',{name:'Speed',exact:true}),'Fast');
  await select(settings.getByRole('combobox',{name:'Reasoning Effort'}),'Persistent');
  const boxes=await settings.locator('input[type=number]').evaluateAll(ns=>ns.map(n=>{
    const {top,bottom}=n.getBoundingClientRect();
    return [top,bottom];
  }));
  assert.equal(boxes.length,2);
  assert.deepEqual(boxes[0],boxes[1],'不同高度的标签不应拉伸数字输入框');
  t.diagnostic(`两个数字输入框的顶边和底边：${boxes[0].join(' / ')}px`);
  await shot('settings-en-light');
  await action('settings',()=>settings.locator('button[type=submit]').click());
  assert.deepEqual(sent('settings').at(-1),{serviceTier:'priority',effort:'persistent'});
  await $('#settings-back').click();await $('#task-actions button:last-child').click();
  await $('#dialog details').first().locator('summary').click();
  await $('#dispatch-prompt').fill('New task');
  await $('#write-paths').fill('ui/\n test/ui-browser.cjs ');
  await $('#require-review').check();
  await select($('#dialog').getByRole('combobox',{name:'Speed',exact:true}),'Ultra Fast');
  await shot('dispatch-en-light');
  assert(await $('#dialog .access-row .select-value').evaluateAll(ns=>ns.every(n=>n.scrollWidth<=n.clientWidth)));
  await $('.dispatch-context > summary').click();
  const sources=$('.dispatch-context .collab-choices').filter({hasText:'Include conclusions'});
  assert.deepEqual(await sources.locator('input').evaluateAll(ns=>ns.map(n=>n.value)),['done']);
  await action('dispatch',()=>$('#dialog button[type=submit]').click());
  const request=sent('dispatch').at(-1);
  assert.deepEqual(request.writePaths,['ui/','test/ui-browser.cjs']);assert.equal(request.requireReview,true);
  assert.equal(request.serviceTier,'ultrafast');assert.equal(request.permission,undefined);
  assert.deepEqual(errors,[]);
});

// 固定桥接端控制详情返回次序与传输结果；页面仍使用真实的订阅、控件、解码、焦点和滚动。
test('v2.5 阅读、协作、媒体和附件', { ...browserOptions, timeout: 90000 }, async t => {
  const base = await serveSidecar(t, { call:async () => { throw Error('本组使用可控快照'); } });
  const browser = await chromium.launch({ headless:true, executablePath:process.env.UI_CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1120, height:800 }, locale:'zh-CN', colorScheme:'dark' });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/bridge.js', route => route.fulfill({ contentType:'text/javascript', body:'' }));
  await page.addInitScript(() => {
    const now = Date.now(), parent = { id:'p', title:'侧栏设计与验证', projectKey:'hud', projectName:'Summon HUD' };
    const task = (id, title, status, extra) => ({ id, parentId:'p', title, status, createdAt:now, updatedAt:now,
      model:'astra', effort:'high', permission:'workspace-write', workMode:'read', scopeMode:'none',
      effectiveWritePaths:[], turnNumber:2, cwd:'E:/Summon HUD', events:[], ...extra });
    const tasks = [
      task('a','检查最新回复','running',{ turnId:'turn', turnStartedAt:now, serviceTier:'priority',
        context:{ used:108360, limit:258000, total:443210, turnNumber:2 },
        events:[{ id:'ask', kind:'user', text:'核对各个断点。\n'.repeat(28) },
          ...Array.from({ length:30 }, (_, i) => ({ id:'e' + i, kind:'progress', text:'核对布局 ' + i })),
          { id:'reply', kind:'message', phase:'started', text:'稳定前缀\n\n' + '逐项检查布局与交互。\n'.repeat(40) + '\n末段' }] }),
      task('b','核对报告','completed',{ actualModel:'mini', actualEffort:'medium', actualServiceTier:'priority',
        turnStartedAt:now-62000, finishedAt:now, summary:'已完成布局检查。',
        context:{ used:76000, limit:100000, total:120000, turnNumber:2 }, events:[{ id:'short',kind:'message',text:'已确认。' }] }),
      task('c','等待文件','queued',{ waitingReason:'scope_conflict', blockedByTaskIds:['a','private'],
        context:{ used:9000, limit:10000, turnNumber:2 }, events:[{id:'task',kind:'user',text:'先核对范围。'}] }),
    ];
    window.fixture = { parents:[parent], tasks, models:[{ id:'astra', name:'GPT-6.3-Astra', efforts:['medium','high'],
      serviceTiers:[{ id:'priority', name:'Fast' }] }, { id:'mini', name:'Mini', efforts:['medium'] }],
      uiPrefs:{locale:'zh-CN', settingsTab:'interface'}, settings:{ permission:'workspace-write' } };
    window.calls = [];
    let push, detail = 'a';
    window.tick = (id = detail) => {
      detail = id;
      push(structuredClone({ ...fixture, detailTaskId:detail, tasks:tasks.map(({events,...t}) =>
        t.id === detail ? { ...t, events } : t) }));
    };
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 420;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#dfe9f6'; ctx.fillRect(0,0,640,420);
    ctx.fillStyle = '#25509a'; ctx.fillRect(32,35,576,22);
    ctx.fillStyle = '#fafcff'; ctx.fillRect(32,88,160,300); ctx.fillRect(216,88,392,300);
    ctx.fillStyle = '#5080ae';
    for (let i=0;i<4;i++) ctx.fillRect(242,126+i*55,285-i*34,9);
    window.picture = () => new Promise(resolve => canvas.toBlob(resolve));
    window.urls = new Set();
    const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
    URL.createObjectURL = file => { const url = create(file); urls.add(url); return url; };
    URL.revokeObjectURL = url => { urls.delete(url); revoke(url); };
    Object.defineProperty(navigator, 'clipboard', { value:{ writeText:async text => { window.copied = text; } } });
    window.summonBridge = {
      subscribe(fn, connection) { push = fn; window.link = connection; connection(true); tick(); },
      selectTask(id) { if (!window.delay) tick(id); },
      async action(name, data) {
        calls.push([name, data]);
        if (name === 'uiPrefs') Object.assign(fixture.uiPrefs, data);
        if (name === 'steer') return { deliveryStatus:window.delivery || 'accepted' };
        if (name === 'dispatch') return { taskId:'b' };
        return {};
      },
      async fetchReport(task, id) {
        calls.push(['report', { task, id }]);
        if (id !== 'doc') throw Error();
        return { content:'# 布局结论\n\n**窄屏**通过。\n\n![只留说明](https://invalid.test/a.png)' };
      },
      async fetchMedia(params) {
        calls.push(['media', params]);
        if (params.mediaId === 'gone') throw Error();
        return picture();
      },
      async uploadAttachment(file, meta) {
        const id = 'upload-' + calls.length;
        calls.push(['upload', { name:file.name, taskId:meta.taskId, parentId:meta.parentId, id }]);
        if (window.failUpload) throw Error();
        return { id, name:file.name, size:file.size, previewable:file.type === 'image/png' };
      },
    };
  });
  const $ = s => page.locator(s), row = id => $('.task-row[data-key="' + id + '"]');
  const end = () => page.waitForFunction(() => {
    const c = document.getElementById('content');
    return c.scrollTop > 0 && Math.abs(c.scrollHeight - c.clientHeight - c.scrollTop) < 2;
  });
  const push = fn => page.evaluate(fn);
  const sent = action => page.evaluate(k => calls.filter(([n]) => n === k).map(([,data]) => data), action);
  // 浮层相对阅读区与输入框定位，不验死屏幕坐标；宽窄布局都要给末尾的工作提示留白。
  const checkDock = async () => {
    const gaps = await push(() => {
      const box = sel => document.querySelector(sel).getBoundingClientRect();
      const pair = box('.jump-pair'), content = box('#content'), composer = box('#composer');
      const buttons = [...document.querySelectorAll('.jump-pair button:not([hidden])')];
      return { right:content.right - pair.right, bottom:composer.top - pair.bottom,
        clear:pair.top - box('#work-status').bottom,
        stacked:buttons.every((button,i) => !i || button.getBoundingClientRect().top >= buttons[i-1].getBoundingClientRect().bottom) };
    });
    assert(gaps.right >= 10 && gaps.right <= 12 && gaps.bottom >= 10 && gaps.bottom <= 12, JSON.stringify(gaps));
    assert(gaps.stacked);
    return gaps;
  };
  const shot = async (name, version = 'v250') => {
    const overflow = await page.evaluate(() => [...document.querySelectorAll(
      'html,.crumb,#crumb-status,#task-actions,.task-row,.task-footer,#stage,#content,.identity,.detail-head,.usage,.timeline-track,.timeline-rail,.event-body,#composer,.next-turn,.next-turn .select-value,#lightbox,.draft-file'
    )].filter(n => n.clientWidth && n.scrollWidth > n.clientWidth + 1).map(n => n.id || n.className || n.tagName));
    await page.screenshot({ path:path.join(captureDir(),version + '-' + name + '.png'), animations:'disabled' });
    assert.deepEqual(overflow, [], name);
  };
  await page.goto(base);
  await t.test('默认吸底、导航迟滞、未读和乱序详情', async () => {
    await end();
    assert.equal(await $('.stream-in').count(), 0);
    assert.equal(await $('#top').isVisible(), true);
    assert.equal(await $('#bottom').isVisible(), false);
    const crumb = $('#crumb-status');
    assert.doesNotMatch(await crumb.innerText(), /[%％]/);
    assert.match(await crumb.innerText(), /进行中.*GPT-6\.3-Astra.*高.*108k\/258k/s);
    assert.equal(await $('.usage progress').count(), 0);
    const taskUsage = row('a').locator('.task-usage');
    assert.equal(await taskUsage.innerText(), '108k');
    assert.match(await taskUsage.getAttribute('aria-label'), /上下文窗口占用 108,360 \/ 258,000 tokens/);
    for (const usage of [taskUsage, $('.detail-usage'), $('.crumb-usage')]) {
      const ring = usage.locator('svg.usage-ring');
      assert.equal(await ring.locator('circle').count(), 2);
      assert.equal(await ring.locator('.usage-arc').getAttribute('stroke-dasharray'), '42 100');
      assert(await ring.evaluate(n => n.clientWidth >= 14 && n.clientWidth <= 16 && n.clientHeight === n.clientWidth));
    }
    assert.match(await $('#work-status').innerText(), /生成回复/);
    assert.equal(await $('.glyph.working').count(), 1);
    assert.equal(await $('.glyph.working').evaluate(n => getComputedStyle(n).animationName), 'hud-breathe');
    assert((await checkDock()).clear >= 8);
    assert(await row('c').evaluate(n => {
      const box = sel => n.querySelector(sel).getBoundingClientRect();
      const speed = box('.task-model > :last-child'), usage = box('.task-usage'), time = box('time');
      return (usage.top >= speed.bottom || usage.left - speed.right >= 12) && time.left - usage.right >= 12;
    }));
    await shot('latest');
    await $('#crumb-status').click();
    await $('#top').waitFor({ state:'hidden' });
    assert.equal(await $('#content').evaluate(n => n.scrollTop), 0);
    assert.match(await $('.detail-usage').innerText(), /上下文.*108k \/ 258k.*42%/s);
    await push(() => { fixture.tasks[0].events.at(-1).text += '增量'; tick(); });
    await $('#bottom[data-unread]').waitFor();
    await $('#content').evaluate(n => { n.scrollTop = 80; });
    await $('#top').waitFor();
    await $('#content').evaluate(n => { n.scrollTop = 62; });
    await page.waitForFunction(() => document.getElementById('content').scrollTop === 62);
    assert(await $('#top').isVisible() && await $('#bottom').isVisible());
    await checkDock();
    await $('#bottom').click();
    await end();
    assert.equal(await $('#bottom').getAttribute('data-unread'), null);
    // 在内层读到一半再往上滚，外层仍应追随下一条实时消息。
    await $('.reply-scroll').hover();
    await page.mouse.wheel(0, 260);
    await page.waitForFunction(() => document.querySelector('.reply-scroll').scrollTop > 200);
    await page.mouse.wheel(0, -140);
    await page.waitForFunction(() => document.querySelector('.reply-scroll').scrollTop < 180);
    await push(() => { fixture.tasks[0].events.push({id:'new',kind:'progress',text:'补充结果'}); tick(); });
    await end();
    await $('#content').hover({ position:{x:14,y:200} });
    await page.mouse.wheel(0,-230);
    await $('#bottom').waitFor();
    const position = await $('#content').evaluate(n => n.scrollTop);
    await push(() => { fixture.tasks[0].events.push({id:'later',kind:'progress',text:'再补一条'}); tick(); });
    await $('#bottom[data-unread]').waitFor();
    assert.equal(await $('#content').evaluate(n => n.scrollTop), position);
    await $('#top').click();
    await push(() => { window.delay = true; });
    await row('b').click(); await row('c').click(); await row('a').click();
    await push(() => { tick('c'); tick('b'); });
    await $('#event-empty').waitFor();
    await push(() => { window.delay = false; tick('a'); });
    await end();
    // 已经吸底后，在一帧内先收到别的任务摘要再恢复详情，布局收缩不能中断追随。
    await push(() => { tick('b'); tick('a'); });
    await end();
    assert.equal(await $('.stream-in').count(), 0);
  });
  await t.test('显式顶部、独立开关、上次上报、排队阻塞及续聊实值', async () => {
    await $('#settings').click();
    await page.getByRole('combobox',{ name:'进入会话时显示' }).click();
    await page.getByRole('option',{ name:'最早内容（顶部）' }).click();
    const fields = { showTaskModel:'.model-name', showTaskEffort:'.effort', showTaskSpeed:'.acceleration', showTaskContext:'.task-usage' };
    for (const key of Object.keys(fields)) {
      await $('#' + key).click();
      assert.equal(await row('a').locator(fields[key]).evaluateAll(nodes => nodes.some(n => !n.hidden)), false);
    }
    await page.waitForFunction(() => fixture.uiPrefs.taskOpenPosition === 'top' && fixture.uiPrefs.showTaskContext === false);
    for (const key of Object.keys(fields)) await $('#' + key).click();
    await $('#settings-back').click();
    await end();
    for (const selector of Object.values(fields)) assert(await row('a').locator(selector).isVisible());
    assert.match(await row('a').locator('.task-usage').getAttribute('title'), /108,360 \/ 258,000/);
    assert.equal(await row('b').locator('.usage').getAttribute('data-level'), 'warn');
    assert.equal(await row('c').locator('.usage').getAttribute('data-level'), 'high');
    await row('c').click();
    assert.match(await $('.task-notice').innerText(), /正在等待：检查最新回复/);
    assert.doesNotMatch(await $('.task-notice').innerText(), /private/);
    assert(await $('.previous').isVisible());
    assert(await $('#top').isHidden() && await $('#bottom').isHidden());
    await push(() => { fixture.tasks[2].context.limit = null; tick(); });
    assert.equal(await $('.detail-usage svg, .crumb-usage svg, .task-row[data-key="c"] .task-usage svg').count(), 0);
    assert.match(await $('.detail-usage').innerText(), /9k/);
    await row('a').click();
    await $('#bottom').waitFor();
    assert.equal(await $('#content').evaluate(n => n.scrollTop), 0);
    assert.equal(await $('.detail-usage .previous').count(), 0);
    assert.match(await $('.detail-model').innerText(), /只读 · 约定/);
    assert.equal(await $('.runtime progress').count(), 0);
    await $('.runtime summary').click();
    assert.match(await $('.runtime').innerText(), /443,210/);
    await row('b').click();
    assert.equal(await $('#next-model').innerText(), 'Mini');
    assert.match(await $('#next-model').getAttribute('title'), /本轮实际：Mini.*下轮沿用：GPT-6.3-Astra/);
    assert.equal(await $('#next-effort').innerText(), '中');
    assert.equal(await $('#next-serviceTier').innerText(), 'Fast');
    assert(await $('.kind-message .full-toggle').isHidden());
    await $('#next-model').click();
    assert.match(await page.getByRole('option').first().innerText(), /沿用当前 · GPT-6.3-Astra/);
    await page.keyboard.press('Escape');
    await row('a').click();
  });
  await t.test('三态说明、双态回复和流式前缀选区；静默、断线和停机', async () => {
    const prompt = $('.kind-user'), reply = $('.kind-message');
    await prompt.locator('.prompt-toggle').click();
    await page.waitForFunction(() => document.querySelector('.prompt-scroll').clientHeight === 260);
    for (const [bubble, selector] of [[prompt,'.prompt-scroll'],[reply,'.reply-scroll']]) {
      const field = bubble.locator(selector);
      const capped = await field.evaluate(n => { window.proseNode = n.querySelector('.prose'); return n.clientHeight; });
      await bubble.locator('.full-toggle').click();
      assert(await field.evaluate(n => n.clientHeight) > capped);
      assert.equal(await bubble.locator('.full-toggle').innerText(),'恢复高度');
      await bubble.locator('.full-toggle').click();
      assert.equal(await field.evaluate(n => n.clientHeight), capped);
      assert(await field.evaluate(n => n.querySelector('.prose') === window.proseNode));
    }
    assert.equal(await prompt.locator('.prompt-toggle').getAttribute('aria-expanded'),'true');
    const animated = await push(() => {
      const node = document.querySelector('.reply-scroll .prose');
      window.prefix = node.lastElementChild.firstChild;
      getSelection().setBaseAndExtent(prefix,0,prefix,2);
      const task = fixture.tasks[0];
      task.events.splice(-2);
      task.events.at(-1).text += '新文字\n\n### 新标题';
      tick();
      return [...node.querySelectorAll('.stream-in')].map(n => [n.textContent,getComputedStyle(n).animationName]);
    });
    assert.deepEqual(animated, [['新文字','hud-stream-in'],['新标题','hud-stream-in']]);
    await page.waitForFunction(() => !document.querySelector('.reply-scroll span.stream-in'));
    assert(await push(() => prefix.isConnected && getSelection().anchorNode === prefix && getSelection().toString() === '末段'));
    await push(() => { getSelection().removeAllRanges(); });
    assert(await push(() => {
      const event = fixture.tasks[0].events.at(-1);
      event.text += '\n\n- 第一项';
      tick();
      const list = document.querySelector('.reply-scroll .prose ul'), first = list.firstElementChild;
      event.text += '\n- 第二项';
      tick();
      return list.isConnected && first === list.firstElementChild && list.lastElementChild.classList.contains('stream-in');
    }));
    await page.emulateMedia({ reducedMotion:'reduce' });
    await push(() => { fixture.tasks[0].events.at(-1).text += '\n\n静态段落'; tick(); });
    assert.equal(await $('.reply-scroll .prose > :last-child').evaluate(n => getComputedStyle(n).animationName),'none');
    assert.equal(await $('.glyph.working').evaluate(n => getComputedStyle(n).animationName),'none');
    await push(() => { link(false); });
    assert.match(await $('#work-status').innerText(), /重连/);
    await push(() => { link(true); fixture.tasks[0].turnStartedAt = Date.now()-250000; tick(); });
    assert.match(await $('#work-status').innerText(), /4 分钟无新进展/);
    await push(() => { fixture.tasks[0].stopRequested = true; tick(); });
    assert.match(await $('#work-status').innerText(), /正在停止/);
    assert.equal(await $('.glyph.working').count(), 0);
    await push(() => { Object.assign(fixture.tasks[0],{stopRequested:false,turnStartedAt:Date.now()}); tick(); });
  });
  await t.test('连续图片、附件、受控大图和按需报告', async () => {
    await push(() => {
      const report = { id:'doc', title:'断点验收', name:'验收.md', path:'E:/reports/验收.md', size:9800 };
      const img = id => ({id, name:id+'.png', width:640, height:420, source:'imageView',
        available:id !== 'missing', path:'E:/captures/'+id+'.png'});
      Object.assign(fixture.tasks[0], { reports:[report], events:[
        {id:'cmd',kind:'tool',title:'echo ready',phase:'completed'},
        {id:'one',kind:'tool',subtype:'imageView',media:[img('first')]},
        {id:'two',kind:'tool',media:[img('second'),img('missing'),img('gone')]},
        {id:'report',kind:'report',reportId:'doc',title:report.title,text:report.name},
        {id:'upload',kind:'user',subtype:'steer',text:'  \n',deliveryStatus:'accepted',attachments:[
          {id:'clip',name:'演示.png',previewable:true},{id:'text',name:'备注.txt',size:400}]},
        {id:'current',kind:'tool',subtype:'imageView',phase:'started',media:[img('last')]},
      ]});
      tick();
    });
    await $('#top').evaluate(n => n.click());
    await $('.kind-image').first().locator('img').first().waitFor();
    assert.equal(await $('.step-group').count(),1);
    assert.equal(await $('.kind-image').count(),2);
    assert.equal(await $('.kind-image').first().locator('.thumbnail').count(),4);
    await $('.kind-image').first().getByText(/无法读取图片/).waitFor();
    assert.equal(await $('.media-error').count(),2);
    assert.equal(await $('.thumbnail img').evaluateAll(ns => ns.every(n => n.naturalWidth === 640)),true);
    assert.equal((await sent('report')).length,0);
    assert.match(await $('#work-status').innerText(), /查看图片/);
    assert(await push(() => {
      const x = sel => document.querySelector(sel).getBoundingClientRect().left;
      return Math.abs(x('#task-context-tags summary span') - x('.evidence summary strong')) < 1;
    }), '摘要与证据标题左对齐');
    await shot('media-wide');
    const first = $('.kind-image .thumbnail').first();
    const y = await $('#content').evaluate(n=>n.scrollTop);
    await first.click();
    await $('#lightbox img').waitFor();
    await push(() => {
      const first = document.querySelector('.kind-image .thumbnail');
      window.previewOpener = first;
      fixture.tasks[0].events.splice(3,0,{ id:'added',kind:'tool',subtype:'imageView',
        media:[{id:'added',name:'新增.png',available:true,source:'imageView'}] });
      tick();
    });
    assert(await first.evaluate(n => n === window.previewOpener));
    await $('#lightbox .copy-path').click();
    assert.equal(await page.evaluate(() => copied),'E:/captures/first.png');
    await page.keyboard.press('ArrowRight');
    await $('#lightbox img[alt="second.png"]').waitFor();
    await page.keyboard.press('ArrowLeft');
    await $('#lightbox img[alt="first.png"]').waitFor();
    await $('#lightbox .actual').click();
    assert.equal(await $('#lightbox img').evaluate(n => n.clientWidth),640);
    await $('#lightbox [title="放大"]').click();
    assert(await $('#lightbox img').evaluate(n => n.clientWidth) > 640);
    await $('#lightbox [title="适应窗口"]').click();
    await page.keyboard.press('Escape');
    await $('#lightbox').waitFor({ state:'hidden' });
    assert(await first.evaluate(n => n === document.activeElement));
    assert.equal(await $('#content').evaluate(n=>n.scrollTop),y);
    assert((await sent('media')).some(p => p.eventId === 'two' && p.mediaId === 'second' && p.variant === 'original'));
    assert((await sent('media')).some(p => p.eventId === 'one' && p.mediaId === 'first' && p.variant === 'thumbnail'));
    assert.equal(await $('.kind-user .prompt-scroll:visible').count(),0);
    await $('.attachments .thumbnail').click();
    await $('#lightbox img').waitFor();
    const clipRequests = (await sent('media')).filter(p => p.attachmentId);
    assert(clipRequests.length >= 2 && clipRequests.every(p => p.attachmentId === 'clip' && Object.keys(p).length === 1));
    await $('.image-stage').click({ position:{x:3,y:3} });
    assert.match(await $('.attachments .file-chip').innerText(),/备注.txt/);
    await $('.report-card .copy-path').click();
    assert.equal(await page.evaluate(() => copied),'E:/reports/验收.md');
    await $('.view-report').click();
    await $('.report-reader h1').waitFor();
    assert.equal(await $('.report-reader img').count(),0);
    assert.deepEqual(await sent('report'), [{task:'a',id:'doc'}]);
    await $('#close').click();
    await $('#task-context-tags summary').click();
    await $('.scope-group .context-jump').click();
    await $('.report-reader strong').waitFor();
    await $('#close').click();
    await $('#task-context-tags summary').click();
    await page.setViewportSize({width:365,height:780});
    await shot('media-narrow');
    await $('.kind-image .thumbnail').first().click();
    await $('#lightbox img').waitFor();
    await shot('lightbox');
    await page.keyboard.press('Escape');
    await page.setViewportSize({width:1120,height:800});
    await row('b').click();
    await page.waitForFunction(() => urls.size === 0);
  });
  await t.test('剪贴板、拖放、文件选择、重试与草稿归属；未知送达不清空', async () => {
    const file = {name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('hello')};
    const attach = target => target.locator('input[type=file]').setInputFiles(file);
    const send = target => target.locator('textarea').first().press('Control+Enter');
    const paste = async target => target.evaluate(async node => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([await picture()],'剪贴板.png',{type:'image/png'}));
      node.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}));
    });
    const live = $('.compose-steer'), follow = $('.compose-followup');
    await row('a').click();
    await paste($('#steer-text'));
    await live.locator('.draft-file img').waitFor();
    await live.locator('.thumbnail').click();
    await $('#lightbox img').waitFor();
    await page.keyboard.press('Escape');
    await row('b').click();
    assert.equal(await $('.draft-file').count(),0);
    await push(() => { window.failUpload = true; });
    await attach(follow);
    await follow.locator('.retry-file').waitFor();
    await push(() => { window.failUpload = false; });
    await follow.locator('.retry-file').click();
    await follow.locator('[data-status=ready]').waitFor();
    await send(follow);
    assert.deepEqual((await sent('reply')).at(-1),{taskId:'b',text:'',attachmentIds:[(await sent('upload')).at(-1).id]});
    await row('a').click();
    await live.locator('.draft-file img').waitFor();
    await push(() => { window.delivery = 'unknown'; });
    await send(live);
    await live.locator('.error').filter({hasText:'未自动重发'}).waitFor();
    assert.equal((await sent('steer')).length,1);
    assert.equal(await $('.draft-file').count(),1);
    assert.equal((await sent('steer'))[0].attachmentIds[0], (await sent('upload'))[0].id);
    await push(() => {
      const form = document.querySelector('.compose-steer'), transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(20*1024*1024+1)],'too-big.txt'));
      for(let i=0;i<10;i++) transfer.items.add(new File(['a'],'note-'+i+'.txt'));
      window.dropData = transfer;
      form.dispatchEvent(new DragEvent('dragover',{dataTransfer:transfer,bubbles:true,cancelable:true}));
    });
    assert(await live.evaluate(n => n.hasAttribute('data-dragging')));
    await live.evaluate(n => n.dispatchEvent(new DragEvent('drop',{dataTransfer:dropData,bubbles:true,cancelable:true})));
    assert.equal(await $('.draft-file').count(),10);
    assert.match(await $('.file-warning').innerText(), /too-big.txt.*20 MiB.*note-9.txt.*10/s);
    await live.locator('.remove-file').last().click();
    await page.setViewportSize({width:320,height:780});
    await checkDock();
    await shot('files');
    // 检查真实滚动后的删除键，避免只留下上一张卡片的半个 ×。
    assert(await live.locator('.file-strip').evaluate(n => {
      const css = getComputedStyle(n), box = n.getBoundingClientRect();
      const cards = [...n.querySelectorAll('.draft-file')];
      return n.scrollLeft > 0 && /^x(?: proximity)?$/.test(css.scrollSnapType) && css.maskImage !== 'none' &&
        getComputedStyle(cards[0]).scrollSnapAlign === 'start' && cards.every(card => {
          const cross = card.querySelector('.remove-file').getBoundingClientRect();
          return cross.right <= box.left || cross.left >= box.right ||
            (card.getBoundingClientRect().left >= box.left && cross.right <= box.right);
        });
    }), '320px 附件条吸附且删除按钮不被裁切');
    await push(() => { window.delivery = 'accepted'; });
    await send(live);
    assert.equal((await sent('steer')).at(-1).attachmentIds.length,9);
    assert.equal(await $('.draft-file').count(),0);
    await push(() => {
      Object.assign(fixture.tasks[0], {status:'waiting',pending:{kind:'question',text:'补充截图？',requestId:'q1',questions:[{id:'q',text:'补充截图？'}]}});
      tick();
    });
    assert.equal(await $('.glyph.working').count(),0);
    await attach($('.compose-answer'));
    await $('.extra-steer summary').click();
    assert.equal(await live.locator('.draft-file').count(),0);
    await paste($('#steer-text'));
    await send(live);
    assert.equal((await sent('steer')).at(-1).turnId,'turn');
    await send($('.compose-answer'));
    assert.equal((await sent('reply')).at(-1).requestId,'q1');
    assert.equal((await sent('reply')).at(-1).attachmentIds.length,1);
    await push(() => { fixture.tasks[0].pending = {kind:'approval',requestId:'q2',options:['accept']}; tick(); });
    assert.equal(await $('.compose-approval .attach').count(),0);
    await $('#task-actions button:last-child').click();
    await paste($('#dispatch-prompt'));
    await $('#dialog .draft-file img').waitFor();
    await $('#dialog .thumbnail').click();
    await $('#lightbox img').waitFor();
    await page.keyboard.press('Escape');
    await $('#dispatch-prompt').press('Control+Enter');
    await $('#dialog').waitFor({state:'hidden'});
    assert.equal((await sent('dispatch')).at(-1).prompt,'');
    assert.deepEqual((await sent('dispatch')).at(-1).attachmentIds,[(await sent('upload')).at(-1).id]);
    assert.equal((await sent('upload')).at(-1).taskId,undefined);
    await $('#redispatch-task').click();
    await attach($('#dialog'));
    await $('#dialog button[type=submit]').click();
    assert.equal((await sent('dispatch')).length,2);
    await page.waitForFunction(() => urls.size === 0);
  });
  await t.test('320 / 365 / 780 / 1120 断点、三语深浅色与阅读空间', async () => {
    await push(() => { document.querySelector('#toast').hidden = true; });
    for (const [width,locale,theme] of [[320,'en','light'],[780,'ja','dark'],[1120,'en','light'],[365,'zh-CN','dark']]) {
      await page.setViewportSize({width,height:780});
      await page.emulateMedia({colorScheme:theme});
      await page.evaluate(lang => { fixture.uiPrefs.locale = lang; tick(); },locale);
      await $('html[lang="'+locale+'"]').waitFor();
      await shot(width+'-'+locale+'-'+theme);
      assert.equal(await $('.stream-in').count(),0);
      if (width >= 780) {
        assert(await $('button.overview-waiting .ico').isVisible());
        assert(await push(() => {
          const color = sel => getComputedStyle(document.querySelector(sel)).color;
          return color('button.overview-waiting') !== color('.overview-chip.overview-waiting');
        }));
      }
      if (locale === 'ja') {
        assert.equal(await $('.signature strong').innerText(),'agy召喚符');
        assert.match(await page.title(),/^agy召喚符/);
        assert.equal(await $('#search').getAttribute('aria-label'),'プロジェクト・会話・タスクを検索');
        assert(await $('#search').evaluate(n => {
          const css = getComputedStyle(n), ctx = document.createElement('canvas').getContext('2d');
          ctx.font = css.font;
          return ctx.measureText(n.placeholder).width <= n.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
        }), '780px 日文搜索提示应完整显示');
        assert(await row('b').evaluate(n => {
          const model = n.querySelector('.task-model').getBoundingClientRect();
          return n.querySelector('.task-readings').getBoundingClientRect().top < model.bottom;
        }), '短模型名与用量应能同排');
      }
      if (width === 1120) {
        const fields = await measureContrast(page, [
          ['搜索框', '.search', 'borderTopColor', null, true],
          ['下拉框', '.select-trigger', 'borderTopColor', null, true],
          ['续聊框', '#composer textarea', 'borderTopColor', null, true],
        ]);
        for (const { label, ratio, threshold } of fields) assert(ratio >= threshold, label + ' 浅色边框对比度 ' + ratio);
      }
    }
    const ratio = await page.evaluate(() => (document.getElementById('content').getBoundingClientRect().bottom -
      document.querySelector('.section-title').getBoundingClientRect().top)/innerHeight);
    t.diagnostic('365×780 完成任务（含轮次、上下文和证据）时间线高度：'+(100*ratio).toFixed(1)+'%');
    assert(ratio > .55);
  });
  await t.test('v2.5.1 真实滚轮：无内滚的答复、宽表、代码和气泡边界', async () => {
    await page.setViewportSize({width:1120,height:800});
    await row('b').click();
    await push(() => {
      // 同一张宽表分别走反重力答复和 Codex 回复的 Markdown 渲染路径。
      const table = [
        '| 编号 | 检查项 | 320px 窄侧栏 | 365px 标准侧栏 | 780px 分栏视图 | 1120px 宽屏视图 | 检查结果 |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        ...Array.from({length:24}, (_, i) =>
          '| ' + (i+1) + ' | ' + ['任务列表','上下文窗口','会话顶栏','执行时间线'][i%4] +
          ' | 返回键可用 | 操作按钮可见 | 目录与详情并排 | 模型与推理强度可见 | 通过 |'),
      ].join('\n');
      const code = '~~~js\nconst widths = [320, 365, 780, 1120];\n~~~';
      Object.assign(fixture.tasks[1], {
        actualModel:'astra', model:'mini', context:{used:108360,limit:120000,turnNumber:2},
        events:[
          {id:'host',kind:'user',title:'反重力答复',text:'请按下表逐项核对布局和滚动。\n\n' + table},
          {id:'note',kind:'user',title:'继续任务',text:'也请检查深色与浅色主题。'},
          {id:'answer',kind:'message',text:'已核对以下四个窗口宽度：\n\n' + code + '\n\n' + table},
          ...Array.from({length:12}, (_, i) => ({id:'tail'+i,kind:'progress',text:'已核对第 ' + (i+1) + ' 组布局。'})),
        ],
      });
      tick();
    });
    const preview = $('.kind-user').first(), prompt = preview.locator('.prompt-scroll');
    const reply = $('.reply-scroll'), content = $('#content');
    const top = node => node.evaluate(n => n.scrollTop);
    // 先完成定位再取基线，防止 Playwright 自动滚入视口被误算为滚轮位移。
    const center = async target => {
      const box = await target.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      assert(await target.evaluate(n => n.matches(':hover')), '鼠标必须命中 ' + target);
    };
    const moved = (selector, before) => page.waitForFunction(([sel,y]) =>
      document.querySelector(sel).scrollTop > y + 120, [selector,before]);
    await preview.locator('.foldable:not(.reading) .prompt-scroll').waitFor();
    assert.equal(await preview.locator('strong').first().innerText(),'任务说明 · 反重力答复');
    assert.equal(await prompt.evaluate(n => getComputedStyle(n).overflowY), 'hidden');
    await shot('context-detail', 'v251');
    await center(prompt);
    let outer = await top(content);
    await page.mouse.wheel(0, 320);
    await moved('#content', outer);
    assert.equal(await top(prompt), 0);

    await $('#top').click();
    const short = $('.kind-user').last().locator('.prompt-scroll');
    assert(await short.evaluate(n => n.scrollHeight <= n.clientHeight));
    await center(short);
    outer = await top(content);
    await page.mouse.wheel(0, 320);
    await moved('#content', outer);

    await $('#top').click();
    await preview.locator('.prompt-toggle').click();
    await preview.locator('.inner-scroll').waitFor();
    for (const field of [prompt, reply]) {
      const table = field.locator('.table-scroll');
      assert(await table.evaluate(n => n.scrollWidth > n.clientWidth && n.scrollHeight === n.clientHeight),
        '测试表格必须仅横向溢出');
      await field.evaluate(n => n.scrollIntoView({block:'center'}));
      await center(table.locator('td').first());
      outer = await top(content);
      const before = await top(field);
      await page.mouse.wheel(0, 260);
      await moved(field === reply ? '.reply-scroll' : '.prompt-scroll', before);
      assert.equal(await top(content), outer, '有内滚余量时只滚动气泡');
    }
    // 用滚轮到达原生边界，避免直接赋 scrollHeight 与合成器取整相差 1px。
    // 再从末行单元格向下滚必须交还整页，不能只在表格外成功。
    await page.mouse.wheel(0, 800);
    await page.waitForFunction(() => {
      const n = document.querySelector('.reply-scroll');
      return n.scrollHeight - n.clientHeight - n.scrollTop < 2;
    });
    await center(reply.locator('tbody tr:last-child td:first-child'));
    outer = await top(content);
    await page.mouse.wheel(0, 260);
    await moved('#content', outer);
    assert(await reply.evaluate(n => n.scrollHeight - n.clientHeight - n.scrollTop < 2));

    await reply.evaluate(n => { n.scrollTop = 0; n.scrollIntoView({block:'center'}); });
    await center(reply.locator('.code-block pre'));
    outer = await top(content);
    await page.mouse.wheel(0, 260);
    await moved('.reply-scroll', 0);
    assert.equal(await top(content), outer);
  });
  await t.test('v2.5.1 吸顶用量、长模型名和时间线整页滚动轨道', async () => {
    const rail = $('.timeline-rail'), crumb = $('#crumb-status');
    for (const [width,locale,theme,status,effort] of [
      [320,'en','light','Completed','Medium'], [365,'zh-CN','dark','已完成','中'],
      [780,'ja','light','完了','中'], [1120,'zh-CN','dark','已完成','中'],
    ]) {
      await page.setViewportSize({width,height:780});
      await page.emulateMedia({colorScheme:theme});
      await page.evaluate(lang => { fixture.uiPrefs.locale = lang; tick(); }, locale);
      await $('.reply-scroll.inner-scroll').waitFor();
      await $('.reply-scroll').evaluate(n => {
        n.scrollTop = 0;
        n.scrollIntoView({block:'center'});
      });
      await crumb.waitFor();
      const label = await crumb.getAttribute('aria-label');
      assert.equal(await crumb.getAttribute('title'), label);
      for (const part of [status,'GPT-6.3-Astra',effort,'108,360 / 120,000']) assert(label.includes(part), label);
      assert.doesNotMatch(await crumb.innerText(), /[%％]/);
      assert.equal(await $('.crumb-state').innerText(), status);
      assert.equal(await $('.crumb-usage .tokens').innerText(),width < 390 ? '108k' : '108k/120k');
      assert.equal(await $('.crumb-usage').getAttribute('data-level'), 'high');
      assert(await $('.crumb-usage svg').isVisible());
      if (width >= 365) assert.equal(await $('.crumb-effort:visible').innerText(),effort);
      assert.equal(await $('#back').isVisible(), width < 780);
      assert.equal(await $('#task-actions button:visible').count(), 3);
      const channel = await rail.boundingBox(), answer = await $('.reply-scroll').boundingBox();
      assert(channel.width >= 30 && channel.width <= 36);
      assert(await rail.evaluate(n => n.title === summonI18n.t('nav.scrollRail') &&
        [...document.querySelectorAll('#timeline > .event > .event-body')].every(body =>
          body.getBoundingClientRect().left >= n.getBoundingClientRect().right)));
      const line = () => $('.kind-message').evaluate(n => getComputedStyle(n,'::before').backgroundColor);
      await page.mouse.move(answer.x + 20, answer.y + 30);
      const idle = await line();
      await page.mouse.move(channel.x + 12, answer.y + answer.height / 2);
      assert(await rail.evaluate(n => n.matches(':hover') && getComputedStyle(n).backgroundColor !== 'rgba(0, 0, 0, 0)' &&
        getComputedStyle(n).transitionDuration === '0s'), '减少动态效果时轨道仍有静态提示');
      assert.notEqual(await line(), idle);
      await shot('rail-' + width + '-' + locale + '-' + theme, 'v251');
      const y = await $('#content').evaluate(n => n.scrollTop);
      await page.mouse.wheel(0, 320);
      await page.waitForFunction(top => document.getElementById('content').scrollTop > top + 160, y);
      assert.equal(await $('.reply-scroll').evaluate(n => n.scrollTop), 0);

      // 超长实际模型不能把左右按钮推走，精确名称仍要可查。
      const long = 'GPT-6.3-Astra-' + 'LongModelName'.repeat(8);
      await page.evaluate(id => { fixture.tasks[1].actualModel = id; tick(); }, long);
      assert((await crumb.getAttribute('title')).includes(long));
      assert(await $('.crumb-model').evaluate(n => n.clientWidth > 0 && n.scrollWidth > n.clientWidth &&
        getComputedStyle(n).textOverflow === 'ellipsis'));
      assert(await $('.crumb').evaluate(n => {
        const rect = n.getBoundingClientRect();
        const buttons = [...n.querySelectorAll('button')].filter(b => b.checkVisibility());
        return n.scrollWidth <= n.clientWidth + 1 && buttons.every(b => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.left >= rect.left && r.right <= rect.right + 1 && b.scrollWidth <= b.clientWidth + 1;
        });
      }), width + 'px 吸顶按钮必须都在可见范围');
      await push(() => { fixture.tasks[1].actualModel = 'astra'; tick(); });
    }
    await push(() => { fixture.tasks[1].context.limit = null; tick(); });
    assert.equal(await $('.crumb-usage').innerText(), '108k');
    assert.equal(await $('.crumb-usage svg').count(), 0);
    assert.match(await crumb.getAttribute('title'), /上下文窗口已用 108,360 tokens/);
    await push(() => { fixture.tasks[1].context = null; tick(); });
    assert.doesNotMatch(await crumb.textContent(), /108k/);
    assert.doesNotMatch(await crumb.getAttribute('aria-label'), /108,360/);

    // 详情区刚过 390px 时，英文的长状态和持久模式在大字号下仍须给模型留出空间。
    await page.setViewportSize({width:415,height:780});
    await push(() => {
      Object.assign(fixture.uiPrefs, {locale:'en',fontScale:'lg'});
      Object.assign(fixture.tasks[1], {status:'queued',waitingReason:'dependency_review',actualEffort:'persistent',
        context:{used:108360,limit:258000,turnNumber:2}});
      tick();
    });
    await crumb.waitFor();
    assert.match(await crumb.getAttribute('title'), /Awaiting review.*GPT-6\.3-Astra.*Persistent.*108,360 \/ 258,000/);
    assert(await $('.crumb-model').evaluate(n => n.clientWidth >= 32));
    assert.equal(await $('.crumb-usage .tokens').innerText(), '108k');
    assert(await crumb.evaluate(n => n.scrollWidth <= n.clientWidth + 1));
  });
  await t.test('v2.5.4 吸顶导航：三语返回键、键盘焦点与操作区在深浅主题下保持可用', async () => {
    const back = $('#back'), crumb = $('#crumb-status');
    await page.emulateMedia({reducedMotion:'reduce'});
    await push(() => {
      fixture.uiPrefs.fontScale = 'md';
      const task = fixture.tasks[1];
      const report = {id:'doc',title:'侧栏布局检查',name:'侧栏布局检查.md',size:48320,path:'E:/reports/侧栏布局检查.md'};
      Object.assign(task, {status:'completed',waitingReason:null,actualEffort:'medium',reports:[report], events:[
        ...task.events.slice(0,3),
        {id:'followup',kind:'user',title:'继续任务',text:'请整理检查结果，把完整记录保存为报告。'},
        {id:'result',kind:'message',title:'Codex',text:'已核对四种窗口宽度。\n\n**检查结果**\n\n- 窄屏可从会话返回目录。\n- 分栏时目录与详情并排显示。\n- 完整模型名可在状态栏悬停查看。'},
        {id:'report',kind:'report',reportId:report.id,title:report.title,text:report.name},
      ]});
      tick();
    });
    await page.mouse.move(0,0);
    for (const [locale,short,full] of [['en','Back','History'],['ja','戻る','一覧へ'],['zh-CN','返回','返回目录']]) {
      await page.evaluate(lang => { fixture.uiPrefs.locale = lang; tick(); },locale);
      for (const width of [1120,780,320,365]) {
        await page.setViewportSize({width,height:780});
        await $('#content').evaluate(n => { n.scrollTop = n.scrollHeight; });
        await crumb.waitFor();
        for (const theme of ['light','dark']) {
          await page.emulateMedia({colorScheme:theme});
          await $('html[data-color-scheme="'+theme+'"]').waitFor();
          const name = 'back-' + width + '-' + locale.split('-')[0] + '-' + theme;
          assert.equal(await back.isVisible(),width < 780,name);
          assert.equal(await $('#task-actions button:visible').count(),3);
          assert(await $('.crumb').evaluate(n => {
            const buttons = [...n.querySelectorAll('button')].filter(b => b.checkVisibility());
            const box = n.getBoundingClientRect(), center = box.top + box.height / 2;
            let edge = box.left;
            return n.scrollWidth <= n.clientWidth + 1 && buttons.every(b => {
              const r = b.getBoundingClientRect(), left = edge;
              edge = r.right;
              return r.left >= left && r.right <= box.right + 1 && b.scrollWidth <= b.clientWidth + 1 &&
                Math.abs(r.top + r.height / 2 - center) <= 1;
            });
          }),name + ' 导航栏按钮对齐、无重叠或溢出');
          if (width < 780) {
            assert.equal((await back.innerText()).trim(),width === 320 ? '' : short,name);
            assert.equal(await back.getAttribute('title'),await back.getAttribute('aria-label'));
            const size = await back.boundingBox();
            assert(size.width >= 34 && size.height >= 32,name);
            assert(await back.evaluate(n => getComputedStyle(n).backgroundColor !== 'rgba(0, 0, 0, 0)' &&
              n.querySelector('svg').getBoundingClientRect().width >= 16));
            const checks = await measureContrast(page, [['文字和箭头','#back'],['边框','#back','borderTopColor',null,true]]);
            for (const c of checks) assert(c.ratio >= c.threshold,name + c.label + ' ' + c.ratio);
            if (locale === 'zh-CN' && theme === 'dark')
              t.diagnostic(name + ' ' + size.width + '×' + size.height + 'px，文字/边框对比度 ' + checks.map(c=>c.ratio.toFixed(2)).join(' / '));
          }
          if (width === 365 || ['back-320-en-light','back-780-ja-dark','back-1120-en-light'].includes(name))
            await shot(name,'v254');
        }
        if (width < 780) {
          await crumb.click();
          await crumb.waitFor({state:'hidden'});
          await page.mouse.move(0,0);
          assert.equal((await back.innerText()).trim(),full);
          if (width === 365 && locale === 'zh-CN') await shot('back-365-zh-dark-top','v254');
        }
      }
    }
    await $('#bottom').click();
    await crumb.waitFor();
    await crumb.focus();
    await page.keyboard.press('Shift+Tab');
    const [focus] = await measureContrast(page,[['焦点','#back','outlineColor',null,true]]);
    assert(focus.ratio >= focus.threshold);
    await page.keyboard.press('Enter');
    await $('.directory').waitFor();
    assert(await row('b').evaluate(n => n === document.activeElement));
  });
  assert.deepEqual(errors,[]);
});
