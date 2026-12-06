import test from 'node:test';
import assert from 'node:assert/strict';
import { createConnectedMpwHandler } from '../desktop/lib/connected-mpw.mjs';
const policy=async()=> 'SYNTHETIC POLICY';
const envelope=`Brief Intent Summary:\n컵 사진\n\nFinal Prompt - Korean:\n하얀 탁자 위 파란 도자기 머그컵.\n\nFinal Prompt - English:\nA blue ceramic mug on a white table.\n\nNotes:\nMPW_READY_KO`;
const request=(signal)=>new Request('http://127.0.0.1:47333/api/mpw/prepare',{method:'POST',headers:{Origin:'http://127.0.0.1:47333','Content-Type':'application/json'},body:JSON.stringify({input:'파란 컵',engine:'codex',model:'fake-text'}),signal});
function forward(chat,loggedIn=true){return async req=>{
 assert.equal(new URL(req.url).origin,'http://127.0.0.1:47333');assert.equal(req.headers.get('Origin'),'http://127.0.0.1:47333');assert.equal(req.redirect,'error');
 const path=new URL(req.url).pathname;
 if(path.endsWith('/config'))return Response.json({backend:'oauth',model:'fake-text',options:{models:{oauth:['fake-text'],grok:[]}}});
 if(path==='/api/oauth/status')return Response.json({status:loggedIn?'ready':'auth_required',auth:{loggedIn},grokAuth:{loggedIn:false}});
 if(path==='/api/grok/status')return Response.json({status:'disconnected'});
 assert.equal(path,'/api/prompt-builder/chat');assert.equal(req.method,'POST');
 const body=await req.json();assert.equal(body.backend,'oauth');assert.equal(body.model,'fake-text');assert.ok(body.messages[0].attachments.some(a=>a.text==='SYNTHETIC POLICY'));
 return chat();
};}
test('private handler preserves HTTP boundaries and returns the selected Korean final only',async()=>{
 const handler=createConnectedMpwHandler(forward(async()=>Response.json({backend:'oauth',model:'fake-text',message:{content:envelope}})),policy);
 const response=await handler(request());assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{finalPrompt:'하얀 탁자 위 파란 도자기 머그컵.'});
});
test('disconnected official account never posts an enhancement',async()=>{
 let calls=0;const handler=createConnectedMpwHandler(forward(async()=>{calls++;throw Error('must not call');},false),policy);
 const response=await handler(request());assert.equal(response.status,503);assert.equal(calls,0);
});
test('renderer cancel and retry cannot duplicate the physical legacy enhancement',async()=>{
 let start,finish,calls=0;const started=new Promise(r=>start=r),release=new Promise(r=>finish=r);
 const handler=createConnectedMpwHandler(forward(async()=>{calls++;start();await release;return Response.json({backend:'oauth',model:'fake-text',message:{content:envelope}});}),policy);
 const controller=new AbortController();const pending=handler(request(controller.signal));await started;controller.abort();
 assert.equal((await(await pending).json()).error.code,'MPW_CANCELED');
 const retry=handler(request());finish();assert.equal((await retry).status,200);assert.equal(calls,1);
});
test('Claude availability alone is insufficient; authenticated adapter uses the selected official model',async()=>{
 let ready=false,calls=0;const claude={isReady:async()=>ready,enhance:async args=>{calls++;assert.equal(args.model,'opus');return {finalPrompt:'A refined final image prompt'};}};
 const handler=createConnectedMpwHandler(forward(async()=>{throw Error('no HTTP model call');}),policy,claude);
 const call=()=>handler(new Request('http://127.0.0.1:47333/api/mpw/prepare',{method:'POST',body:JSON.stringify({input:'input',engine:'claude',model:'opus'})}));
 assert.equal((await call()).status,503);assert.equal(calls,0);ready=true;assert.equal((await call()).status,200);assert.equal(calls,1);
});
