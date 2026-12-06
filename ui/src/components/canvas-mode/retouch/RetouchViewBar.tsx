import { useRef } from "react";
import { useI18n } from "../../../i18n";
import { retouchFaceText } from "../../../i18n/uiRetouchFace";
import { isAnsweredClick } from "./retouchCompare";
import type { RetouchController } from "./useCanvasRetouch";

/** The keys that press the original button like a click: a short press pins the original, a long one shows it while held. */
const isPressKey = (key: string) => key === " " || key === "Enter";

/** Before/after (click to keep the original on, hold to look at it) and the landmark overlay switch. */
export function RetouchViewBar({ retouch }: { retouch: RetouchController }) {
  const { t, locale } = useI18n();
  const { showOriginal, originalPinned, pressOriginal, releaseOriginal, activateOriginal, cancelOriginal, landmarks, setLandmarks, tab, detection } = retouch;
  /** When the last press was released: the click that follows a release is that press's, and only a click with none before it is new. */
  const releasedAt = useRef<number | null>(null);
  const release = (source: "pointer" | "key", at: number) => { releasedAt.current = at; releaseOriginal(source, at); };
  const canShowLandmarks = tab === "portrait" && Boolean(detection.result);
  return (
    <div className="canvas-retouch__viewbar" role="group" aria-label={t("canvas.retouch.viewToolsAria")}>
      <button type="button" className={`canvas-retouch__chip${showOriginal ? " canvas-retouch__chip--active" : ""}`}
        aria-pressed={originalPinned} aria-keyshortcuts="\\" aria-label={retouchFaceText(locale, "originalName")} title={retouchFaceText(locale, "originalHint")}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          pressOriginal("pointer", event.timeStamp);
        }}
        onPointerUp={(event) => release("pointer", event.timeStamp)} onPointerCancel={cancelOriginal}
        onKeyDown={(event) => {
          if (!isPressKey(event.key)) return;
          event.preventDefault();
          if (!event.repeat) pressOriginal("key", event.timeStamp);
        }}
        onKeyUp={(event) => { if (isPressKey(event.key)) release("key", event.timeStamp); }}
        onClick={(event) => { if (!isAnsweredClick(releasedAt.current, event.timeStamp)) activateOriginal(); }}
        onBlur={cancelOriginal}
      >{t("canvas.retouch.viewOriginalShort")}</button>
      <button type="button" className="canvas-retouch__chip" aria-pressed={landmarks} disabled={!canShowLandmarks}
        onClick={() => setLandmarks(!landmarks)}>{t("canvas.retouch.viewLandmarks")}</button>
    </div>
  );
}
