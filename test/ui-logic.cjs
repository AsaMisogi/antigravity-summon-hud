'use strict';
// 使用固定时间和纯快照，不启动浏览器、调度器或 Codex。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { eventKey, groupTimeline, stepStats, taskDuration, eventDuration, eventClock, pageTimeline, clipPinned,
  isActiveTask, isLiveTask, TIMELINE_PAGE, updateLabels, updateNotice, defaultSelection } = require('../ui/components.js');

const event = (id, kind, extra = {}) => ({ id, kind, text: '正文', ...extra });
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
    current: thought, completed: 1, tools: 2, thoughts: 1, elapsed: 6_100,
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
