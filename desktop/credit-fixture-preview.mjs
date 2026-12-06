import { app, BrowserWindow, session } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { verifyCreditFixtureRestart } from './lib/credit-fixture-restart-verification.mjs';
import { verifyCreditFixtureWindow } from './lib/credit-fixture-verification.mjs';
import { verifyCreditFixturePricing } from './lib/credit-fixture-pricing-verification.mjs';
const pricing=process.env.IMGGEN2_VERIFY_CREDIT_PRICING==='1';
const root=join(dirname(fileURLToPath(import.meta.url)),'..');
const port=Number(process.env.IMGGEN2_CREDIT_FIXTURE_PORT??(process.env.IMGGEN2_CREDIT_FIXTURE_PROFILE==='test-budget'?34337:34335));
if(process.env.IMGGEN2_CREDIT_FIXTURE!=='1'||process.env.NODE_ENV!=='development'||![34335,34336,34337].includes(port)) throw Error('Explicit local credit fixture required');
if(port===34337&&process.env.IMGGEN2_CREDIT_FIXTURE_PROFILE!=='test-budget')throw Error('Isolated test budget profile required');
const recovery=process.env.IMGGEN2_VERIFY_CREDIT_RECOVERY;
const restartProfile=process.env.IMGGEN2_CREDIT_RESTART_PROFILE;
if(recovery&&(!['prepare','resume'].includes(recovery)||!restartProfile?.startsWith('/tmp/imggen2-credit-restart-')))throw Error('Temporary restart profile required');
const profile=restartProfile&&recovery ? restartProfile : (process.env.IMGGEN2_VERIFY_CREDIT_UI==='1'||pricing) ? mkdtempSync(join(tmpdir(),'imggen2-credit-native-')) : join(root,'.credit-fixture-desktop',String(port));
mkdirSync(profile,{recursive:true});app.setName('HeiTuz Credit Fixture');app.setPath('userData',profile);
app.commandLine.appendSwitch('disable-background-networking');
if(!app.requestSingleInstanceLock())app.quit();
else void boot();
async function boot() {
  await app.whenReady();
  const origin=`http://127.0.0.1:${port}`;
  const health=await(await fetch(origin+'/api/health')).json();
  if(health.creditFixture!==true||health.root!==root) throw Error('Owned fixture server required');
  const requests=[];
  session.defaultSession.webRequest.onBeforeRequest((details,callback)=>{
    const url=new URL(details.url), allowed=['data:','blob:'].includes(url.protocol)||url.origin===origin;
    if(url.origin===origin)requests.push({method:details.method,path:url.pathname});
    callback({cancel:!allowed});
  });
  const win=new BrowserWindow({width:1440,height:1000,title:'고객 생성 흐름 · 로컬 시험',webPreferences:{contextIsolation:true,sandbox:true}});
  win.setMenu(null);await win.loadURL(origin);win.show();
  if(process.env.IMGGEN2_VERIFY_CREDIT_UI==='1'||recovery||pricing) {
    try{if(recovery)await verifyCreditFixtureRestart(win,root,health,requests,recovery);
      else if(pricing)await verifyCreditFixturePricing(win,root,health,requests);
      else await verifyCreditFixtureWindow(win,root,health,requests,port);
      await session.defaultSession.cookies.flushStore();await session.defaultSession.flushStorageData();app.quit();}
    catch(error){console.error(String(error));process.exitCode=1;app.quit();}
  }
  app.on('window-all-closed',()=>app.quit());
}
