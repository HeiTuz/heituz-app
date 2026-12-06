import {spawn} from 'node:child_process';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const root=process.cwd(),output=join(root,'output/create-workspace/native-flow');await mkdir(output,{recursive:true});
const phases=process.env.IMGGEN2_FLOW_KIND==='credit-node'?['credit-node','credit-node-reopen']:process.env.IMGGEN2_FLOW_KIND==='version'?['version','version-reopen']:process.env.IMGGEN2_FLOW_KIND==='options'?['options','options-reopen']:process.env.IMGGEN2_FLOW_KIND==='template'?['template','template-reopen']:process.env.IMGGEN2_FLOW_KIND==='draft'?['draft','draft-reopen']:['seed','credit','reopen'];
for(const phase of phases[0]==='credit-node'?['credit-node','credit-node-reopen','credit-node-transport']:phases[0]==='version'?['version','version-reopen','version-storage']:phases[0]==='options'?['options','options-reopen']:phases[0]==='template'?['template','template-reopen']:phases[0]==='draft'?['draft','draft-reopen','draft-transport']:['seed','reopen','storage','transport'])await rm(join(output,phase+'.json'),{force:true});
const profile=await mkdtemp('/tmp/imggen2-native-flow-profile-');
const env={PATH:'/opt/homebrew/bin:/usr/bin:/bin'};
const child=spawn('/opt/homebrew/bin/node',['--experimental-test-module-mocks','--import','tsx','scripts/create-native-fixture.ts'],{cwd:root,env,stdio:['ignore','inherit','inherit','ipc']});
const message=()=>new Promise((resolve,reject)=>{child.once('message',resolve);child.once('error',reject);});
const closed=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
try{
  const {origin}=await message();
  if(['draft','template','options'].includes(phases[0])){const ack=message();child.send('draft');assert.equal((await ack).draft,true);}
  if(phases[0]==='version'){const ack=message();child.send('version');assert.equal((await ack).version,true);}
  if(phases[0]==='credit-node'){const ack=message();child.send('credit-node');assert.equal((await ack).creditNode,true);}
  for(const phase of phases){
    if(['reopen','draft-reopen','template-reopen','options-reopen','version-reopen','credit-node-reopen'].includes(phase)){const ack=message();child.send('reopen');assert.equal((await ack).reopened,true);}
    if(phase==='credit'){const ack=message();child.send('credit');assert.equal((await ack).credit,true);}
    const electron=spawn(join(root,'desktop/node_modules/.bin/electron'),[join(root,'desktop/create-flow-verification.mjs')],{cwd:root,env:{...env,IMGGEN2_FLOW_ORIGIN:origin,IMGGEN2_FLOW_OUTPUT:output,IMGGEN2_FLOW_PROFILE:profile,IMGGEN2_FLOW_PHASE:phase},stdio:'inherit'});
    const exit=await new Promise((resolve,reject)=>{electron.once('error',reject);electron.once('exit',(code,signal)=>resolve({code,signal}));});
    assert.deepEqual(exit,{code:0,signal:null});
  }
}finally{if(child.connected)child.send('stop');assert.deepEqual(await closed,{code:0,signal:null});}
