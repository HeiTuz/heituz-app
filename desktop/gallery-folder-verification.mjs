import {app,BrowserWindow,session} from 'electron';
import {writeFile} from 'node:fs/promises';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const root=process.env.IMGGEN2_GALLERY_FIXTURE_ROOT,port=Number(process.env.IMGGEN2_GALLERY_FIXTURE_PORT),output=process.env.IMGGEN2_GALLERY_FIXTURE_OUTPUT;
if(!/^\/(?:private\/)?tmp\/imggen2-gallery-folder-[^/]+\/app$/.test(root??'')||!output||!Number.isInteger(port))throw Error('Owned folder fixture required');
app.setPath('userData',mkdtempSync('/tmp/imggen2-gallery-native-'));app.commandLine.appendSwitch('disable-background-networking');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function wait(c,expression) {
  for(let i=0;i<120;i++){if(await c.executeJavaScript(expression))return;await pause(100);}throw Error('Timed out: '+expression);
}
void boot();
async function boot(){
await app.whenReady();
try {
  const origin=`http://127.0.0.1:${port}`,health=await(await fetch(origin+'/api/health')).json();
  assert.equal(health.root,root);assert.equal(health.offlinePreview,true);const requests=[];
  session.defaultSession.webRequest.onBeforeRequest((detail,callback)=>{const url=new URL(detail.url);if(url.origin===origin)requests.push({method:detail.method,path:url.pathname});callback({cancel:!['data:','blob:'].includes(url.protocol)&&url.origin!==origin});});
  const win=new BrowserWindow({width:1440,height:1000,webPreferences:{sandbox:true,contextIsolation:true}});win.setMenu(null);
  await win.loadURL(origin+'/#create');const c=win.webContents;
  await c.executeJavaScript("localStorage.setItem('imggen2.locale','ko');localStorage.setItem('imggen2.onboardingDismissed','1');localStorage.setItem('imggen2.workSettingsSeen.v1','1')");
  await win.loadURL(origin+'/#create');
  await wait(c,"!!document.querySelector('.sidebar-history__gallery-button,.history-thumb--add')");
  await c.executeJavaScript("document.querySelector('.sidebar-history__gallery-button,.history-thumb--add').click()");
  await wait(c,"!!document.querySelector('.gallery__storage-button')");
  await c.executeJavaScript("document.querySelector('.gallery__storage-button').click();document.querySelector('.gallery__storage-button').click()");
  await wait(c,"document.querySelector('.gallery__storage-button')?.disabled===true");
  assert.equal((await(await fetch(origin+'/fixture/count')).json()).count,1);
  await writeFile(join(output,'pending.png'),(await c.capturePage()).toPNG());
  await wait(c,"document.body.innerText.includes('설정된 이미지 폴더에 접근할 수 없습니다.') && document.querySelector('.gallery__storage-button')?.disabled===false");
  await writeFile(join(output,'failed.png'),(await c.capturePage()).toPNG());
  await c.executeJavaScript("document.querySelector('.gallery__storage-button').click()");
  await wait(c,"document.body.innerText.includes('생성 이미지 폴더를 열었습니다.') && document.querySelector('.gallery__storage-button')?.disabled===false");
  assert.equal((await(await fetch(origin+'/fixture/count')).json()).count,2);
  assert.ok(!requests.some(r=>r.method==='POST'&&/\/(generate|edit|mpw|keys|auth)\b/.test(r.path)));
  await writeFile(join(output,'success.png'),(await c.capturePage()).toPNG());
  await writeFile(join(output,'result.json'),JSON.stringify({ok:true,electron:process.versions.electron,visible:win.isVisible(),sameTurnClicks:2,firstRequestCount:1,explicitRetryCount:1,requests,realProviderCalls:0,finderLaunches:0,osMouseVerified:false},null,2));
}catch(error){console.error(String(error));process.exitCode=1;}finally{app.quit();}

}
