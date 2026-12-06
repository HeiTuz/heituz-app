import {useRef,useState} from 'react';
import {getStorageStatus,openGeneratedDir,type StorageStatus} from '../lib/api';
import type {Dispatch,SetStateAction} from 'react';
type Translate=(key:string)=>string;
/**
 * The action beside the generated-folder path. In the desktop app it opens the folder on this computer (the shell's own
 * answer, so "opened" is not claimed unless it happened). In a browser the server's folder is not the user's, so the button
 * copies the path instead and no open request is sent; a clipboard that is missing or refused is told as a failure.
 */
export function useGalleryFolderOpen(t:Translate,showToast:(text:string,error?:boolean)=>void,
  setStatus:Dispatch<SetStateAction<StorageStatus|null>>,status:StorageStatus|null=null,desktop=true) {
  const pending=useRef(false),[opening,setOpening]=useState(false);
  async function openFolder() {
    if(pending.current)return;
    pending.current=true;setOpening(true);
    try {
      await openGeneratedDir();showToast(t('toast.openGeneratedDirOpened'));
      try {setStatus(await getStorageStatus());}
      catch {setStatus(current=>current?{...current,state:'unknown'}:current);}
    }catch(error) {
      const code=(error as {code?:string}).code;
      const reason=code==='DIRECTORY_NOT_FOUND'?t('toast.openGeneratedDirMissing')
        :code==='DIRECTORY_ACCESS_DENIED'?t('toast.openGeneratedDirDenied')
          :code==='DIRECTORY_NOT_DIRECTORY'?t('toast.openGeneratedDirNotDirectory')
            :code==='DIRECTORY_OPEN_UNCONFIRMED'?t('toast.openGeneratedDirUnconfirmed')
              :t('toast.openGeneratedDirFailed');
      showToast(reason,true);
    }finally{pending.current=false;setOpening(false);}
  }
  async function copyPath() {
    if(pending.current)return;
    const label=(status?.generatedDirLabel??'').trim();
    pending.current=true;setOpening(true);
    try {
      if(!label||!navigator.clipboard?.writeText)throw new Error('no clipboard');
      await navigator.clipboard.writeText(label);
      showToast(t('toast.generatedDirCopied'));
    }catch{showToast(t('toast.generatedDirCopyFailed'),true);}
    finally{pending.current=false;setOpening(false);}
  }
  return {opening,openFolder:desktop?openFolder:copyPath};
}
