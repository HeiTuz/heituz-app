import { useCallback, useRef, useState } from "react";
import { reopenPhoto } from "./editReopen";
import type { EditorPhoto, WorkItem } from "./firstFlow";

/** 내 작업 항목을 편집기로 다시 연다. 원본과 저장한 값을 되살리고, 안 되면 지금처럼 결과 사진으로 연다. */
export function useOpenWork(open: (photo: EditorPhoto) => unknown) {
  const latest = useRef(open);
  latest.current = open;
  const busy = useRef(false);
  const [opening, setOpening] = useState(false);
  const openWork = useCallback((item: WorkItem) => {
    if (busy.current) return;
    busy.current = true;
    setOpening(true);
    reopenPhoto(item).catch((): EditorPhoto => item)
      .then((photo) => { latest.current(photo); })
      .catch((error: unknown) => { console.warn("내 작업을 열지 못했어요", error); })
      .finally(() => { busy.current = false; setOpening(false); });
  }, []);
  return { openWork, opening };
}
