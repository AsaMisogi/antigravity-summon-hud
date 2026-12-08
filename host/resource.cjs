'use strict';
// MCP 资源只内联启动卡；完整 HUD、更新界面和图片由 Sidecar 提供。
const fs = require('node:fs');
const path = require('node:path');
const {version} = require('../package.json');
const URI = 'ui://summon-hud/desk.html', MIME = 'text/html;profile=mcp-app';
const SIDECAR_URI = 'sidecar://summon-hud/panel/';
function renderResource(root = path.join(__dirname,'..')) {
  const read = file => fs.readFileSync(path.join(root,file),'utf8');
  const template = read('host/launcher.html'), bridge = read('host/dist/bridge.js');
  if (!template.includes('id="open-summon"') || !template.includes('<!-- launcher-bridge -->') || !bridge.trim())
    throw Error('agy召唤符启动卡资源不完整。');
  const config = JSON.stringify({version,uri:SIDECAR_URI});
  const js = (`window.__SUMMON_LAUNCHER__=${config};\n`+bridge).replace(/<\/script/gi,'<\\/script');
  const text = template.replace('<!-- launcher-bridge -->',()=>'<script>'+js+'</script>');
  return {uri:URI,mimeType:MIME,text,_meta:{ui:{csp:{connectDomains:[],resourceDomains:[]},prefersBorder:false}}};
}
module.exports = {URI,MIME,SIDECAR_URI,renderResource};
