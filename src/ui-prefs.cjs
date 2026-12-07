'use strict';
// 面板与调度器共享的偏好契约；只接收已知键。整份补丁验证通过后才由 Desk 落盘。
const defaults = {sortBy:'lastActivity',dateFilter:'all',dateFrom:'',dateTo:'',viewTab:'all',
  collapsedProjects:[], collapsedParents:[],projectPageSize:5,collapseSteps:true,
  density:'comfortable',fontScale:'md',defaultWaitCapSec:600,settingsTab:'codex'};
const enums = {sortBy:['lastActivity','createdAt','status','oldestActivity'],
  dateFilter:['all','today','7d','30d','custom'],viewTab:['all','active','waiting'],
  density:['comfortable','compact'],fontScale:['sm','md','lg'],settingsTab:['codex','connection','interface','collaboration']};
const validWaitCap = n => Number.isInteger(n) && n >= 60 && n <= 1800;
function patchPrefs(old, patch) {
  const next = {...defaults,...old};
  if (!patch || Array.isArray(patch) || typeof patch !== 'object') throw Error('界面偏好必须是对象。');
  for (const [k,v] of Object.entries(patch)) {
    let valid = false;
    if (Object.hasOwn(enums,k)) valid = enums[k].includes(v);
    else if (k === 'dateFrom' || k === 'dateTo') {
      // 不能只检查外形，例如 2 月 31 日会被 JS 自动滚到 3 月。
      const iso = typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && new Date(v+'T00:00:00Z');
      valid = v === '' || (iso && Number.isFinite(iso.getTime()) && iso.toISOString().startsWith(v+'T'));
    } else if (k === 'projectPageSize') valid = v === 0 || (Number.isInteger(v) && v >= 3 && v <= 50);
    else if (k === 'collapseSteps') valid = typeof v === 'boolean';
    else if (k === 'defaultWaitCapSec') valid = validWaitCap(v);
    else if (k === 'collapsedProjects' || k === 'collapsedParents') {
      // 数量由 IPC 请求体上限保护；保留旧项目键的原始拼写并去重。
      if (Array.isArray(v) && v.every(id => typeof id === 'string' && id.trim())) {
        next[k] = [...new Set(v)];
        continue;
      }
    }
    if (!valid) throw Error('界面偏好无效：'+k);
    next[k] = v;
  }
  return next;
}
module.exports = {patchPrefs,validWaitCap};
