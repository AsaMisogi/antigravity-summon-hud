'use strict';

// 两种面板用同一份白名单；代理派单、等待和宿主登记不属于面板接口。
module.exports = Object.freeze([
  'snapshot', 'dispatch', 'reply', 'cancel', 'settings', 'locate', 'refreshLimits', 'uiPrefs',
  'listContext', 'publishContext', 'deleteContext', 'syncTitles', 'reconnectCodex', 'healthCheck',
  'updateStatus', 'checkUpdate', 'applyUpdate'
]);
