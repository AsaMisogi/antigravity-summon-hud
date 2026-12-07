'use strict';
// MCP iframe 不能直接读本机文件。把固定脚本、样式和赞赏码打进同一份 HTML，
// 使其不依赖 Sidecar 或外部请求；脚本在 body 尾按桥接、组件、应用的顺序执行。
const fs = require('node:fs'), path = require('node:path');
const {panelMeta,panelScript} = require('../src/install-meta.cjs');
const URI = 'ui://summon-hud/desk.html', MIME = 'text/html;profile=mcp-app';
const scriptTag = /<script\b[^>]*\bsrc\s*=\s*["']\/(bridge|components|app)\.js["'][^>]*>\s*<\/script>/gi;
const styleTag = /<link\b[^>]*href=["']\/style\.css["'][^>]*>/i;
function renderResource(viewKey, root = path.join(__dirname,'..')) {
  const read = file => fs.readFileSync(path.join(root,file),'utf8');
  const html = read('ui/index.html');
  if ([...html.matchAll(scriptTag)].map(m => m[1]).join(',') !== 'bridge,components,app' ||
      !styleTag.test(html) || !html.includes('</body>')) throw Error('面板资源不完整：入口必须按顺序引用桥接、组件和应用。');
  const reward = fs.readFileSync(path.join(root,'ui/assets/wechat-reward.jpg'));
  const meta = panelMeta(root,'data:image/jpeg;base64,' + reward.toString('base64'));
  const inline = s => s.replace(/<\/script/gi,'<\\/script');
  const scripts = [
    'window.__summonViewKey=' + JSON.stringify(viewKey) + ';' + panelScript(meta),
    read('host/dist/bridge.js'),read('ui/components.js'),read('ui/app.js')
  ];
  const text = html.replace(styleTag,()=>'<style>'+read('ui/style.css')+'</style>')
    .replace(scriptTag,'')
    .replace('</body>',()=>scripts.map(s=>'<script>'+inline(s)+'</script>').join('')+'</body>');
  return {uri:URI,mimeType:MIME,text,_meta:{ui:{csp:{connectDomains:[],resourceDomains:[]},prefersBorder:false}}};
}
module.exports = {URI,MIME,renderResource};
