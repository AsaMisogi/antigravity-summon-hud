'use strict';

// Sidecar 面板动作白名单；代理派单、等待和宿主会话提示不是面板接口。
// dispatch / reply / steer 的 payload 原样携带 attachmentIds，由 Desk 统一校验。
// 上传、取图和报告走专用路由，不能从这里直接调用返回本机路径的内部 IPC。
module.exports = Object.freeze([
  'snapshot', 'dispatch', 'reply', 'steer', 'inspect', 'cancel', 'cancelBatch', 'settings', 'locate', 'refreshLimits', 'uiPrefs',
  'listContext', 'publishContext', 'deleteContext', 'syncTitles', 'reconnectCodex', 'healthCheck',
  'updateStatus', 'checkUpdate', 'applyUpdate'
]);
