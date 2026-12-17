'use strict';
// 使用固定时间和纯快照，不启动浏览器、调度器或 Codex。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { eventKey, groupTimeline, stepStats, taskDuration, eventDuration, eventClock, pageTimeline, clipPinned,
  isActiveTask, isLiveTask, needsReview, needsHumanInput, isDeliverable, isPendingTask, TIMELINE_PAGE, updateLabels, updateNotice, defaultSelection,
  taskOverview, quietMinutes, waitsForDeps, parseMarkdown, stripMarkdown, markdownLinkTarget, i18n } = require('../ui/components.js');
i18n.setLocale('zh-CN');

const event = (id, kind, extra = {}) => ({ id, kind, text: '正文', ...extra });


test('Markdown：六级标题、尾部井号、软换行和三种分隔线', () => {
  const blocks = parseMarkdown([
    '# 一级 #', '## 二级 ##', '### 三级', '#### 四级', '##### 五级', '###### 六级', '',
    '第一行', '第二行', '', '---', '* * *', '___', '', '#### 结尾\#', '####### 不是标题',
  ].join('\r\n'));
  assert.deepEqual(blocks.slice(0, 6).map(({ type, level, children }) => [type, level, children[0].text]),
    ['一', '二', '三', '四', '五', '六'].map((name, i) => ['heading', i + 1, name + '级']));
  assert.deepEqual(blocks[6], { type: 'paragraph', children: [{ type: 'text', text: '第一行\n第二行' }] });
  assert.deepEqual(blocks.slice(7, 10), Array.from({ length: 3 }, () => ({ type: 'hr' })));
  assert.equal(blocks[10].children[0].text, '结尾#');
  assert.equal(blocks[11].type, 'paragraph');
  assert.equal(parseMarkdown('# 没有空格的尾缀#')[0].children[0].text, '没有空格的尾缀#');
});

test('Markdown：两种编号、嵌套列表、任务状态和多段列表项', () => {
  const [ordered, plus, star] = parseMarkdown([
    '7) 开始', '   这里是续行', '   - [x] 已做', '     延续', '     3. 更深', '   - [ ] 未做', '',
    '   另一个段落', '8) 收尾', '', '+ 加号', '', '* 星号',
  ].join('\n'));
  assert.deepEqual([ordered.ordered, ordered.start, ordered.items.length], [true, 7, 2]);
  const [intro, nested, next] = ordered.items[0].children;
  assert.equal(intro.children[0].text, '开始\n这里是续行');
  assert.deepEqual(nested.items.map(({ checked }) => checked), [true, false]);
  assert.equal(nested.items[0].children[0].children[0].text, '已做\n延续');
  assert.equal(nested.items[0].children[1].start, 3);
  assert.equal(next.children[0].text, '另一个段落');
  assert.equal(ordered.items[1].children[0].children[0].text, '收尾');
  assert.deepEqual([plus, star].map((l) => l.items[0].children[0].children[0].text), ['加号', '星号']);
});

test('Markdown：合并连续引用，递归支持多层、段落、列表和围栏', () => {
  const [quote, outside] = parseMarkdown([
    '> 第一行', '> 第二行', '>', '> 新段落', '> > 二级', '> > > 三级', '> - 引用列表',
    '> ~~~ps1', '> Get-Location', '> ~~~', '', '引用外',
  ].join('\n'));
  assert.equal(quote.type, 'blockquote');
  const [first, second, nested, list, code] = quote.children;
  assert.equal(first.children[0].text, '第一行\n第二行');
  assert.equal(second.children[0].text, '新段落');
  assert.equal(nested.children[1].children[0].children[0].text, '三级');
  assert.equal(list.items[0].children[0].children[0].text, '引用列表');
  assert.deepEqual(code, { type: 'code', lang: 'ps1', text: 'Get-Location', closed: true });
  assert.equal(outside.children[0].text, '引用外');
});

