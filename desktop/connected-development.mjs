import {app,BrowserWindow,session,net,shell} from 'electron';
import {installPopupPolicy} from './lib/window-open.mjs';
import {createClaudeAccountLogin,createClaudeAccountLoginHandler} from './lib/claude-account-login.mjs';
import {createInstalledClaudeEnhancer} from '../lib/mpw/installed-claude.js';
import {createConnectedMpwHandler} from './lib/connected-mpw.mjs';
import {connectedUiFile,connectedUiContentType,CONNECTED_ORIGIN,isConnectedSideEffect} from './lib/connected-ui-routing.mjs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
const root=fileURLToPath(new URL('..',import.meta.url)),origin=CONNECTED_ORIGIN;
const profile=join(root,'.connected-development-desktop'),output=join(root,'output/connected-development');
await mkdir(profile,{recursive:true});await mkdir(output,{recursive:true});
app.setName('HeiTuz Connected Development');app.setPath('userData',profile);app.commandLine.appendSwitch('disable-background-networking');
if(!app.requestSingleInstanceLock())app.quit();else void boot().catch(()=>{console.error('Connected development startup failed');app.exit(1);});
async function boot(){
 await app.whenReady();const requests=[];let verifying=true;
 installPopupPolicy({app,shell,getServerUrl:()=>origin});
 const accountLogin = createClaudeAccountLogin();
 const accountLoginHandler = createClaudeAccountLoginHandler(accountLogin);
 app.on('before-quit',()=>accountLogin.dispose());
 const mpw = createConnectedMpwHandler(request=>net.fetch(request,{bypassCustomProtocolHandlers:true}),undefined,createInstalledClaudeEnhancer());
 session.defaultSession.protocol.handle('http',async request=>{
  const loginReply = await accountLoginHandler(request);if(loginReply)return loginReply;
  const prepared = await mpw(request);if(prepared)return prepared;
  let file;try{file=connectedUiFile(request.url,join(root,'ui/dist'));}catch{return new Response('Forbidden',{status:403});}
  if(file&&['GET','HEAD'].includes(request.method)){try{return new Response(request.method==='HEAD'?null:await readFile(file),{headers:{'Content-Type':connectedUiContentType(file)}});}catch{/* Existing server serves missing public assets. */}}
  return net.fetch(request,{bypassCustomProtocolHandlers:true});
 });
 const health=await(await fetch(origin+'/api/health')).json();
 const auth=await(await fetch(origin+'/api/oauth/status')).json();
 if(health.ok!==true||health.creditFixture===true||health.offlinePreview===true||auth.status!=='ready'||auth.auth?.loggedIn!==true)throw Error('Connected existing backend required');
 session.defaultSession.webRequest.onBeforeRequest((d,cb)=>{
  const u=new URL(d.url),allowed=['data:','blob:'].includes(u.protocol)||(u.protocol==='http:'&&u.origin===origin);
  const generation=isConnectedSideEffect(d.method,u.pathname);
  if(verifying&&u.origin===origin)requests.push({method:d.method,path:u.pathname,blocked:verifying&&generation});
  cb({cancel:!allowed||(verifying&&generation)});
 });
 const win=new BrowserWindow({width:1440,height:1000,show:true,title:'HeiTuz 개발 · Codex 연결',webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}}),c=win.webContents;
 c.on('page-title-updated',event=>{event.preventDefault();win.setTitle('HeiTuz 개발 · Codex 연결');});
 await win.loadURL(origin+'/#create');
 await c.executeJavaScript(`(()=>{if(!localStorage.getItem('imggen2.generationDefaults'))localStorage.setItem('imggen2.generationDefaults',JSON.stringify({provider:'oauth'}));localStorage.setItem('imggen2.locale','ko');localStorage.setItem('imggen2.onboardingDismissed','1');localStorage.setItem('imggen2.workSettingsSeen.v1','1');})()`);
 await win.loadURL(origin+'/#create');
 for(let i=0;i<150;i++){if(await c.executeJavaScript(`!!document.querySelector('.create-workspace')&&document.body.innerText.includes('MPW')`))break;await new Promise(r=>setTimeout(r,100));}
 const connected=await c.executeJavaScript(`(async()=>{const a=await(await fetch('/api/oauth/status')).json(),h=await(await fetch('/api/health')).json();return {oauthStatus:a.status,loggedIn:a.auth?.loggedIn,backendPid:h.pid,mock:h.creditFixture===true,offline:h.offlinePreview===true,createWorkspace:!!document.querySelector('.create-workspace')}})()`);
 if(connected.oauthStatus!=='ready'||connected.loggedIn!==true||!connected.createWorkspace)throw Error('Development UI connection not verified');
 const generationPosts=requests.filter(r=>isConnectedSideEffect(r.method,r.path));
 if(generationPosts.length)throw Error('Unexpected generation during connection verification');
 await writeFile(join(output,'connection.json'),JSON.stringify({ok:true,...connected,frontendSource:join(root,'ui/dist'),frontend:origin,backend:origin,electronPid:process.pid,visible:win.isVisible(),title:win.getTitle(),generationPosts:0,creditReservations:0,requests},null,2));
 await writeFile(join(output,'create.png'),(await c.capturePage()).toPNG());
 verifying=false;win.setTitle('HeiTuz 개발 · Codex 연결');win.show();win.focus();console.log(JSON.stringify({ready:true,electronPid:process.pid,frontend:origin,backendPid:connected.backendPid}));
 app.on('window-all-closed',()=>app.quit());
}
