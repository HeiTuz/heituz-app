// Disposable native QA surface. Existing connected window and all servers stay alive.
import { app, BrowserWindow, session, net, Menu } from 'electron';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectedUiFile, connectedUiContentType, CONNECTED_ORIGIN } from './lib/connected-ui-routing.mjs';
import { createClaudeAccountLoginHandler } from './lib/claude-account-login.mjs';
import { createConnectedMpwHandler } from './lib/connected-mpw.mjs';
const root=resolve(fileURLToPath(new URL('..',import.meta.url))), out=join(root,'output/continuation-qa');
const narrow=process.argv.includes('--narrow');
const resume=process.argv.find(arg=>arg.startsWith('--resume-profile='))?.slice('--resume-profile='.length);
if(resume && (!resume.startsWith(join(tmpdir(),'imggen2-continuation-qa-')) || resume.includes('..'))) throw Error('Owned QA profile required');
const profile=resume ?? await mkdtemp(join(tmpdir(),'imggen2-continuation-qa-'));
await mkdir(out,{recursive:true});
app.setPath('userData',profile);app.setName('HeiTuz Continuation QA');app.commandLine.appendSwitch('disable-background-networking');
void boot().catch(error=>{console.error(error.message);app.exit(1);});
async function boot(){
await app.whenReady();
const fixture=process.argv.find(arg=>arg.startsWith('--fixture='))?.slice('--fixture='.length);
if(!fixture || !/^http:\/\/127\.0\.0\.1:\d+$/.test(fixture))throw Error('Explicit local fixture required');
const health=await(await fetch(fixture+'/api/health')).json();
if(health.offlinePreview!==true||!health.root?.startsWith('/private/tmp/imggen2-continuation-server-'))throw Error('Owned offline fixture required');
const events=[];
const loginFixture=createClaudeAccountLoginHandler({start:()=>({sessionId:'qa-login',status:'pending'}),status:id=>({sessionId:id,status:'pending'}),cancel:id=>({sessionId:id,status:'canceled'})});
const final='A blue ceramic mug on a white table under soft window light.';
const mpw=createConnectedMpwHandler(async req=>{
 const path=new URL(req.url).pathname;
 if(req.method==='GET'&&['/api/prompt-builder/config','/api/oauth/status','/api/grok/status'].includes(path))return net.fetch(req,{bypassCustomProtocolHandlers:true});
 if(req.method==='POST'&&path==='/api/prompt-builder/chat'){
  const body=await req.json();events.push({method:'POST',path,mock:true,backend:body.backend,model:body.model,policyAttached:body.messages?.[0]?.attachments?.[0]?.text?.length>1000,referenceCount:body.messages?.[0]?.attachments?.filter(a=>a.kind==='image').length??0});
  return Response.json({backend:body.backend,model:body.model,message:{content:`Brief Intent Summary:\nBlue mug photo\n\nFinal Prompt - Korean:\n부드러운 창가 빛 아래 하얀 탁자 위 파란 도자기 머그컵.\n\nFinal Prompt - English:\n${final}\n\nNotes:\nMPW_READY_EN`}});
 }
 throw Error('Unexpected MPW request');
});
session.defaultSession.protocol.handle('http',async req=>{
 const url=new URL(req.url);
 if(url.origin!==CONNECTED_ORIGIN)return new Response('Blocked',{status:403});
 events.push({method:req.method,path:url.pathname});
 const loginReply=await loginFixture(req);if(loginReply)return loginReply;
 const enhanced=await mpw(req);if(enhanced)return enhanced;
 if(req.method==='GET'&&['/api/models','/api/oauth/status','/api/grok/status'].includes(url.pathname))return net.fetch(req,{bypassCustomProtocolHandlers:true});
 if(req.method==='GET'&&url.pathname==='/api/agent/sessions')return Response.json({
  sessions:[{id:'qa-agent',title:'검증 에이전트',imageCount:0,compacted:false,webSearchEnabled:false,updatedAt:1,
   generationSettings:{provider:'oauth',model:'gpt-6-luna',quality:'medium',size:'1024x1024',format:'png',moderation:'auto',reasoningEffort:'none',webSearchEnabled:false,generationStrategy:'manual',variants:1,maxAutoVariants:1,parallelism:1}}],
  selectedSessionId:'qa-agent',turnsBySession:{'qa-agent':[]},imagesById:{},imageIdsBySession:{'qa-agent':[]},currentImageId:null,allowedTools:[],manifest:null,queueBySession:{'qa-agent':[]},runSummaryBySession:{'qa-agent':{status:'idle'}}});

 const file=connectedUiFile(req.url,join(root,'ui/dist'));
 if(file&&req.method==='GET'){try{return new Response(await readFile(file),{headers:{'Content-Type':connectedUiContentType(file)}});}catch{/* Fixture serves public assets. */}}
 // Model/credit/action requests never reach a real generation service.
 if(req.method==='POST'&&/^\/api\/(generate|edit|node\/generate|video|multimode|credit-fixture\/jobs|agent\/.*)/.test(url.pathname)){
  const body=await req.json().catch(()=>({}));events.push({path:url.pathname,mock:true,body});
  return Response.json({error:{code:'QA_STOP',message:'무료 검증: 생성 요청 전달 확인'}},{status:400});
 }
 const target=new URL(url.pathname+url.search,fixture);
 const headers={};for(const name of ['Content-Type','If-Match','X-Imggen2-Graph-Save-Id','X-Imggen2-Graph-Save-Reason','X-Imggen2-Tab-Id'])if(req.headers.has(name))headers[name]=req.headers.get(name);
 return fetch(target,{method:req.method,headers,body:['GET','HEAD'].includes(req.method)?undefined:await req.text(),signal:req.signal});
});
session.defaultSession.webRequest.onBeforeRequest((details,callback)=>{
 const u=new URL(details.url);callback({cancel:!['data:','blob:'].includes(u.protocol)&&u.origin!==CONNECTED_ORIGIN});
});
const win=new BrowserWindow({width:narrow?430:1440,height:940,title:'HeiTuz 변경 검증 · 무료 mock',webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
win.webContents.on('page-title-updated',e=>{e.preventDefault();win.setTitle('HeiTuz 변경 검증 · 무료 mock');});
await win.loadURL(CONNECTED_ORIGIN+'/#home');
if(!resume)await win.webContents.executeJavaScript(`localStorage.setItem('imggen2.locale','ko');localStorage.setItem('imggen2.onboardingDismissed','1');localStorage.setItem('imggen2.workSettingsSeen.v1','1');localStorage.setItem('imggen2.generationDefaults',JSON.stringify({provider:'oauth',prompt:''}));localStorage.setItem('imggen2.mpw.settings.v1',JSON.stringify({enabled:false,engine:'codex',models:{codex:'gpt-6-luna',claude:''}}));`);
if(!resume)win.webContents.reload();
win.show();
let captureIndex=0;
Menu.setApplicationMenu(Menu.buildFromTemplate([{label:'검증',submenu:[
 {label:'넓은 화면',accelerator:'CommandOrControl+Alt+1',click:()=>win.setSize(1440,940)},
 {label:'좁은 화면',accelerator:'CommandOrControl+Alt+2',click:()=>win.setSize(430,940)},
 {label:'현재 화면 저장',accelerator:'CommandOrControl+Alt+S',click:async()=>{await writeFile(join(out,`screen-${Date.now()}-${++captureIndex}.png`),(await win.webContents.capturePage()).toPNG());await receipt();}},
 {label:'검증 창 닫기',role:'quit'}
]}, {role:'editMenu'}]));
const suffix=narrow?'narrow':'desktop';
async function receipt(){
 if(win.isDestroyed())return;
 const layout=await win.webContents.executeJavaScript(`[...document.querySelectorAll('.app,.agent-workspace,.agent-workspace__body,.agent-chat,.agent-image')].map(el=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);return {className:el.className,x:r.x,y:r.y,width:r.width,height:r.height,grid:s.gridTemplateColumns,maxWidth:s.maxWidth,scrollWidth:el.scrollWidth}})`).catch(()=>[]);
 await writeFile(join(out,`${suffix}-${process.pid}-requests.json`),JSON.stringify({profile,pid:process.pid,events,layout},null,2));
}
win.webContents.on('did-navigate-in-page',()=>{void receipt();});
const timer=setInterval(()=>void receipt(),3000);timer.unref();
win.on('close',()=>{void receipt();});app.on('window-all-closed',()=>app.quit());
console.log(JSON.stringify({qaReady:true,pid:process.pid,profile,narrow}));

}
