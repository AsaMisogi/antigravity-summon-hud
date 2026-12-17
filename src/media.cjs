'use strict';
// 文件正文只留在磁盘。浏览器用 ID，调度器核对记录后才解析文件；
// imageView 可以指向项目外的真实截图，上传和报告则必须留在专用目录内。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {fileURLToPath} = require('node:url');
const {randomUUID} = require('node:crypto');
const {attachmentsDir,reportsDir} = require('./paths.cjs');
const {uuid} = require('./antigravity-conversations.cjs');
const MAX_FILE = 20 * 1024 * 1024, MAX_REPORT = 2 * 1024 * 1024;
const oversize = () => Object.assign(Error('文件超过 20 MiB。'),{code:'ETOOBIG'});

// 只读取格式标识和尺寸字段，不解压像素，也不信任扩展名、MIME 或 data URL 声明。
function imageInfo(b) {
  const info = (mime,width,height) => width && height ? {mime,width,height} : null;
  const tag = (i,n) => b.toString('latin1',i,i+n);
  if (b.length >= 24 && tag(0,8) === '\x89PNG\r\n\x1a\n' && b.readUInt32BE(8) === 13 && tag(12,4) === 'IHDR')
    return info('image/png',b.readUInt32BE(16),b.readUInt32BE(20));
  if (b.length >= 10 && ['GIF87a','GIF89a'].includes(tag(0,6)))
    return info('image/gif',b.readUInt16LE(6),b.readUInt16LE(8));
  if (b.length >= 30 && tag(0,4) === 'RIFF' && tag(8,4) === 'WEBP') {
    switch (tag(12,4)) {
      case 'VP8X': return info('image/webp',1+b.readUIntLE(24,3),1+b.readUIntLE(27,3));
      case 'VP8L': {
        if (b[20] !== 0x2f) return null;
        const packed = b.readUInt32LE(21);
        return info('image/webp',1+(packed & 0x3fff),1+((packed >>> 14) & 0x3fff));
      }
      case 'VP8 ':
        if (tag(23,3) === '\x9d\x01\x2a')
          return info('image/webp',b.readUInt16LE(26)&0x3fff,b.readUInt16LE(28)&0x3fff);
    }
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    // JPEG 的 EXIF、ICC 等段长度不定；按段长跨过，不能在正文里搜索 SOF。
    let i = 2;
    while (i < b.length && b[i] === 0xff) {
      while (b[i] === 0xff) i++;
      const marker = b[i++];
      if (marker === 0xda || marker === 0xd9 || i+2 > b.length) break;
      if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const size = b.readUInt16BE(i);
      if (size < 2 || i+size > b.length) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4,0xc8,0xcc].includes(marker) && size >= 8)
        return info('image/jpeg',b.readUInt16BE(i+5),b.readUInt16BE(i+3));
      i += size;
    }
  }
  return null;
}

// 逐级检查目录，避免用户目录中同名联接将插件产物重定向到项目或其他位置。
// 数据根本身可合法使用 junction。调用者只传模块内部生成的路径分量。
function directory(root,...parts) {
  const home = path.dirname(root);
  fs.mkdirSync(home,{recursive:true,mode:0o700});
  let dir = fs.realpathSync.native(home);
  for (const part of [path.basename(root),...parts]) {
    dir = path.join(dir,part);
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    if (path.relative(dir,fs.realpathSync.native(dir))) throw Error('存储目录已被重定向。');
  }
  return dir;
}
function regular(file,limit = MAX_FILE) {
  const real = fs.realpathSync.native(file), stat = fs.statSync(real);
  if (!stat.isFile()) throw Error('需要常规文件。');
  if (stat.size > limit) throw limit === MAX_FILE ? oversize() : Error('报告超过 2 MiB。');
  return {path:real,size:stat.size};
}
function managed(file,limit) {
  const row = regular(file,limit);
  if (path.relative(file,row.path)) throw Error('登记文件已被重定向。');
  return row;
}
// 用句柄限量读，避免校验后文件增长突破上限。普通工具图片只需头部，
// JPEG 有超长元数据段时才继续读取；真正预览时再检查将要返回的字节。
function probe(file,size) {
  const fd = fs.openSync(file,'r');
  try {
    const head = Buffer.alloc(Math.min(size,65536));
    const n = fs.readSync(fd,head,0,head.length,0);
    const first = imageInfo(head.subarray(0,n));
    if (first || n === size || head[0] !== 255 || head[1] !== 216) return first;
    const full = Buffer.alloc(size);
    return imageInfo(full.subarray(0,fs.readSync(fd,full,0,size,0)));
  } finally { fs.closeSync(fd); }
}
async function readImage(file) {
  const {path:real,size} = managed(file);
  const handle = await fs.promises.open(real,'r');
  try {
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const {bytesRead} = await handle.read(bytes,offset,size-offset,offset);
      if (!bytesRead) throw Error('图片已改变。');
      offset += bytesRead;
    }
    const info = imageInfo(bytes);
    if (!info) throw Error('不是受支持的光栅图片。');
    return {...info,bytes};
  } finally { await handle.close(); }
}

