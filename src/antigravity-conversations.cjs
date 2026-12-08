'use strict';
// 右栏传来的 ID 只用于定位：父子关系和已知工作区以反重力自己的会话索引为准。
const {homedir} = require('node:os');
const path = require('node:path');
const {fileURLToPath} = require('node:url');
const {workspacePaths} = require('./projects.cjs');

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const isSubagent = p => Boolean(p.parentConversationId) || p.nestingDepth > 0 || p.depth > 0;
const SUBAGENT = '子代理不能以自己的会话派单或发布资料，请回到父会话使用 agy召唤符。';
function workspaceFromUris(uris) {
  if (!Array.isArray(uris)) return [];
  return workspacePaths(uris.flatMap(uri => {
    try { return [fileURLToPath(uri)]; } catch { return []; }
  }));
}
function readConversation(id, file = path.join(process.env.USERPROFILE || homedir(),'.gemini','antigravity','conversation_summaries.db')) {
  if (typeof id !== 'string' || !uuid.test(id)) return null;
  let db;
  try {
    const {DatabaseSync} = require('node:sqlite');
    db = new DatabaseSync(file,{readOnly:true});
    const row = db.prepare(`SELECT title,workspace_uris,parent_conversation_id,nesting_depth
      FROM conversation_summaries WHERE conversation_id=?`).get(id);
    if (!row) return null;
    return {id,title:row.title,workspacePaths:workspaceFromUris(JSON.parse(row.workspace_uris || '[]')),
      parentConversationId:row.parent_conversation_id,nestingDepth:row.nesting_depth};
  } catch { return null; } // 索引尚未发布或被宿主换版时，等待下一张快照，不猜一个旧会话。
  finally { db?.close(); }
}

module.exports = {uuid,isSubagent,SUBAGENT,workspaceFromUris,readConversation};
