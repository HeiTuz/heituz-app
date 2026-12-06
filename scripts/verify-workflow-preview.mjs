import { chromium, expect } from '../ui/node_modules/@playwright/test/index.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
const origin='http://127.0.0.1:34335';
const out=new URL('../output/workflow-node', import.meta.url).pathname;
const browser=await chromium.launch({channel:'chrome'});
const evidence={enhancer:[],generation:[],saves:[],pageErrors:[],noRealCalls:true,electronReloaded:false};
let mode='success', release;
const empty={serverNodeId:null,parentServerNodeId:null,imageUrl:null,status:'empty',pendingRequestId:null};
const session={id:'workflow-fixture',title:'Workflow fixture',createdAt:1,updatedAt:1,graphVersion:0,nodes:[
 {id:'text',x:0,y:0,data:{...empty,clientId:'text',nodeType:'text-input',prompt:'Saved raw input'}},
 {id:'mpw',x:330,y:0,data:{...empty,clientId:'mpw',nodeType:'mpw',prompt:'',mpwEnabled:true}},
 {id:'gen',x:660,y:0,data:{...empty,clientId:'gen',prompt:'',model:'fake-image-model'}}],edges:[]};
try {
 const page=await browser.newPage({viewport:{width:1800,height:1100},serviceWorkers:'block'});
 await page.route('**/*',async route=>{
  const r=route.request(), u=new URL(r.url()), p=u.pathname;
  if(u.origin!==origin)return route.abort();
  const ok=json=>route.fulfill({status:200,json});
  if(p==='/api/sessions')return ok({sessions:[{...session,nodeCount:3}]});
  if(p==='/api/sessions/workflow-fixture')return ok({session});
  if(p==='/api/sessions/workflow-fixture/graph'){const data=r.postDataJSON();evidence.saves.push(data);Object.assign(session,data);return ok({ok:true,nodes:session.nodes.length,edges:session.edges.length,graphVersion:++session.graphVersion});}
  if(p==='/api/mpw/prepare'){
   evidence.enhancer.push(r.postDataJSON());
   if(mode==='error')return route.fulfill({status:400,json:{error:{code:'MPW_FAILED',message:'Fake failure'}}});
   if(mode==='wait')await new Promise(resolve=>{release=resolve;});
   return ok({finalPrompt:'Final enhanced input',internalInstructions:'DO NOT PERSIST'});
  }
  if(p==='/api/node/generate'){evidence.generation.push(r.postDataJSON());return route.fulfill({status:400,json:{error:{code:'FAKE_STOP',message:'Fake generation sink captured input; no model called'}}});}
  if(p==='/api/history')return ok({items:[],nextCursor:null});
  if(p.startsWith('/api/')&&r.method()!=='GET')return ok({ok:true});
  return route.continue();
 });
 page.on('pageerror',e=>evidence.pageErrors.push(e.message));
 await page.addInitScript(()=>{localStorage.setItem('imggen2.locale','ko');localStorage.setItem('imggen2.onboardingDismissed','1');localStorage.setItem('imggen2.activeSessionId','workflow-fixture');localStorage.setItem('imggen2.mpw.settings.v1',JSON.stringify({enabled:false,engine:'codex',models:{codex:'fake-default',claude:'fake-claude'}}));});
 expect((await (await page.request.get(origin+'/api/health')).json()).offlinePreview).toBe(true);
 await mkdir(out,{recursive:true});await page.goto(origin+'/#node');
 await expect(page.locator('.react-flow__node')).toHaveCount(3);
 const connect=async(source,target)=>{
  const a=await page.locator(`[data-id="${source}"] [data-handleid="prompt-out"]`).boundingBox();
  const b=await page.locator(`[data-id="${target}"] [data-handleid="prompt-in"]`).boundingBox();
  await page.mouse.move(a.x+a.width/2,a.y+a.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:10});await page.mouse.up();
 };
 await connect('text','mpw');await connect('mpw','gen');await expect(page.locator('.react-flow__edge')).toHaveCount(2);
 const raw=page.getByRole('textbox',{name:'텍스트 입력',exact:true});await raw.fill('New editable workflow input');
 const gen=page.locator('[data-id="gen"] .image-node__generate');await gen.click();
 await expect.poll(()=>evidence.generation.length).toBe(1);
 expect(evidence.enhancer[0]).toEqual({input:'New editable workflow input',engine:'codex',model:'fake-default'});
 expect(evidence.generation[0].prompt).toBe('Final enhanced input');expect(evidence.generation[0].model).toBe('fake-image-model');
 expect(evidence.generation[0].parentNodeId).toBeNull();expect(evidence.generation[0].extraParentNodeIds).toBeUndefined();
 await expect(raw).toHaveValue('New editable workflow input');await page.screenshot({path:out+'/workflow-final.png'});
 await expect.poll(()=>session.nodes.find(n=>n.id==='text').data.prompt).toBe('New editable workflow input');
 expect(JSON.stringify(session)).not.toContain('DO NOT PERSIST');expect(session.nodes.find(n=>n.id==='mpw').data.workflowOutput).toBeUndefined();
 await page.reload();await expect(raw).toHaveValue('New editable workflow input');await expect(page.locator('.react-flow__edge')).toHaveCount(2);
 const enabled=page.locator('[data-id="mpw"] input[type="checkbox"]');await enabled.uncheck();await gen.click();
 await expect.poll(()=>evidence.generation.length).toBe(2);expect(evidence.generation[1].prompt).toBe('New editable workflow input');expect(evidence.enhancer.length).toBe(1);
 await enabled.check();mode='error';await gen.click();await expect(page.locator('[data-id="mpw"] .workflow-node__error')).toBeVisible();expect(evidence.generation.length).toBe(2);
 mode='wait';await gen.click();await page.getByRole('button',{name:'향상 취소',exact:true}).click();await expect(page.locator('[data-id="mpw"]')).toContainText('취소됨');expect(evidence.generation.length).toBe(2);release?.();
 await page.screenshot({path:out+'/workflow-canceled.png'});
 expect(evidence.pageErrors).toEqual([]);evidence.checks=['typed port drag connection','final-only fake generation payload','raw input preserved/reopened/replaced','bypass no enhancer','failure/cancel no downstream submit'];
 await writeFile(out+'/render-check.json',JSON.stringify(evidence,null,2));console.log(JSON.stringify({checks:evidence.checks,enhancerCalls:evidence.enhancer.length,generationSinks:evidence.generation.length,pageErrors:evidence.pageErrors}));
}finally{await browser.close();}
