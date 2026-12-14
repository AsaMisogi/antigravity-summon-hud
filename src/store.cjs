'use strict';
const { DatabaseSync } = require('node:sqlite');
const { mkdirSync } = require('node:fs');
const path = require('node:path');

/** SQLite 只由调度进程写。摘要和时间线分开，读列表时不扫描工具输出。 */
class Store {
  constructor(dir) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path.join(dir, 'history.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS parents(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, parent TEXT NOT NULL REFERENCES parents(id), data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS by_parent ON tasks(parent);
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks(id), id TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(task,id));
      CREATE TABLE IF NOT EXISTS prefs(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS context_items(
        id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parents(id), key TEXT,
        kind TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, source_task_id TEXT,
        tags TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS context_by_key ON context_items(parent_id,key);
      CREATE TABLE IF NOT EXISTS turn_artifacts(
        task_id TEXT NOT NULL REFERENCES tasks(id), turn_number INTEGER NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(task_id,turn_number));`);
    // 任务仍用原有 JSON 行。新增协作/计时字段不要求改写任何旧记录。
    this.statements = new Map();
  }
  sql(s) {
    if (!this.statements.has(s)) this.statements.set(s, this.db.prepare(s));
    return this.statements.get(s);
  }
  // 单行损坏只跳过该行，不回写、不清空原库；表名和行标识方便定位修复。
  decode(row, table) {
    try {
      const value = JSON.parse(row.data);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('不是记录对象');
      return value;
    } catch (err) {
      console.error('跳过损坏的 SQLite 记录：', table, row.id, err.message);
      return null;
    }
  }
  parents() {
    return this.sql('SELECT id,data FROM parents').all().map(r => this.decode(r,'parents')).filter(Boolean);
  }
  tasks() {
    return this.sql('SELECT id,data FROM tasks ORDER BY rowid').all().map(r => this.decode(r,'tasks')).filter(Boolean);
  }
  events(id) {
    return this.sql('SELECT id,data FROM events WHERE task=? ORDER BY seq').all(id).map(r => this.decode(r,'events')).filter(Boolean);
  }
  event(task, id) {
    const r = this.sql('SELECT id,data FROM events WHERE task=? AND id=?').get(task, id);
    return r && this.decode(r,'events');
  }
  // 按稳定的事件序号比较先后；同一条流式消息重复写入时不会改变序号。
  eventSeq(task, id) {
    return this.sql('SELECT seq FROM events WHERE task=? AND id=?').get(task,id)?.seq;
  }
  // 仅在旧库加载、或最近一条摘要被重新分类时按逆序找首个匹配项。
  lastSummaryEvent(task, eligible) {
    for (const row of this.sql('SELECT id,data FROM events WHERE task=? ORDER BY seq DESC').iterate(task)) {
      const event = this.decode(row,'events');
      if (event && eligible(event)) return event;
    }
  }
  // 证据可能含大段 diff，列表和普通时间线均不联表。写入由 Desk 放在任务/事件的
  // 同一事务里；保留联合键，重复收到同一轮的累计 diff 只覆盖该轮。
  turnArtifact(taskId, turnNumber) {
    const row = this.sql("SELECT task_id||':'||turn_number AS id,data FROM turn_artifacts WHERE task_id=? AND turn_number=?")
      .get(taskId,turnNumber);
    return row && this.decode(row,'turn_artifacts');
  }
  putTurnArtifact(taskId, turnNumber, data) {
    this.sql(`INSERT INTO turn_artifacts(task_id,turn_number,data) VALUES(?,?,?)
      ON CONFLICT(task_id,turn_number) DO UPDATE SET data=excluded.data`).run(taskId,turnNumber,JSON.stringify(data));
  }
  turnArtifacts(taskId) {
    return this.sql("SELECT task_id||':'||turn_number AS id,data FROM turn_artifacts WHERE task_id=? ORDER BY turn_number")
      .all(taskId).map(row => this.decode(row,'turn_artifacts')).filter(Boolean);
  }
  // 未指定轮次时遇到最近的派单/续聊就止步，不能把失败轮之前的回复当成新交付。
  // 旧库没有轮号，只将其最后一次任务视为第 1 轮；纠偏、答问不划分轮次。
  finalMessageInfo(task, turnNumber) {
    for (const row of this.sql('SELECT id,data FROM events WHERE task=? ORDER BY seq DESC').iterate(task)) {
      const e = this.decode(row, 'events');
      if (e?.kind === 'user' && ['任务说明', '继续任务'].includes(e.title)
          && (turnNumber === undefined || (e.turnNumber ?? 1) <= turnNumber)) break;
      if (turnNumber !== undefined && (e?.turnNumber ?? 1) !== turnNumber) continue;
      if (e?.kind === 'message' && typeof e.text === 'string' && e.text.trim())
        return {eventId:row.id,text:e.text};
    }
    return null;
  }
  finalMessage(task) {
    return this.finalMessageInfo(task)?.text.trim().slice(0,12000) ?? '';
  }
  contextCount(parentId) {
    return this.sql('SELECT count(*) AS n FROM context_items WHERE parent_id=?').get(parentId).n;
  }
  contextCounts() {
    return new Map(this.sql('SELECT parent_id,count(*) AS n FROM context_items GROUP BY parent_id').all().map(r => [r.parent_id,r.n]));
  }
  contexts(parentId) {
    return this.sql('SELECT * FROM context_items WHERE parent_id=? ORDER BY updated_at DESC,id').all(parentId);
  }
  context(parentId, field, value) {
    // 只选固定 SQL 模板；无论按键还是按 ID 查找，都必须同时匹配父会话。
    return this.sql(field === 'key' ? 'SELECT * FROM context_items WHERE parent_id=? AND key=?'
      : 'SELECT * FROM context_items WHERE parent_id=? AND id=?').get(parentId,value);
  }
  putContext(row) {
    this.sql(`INSERT INTO context_items(id,parent_id,key,kind,title,content,source_task_id,tags,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(parent_id,key) DO UPDATE SET
      kind=excluded.kind,title=excluded.title,content=excluded.content,source_task_id=excluded.source_task_id,
      tags=excluded.tags,updated_at=excluded.updated_at`).run(row.id,row.parent_id,row.key,row.kind,row.title,row.content,
      row.source_task_id,row.tags,row.created_at,row.updated_at);
  }
  deleteContext(parentId,id) {
    return this.sql('DELETE FROM context_items WHERE parent_id=? AND id=?').run(parentId,id).changes !== 0;
  }
  // 新父行只随首条任务或资料插入；登记和标题同步只能更新已有行。
  parent(p) {
    this.sql('INSERT INTO parents VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(
      p.id,
      JSON.stringify(p),
    );
  }
  updateParent(p) {
    this.sql('UPDATE parents SET data=? WHERE id=?').run(JSON.stringify(p),p.id);
  }
  task(t) {
    this.sql('INSERT INTO tasks VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(
      t.id,
      t.parentId,
      JSON.stringify(t),
    );
  }
  putEvent(id, e) {
    this.sql(
      'INSERT INTO events(task,id,data) VALUES(?,?,?) ON CONFLICT(task,id) DO UPDATE SET data=excluded.data',
    ).run(id, e.id, JSON.stringify(e));
  }
  // 只撤销明确提交失败的那一条答复；同一任务的并发事件保持原顺序。
  removeEvent(task,id) {
    this.sql('DELETE FROM events WHERE task=? AND id=?').run(task,id);
  }
  preference(k) {
    const r = this.sql('SELECT data FROM prefs WHERE id=?').get(k);
    return r && JSON.parse(r.data);
  }
  save(k, v) {
    this.sql('INSERT INTO prefs VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(
      k,
      JSON.stringify(v),
    );
  }
  // 用户命令、任务状态、相应时间线一并提交，避免崩溃后只有半条记录。
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
  // 验收事务中，资料发布失败只撤销发布步骤。RELEASE 不是独立提交：
  // 其后若任务或审计事件未能写入，外层 ROLLBACK 仍能撤销整次验收。
  tryPublish(fn) {
    this.db.exec('SAVEPOINT review_publish');
    let result;
    try {
      result = {ok:true,id:fn().id};
    } catch (err) {
      this.db.exec('ROLLBACK TO review_publish');
      result = {ok:false,error:err.message};
    }
    this.db.exec('RELEASE review_publish');
    return result;
  }
  close() {
    this.db.close();
  }
}
module.exports = { Store };
