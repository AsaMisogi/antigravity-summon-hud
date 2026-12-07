'use strict';
// 更新进程与任务调度独立：先探测受信引用，再把确认的提交拉入独立 bare 仓库。
// 检查只读安装身份；安装必须由用户点击，且只装刚刚确认过的那个 SHA。
const fs = require('node:fs');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {randomUUID} = require('node:crypto');
const {dataDir} = require('./paths.cjs');
const {sha,readInstalled,publicRemote,readJson} = require('./install-meta.cjs');
const {takeLock,withMaintenance} = require('./maintenance.cjs');
const {assertDaemonIdle} = require('./client.cjs');
const {commitInstall,assertOwned} = require('./install.cjs');

const DEFAULT_REMOTE = 'https://github.com/AsaMisogi/antigravity-summon-hud.git';
const DEFAULT_REF = 'refs/heads/main';
const SUCCESS_TTL = 10 * 60 * 1000;
const FETCH_REF = 'refs/summon-hud/candidate';
const busyMessage = '正在检查或安装更新，请稍后再试。';
const exec = promisify(execFile);
const gitDefault = (args,timeout) => exec('git',args,{timeout,windowsHide:true,
  env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'Never',GIT_ASKPASS:'',
    GIT_SSH_COMMAND:process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes',SSH_ASKPASS_REQUIRE:'never',GIT_NO_REPLACE_OBJECTS:'1'}
}).then(r => r.stdout);
const parseVersion = value => typeof value === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\w-]+(?:\.[\w-]+)*))?(?:\+[\w-]+(?:\.[\w-]+)*)?$/.exec(value);
function compareVersion(a,b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) throw Error('运行包版本不是有效的语义版本。');
  for (let i=1;i<=3;i++) if (x[i] !== y[i]) return BigInt(x[i]) < BigInt(y[i]) ? -1 : 1;
  if (!x[4] || !y[4]) return Number(!x[4]) - Number(!y[4]);
  const left = x[4].split('.'), right = y[4].split('.');
  for (let i=0;i<Math.min(left.length,right.length);i++) {
    const l = left[i], r = right[i];
    if (l === r) continue;
    const ld = /^\d+$/.test(l), rd = /^\d+$/.test(r);
    return ld && rd ? (BigInt(l) < BigInt(r) ? -1 : 1) : ld !== rd ? (ld ? -1 : 1) : (l < r ? -1 : 1);
  }
  return left.length - right.length;
}
const identify = item => ({...item,shortCommit:item.commit?.slice(0,8) ?? null});
const same = (a,b) => Boolean(a && b && a.version === b.version && a.commit === b.commit && a.dirty === b.dirty);
function gitFailure(err, probing) {
  const out = String(err.stderr || '');
  if (err.code === 'ENOENT') return ['git_unavailable','未找到 Git，当前无法检查更新。'];
  if (err.killed || err.code === 'ETIMEDOUT') return ['timeout','Git 连接超时，稍后可重试。'];
  if (probing && err.code === 2) return ['ref_missing','更新来源没有配置的 Git 引用。'];
  if (/authentication failed|could not read username|terminal prompts disabled|permission denied \(|repository not found|access denied|not authorized|returned error: (401|403|404)/i.test(out))
    return ['access_required','当前 Git 身份无法读取更新来源。'];
  if (/could not resolve|couldn.t connect|failed to connect|connection (?:timed out|refused|reset)|network is unreachable|does not appear to be a git repository/i.test(out))
    return ['offline','暂时无法连接更新来源。'];
  return ['error','Git 未能读取更新来源。'];
}
const messages = {
  up_to_date:'当前已是最新版本。',update_available:'有可安装的新提交。',
  updating:'正在安装更新…',updated_pending_reload:'更新已安装，重载或重启反重力后生效。'
};

function createUpdater({root=path.resolve(__dirname,'..'),home=dataDir(),env=process.env,
  git=gitDefault,now=Date.now,idle=assertDaemonIdle,stop}={}) {
  root = path.resolve(root);
  const dir = path.resolve(home,'updater'), repo = path.join(dir,'repo.git');
  const stateFile = path.join(dir,'state.json'), checkLock = path.join(dir,'check.lock');
  const remote = env.SUMMON_HUD_UPDATE_REMOTE || DEFAULT_REMOTE;
  const ref = env.SUMMON_HUD_UPDATE_REF || DEFAULT_REF;
  const loaded = readInstalled(root);
  const scope = JSON.stringify([root,publicRemote(remote),ref]);
  const run = (args,timeout=15000) => git(args,timeout);
  const onRepo = (...args) => run(['--git-dir='+repo,...args]);
  function load() {
    try {
      const state = readJson(stateFile);
      return state.scope === scope ? state : null;
    } catch (err) { if (err.code === 'ENOENT' || err instanceof SyntaxError) return null; throw err; }
  }
  function save(status,current,fields={}) {
    const state = {scope,status,current,...fields};
    const tmp = path.join(dir,'state-'+randomUUID()+'.tmp');
    try {
      fs.writeFileSync(tmp,JSON.stringify(state,null,2)+'\n',{flag:'wx',mode:0o600});
      fs.renameSync(tmp,stateFile);
    } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
    return state;
  }
  const view = (state,current=state.current) => ({
    status:state.status,current:identify(current),candidate:state.candidate ?? null,
    checkedAt:state.checkedAt ?? null,hasUpdate:state.status === 'update_available',
    message:state.message ?? messages[state.status] ?? ''
  });
  const pending = current => !same(loaded,current);
  function getUpdateStatus() {
    const state = load();
    // Windows 同卷移动旧目录和发布新目录之间可能暂时没有目录名。
    let current;
    try { current = readInstalled(root); }
    catch (err) { if (state?.status === 'updating' && err.code === 'ENOENT') return view(state); throw err; }
    if (pending(current)) return view({status:'updated_pending_reload',current,checkedAt:state?.checkedAt});
    if (state?.status === 'updating' && state.candidate?.commit === current.commit)
      return view({status:'up_to_date',current,checkedAt:state.checkedAt});
    if (!state || !same(state.current,current)) return view({status:'not_checked',current});
    if (state.status === 'updated_pending_reload') return view({...state,status:'up_to_date'});
    return view(state);
  }
  const fetch = (extra=[]) => onRepo('fetch','--no-tags',...extra,'--',remote,'+'+ref+':'+FETCH_REF);
  async function resolveCandidate(expected) {
    const object = (await onRepo('rev-parse','--verify',FETCH_REF)).trim();
    if (object !== expected) throw Error('检查期间更新引用发生变化，请重新检查。');
    return (await onRepo('rev-parse','--verify',FETCH_REF+'^{commit}')).trim();
  }
  async function isAncestor(base,commit) {
    try { await onRepo('merge-base','--is-ancestor',base,commit); return true; }
    catch (err) {
      if (err.code === 1 || (err.code === 128 && /not a valid (?:object|commit) name/i.test(err.stderr || ''))) return false;
      throw err;
    }
  }
  async function withCheckLock(work) {
    const unlock = await takeLock(checkLock);
    if (!unlock) return {...getUpdateStatus(),status:'busy',message:busyMessage};
    try { return await work(); } finally { await unlock(); }
  }

  async function checkForUpdates({force=false}={}) {
    return withCheckLock(async () => {
      const current = readInstalled(root), last = load(), checkedAt = new Date(now()).toISOString();
      if (pending(current)) return view({status:'updated_pending_reload',current,checkedAt:last?.checkedAt});
      const cached = last && same(last.current,current) && ['up_to_date','update_available','updated_pending_reload'].includes(last.status);
      const age = now() - Date.parse(last?.checkedAt);
      if (!force && cached && age >= 0 && age < SUCCESS_TTL) return getUpdateStatus();
      const done = (status, fields) => view(save(status,current,{checkedAt,...fields}));
      let probing = false;
      try {
        if (!ref.startsWith('refs/') || /[:*?\[\]\\\s]/.test(ref)) throw Error('更新引用必须是完整的 Git 引用。');
        probing = true;
        const refs = await run(['ls-remote','--exit-code','--',remote,ref],8000);
        probing = false;
        const expected = refs.trim().split(/\r?\n/).map(row => row.split('\t')).find(([,name]) => name === ref)?.[0];
        if (!sha.test(expected)) return done('ref_missing',{message:'更新来源没有配置的 Git 引用。'});
        if (expected === current.commit) return done('up_to_date');
        const first = !fs.existsSync(path.join(repo,'FETCH_HEAD'));
        if (!fs.existsSync(path.join(repo,'HEAD'))) await run(['init','--bare',repo]);
        await fetch(first ? ['--depth=20'] : []);
        const commit = await resolveCandidate(expected);
        if (commit === current.commit) return done('up_to_date');
        const {version} = JSON.parse(await onRepo('show',commit+':package.json'));
        const title = (await onRepo('show','-s','--format=%s',commit)).trim().slice(0,240);
        let relation = 'unrecorded';
        const candidate = () => identify({version,commit,title,relation});
        if (compareVersion(version,current.version) < 0) {
          relation = 'downgrade';
          return done('error',{candidate:candidate(),message:'远端版本较旧，已阻止降级。'});
        }
        if (current.commit) {
          let forward = await isAncestor(current.commit,commit);
          if (!forward && fs.existsSync(path.join(repo,'shallow'))) {
            await fetch(['--deepen=100']);
            await resolveCandidate(expected);
            forward = await isAncestor(current.commit,commit);
          }
          relation = forward ? 'fast_forward' : 'not_fast_forward';
          if (!forward) return done('error',{candidate:candidate(),message:'远端提交不是可确认的快进，已阻止覆盖当前版本。'});
        }
        return done('update_available',{candidate:candidate()});
      } catch (err) {
        const [status,message] = err.cmd || err.stderr || err.killed || err.code === 'ENOENT' || err.code === 'ETIMEDOUT'
          ? gitFailure(err,probing) : ['error',err.message];
        return done(status,{message});
      }
    });
  }

  async function applyUpdate(commit) {
    if (typeof commit !== 'string' || !sha.test(commit)) throw Error('请提交检查结果中的完整 Git 提交号。');
    return withCheckLock(async () => {
      const state = load(), current = readInstalled(root);
      if (pending(current)) return getUpdateStatus();
      if (state?.status !== 'update_available' || state.candidate?.commit !== commit || !same(state.current,current))
        return view({status:'error',current,message:'待安装提交已变化，请先重新检查更新。'});
      const {candidate,checkedAt} = state;
      const failed = err => view({status:err.code === 'BUSY' ? 'busy' : 'error',current,candidate,checkedAt,message:err.message});
      try {
        return await withMaintenance(async () => {
          assertOwned(root,true);
          if (!same(readInstalled(root),current)) throw Error('安装版本已变化，请重新检查更新。');
          if (current.dirty) throw Error('当前安装含本地改动，请手动安装干净的发布版，避免覆盖改动。');
          await idle();
          // 只从检查锁内保存的对象导出，不在点击时追随已经移动的远端分支。
          if ((await onRepo('rev-parse','--verify',commit+'^{commit}')).trim() !== commit)
            throw Error('本地未找到检查确认的提交，请重新检查更新。');
          save('updating',current,{candidate,checkedAt});
          const exportDir = path.join(dir,'export-'+randomUUID());
          let installed;
          try {
            await onRepo('-c','core.hooksPath='+path.join(exportDir,'no-hooks'),'worktree','add','--detach',exportDir,commit);
            await commitInstall({source:exportDir,dest:root,identity:{commit,ref,remote},stop});
            installed = {version:candidate.version,commit,dirty:false};
          } finally {
            if (fs.existsSync(exportDir)) await onRepo('worktree','remove','--force',exportDir).catch(() => {});
            // 安装目录已切过去时，以实际部署为准，即使调用方没有收到回包也不重复安装。
            if (!installed) save('update_available',current,{candidate,checkedAt});
          }
          try { save('updated_pending_reload',installed,{checkedAt}); }
          catch (err) { return view({status:'updated_pending_reload',current:installed,checkedAt,
            message:messages.updated_pending_reload+' 无法保存检查记录：'+err.message}); }
          return getUpdateStatus();
        },path.join(path.resolve(home),'maintenance.lock'));
      } catch (err) { return failed(err); }
    });
  }

  function scheduleStartupCheck(delay) {
    const override = env.SUMMON_HUD_UPDATE_STARTUP_MS;
    if (override === 'off') return;
    const ms = override === undefined ? delay : Number(override);
    const timer = setTimeout(() => { void checkForUpdates().catch(() => {}); },Number.isFinite(ms) && ms >= 0 ? ms : delay);
    timer.unref();
    return timer;
  }
  return {getUpdateStatus,checkForUpdates,applyUpdate,scheduleStartupCheck};
}

// 更新动作不下发 daemon；请求参数只能确认 SHA，不能控制 Git、路径或远端。
const UPDATE_ACTIONS = new Set(['updateStatus','checkUpdate','applyUpdate']);
function updateAction(updater,action,payload={}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw Error('更新参数必须是对象。');
  if (action === 'applyUpdate') {
    if (Object.keys(payload).length !== 1) throw Error('更新操作只接受提交号。');
    return updater.applyUpdate(payload.commit);
  }
  if (Object.keys(payload).length) throw Error('检查更新不接受参数。');
  return action === 'checkUpdate' ? updater.checkForUpdates({force:true}) : updater.getUpdateStatus();
}
module.exports = {createUpdater,UPDATE_ACTIONS,updateAction};
