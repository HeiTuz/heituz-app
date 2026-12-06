import test from 'node:test';
import assert from 'node:assert/strict';
import { createMpwSingleFlight } from '../desktop/lib/mpw-single-flight.mjs';
test('cancel and retry share one physical enhancement until completion', async () => {
  const once=createMpwSingleFlight();let start,finish,calls=0;
  const started=new Promise(r=>start=r), response=new Promise(r=>finish=r);
  const run=()=>{calls++;start();return response;};
  const firstController=new AbortController();
  const first=once({input:'raw',engine:'codex',model:'model'},'policy',run,firstController.signal);
  await started;firstController.abort();await assert.rejects(first,{name:'AbortError'});
  const second=once({input:'raw',engine:'codex',model:'model'},'policy',run,new AbortController().signal);
  finish({finalPrompt:'final'});assert.deepEqual(await second,{finalPrompt:'final'});assert.equal(calls,1);
  await once({input:'new',engine:'codex',model:'model'},'policy',async()=>{calls++;return {};},new AbortController().signal);
  assert.equal(calls,2);
});
