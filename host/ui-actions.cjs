'use strict';

// Sidecar 面板动作白名单；代理派单、等待和宿主会话提示不是面板接口。
module.exports = Object.freeze([
  'snapshot', 'dispatch', 'reply', 'steer', 'inspect', 'cancel', 'cancelBatch', 'settings', 'locate', 'refreshLimits', 'uiPrefs',
  'listContext', 'publishContext', 'deleteContext', 'syncTitles', 'reconnectCodex', 'healthCheck',
  'updateStatus', 'checkUpdate', 'applyUpdate'
]);