test('Markdown：长围栏容纳短围栏，关闭符同类且足够长，流式围栏可未关闭', () => {
  const tick = '\x60';
  const [wide, streaming] = parseMarkdown([
    '  ' + tick.repeat(4) + 'js extra', '  ' + tick.repeat(3), '  ~~~~', '   保留一个空格',
    tick.repeat(5), '~~~PowerShell', 'echo hello', '~~',
  ].join('\n'));
  assert.deepEqual(wide, { type: 'code', lang: 'js', text: tick.repeat(3) + '\n~~~~\n 保留一个空格', closed: true });
  assert.deepEqual(streaming, { type: 'code', lang: 'PowerShell', text: 'echo hello\n~~', closed: false });
  assert.equal(parseMarkdown('~~~')[0].text, '');
});

test('Markdown：表格只在有效管道处分列，保留对齐，后续文本单独成块', () => {
  const t = '\x60';
  const blocks = parseMarkdown([
    '| 左 | 中 | 右 |', '| :--- | :---: | ---: |',
    '| ' + t.repeat(2) + 'a ' + t + 'b|c' + t.repeat(2) + ' | a\\|b | ' + t + 'x\\|y' + t + ' |',
    '这行只是代码 ' + t + 'x|y' + t,
    '普通文本保留软换行 | 这不是三列表格',
    '# 表格之后',
  ].join('\n'));
  const [table, after, heading] = blocks;
  assert.deepEqual(table.align, ['left', 'center', 'right']);
  assert.equal(table.head.length, 3);
  assert.equal(table.rows.length, 1);
  assert.deepEqual(table.rows[0].map((cell) => cell[0]), [
    { type: 'inlineCode', text: 'a ' + t + 'b|c' }, { type: 'text', text: 'a|b' }, { type: 'inlineCode', text: 'x|y' },
  ]);
  assert.equal(after.type, 'paragraph');
  assert.match(after.children[2].text, /普通文本/);
  assert.equal(heading.type, 'heading');
  assert.equal(parseMarkdown('a | b\n--- | ---\nx | y')[0].rows.length, 1);
  assert.equal(parseMarkdown('a | b\n| --- |')[0].type, 'paragraph');
  assert.equal(parseMarkdown('单栏 |\n---\n内容 |')[0].rows.length, 1);
});

test('Markdown：行内强调与代码/链接嵌套，下划线命名和多反引号保留', () => {
  const t = '\x60';
  const [para] = parseMarkdown('***粗斜 ' + t + 'a' + t + ' [链接](https://example.test/a(b))*** ' +
    '**加粗 *内斜*** __另一种粗体__ _另一种斜体_ ~~删除~~ foo_bar_baz x__y__z ' +
    t.repeat(2) + ' a ' + t + 'b' + t + ' c ' + t.repeat(2));
  const content = para.children.filter((n) => n.type !== 'text');
  assert.deepEqual(content.map((n) => n.type), ['em', 'strong', 'strong', 'em', 'del', 'inlineCode']);
  assert.deepEqual(content[0].children[0].children.map((n) => n.type), ['text', 'inlineCode', 'text', 'link']);
  assert.equal(content[0].children[0].children.at(-1).url, 'https://example.test/a(b)');
  assert.equal(content[1].children[1].type, 'em');
  assert.match(para.children.at(-2).text, /foo_bar_baz x__y__z/);
  assert.equal(content.at(-1).text, 'a ' + t + 'b' + t + ' c');
  assert.equal(parseMarkdown('未闭合 ' + t.repeat(2) + 'a ' + t)[0].children[0].text, '未闭合 ' + t.repeat(2) + 'a ' + t);
  const brackets = '[未闭合'.repeat(1000);
  assert.equal(parseMarkdown(brackets)[0].children[0].text, brackets);
});