function fileLabel(name) {
  if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[\\/\p{Cc}]/u.test(name) ||
      ['.','..'].includes(name.trim())) throw Error('请提供不含路径的有效文件名。');
  return name.trim();
}
function attachmentPath(home,id,name) {
  if (typeof id !== 'string' || !uuid.test(id)) throw Error('附件 ID 无效。');
  const ext = path.extname(fileLabel(name));
  return path.join(directory(attachmentsDir(home)),id+(/^\.[a-z0-9]{1,16}$/i.test(ext) ? ext.toLowerCase() : '.bin'));
}
// 截图和资料可以在项目外。只拦截明确的敏感文件，分别核对传入路径与链接指向。
function checkImport(file,home,profile) {
  const relative = root => path.relative(root,file).split(path.sep).join('/').toLowerCase();
  const data = relative(home), user = relative(profile), name = path.basename(file).toLowerCase();
  if (['daemon.json','daemon.lock','ipc.ticket','maintenance.lock','host-binding.key'].includes(data) ||
      /^history\.sqlite[^/]*$/.test(data) || data.startsWith('updater/') ||
      ['.codex/auth.json','.npmrc','.netrc','.git-credentials'].includes(user) || /^\.(ssh|aws|gnupg)\//.test(user) ||
      (/^\.env(?:\.|$)/.test(name) && !['.env.example','.env.sample','.env.template'].includes(name)))
    throw Error('为保护凭据安全，未导入该文件：不能转发凭据或插件敏感数据。');
}
function copyBounded(source,out,size) {
  const fd = fs.openSync(source,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const buf = Buffer.allocUnsafe(65536);
    let total = 0, n;
    while ((n = fs.readSync(fd,buf,0,buf.length,null))) {
      total += n;
      if (total > MAX_FILE) throw oversize();
      fs.writeFileSync(out,buf.subarray(0,n));
    }
    if (total !== size) throw Error('附件在导入时已改变，请重试。');
  } finally { fs.closeSync(fd); }
}
function importFile(home,filePath,{cwd,parentId,taskId}) {
  if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0') || filePath.length > 32767)
    throw Error('附件路径须为非空本机路径，不能含空字符或超过 32767 个字符。');
  const source = /^file:\/\//i.test(filePath) ? fileURLToPath(filePath) : path.resolve(cwd,filePath);
  const profile = os.homedir();
  checkImport(source,home,profile);
  const {path:real,size} = regular(source);
  const id = randomUUID(), name = fileLabel(path.basename(real));
  const file = attachmentPath(home,id,name);
  checkImport(real,fs.realpathSync.native(home),fs.realpathSync.native(profile));
  const out = fs.openSync(file,'wx',0o600);
  try {
    try { copyBounded(real,out,size); }
    finally { fs.closeSync(out); }
    return attachment(home,{id,name,parentId,taskId});
  } catch (err) {
    fs.rmSync(file,{force:true});
    throw err;
  }
}
// Sidecar 在鉴权后才打开文件。逐块等待写入，既支持原生 HTTP，也支持 Fetch Request。
async function upload(home,chunks,meta,register) {
  const id = randomUUID(), name = fileLabel(meta.name);
  const file = attachmentPath(home,id,name);
  const handle = await fs.promises.open(file,'wx',0o600);
  try {
    let size = 0;
    try {
      for await (const chunk of chunks) {
        size += chunk.byteLength;
        if (size > MAX_FILE) throw oversize();
        await handle.writeFile(chunk);
      }
    } finally { await handle.close(); }
    return await register({...meta,id,name});
  } catch (err) {
    await fs.promises.unlink(file).catch(()=>{});
    throw err;
  }
}
function attachment(home,{id,name,mime,parentId,taskId}) {
  const file = attachmentPath(home,id,name);
  const {size} = managed(file), info = probe(file,size);
  const type = typeof mime === 'string' && mime.length <= 160 && /^[\w.+-]+\/[\w.+-]+$/.test(mime)
    ? mime : 'application/octet-stream';
  return {id,name,mime:info?.mime ?? type,size,isImage:!!info,width:info?.width ?? null,height:info?.height ?? null,
    previewable:!!info,parentId,taskId};
}
function attachmentView({id,name,mime,size,isImage,width,height,previewable}) {
  return {id,name,mime,size,isImage,width,height,previewable};
}
function inputFile(home,row) {
  const {path:file,size} = managed(attachmentPath(home,row.id,row.name));
  if (size !== row.size || (row.isImage && probe(file,size)?.mime !== row.mime)) throw Error('附件已改变，请重新上传。');
  return {...attachmentView(row),path:file};
}

