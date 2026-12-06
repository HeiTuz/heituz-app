import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { editSessionText } from "../../i18n/uiEditSession";
import { runLeaveGuarded, setLeaveGuard } from "../../lib/leaveGuard";
import { retouchLeaveDecision } from "../../lib/retouch/applyGuard";
import { downloadResult } from "../../lib/resultMediaActions";
import { useAppStore } from "../../store/useAppStore";
import { useEditSession } from "../../store/storeEditSession";
import { CanvasRetouchPanel } from "../canvas-mode/retouch/CanvasRetouchPanel";
import { useCanvasRetouch } from "../canvas-mode/retouch/useCanvasRetouch";
import { useDiscardConfirm } from "../canvas-mode/useDiscardConfirm";
import { Button, StatusMark } from "../ui";
import { PageHeader } from "../shell/PageHeader";
import { ToolHeader } from "../shell/ToolHeader";
import { PhotoEditStage } from "./PhotoEditStage";
import { PhotoEditSegments } from "./PhotoEditSegments";
import { PhotoEditZoomBar, usePhotoEditZoom } from "./PhotoEditZoom";
import { usePhotoEditSource } from "./usePhotoEditSource";
import { usePhotoLabel } from "./usePhotoLabel";
import type { GenerateItem } from "../../types";

/**
 * The second step of the photo-edit screen: the chosen photo with the retouch panel beside it (below it on a phone). The panel
 * is the one the canvas uses and starts open; "apply" bakes every group at the photo's own resolution into a new canvas version.
 * Mount it only once a photo is chosen: the panel must be open from the first render (see `initialRequested`).
 */
export function PhotoEditEditor({ photo, onOther }: { photo: GenerateItem; onOther: () => void }) {
  const { t, locale } = useI18n();
  const labelOf = usePhotoLabel();
  const source = usePhotoEditSource(photo);
  const imageElementRef = useRef<HTMLImageElement>(null);
  const zoom = usePhotoEditZoom(imageElementRef);
  const showToast = useAppStore((state) => state.showToast);
  const openEdit = useEditSession((state) => state.open);
  const applyMergedCanvasImage = useAppStore((state) => state.applyMergedCanvasImage);
  const { ask: askDiscard, dialog: discardDialog } = useDiscardConfirm();
  const retouch = useCanvasRetouch({
    askDiscard, active: true, initialRequested: true, blocked: false, canvasZoom: 1,
    currentImage: source.photo, canvasDisplayImage: source.shown, imageElementRef,
    canvasSourceImageRef: source.sourceRef, lastMergedDataUrlRef: source.mergedRef,
    setCanvasSaveState: source.setSaveState, setCanvasVersionItem: source.setVersion,
    applyMergedCanvasImage, showToast, t,
  });
  // Latest retouch state, readable from the leave guard without a re-render.
  const latest = useRef({ neutral: retouch.neutral, applying: retouch.applying });
  latest.current = { neutral: retouch.neutral, applying: retouch.applying };
  // Leaving throws away what was not applied, so ask first; nothing to lose means no question.
  useEffect(() => setLeaveGuard(() => retouchLeaveDecision(latest.current, () => askDiscard("discardPhotoEdit"))), [askDiscard]);
  const leaveThen = (go: () => void) => () => void runLeaveGuarded(go);
  const busy = retouch.applying;
  const appliedImage = source.onVersion ? source.shown : null;
  // On a phone the retouch card is a bottom sheet that starts folded, so the photo keeps half the screen; the toggle unfolds it.
  const [sheetOpen, setSheetOpen] = useState(false);
  return (
    <div className="photo-edit-editor" data-photo-edit-step="editor" data-sheet={sheetOpen ? "open" : "closed"}>
      <PageHeader className="photo-edit-editor__page" titleId="photo-edit-title" title={t("nav.photoEdit")} />
      <ToolHeader
        className="photo-edit-editor__head"
        title={labelOf(photo)}
        toolsLabel={editSessionText(locale, "editToolsAria")}
        tools={<>
          <Button size="sm" data-photo-edit-focus disabled={busy} onClick={leaveThen(onOther)}>{t("photoEdit.otherPhoto")}</Button>
          <Button size="sm" disabled={busy} onClick={() => void openEdit(photo, { surface: "canvas", origin: "canvasTool" })}>{editSessionText(locale, "canvasTool")}</Button>
          {appliedImage ? <Button size="sm" disabled={busy} onClick={() => downloadResult(appliedImage)}>{t("photoEdit.downloadApplied")}</Button> : null}
          {source.onVersion ? <StatusMark tone="info" live="polite" className="photo-edit-editor__note" label={t("photoEdit.versionNote")} /> : null}
        </>}
        actions={<PhotoEditZoomBar zoom={zoom} />}
      />
      {source.shown ? <PhotoEditStage image={source.shown} original={photo} imageElementRef={imageElementRef} retouch={retouch} zoom={zoom} /> : null}
      <Button className="photo-edit-editor__sheet-toggle" aria-expanded={sheetOpen} onClick={() => setSheetOpen((open) => !open)}>{sheetOpen ? t("photoEdit.sheetClose") : t("photoEdit.sheetOpen")}</Button>
      <CanvasRetouchPanel retouch={retouch} hideClose sections={<PhotoEditSegments image={source.shown ?? photo} />} />
      {discardDialog}
    </div>
  );
}