test('Markdown：解析链接和图片，URL 白名单与路径不互换，原始 HTML 与转义留作文字', () => {
  const [p] = parseMarkdown([
    '[安全](HTTPS://example.test)', '<https://example.test/>', '[邮件](mailto:help@example.test)',
    '[路径](file:///C:/A%20B/f.txt)', '[危险](javascript:alert(1))', '![**截图**](https://example.test/secret)',
    '<img title="**字面量**" src=x>', '\\* \\_ \\\x60 \\[ \\] \\\\ \\| \\# \\~',
  ].join('\n'));
  const [https, auto, email, file, bad, image] = p.children.filter((n) => n.type !== 'text');
  assert.deepEqual(markdownLinkTarget(https.url), { href: 'https://example.test/' });
  assert.equal(auto.children[0].text, auto.url);
  assert.deepEqual(markdownLinkTarget(email.url), { href: 'mailto:help@example.test' });
  assert.deepEqual(markdownLinkTarget('http://example.test:1234/a'), { href: 'http://example.test:1234/a' });
  assert.deepEqual(markdownLinkTarget(file.url), { path: 'C:\\A B\\f.txt' });
  assert.deepEqual(markdownLinkTarget('file://server/archive/f.txt'), { path: '\\\\server\\archive\\f.txt' });
  assert.deepEqual(markdownLinkTarget('file:///tmp/f.txt'), { path: '/tmp/f.txt' });
  for (const url of [bad.url, 'data:text/html,bad', 'vbscript:bad', 'java\tscript:bad', '//host/file', '../file'])
    assert.equal(markdownLinkTarget(url), null);
  assert.equal(image.type, 'image');
  assert.equal(image.children[0].type, 'strong');
  assert.equal(p.children.at(-1).text, '\n<img title="**字面量**" src=x>\n* _ \x60 [ ] \\ | # ~');
});

test('Markdown：摘要只保留可读文案，代码取首行，压平的标题不残留井号', () => {
  assert.equal(stripMarkdown([
    '# **标题** ###', '', '> ***引用***', '> - [X] 行内 ' + '\x60' + 'code' + '\x60', '',
    '~~旧版~~ [接口](https://example.test) ![截图](https://example.test/secret)', '',
    '~~~js', '  run()', '  忽略下一行', '~~~', '', '----', '完成',
  ].join('\n')), '标题 引用 行内 code 旧版 接口 截图 run() 完成');
  assert.equal(stripMarkdown('**标题** ## 1. 进展，保留 \x60## 2.\x60 与 \\#', true), '标题 1. 进展，保留 ## 2. 与 #');
  assert.equal(stripMarkdown(undefined), '');
});
test('右栏从不把最新历史当成空白或未验证的当前对话', () => {
  const history = {parents:[{id:'old'}],tasks:[{id:'t0',parentId:'old'}],detailTaskId:'t0'};
  assert.deepEqual(defaultSelection(history),{parentId:'old',taskId:'t0'});
  for (const currentConversationStatus of ['no_conversation','unverified','subagent','workspace_pending'])
    assert.deepEqual(defaultSelection({...history,currentConversationStatus}),{parentId:null,taskId:null});
  const newConversation = {...history,currentConversationStatus:'ready',currentParent:{id:'new'}};
  assert.deepEqual(defaultSelection(newConversation),{parentId:'new',taskId:null});
  newConversation.tasks = [...history.tasks,{id:'t1',parentId:'new'}];
  assert.deepEqual(defaultSelection(newConversation),{parentId:'new',taskId:'t1'});
});
test('事件节点只在换结构时换键；普通流式更新保留原键', () => {
  const before = event('id:a', 'progress');
  const after = { ...before, text: '新正文' };
  assert.equal(eventKey(before), eventKey(after));
  assert.notEqual(eventKey(before), eventKey({ ...after, kind: 'message' }));
  assert.notEqual(groupTimeline([before])[0].key, groupTimeline([{ ...after, kind: 'user' }])[0].key);
});

