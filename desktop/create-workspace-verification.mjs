import { app, BrowserWindow, session } from 'electron';
import { mkdtempSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const origin=process.env.IMGGEN2_CREATE_FIXTURE_ORIGIN, output=process.env.IMGGEN2_CREATE_FIXTURE_OUTPUT;
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin??'')||!output)throw Error('Owned fixture origin/output required');
app.setPath('userData',mkdtempSync('/tmp/imggen2-create-native-'));
app.commandLine.appendSwitch('disable-background-networking');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function wait(contents,expression) {
  for(let i=0;i<120;i++){if(await contents.executeJavaScript(expression))return;await pause(100);}
  throw Error('Entry wait timed out: '+expression);
}
void verify();
async function verify() {
  await app.whenReady();const requests=[];
  try {
    assert.equal((await(await fetch(origin+'/api/health')).json()).offlinePreview,true);
    session.defaultSession.webRequest.onBeforeRequest((details,callback)=>{
      if(details.url.startsWith(origin+'/'))requests.push({method:details.method,path:new URL(details.url).pathname});
      callback({cancel:!details.url.startsWith(origin+'/')&&details.url!=='about:blank'});
    });
    const win=new BrowserWindow({width:1440,height:1000,show:true,title:'HeiTuz — Create workspace mock verification',
      webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true}}),contents=win.webContents;
    await win.loadURL(origin+'/#create');
    await contents.executeJavaScript(`localStorage.setItem('imggen2.locale','ko');localStorage.setItem('imggen2.themeMode','light');localStorage.setItem('imggen2.onboardingDismissed','1');localStorage.setItem('imggen2.workSettingsSeen.v1','1');localStorage.setItem('imggen2.mpw.settings.v1',JSON.stringify({enabled:false,engine:'codex',models:{}}));`);
    contents.reload();await wait(contents,"!!document.querySelector('.create-workspace .composer__textarea') && !!document.querySelector('.create-workspace__stage .home-presets')");
    const view=await contents.executeJavaScript(`({url:location.href,inputs:!!document.querySelector('.create-workspace__inputs'),output:!!document.querySelector('.create-workspace__output'),presets:document.querySelectorAll('.home-preset').length,mpw:[...document.querySelectorAll('button')].some(b=>b.textContent.includes('MPW')),settings:[...document.querySelectorAll('button')].some(b=>b.getAttribute('aria-label')==='작업 기본 설정 열기')})`);
    assert.equal(view.inputs,true);assert.equal(view.output,true);assert.equal(view.mpw,true);assert.equal(view.settings,true);
    await writeFile(join(output,'electron-entry.png'),(await contents.capturePage()).toPNG());
    assert.ok(!requests.some(r=>r.method==='POST'&&/\/(generate|edit|mpw|keys|auth)\b/.test(r.path)));
    await writeFile(join(output,'electron-entry.json'),JSON.stringify({ok:true,electron:process.versions.electron,visible:win.isVisible(),view,requests,realProviderCalls:0,quit:'app.quit'},null,2));
  }catch(error){console.error(error.stack??String(error));process.exitCode=1;}finally{app.quit();}
}