// 统一事件结构。文件已移动、内容不支持或工具载荷损坏时仍留下可解释的时间线，
// 不把不可用的图片转成含有 Base64 的文字。
function localImage(value,cwd,id = randomUUID()) {
  const file = typeof value === 'string' && value.length <= 32767 && !/^data:/i.test(value) ? value.trim() : '';
  const row = {id,name:path.basename(file) || '图片',path:file,mime:null,size:null,width:null,height:null,
    source:'imageView',available:false};
  if (!file) return row;
  try {
    Object.assign(row,regular(path.resolve(cwd || process.cwd(),file)));
    const info = probe(row.path,row.size);
    if (info) Object.assign(row,info,{available:true});
  } catch { /* 不可用时沿用原路径。 */ }
  return row;
}
function toolImage(item,source,home) {
  const id = randomUUID();
  const row = {id,name:'工具图片',path:null,mime:null,size:null,width:null,height:null,source,available:false};
  let data = item.data ?? item.imageUrl ?? item.image_url ?? item.url;
  if (typeof data !== 'string' || data.length > Math.ceil(MAX_FILE/3)*4+256) return row;
  data = data.replace(/^data:[^,]*;base64,/i,'');
  if (!/^[a-z0-9+/=_\s-]+$/i.test(data)) return row;
  const bytes = Buffer.from(data,'base64');
  const info = bytes.length <= MAX_FILE && imageInfo(bytes);
  if (!info) return row;
  try {
    const name = id+'.'+info.mime.slice(6);
    const file = path.join(directory(attachmentsDir(home),'media'),name);
    fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});
    return {...row,...info,name,path:file,size:bytes.length,available:true};
  } catch { return row; }
}
function eventView(e,cwd) {
  if (e?.kind !== 'tool' || e.title !== 'imageView' || e.media || (e.subtype && e.subtype !== 'imageView')) return e;
  // 历史事件没有 mediaId；使用仅在该事件内有效的稳定 ID，读取时不回写旧库。
  const media = localImage(e.text,cwd,'legacy-image');
  return {...e,title:'查看图片',subtype:'imageView',text:media.path,media:[media]};
}
function resolveImage(row) {
  if (!row?.available || !row.path) throw Error('未找到可用的图片。');
  const {path:file,size} = managed(row.path);
  const info = probe(file,size);
  if (!info) throw Error('不是受支持的光栅图片。');
  return {path:file,mime:info.mime,size};
}

function reportFolder(home,taskId,n) {
  if (!/^[\w-]+$/.test(taskId) || !Number.isSafeInteger(n) || n < 1) throw Error('报告归属无效。');
  return directory(reportsDir(home),taskId,'turn-'+n);
}
function saveReport(home,taskId,turnNumber,{title,filename,content}) {
  if (typeof title !== 'string' || !title.trim() || typeof content !== 'string' || !content.trim())
    throw Error('报告标题与正文不能为空。');
  const size = Buffer.byteLength(content);
  if (size > MAX_REPORT) throw Error('报告超过 2 MiB。');
  title = title.trim().slice(0,160);
  let stem = filename === undefined ? title : fileLabel(filename);
  stem = stem.replace(/\.(md|markdown)$/i,'').replace(/[<>:"/\\|?*\p{Cc}]/gu,'_')
    .slice(0,72).replace(/[. ]+$/u,'') || '报告';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(stem)) stem = '_'+stem;
  const dir = reportFolder(home,taskId,turnNumber);
  // 独占创建，重复命名只加后缀，绝不覆盖已有交付物。
  for (let index = 1; ; index++) {
    const name = stem+(index === 1 ? '' : '-'+index)+'.md', file = path.join(dir,name);
    try { fs.writeFileSync(file,content,{flag:'wx',mode:0o600}); }
    catch (err) { if (err.code === 'EEXIST') continue; throw err; }
    return {id:randomUUID(),name,title,path:file,size,turnNumber,createdAt:Date.now()};
  }
}
function readReport(home,taskId,row) {
  if (!row) throw Error('未找到该任务的报告。');
  const file = path.join(reportFolder(home,taskId,row.turnNumber),fileLabel(row.name));
  if (file !== row.path) throw Error('报告归属无效。');
  managed(file,MAX_REPORT);
  return {...row,content:fs.readFileSync(file,'utf8')};
}

module.exports = {MAX_FILE,imageInfo,readImage,upload,importFile,attachment,attachmentPath,attachmentView,inputFile,
  localImage,toolImage,eventView,resolveImage,saveReport,readReport};
