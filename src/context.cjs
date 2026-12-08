'use strict';
const { randomUUID } = require('node:crypto');

const KINDS = ['note','decision','artifact','task_summary','file_ref'];
// 同一种 ID 列表校验用于等待、依赖和资料筛选；保留调用方给出的先后顺序。
function ids(value, name) {
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id.trim()))
    throw new Error(`${name} 必须是非空字符串组成的数组。`);
  return [...new Set(value)];
}
function keyOf(value) {
  if (value == null) return null;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 160)
    throw new Error('资料键必须为 1–160 字符。');
  return value.trim();
}
function view(row, full) {
  return {id:row.id,parentId:row.parent_id,key:row.key,kind:row.kind,title:row.title,
    ...(full ? {content:row.content} : {excerpt:row.content.slice(0,240)}),sourceTaskId:row.source_task_id,
    tags:JSON.parse(row.tags || '[]'),createdAt:row.created_at,updatedAt:row.updated_at};
}
class ContextInputError extends Error {}

// 只识别明确的私钥标记和密钥格式，不把接口字段名或配置引用当作凭据。
function hasCredential(text) {
  return /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[\w-]{24,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16}\b|AIza[A-Za-z0-9_-]{35}(?![\w-])|eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,})/.test(text);
}

/** 父 ID 由 Desk 验证；每一条查询和写入都带上它，不提供跨父会话检索。 */
class ContextBoard {
  constructor(store) { this.store = store; }

  list(parentId, p) {
    const selected = p.ids === undefined ? null : ids(p.ids,'ids');
    const key = keyOf(p.key);
    let rows;
    if (key !== null) rows = [this.store.context(parentId,'key',key)].filter(Boolean);
    else if (selected) rows = selected.map(id => this.store.context(parentId,'id',id)).filter(Boolean);
    else rows = this.store.contexts(parentId);
    if (selected && key !== null) rows = rows.filter(row => selected.includes(row.id));
    return rows.map(row => view(row,p.full === true));
  }

  // 调用者负责事务：自动发布和最终任务状态一起落盘，订阅者不会读到一半的结果。
  write(parentId, p, sourceTaskId = null, modelNote = false) {
    return this.insert(this.prepare(parentId,p,sourceTaskId,modelNote));
  }

  insert(row) {
    this.store.putContext(row);
    return view(row,true);
  }

  prepare(parentId, p, sourceTaskId = null, modelNote = false) {
    const key = keyOf(p.key), kind = p.kind ?? 'note';
    const title = typeof p.title === 'string' ? p.title.trim() : '';
    const {content,tags = []} = p;
    const max = modelNote ? 12000 : 24000;
    if (!KINDS.includes(kind)) throw new ContextInputError('未知的资料类型。');
    if (!title || title.length > 160) throw new ContextInputError('资料标题必须为 1–160 字符。');
    if (typeof content !== 'string' || !content.trim() || content.length > max)
      throw new ContextInputError(`资料内容必须为 1–${max} 字符。`);
    if (!Array.isArray(tags) || tags.length > 32 || tags.some(tag => typeof tag !== 'string' || !tag.trim() || tag.length > 80))
      throw new ContextInputError('资料标签最多 32 个，每个须为 1–80 字符。');
    if (hasCredential([title,content,key,...tags].join('\n')))
      throw new ContextInputError('资料板不能发布凭据，请先删去密钥、令牌或密码。');
    const previous = key === null ? null : this.store.context(parentId,'key',key);
    if (!previous && this.store.contextCount(parentId) >= 100)
      throw new ContextInputError('本父会话资料板已满（100 条）；请先删除旧资料。');
    const now = Date.now();
    return {id:previous?.id ?? randomUUID(),parent_id:parentId,key,kind,title,content,
      source_task_id:sourceTaskId,tags:JSON.stringify([...new Set(tags.map(tag => tag.trim()))]),
      created_at:previous?.created_at ?? now,updated_at:now};
  }
}
module.exports = {ContextBoard,ContextInputError,ids,keyOf};
