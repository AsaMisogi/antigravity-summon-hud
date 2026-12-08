'use strict';
const {buildSync}=require('esbuild');
const fs=require('node:fs'),path=require('node:path');
const built=buildSync({absWorkingDir:__dirname,entryPoints:['sdk.mjs'],outfile:'dist/sdk.cjs',
  platform:'node',format:'cjs',target:'node20',bundle:true,minify:true,metafile:true,legalComments:'eof'});
// 只收集实际打入 MCP SDK 的依赖许可证；Sidecar 桥接直接使用源码。
const roots=new Set(Object.keys(built.metafile.inputs).map(s=>s.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)?.[1]).filter(Boolean));
const notices=[];
for(const root of [...roots].sort()) {
  const dir=path.join(__dirname,root);
  const f=fs.readdirSync(dir).find(n=>/^licen[sc]e(?:[.-].*)?$/i.test(n));
  if(f)notices.push(root+'\n'+fs.readFileSync(path.join(dir,f),'utf8').replace(/[ \t]+(?=\r?$)/gm,''));
}
fs.writeFileSync(path.join(__dirname,'dist','sdk.cjs.licenses.txt'),notices.join('\n\n'));
