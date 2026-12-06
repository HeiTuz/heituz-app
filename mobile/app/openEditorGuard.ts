import type { EditorPhoto } from "./firstFlow";

export function openEditorWithGuard(
  busy: { current: boolean },
  photo: EditorPhoto,
  cancelAlbumOpen: () => void,
  dispatchOpen: (photo: EditorPhoto) => void,
  discard: (path: string) => void,
): boolean {
  cancelAlbumOpen();
  if (busy.current) {
    discard(photo.path);
    return false;
  }
  busy.current = true;
  dispatchOpen(photo);
  return true;
}
