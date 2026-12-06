import { useRef } from "react";
import { openEditorWithGuard } from "./openEditorGuard";
import { photoFromPath, type EditorPhoto, type FlowAction, type FlowState } from "./firstFlow";
import { discardPhotoInput } from "./photoInputLifetime";
import { useOpenWork } from "./useOpenWork";

/**
 * 편집기를 여는 길 모음. 경로로 여는 openEditor, 사진 입력을 직접 받는 openEditorPhoto, 내 작업 항목을 다시 여는 openWork,
 * 사진 고르기 시트에서 온 경로가 내 작업이면 다시 열기로 보내는 openEditorFrom.
 */
export function useEditorOpening(state: FlowState, dispatch: (action: FlowAction) => void, cancelAlbumOpen: () => void) {
  const busy = useRef(false);
  busy.current = Boolean(state.editor);
  const openEditorPhoto = (next: EditorPhoto) => openEditorWithGuard(
    busy, next, cancelAlbumOpen, (item) => dispatch({ type: "openEditor", photo: item }), discardPhotoInput,
  );
  const openEditor = (path: string, assetId?: string) => openEditorPhoto(photoFromPath(path, assetId));
  const { openWork, opening } = useOpenWork(openEditorPhoto);
  const openEditorFrom = (path: string, assetId?: string) => {
    const work = state.items.find((item) => item.path === path);
    if (work) openWork(work); else openEditor(path, assetId);
  };
  return { openEditorPhoto, openEditor, openWork, opening, openEditorFrom };
}
