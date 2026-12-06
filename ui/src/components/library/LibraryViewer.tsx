import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import type { StripMove } from "./filmstrip";
import { MenuIcon } from "../icons/MenuIcons";

export interface ViewerMedia {
  readonly kind: "image" | "video";
  readonly src: string;
  readonly alt: string;
  readonly poster?: string;
}

interface LibraryViewerProps {
  readonly media: ViewerMedia | null;
  /** Shown instead of the picture when the list is empty. */
  readonly empty: ReactNode;
  readonly index: number;
  readonly count: number;
  readonly onMove: (move: StripMove) => void;
  readonly onKeyDown: (event: KeyboardEvent) => void;
  /** Controls laid over the picture's corner (the favourite star). */
  readonly overlay?: ReactNode;
  /** Makes the picture a button that opens a larger preview, named by `openLabel`. */
  readonly onOpen?: () => void;
  readonly openLabel?: string;
}

function Picture({ media, onOpen, label }: { media: ViewerMedia; onOpen?: () => void; label?: string }) {
  const { t } = useI18n();
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const retry = () => {
    setAttempt((current) => current + 1);
    setStatus("loading");
  };
  if (status === "error") {
    return (
      <div className="library-viewer__note" role="alert">
        <p>{t("library.mediaLoadFailed")}</p>
        <button type="button" onClick={retry}>{t("gallery.retry")}</button>
      </div>
    );
  }
  const key = `${media.src}:${attempt}`;
  if (media.kind === "video") {
    return <video key={key} className="library-viewer__media" src={media.src} poster={media.poster} controls playsInline
      preload="metadata" onLoadedData={() => setStatus("ready")} onError={() => setStatus("error")} />;
  }
  const image = <img key={key} className="library-viewer__media" src={media.src} alt={media.alt} decoding="async"
    fetchPriority="high" draggable={false} onLoad={() => setStatus("ready")} onError={() => setStatus("error")} />;
  return onOpen ? <button type="button" className="library-viewer__open" aria-label={label} onClick={onOpen}>{image}</button> : image;
}

/**
 * Whether the viewer may take the keyboard focus as it opens: only from nowhere or from the rail button that was used to get here.
 * Anything inside the library (a tab, a header switch, the search field) already has the user's place, and the tab that was
 * pressed hands its focus on by itself.
 */
function mayTakeFocus(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || active.closest(".nav-rail") !== null;
}

/**
 * The big picture of the library: the current item fitted into the stage, with previous and next beside it. It only shows;
 * every action on the item is in the information panel. Focusable, so the arrow keys page through the list and Esc goes back to
 * the grid (the header's grid switch does the same).
 */
export function LibraryViewer({ media, empty, index, count, onMove, onKeyDown, overlay, onOpen, openLabel }: LibraryViewerProps) {
  const { t } = useI18n();
  const stage = useRef<HTMLDivElement | null>(null);
  const hasItems = count > 0;
  useEffect(() => {
    if (hasItems && mayTakeFocus()) stage.current?.focus({ preventScroll: true });
  }, [hasItems]);
  if (!hasItems) return <div id="library-viewer" className="library-viewer library-viewer--empty">{empty}</div>;
  return (
    <div ref={stage} id="library-viewer" className="library-viewer" tabIndex={0} role="group" aria-label={t("library.stageAria")} onKeyDown={onKeyDown}>
      <div className="library-viewer__frame">
        {media ? <Picture key={media.src} media={media} onOpen={onOpen} label={openLabel} /> : <p className="library-viewer__note">{t("library.noPreview")}</p>}
        {overlay}
      </div>
      <button type="button" className="library-viewer__step library-viewer__step--prev" aria-label={t("library.prev")}
        disabled={index <= 0} onClick={() => onMove("prev")}><MenuIcon name="chevronLeft" /></button>
      <button type="button" className="library-viewer__step library-viewer__step--next" aria-label={t("library.next")}
        disabled={index >= count - 1} onClick={() => onMove("next")}><MenuIcon name="chevronRight" /></button>
    </div>
  );
}
