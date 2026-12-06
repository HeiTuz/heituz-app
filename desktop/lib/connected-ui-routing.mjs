import {resolve,relative,extname} from 'node:path';
export const CONNECTED_ORIGIN='http://127.0.0.1:47333';
/** Serve only this checkout's built UI; API/media retain their original HTTP origin. */
export function connectedUiFile(value,uiDir){
 const url=new URL(value);
 if(url.origin!==CONNECTED_ORIGIN)throw Error('Connected development origin required');
 const path=decodeURIComponent(url.pathname);
 if(path.startsWith('/api/')||path.startsWith('/generated/'))return null;
 const file=resolve(uiDir,'.'+(path==='/'?'/index.html':path)),rel=relative(uiDir,file);
 if(rel==='..'||rel.startsWith('../')||rel.startsWith('..\\'))throw Error('Invalid UI path');
 return file;
}
export function connectedUiContentType(file){
 return ({'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
  '.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.woff2':'font/woff2'})[extname(file)]??'application/octet-stream';
}

/** Explicit submission endpoints blocked while the connected window verifies startup. */
export function isConnectedSideEffect(method,path){
 return method==='POST'&&/^\/api\/(?:generate|edit|node\/generate|runs|video|multimode|mpw\/(?:prepare|accounts\/claude\/login)|auth\/switch|prompt-builder\/chat|credit-fixture\/jobs)(?:\/|$)/.test(path);
}
