import {cp,mkdir,mkdtemp,writeFile,symlink,readFile,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
const source=process.cwd(),owned=await realpath(await mkdtemp('/tmp/imggen2-gallery-folder-')),root=join(owned,'app');
await mkdir(root);await mkdir(join(root,'ui'));await mkdir(join(root,'.offline-preview-data'));
for(const path of ['lib','routes','bin','server.js','config.js','package.json','ui/dist'])await cp(join(source,path),join(root,path),{recursive:true});
await symlink(join(source,'node_modules'),join(root,'node_modules'));
await writeFile(join(root,'empty.env'),'');
await writeFile(join(root,'fixture.mjs'),`
import express from 'express';
import {buildApp,createRuntimeContext} from './server.js';
import {closeDb} from './lib/db.js';
const ctx=await createRuntimeContext(),realApp=buildApp(ctx),app=express();let count=0;
app.get('/api/storage/status',(_,res)=>res.json({ok:true,data:{state:'ok',targetExists:true,generatedDirLabel:'Isolated mock folder'}}));
app.post('/api/storage/open-generated-dir',(_,res)=>{count++;const current=count;setTimeout(()=>current===1?res.status(500).json({ok:false,error:{code:'DIRECTORY_ACCESS_DENIED',message:'Mock denial'}}):res.json({ok:true}),1500);});
app.get('/fixture/count',(_,res)=>res.json({count}));app.use(realApp);
const server=app.listen(0,'127.0.0.1',()=>process.send({port:server.address().port}));
process.on('message',message=>{if(message==='stop'){server.closeAllConnections();server.close(()=>{realApp.locals.disposeLocalLanAccess();closeDb();process.disconnect();});}});
`);
const output=join(source,'output/gallery-folder');
const server=spawn('/opt/homebrew/bin/node',['fixture.mjs'],{cwd:root,env:{PATH:'/opt/homebrew/bin:/usr/bin:/bin',NODE_ENV:'development',IMGGEN2_OFFLINE_PREVIEW:'1',IMGGEN2_CONFIG_DIR:join(root,'.offline-preview-data'),DOTENV_CONFIG_PATH:join(root,'empty.env'),IMGGEN2_LOG_LEVEL:'silent'},stdio:['ignore','pipe','pipe','ipc']});
const logs=[];server.stdout.on('data',b=>logs.push(b));server.stderr.on('data',b=>logs.push(b));
try {
  const {port}=await new Promise((resolve,reject)=>{server.once('message',resolve);server.once('error',reject);server.once('exit',code=>reject(Error('Fixture exited '+code)));});
  const electron=spawn(join(source,'desktop/node_modules/.bin/electron'),[join(source,'desktop/gallery-folder-verification.mjs')],{cwd:source,env:{PATH:'/opt/homebrew/bin:/usr/bin:/bin',IMGGEN2_GALLERY_FIXTURE_ROOT:root,IMGGEN2_GALLERY_FIXTURE_PORT:String(port),IMGGEN2_GALLERY_FIXTURE_OUTPUT:output},stdio:['ignore','pipe','pipe']});
  electron.stdout.on('data',b=>logs.push(b));electron.stderr.on('data',b=>logs.push(b));
  const result=await new Promise((resolve,reject)=>{electron.once('error',reject);electron.once('exit',(code,signal)=>resolve({code,signal}));});
  assert.deepEqual(result,{code:0,signal:null});assert.equal(JSON.parse(await readFile(join(output,'result.json'),'utf8')).ok,true);
}finally {
  if(server.exitCode===null&&server.signalCode===null){const exited=new Promise(resolve=>server.once('exit',resolve));if(server.connected)server.send('stop');await exited;}
  await writeFile(join(output,'process.log'),Buffer.concat(logs));await writeFile(join(output,'fixture.json'),JSON.stringify({root,normalServerClose:true,realProviderCalls:0,finderLaunches:0},null,2));
}
