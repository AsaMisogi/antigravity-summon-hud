'use strict';
// 更新和本地安装使用同一把维护锁。客户端不重启，服务端不接新业务；
// 锁覆盖自检测空闲直到同卷提交完成的整个区间。
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const {createHash} = require('node:crypto');
const {dataDir} = require('./paths.cjs');
const maintenanceFile = () => path.join(dataDir(), 'maintenance.lock');
const busy = message => Object.assign(new Error(message), {code:'BUSY'});
const maintenanceError = () => busy('agy召唤符正在维护，请稍后重试。');
function isMaintaining() {
  const file = maintenanceFile();
  let pid;
  try { pid = Number(fs.readFileSync(file,'utf8')); }
  catch (err) { if (err.code === 'ENOENT') return false; throw err; }
  if (!Number.isSafeInteger(pid) || pid < 1) return true;
  try { process.kill(pid,0); return true; }
  catch (err) {
    if (err.code === 'ESRCH') return false;
    if (err.code === 'EPERM') return true;
    throw err;
  }
}

async function takeLock(file) {
  fs.mkdirSync(path.dirname(file), {recursive:true, mode:0o700});
  const win = process.platform === 'win32';
  if (!win && process.platform !== 'linux') {
    try { fs.writeFileSync(file,String(process.pid),{flag:'wx',mode:0o600}); }
    catch (err) { if (err.code === 'EEXIST') return null; throw err; }
    return () => fs.unlinkSync(file);
  }
  // 用 OS 拥有的管道仲裁，进程崩溃会释放管道；磁盘 PID 供同步客户端查阅。
  // 不在两个进程间竞相删除陈旧锁文件，以免误删另一进程刚接手的锁。
  const id = createHash('sha256').update(win ? file.toLowerCase() : file).digest('hex').slice(0,24);
  const address = (win ? '\\\\.\\pipe\\' : '\0') + 'summon-ui-lock-' + id;
  const server = net.createServer(s => s.destroy());
  try {
    await new Promise((resolve,reject) => {
      server.once('error',reject);
      server.listen(address,resolve);
    });
  } catch (err) { if (err.code === 'EADDRINUSE') return null; throw err; }
  server.unref();
  try { fs.writeFileSync(file,String(process.pid),{mode:0o600}); }
  catch (err) { server.close(); throw err; }
  return async () => {
    try { fs.unlinkSync(file); }
    finally { await new Promise(resolve=>server.close(resolve)); }
  };
}
async function withMaintenance(work, file = maintenanceFile()) {
  const release = await takeLock(file);
  if (!release) throw maintenanceError();
  try { return await work(); }
  finally { await release(); }
}
module.exports = {takeLock, withMaintenance, isMaintaining, maintenanceError, busy};