test('更新提示只认两种需要关注的状态，其余状态只在设置页解释', () => {
  assert.deepEqual(Object.keys(updateLabels).filter(updateNotice), ['update_available', 'updated_pending_reload']);
  for (const text of Object.values(updateLabels)) assert(text.length > 0);
  assert.match(updateNotice('update_available').label, /有更新.*版本与更新/);
  assert.match(updateNotice('updated_pending_reload').label, /待重启.*版本与更新/);
  assert.equal(updateNotice(undefined), null);
});

test('工具与思考摘要连续合组；所有主里程碑独立，单条也折叠', () => {
  const events = [
    event('u', 'user'), event('reason', 'progress', { title: '思考摘要' }), event('one', 'tool'),
    event('p', 'progress', { title: '真正进展' }), event('empty', 'progress', { text: ' \n ' }),
    event('plan', 'plan'), event('q', 'question'), event('a', 'message'),
    event('solo', 'tool'), event('error', 'error'),
  ];
  const groups = groupTimeline(events);
  assert.deepEqual(groups.map((g) => g.steps?.map((s) => s.id) || g.event.id),
    ['u', ['reason', 'one'], 'p', ['empty'], 'plan', 'q', 'a', ['solo'], 'error']);
  const added = groupTimeline([...events.slice(0, -2), { ...events.at(-2), phase: 'completed' }, event('new', 'tool')]);
  assert.equal(added.at(-1).key, groups.at(-2).key);
  assert.deepEqual(added.at(-1).steps.map((s) => s.id), ['solo', 'new']);
});

test('本轮、累计、续聊空档、等待兜底和逆序时间戳', () => {
  assert.deepEqual(taskDuration({ status: 'running', turnStartedAt: 1_000 }, 13_000), { turn: 12_000, total: 12_000 });
  assert.deepEqual(taskDuration({ status: 'completed', startedAt: 200, turnStartedAt: 10_000,
    finishedAt: 15_000, priorDurationMs: 60_000 }, 99_000), { turn: 5_000, total: 65_000 });
  assert.deepEqual(taskDuration({ status: 'queued', startedAt: 200, turnStartedAt: null,
    priorDurationMs: 60_000 }, 50_000), { turn: 0, total: 60_000 });
  assert.deepEqual(taskDuration({ status: 'waiting', createdAt: 1_000, startedAt: 2_000 }, 20_000), { turn: 18_000, total: 18_000 });
  assert.deepEqual(taskDuration({ status: 'running', createdAt: 1000 }, 500), { turn: 0, total: 0 });
  assert.equal(isLiveTask({ status: 'queued' }), false);
  assert.equal(isActiveTask({ status: 'queued' }), true);
});

test('运行事件每秒走时；完成后用报告时长，完成阶段优先于旧状态', () => {
  const running = event('run', 'tool', { phase: 'started', startedAt: 10_000, time: 50 });
  const completed = event('done', 'tool', { phase: 'completed', status: 'inProgress', durationMs: 1_100 });
  const thought = event('thinking', 'progress', { title: '思考摘要', status: 'inProgress', time: 11_000 });
  assert.equal(eventDuration(running, 13_000), 3_000);
  assert.equal(eventDuration(completed, 13_000), 1_100);
  assert.equal(eventDuration(thought, 10_000), 0);
  assert.equal(eventDuration(running, 15_000, 13_000), 3_000);
  assert.deepEqual(stepStats([completed, running, thought], { status: 'running', turnStartedAt: 9_000 }, 13_000), {
    current: thought, completed: 1, tools: 2, thoughts: 1, compactions: 0, elapsed: 6_100,
  });
  assert.equal(stepStats([running], { status: 'completed', finishedAt: 13_000 }, 60_000).elapsed, 3_000);
  assert.deepEqual(eventClock(running, { status: 'running', turnStartedAt: 20_000 }, 30_000),
    { live: false, elapsed: null });
});

