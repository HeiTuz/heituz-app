import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLegacyMpwFinal, prepareLegacyMpw } from '../lib/mpw/legacy-http.js';
import { createConnectedMpwHandler } from '../desktop/lib/connected-mpw.mjs';
const raw='파란 머그컵', final='A cobalt-blue ceramic mug on a white tabletop, soft window light.';
const envelope=(en=final,notes='MPW_READY_EN')=>`Brief Intent Summary:\n파란 컵 사진\n\nFinal Prompt - Korean:\n하얀 탁자 위 파란 도자기 머그컵, 부드러운 창가 빛.\n\nFinal Prompt - English:\n${en}\n\nNotes:\n${notes}`;
const policy=async ()=>'SYNTHETIC MPW WRITING RULES';
function fixture(chat=async()=>Response.json({backend:'oauth',model:'test-model',message:{content:envelope()}})) {
 const requests=[];
 const fetch=async(path,init={})=>{
  requests.push({path,init});
  if(path.endsWith('/config'))return Response.json({backend:'oauth',model:'test-model',options:{models:{oauth:['test-model']}}});
  if(path.endsWith('/status'))return Response.json({status:'ready',auth:{loggedIn:true}});
  return chat(path,init);
 };
 return {fetch,requests};
}
test('strict legacy headings produce only final; malformed/echo/extra notes/needs-input stop',()=>{
 assert.equal(parseLegacyMpwFinal(envelope(),raw),final);
 for(const value of [raw,envelope(raw),envelope(final,'MPW_READY_EN\nextra'),envelope().replace('Final Prompt - Korean:','한국어:'),envelope()+'\nNotes:\nMPW_READY_EN',envelope().replace(final,'')])assert.throws(()=>parseLegacyMpwFinal(value,raw));
 assert.throws(()=>parseLegacyMpwFinal(envelope('','MPW_NEEDS_INPUT'),raw),{code:'MPW_NEEDS_INPUT'});
});
test('supported HTTP request uses installed policy attachment and explicit OAuth only',async()=>{
 const f=fixture();
 assert.deepEqual(await prepareLegacyMpw({input:raw,engine:'codex',model:''},f.fetch,policy,new AbortController().signal),{finalPrompt:final});
 const post=f.requests.filter(r=>r.init.method==='POST');assert.equal(post.length,1);
 const body=JSON.parse(post[0].init.body);
 assert.equal(body.backend,'oauth');assert.equal(body.model,'test-model');assert.equal(body.serverSystemPrompt,undefined);
 assert.equal(body.messages[0].attachments[0].text,await policy());
 assert.ok(body.messages[0].content.includes(JSON.stringify({input:raw})));
});
test('wrong model/engine/missing policy never submit chat or fall back',async()=>{
 for(const body of [{input:raw,engine:'claude',model:'test-model'},{input:raw,engine:'codex',model:'other'}]){
  const f=fixture();await assert.rejects(prepareLegacyMpw(body,f.fetch,policy,new AbortController().signal));
  assert.equal(f.requests.filter(r=>r.init.method==='POST').length,0);
 }
 const f=fixture();await assert.rejects(prepareLegacyMpw({input:raw,engine:'codex'},f.fetch,async()=>{throw Error('asset missing');},new AbortController().signal));
 assert.equal(f.requests.filter(r=>r.init.method==='POST').length,0);
});
test('failed or wrong transport responses are rejected with no second chat',async()=>{
 for(const reply of [new Response('',{status:500}),Response.json({backend:'api',model:'test-model',message:{content:envelope()}})]){
  const f=fixture(async()=>reply);
  await assert.rejects(prepareLegacyMpw({input:raw,engine:'codex'},f.fetch,policy,new AbortController().signal));
  assert.equal(f.requests.filter(r=>r.init.method==='POST').length,1);
 }
});
test('cancel propagates to HTTP and rejects late model result',async()=>{
 let start,finish;const started=new Promise(r=>start=r),release=new Promise(r=>finish=r);let forwarded;
 const f=fixture(async(_path,init)=>{forwarded=init.signal;start();await release;return Response.json({backend:'oauth',model:'test-model',message:{content:envelope()}});});
 const controller=new AbortController();const pending=prepareLegacyMpw({input:raw,engine:'codex'},f.fetch,policy,controller.signal);
 await started;controller.abort();finish();await assert.rejects(pending,{name:'AbortError'});assert.equal(forwarded.aborted,true);
});
test('Electron handler has private origin, sanitized errors and no image/credit calls',async()=>{
 const f=fixture();const handler=createConnectedMpwHandler(req=>f.fetch(new URL(req.url).pathname,{method:req.method,body:req.method==='POST'?req.text():undefined}),policy);
 const status=await handler(new Request('http://127.0.0.1:47333/api/mpw/status'));assert.equal((await status.json()).connected.codex,true);
 assert.equal(await handler(new Request('https://other.test/api/mpw/status')),null);
 assert.equal((await handler(new Request('http://127.0.0.1:47333/api/mpw/status',{headers:{Origin:'https://other.test'}}))).status,403);
 const bad=await handler(new Request('http://127.0.0.1:47333/api/mpw/prepare',{method:'POST',body:'SECRET INVALID'}));
 assert.ok(!(await bad.text()).includes('SECRET'));
 assert.equal(f.requests.filter(r=>r.init.method==='POST').length,0);
});

test('long source reaches the agent intact while an oversized assembled request is rejected before POST',async()=>{
 const f=fixture(),input='A detailed visual requirement. '.repeat(170);
 await prepareLegacyMpw({input,engine:'codex'},f.fetch,policy,new AbortController().signal);
 const sent=JSON.parse(f.requests.find(r=>r.init.method==='POST').init.body);assert.ok(sent.messages[0].content.includes(input));
 const tooLarge=fixture();await assert.rejects(prepareLegacyMpw({input:'x'.repeat(16000),engine:'codex'},tooLarge.fetch,policy,new AbortController().signal),{code:'MPW_INPUT_TOO_LONG'});
 assert.equal(tooLarge.requests.filter(r=>r.init.method==='POST').length,0);
});
