'use strict';
const fs=require('node:fs'),path=require('node:path');
const URI='ui://summon-hud/desk.html', MIME='text/html;profile=mcp-app';
const componentsTag=/<script\b[^>]*\bsrc\s*=\s*["']\/components\.js["'][^>]*>\s*<\/script>/i;

/** 宿主 iframe 不能加载项目路径。将固定的本地资源合成单页，不放宽 CSP，
 * 不把聊天文本作为 HTML 注入。脚本置于 body 尾部，保留原 defer 的 DOM 就绪语义。 */
function renderResource(viewKey, root = path.join(__dirname,'..')) {
  const read=(...p)=>fs.readFileSync(path.join(root,...p),'utf8');
  let html=read('ui','index.html');
  const inline=(s)=>s.replace(/<\/script/gi,'<\\/script');
  const scripts=[`window.__summonViewKey=${JSON.stringify(viewKey)};`, read('host','dist','bridge.js')];
  // 旧 HTML 没有 components 标签时继续使用旧的两段脚本；新模板则按原顺序内联。
  if (componentsTag.test(html)) {
    try { scripts.push(read('ui','components.js')); }
    catch (err) { if (err.code !== 'ENOENT') throw err; scripts.push('/* components */'); }
  }
  scripts.push(read('ui','app.js'));
  html=html.replace(/<link\b[^>]*href=["']\/style\.css["'][^>]*>/i,()=>'<style>'+read('ui','style.css')+'</style>')
    .replace(/<script\b[^>]*\bsrc\s*=\s*["']\/(?:bridge|components|app)\.js["'][^>]*>\s*<\/script>/gi,'')
    .replace('</body>',()=>scripts.map(s=>'<script>'+inline(s)+'</script>').join('')+'</body>');
  return {uri:URI,mimeType:MIME,text:html,_meta:{ui:{csp:{connectDomains:[],resourceDomains:[]},prefersBorder:false}}};
}
module.exports={URI,MIME,componentsTag,renderResource};