test('以逻辑组分页：240 个以内完整显示，极长时仍保留首条任务说明', () => {
  const head = event('brief', 'user');
  const history = Array.from({ length: 241 }, (_, i) => event('milestone-' + i, 'progress'));
  const tools = Array.from({ length: 300 }, (_, i) => event('op-' + i, 'tool'));
  const short = groupTimeline([head, ...tools, ...history.slice(0, 238)]);
  assert.equal(short.length, TIMELINE_PAGE);
  assert.equal(pageTimeline(short).hidden, 0);
  const long = groupTimeline([head, ...tools, ...history]);
  const { before, after, hidden } = pageTimeline(long);
  assert.equal(before[0].event, head);
  assert.equal(before.length + after.length, TIMELINE_PAGE);
  assert.equal(after.at(-1).event, history.at(-1));
  assert.equal(hidden, long.length - TIMELINE_PAGE);
  assert.equal(pageTimeline(long, 2 * TIMELINE_PAGE).after[0].event, head);
});

test('目录智能裁剪：会话置顶，任务保留排序，超额必保和展开全部', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: i, active: i === 17 || i === 19 }));
  const pin = (r) => r.id === 15 || r.active;
  const ids = (page) => page.visible.map((r) => r.id);
  const parents = clipPinned(rows, 5, pin, true);
  assert.deepEqual(ids(parents), [15, 17, 19, 0, 1]);
  assert.equal(parents.hidden, 15);
  assert.equal(clipPinned(rows, 15, pin, true).hidden, 5);
  assert.deepEqual(ids(clipPinned(rows, 6, pin)), [0, 1, 2, 15, 17, 19]);
  assert.deepEqual(ids(clipPinned(rows, 2, pin)), [15, 17, 19]);
  assert.equal(clipPinned(rows, 0, pin).visible, rows);
});


// 不依赖测试机本身的语言或时钟。
test('三语：显式设置优先，自动用系统再回退浏览器偏好', () => {
  const env = { systemLocale: 'ja_JP.UTF-8', navLanguages: ['fr', 'zh-HK'], navLanguage: 'en-US' };
  assert.equal(i18n.detectLocale({ pref: 'auto', ...env }), 'ja');
  assert.equal(i18n.detectLocale({ pref: 'en', ...env }), 'en');
  assert.equal(i18n.detectLocale({ ...env, systemLocale: 'C.UTF-8' }), 'zh-CN');
  assert.equal(i18n.detectLocale({ navLanguages: ['fr-FR'], navLanguage: 'ja' }), 'ja');
  assert.equal(i18n.detectLocale({ systemLocale: 'de', navLanguages: ['fr'] }), 'en');
  const changes = [];
  const off = i18n.onChange((...args) => changes.push(args));
  try {
    i18n.setLocale('en', env);
    assert.equal(i18n.t('common.noOutput'), 'No output');
    assert.equal(i18n.formatDuration(62_000), '1m 02s');
    assert.equal(i18n.formatNumber(1200), '1,200');
    assert.equal(i18n.formatPercent(.507), '50.7%');
    assert(i18n.compareText('Task 2','Task 10') < 0);
    assert.equal(i18n.setLocale('en', env), false);
    assert.equal(i18n.t('directory.parentCount', { count: 1 }), '1 chat');
    assert.equal(i18n.t('directory.parentCount', { count: 2 }), '2 chats');
    i18n.setLocale('auto', env);
    assert.equal(i18n.getLocale(), 'ja');
    assert.equal(i18n.t('common.noOutput'), '出力なし');
    assert.deepEqual(changes, [['en', 'en'], ['ja', 'auto']]);
    // 校验基础词条键三语完全对齐；英语可选的 .one 单数形态只需对应已存在的基础键。
    const baseKeys = (dict) => Object.keys(dict).filter((k) => !k.endsWith('.one')).sort();
    const keys = baseKeys(i18n.messages['zh-CN']);
    for (const locale of i18n.SUPPORTED_LOCALES) {
      assert.deepEqual(baseKeys(i18n.messages[locale]), keys);
      for (const k of Object.keys(i18n.messages[locale])) {
        if (k.endsWith('.one')) assert(Object.hasOwn(i18n.messages[locale], k.slice(0, -4)), 'orphan singular key: ' + k);
      }
    }
  } finally {
    off();
    i18n.setLocale('zh-CN');
  }
});

