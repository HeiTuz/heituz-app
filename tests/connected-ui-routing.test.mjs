import test from 'node:test';
import assert from 'node:assert/strict';
import {connectedUiFile,connectedUiContentType} from '../desktop/lib/connected-ui-routing.mjs';
test('latest UI files use existing origin while auth/provider/media requests retain real HTTP routes',()=>{
 const root='/tmp/own/ui/dist';assert.equal(connectedUiFile('http://127.0.0.1:47333/#create',root),root+'/index.html');assert.equal(connectedUiContentType(root+'/index.html'),'text/html; charset=utf-8');
 assert.equal(connectedUiFile('http://127.0.0.1:47333/assets/latest.js',root),root+'/assets/latest.js');
 for(const p of ['/api/oauth/status','/api/generate','/api/node/generate','/api/mpw/prepare','/generated/result.png'])assert.equal(connectedUiFile('http://127.0.0.1:47333'+p,root),null);
});
test('foreign origins and encoded traversal cannot read local credentials or external files',()=>{
 for(const value of ['https://example.com/','http://127.0.0.1:34338/','http://127.0.0.1:47333/assets/%2e%2e%2f%2e%2e%2fsecret'])assert.throws(()=>connectedUiFile(value,'/tmp/own/ui/dist'));
});

test('startup blocks actual official auth starts and all model/credit submissions but permits status reads', async()=>{
 const {isConnectedSideEffect}=await import('../desktop/lib/connected-ui-routing.mjs');
 for(const path of ['/api/auth/switch','/api/mpw/accounts/claude/login','/api/mpw/prepare','/api/prompt-builder/chat','/api/generate','/api/node/generate','/api/credit-fixture/jobs']) assert.equal(isConnectedSideEffect('POST',path),true,path);
 assert.equal(isConnectedSideEffect('GET','/api/mpw/status'),false);
 assert.equal(isConnectedSideEffect('GET','/api/auth/switch/session'),false);
 assert.equal(isConnectedSideEffect('POST','/api/sessions'),false);
});
