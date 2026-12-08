'use strict';
const {buildSync}=require('esbuild');
const fs=require('node:fs'),path=require('node:path');
for (const [entry,target,platform,format] of [['sdk.mjs','sdk.cjs','node','cjs'],['bridge.mjs','bridge.js','browser','iife']]) {
  const built=buildSync({absWorkingDir:__dirname,entryPoints:[entry],outfile:'dist/'+target,platform,format,
    target:platform==='node'?'node20':'chrome120',bundle:true,minify:true,metafile:true,legalComments:'eof'});
  // 收集实际被打入包中的依赖许可证，而不是把开发时的整个 node_modules 搬入插件。
  const licenseFile=path.join(__dirname,'dist',target+'.licenses.txt');
  const roots=new Set(Object.keys(built.metafile.inputs).map(s=>s.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)?.[1]).filter(Boolean));
  const notices=[];
  for(const root of [...roots].sort()) {
    const dir=path.join(__dirname,root);
    const f=fs.readdirSync(dir).find(n=>/^licen[sc]e(?:[.-].*)?$/i.test(n));
    if(f)notices.push(root+'\n'+fs.readFileSync(path.join(dir,f),'utf8').replace(/[ \t]+(?=\r?$)/gm,''));
  }
  fs.writeFileSync(licenseFile,notices.join('\n\n'));
}