test('进展子类型优先读协议字段，旧压缩事件和思考事件分别统计', () => {
  const commentary = event('progress', 'progress', { title: '思考摘要', subtype: 'commentary', text: '' });
  const thinking = event('thought', 'progress', { title: '思考摘要' });
  const compact = event('compact', 'progress', { title: '压缩上下文', text: '' });
  const explicit = event('compact-explicit', 'progress', { title: 'Compaction', subtype: 'compaction' });
  assert.deepEqual([commentary, thinking, compact, explicit].map(i18n.progressSubtype),
    ['commentary', 'reasoning', 'compaction', 'compaction']);
  const groups = groupTimeline([commentary, thinking, compact, explicit, event('cmd', 'tool')]);
  assert.equal(groups[0].event, commentary);
  assert.deepEqual(stepStats(groups[1].steps, {}, 0),
    { current: undefined, completed: 4, tools: 1, thoughts: 1, compactions: 2, elapsed: 0 });
});

test('总览：依赖不重复算排队，续聊撤销旧交付，静默只看运行任务且严格超过三分钟', () => {
  const now = Date.UTC(2026, 11, 8, 12);
  const tasks = [
    { id: 'silent', status: 'running', lastEventAt: now - 180_001, updatedAt: now },
    { id: 'continued', status: 'running', completedOnce: true, updatedAt: now - 180_000 },
    { id: 'first', status: 'queued', dependsOn: ['silent'] },
    { id: 'second', status: 'queued', dependsOn: ['continued'] },
    { id: 'third', status: 'queued', waitingOnDeps: false, dependsOn: ['silent'] },
    { id: 'fourth', status: 'queued', waitingOnDeps: true },
    { id: 'ready', status: 'waiting', lastEventAt: now - 300_000 },
    { id: 'permit', status: 'approval', lastEventAt: now - 300_000 },
  ];
  assert.deepEqual(taskOverview(tasks, now), { running: 2, queued: 1, blocked: 3, waiting: 2, review: 0, quiet: 1 });
  assert.equal(waitsForDeps(tasks[3], new Map(tasks.map(t => [t.id, t]))), true);
  assert.equal(quietMinutes(tasks[0], now), 3);
  assert.equal(quietMinutes(tasks[1], now), 0);
  assert.equal(quietMinutes({status:'running', turnStartedAt:now - 245_000}, now), 4);
  assert.equal(quietMinutes({status:'running', lastEventAt:now - 245_000, turnStartedAt:now - 10_000}, now), 0);
  assert.equal(i18n.progressSubtype({kind:'progress', title:'Codex 正在重试', text:'retrying'}), 'retry');
  assert.equal(quietMinutes({ ...tasks[0], stopRequested: true }, now), 0);
});

// 验收与人工审批是两类待办，只有当前轮批准后才能作为来源。
test('验收期间停表；交付资格与轮号绑定，旧版完成任务仍可引用', () => {
  const item = {status:'review_pending',turnNumber:2,requireReview:true,reviewStatus:'pending',
    turnStartedAt:10,finishedAt:50,completedOnce:true};
  assert.ok(needsReview(item) && isPendingTask(item));
  assert.ok(!needsHumanInput(item) && !isLiveTask(item) && !isActiveTask(item) && !isDeliverable(item));
  assert.equal(taskDuration(item,9000).turn,40);
  assert.equal(eventClock({phase:'started',time:15},item,9000).live,false);
  assert.deepEqual(taskOverview([item,{status:'waiting'},{status:'queued',waitingReason:'dependency_review'}]),
    {running:0,queued:0,blocked:1,waiting:1,review:1,quiet:0});
  const done = {...item,status:'completed',reviewStatus:'approved'};
  assert.ok(!isDeliverable({...done,approvedTurnNumber:1}));
  assert.ok(isDeliverable({...done,approvedTurnNumber:2}));
  assert.ok(isDeliverable({status:'completed'}));
});

test('三语事件以 subtype 为准，打回不误标为普通续聊', () => {
  try {
    for (const locale of i18n.SUPPORTED_LOCALES) {
      i18n.setLocale(locale);
      for (const subtype of ['goal','steer','review_rejected','review_approved']) {
        const key='eventTitle.'+subtype;
        assert.notEqual(i18n.t(key),key);
        assert.equal(i18n.translateEventTitle({kind:'user',title:'继续任务',subtype}),i18n.t(key));
      }
      assert.equal(i18n.translateEventTitle({kind:'user',title:'反重力纠偏'}),i18n.t('eventTitle.steer'));
    }
  } finally { i18n.setLocale('zh-CN'); }
});

test('图片从步骤中独立出来：按连续事件合并，保留各自归属，报告中断图集', () => {
  const tool = event('cmd', 'tool'), image = { ...tool, subtype:'imageView' };
  const ready = { ...image, media:[{ id:'m1' }] }, second = event('mcp', 'tool', { media:[{ id:'m2' }] });
  const report = event('doc', 'report', { reportId:'r' });
  assert.notEqual(eventKey(tool), eventKey(image));
  assert.equal(eventKey(image), eventKey(ready));
  assert.equal(eventKey(report), eventKey({ ...report, title:'新版标题' }));
  const groups = groupTimeline([event('a','tool'), ready, second, report, { ...image, id:'other' },
    event('b','progress',{ subtype:'reasoning' })]);
  assert.deepEqual(groups.map(g => (g.images || g.steps || [g.event]).map(e => e.id)),
    [['a'],['cmd','mcp'],['doc'],['other'],['b']]);
  assert.equal(groups[1].key, groupTimeline([image])[0].key);
  assert.equal(groups[1].steps, undefined);
  assert.equal(groups[2].event, report);
  assert.deepEqual(pageTimeline(groups, 4).after[0].images, [ready, second]);
});

test('面板新增词条：三语的插值参数、设置和静态无障碍文案均可解析', () => {
  const html = require('node:fs').readFileSync(require.resolve('../ui/index.html'), 'utf8');
  const params = value => [...value.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
  const backLabels = {'zh-CN':['返回目录','返回'],en:['History','Back'],ja:['一覧へ','戻る']};
  for (const [locale, dict] of Object.entries(i18n.messages)) {
    assert.deepEqual([dict['stage.back'],dict['stage.backShort']],backLabels[locale]);
    for (const [, key] of html.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g))
      assert.ok(dict[key], locale + ': ' + key);
    // 动态轨道和用量提示没有 data-i18n 标记，无上限时也不应留下分母或百分比。
    assert.ok(dict['nav.scrollRail']?.trim(), locale + ': nav.scrollRail');
    assert.deepEqual(params(dict['stage.used']), ['used']);
    assert.deepEqual(params(dict['stage.contextUsage']), ['limit', 'used']);
    assert.doesNotMatch(dict['stage.used'] + dict['stage.contextUsage'], /[%％]/);
    for (const [key, value] of Object.entries(i18n.messages['zh-CN'])) {
      if (/^(media|file|scope|report|work|nav|iface|composer|stage)\./.test(key)) {
        assert.ok(dict[key], locale + ': ' + key);
        assert.deepEqual(params(dict[key]), params(value), locale + ': ' + key);
      }
    }
  }
});
