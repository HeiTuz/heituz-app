import type { DragEvent, MouseEvent } from "react";
import type { GenerateItem } from "../types";
import { isVideoItem } from "../lib/videoMedia";
import { buildVideoDragPayload } from "../lib/videoContinuity";
import { VideoThumbPlaceholder } from "./VideoThumbPlaceholder";
import { CheckIcon, FavoriteStarButton } from "./controls";
import { FavoriteStarIcon } from "./controls/FavoriteStarIcon";
import { ProvenanceChip } from "./ProvenanceChip";
import { buildProvenanceView } from "../lib/provenance";
import { getGalleryItemKey } from "../lib/galleryNavigation";
import { ResultChainOverlay } from "./result/ResultChainOverlay";
import { openResultByFilename } from "../store/openResult";
import { useRestoreFocus } from "./library/useRestoreFocus";
import { useTileGesture } from "./library/useTileGesture";
import { MenuIcon } from "./icons/MenuIcons";
import "../styles/ui-results.css";

type TranslateFn = (key: string, vars?: Record<string, string | number>) => string;

type GalleryImageTileProps = {
  item: GenerateItem;
  active: boolean;
  /** The user chose this tile (the default first tile is `active` but not `picked`): a phone marks it with a ring and a check. */
  picked?: boolean;
  itemRef: (node: HTMLElement | null) => void;
  /** One click: the thumbnail becomes the selected one. */
  onSelect: (item: GenerateItem) => void;
  /** Double click, Enter or a tap on a phone: the viewer opens on it. */
  onOpen: (item: GenerateItem) => void;
  /** The viewer just gave way to the grid: take the keyboard focus back, then say so. */
  restoreFocus?: boolean;
  onFocusRestored?: () => void;
  onDelete: (item: GenerateItem, event: MouseEvent<HTMLButtonElement>) => void;
  onToggleFavorite?: (item: GenerateItem) => void | Promise<void>;
  favoriteBusy?: boolean;
  /** The words of the "edited versions" chip ("2 edited"); left out for a result with none. */
  editedLabel?: string | null;
  /** Select mode: the tile toggles instead of opening, and shows an empty or a checked box. */
  select?: {
    readonly active: boolean; readonly checked: boolean; readonly selectable: boolean; readonly onToggle: () => void;
    /** A Ctrl, Cmd or Shift click while not selecting: starts selecting with this tile (and the one that was up) picked. */
    readonly onModifierClick?: () => void;
  };
  t: TranslateFn;
};

const noop = (): void => undefined;

export function GalleryImageTile({ item, active, picked = false, itemRef, onSelect, onOpen, restoreFocus = false, onFocusRestored, onDelete, onToggleFavorite, favoriteBusy = false, editedLabel = null, select, t }: GalleryImageTileProps) {
  const gesture = useTileGesture(() => onSelect(item), () => onOpen(item));
  const selecting = select?.active === true;
  const checked = selecting && select.checked;
  // While selecting, a click (or Enter, or Space) only toggles; the open and long-press gestures stand down.
  const gestureProps = selecting
    ? { ...gesture, onPointerDown: noop, onPointerMove: noop, onPointerUp: noop, onPointerCancel: noop, onDoubleClick: noop, onKeyDown: noop,
        onClick: () => { if (select.selectable) select.onToggle(); } }
    : { ...gesture, onClick: (event: MouseEvent) => {
      if (select?.selectable && select.onModifierClick && (event.ctrlKey || event.metaKey || event.shiftKey)) { select.onModifierClick(); return; }
      gesture.onClick(event);
    } };
  const tileRef = useRestoreFocus<HTMLButtonElement>(restoreFocus, onFocusRestored);
  const onDragStart = (event: DragEvent<HTMLButtonElement>) => {
    gesture.onDragStart(event);
    if (event.defaultPrevented) return;
    event.dataTransfer.setData("application/imggen2-ref", JSON.stringify(isVideoItem(item) ? buildVideoDragPayload(item) : { image: item.url || item.image, filename: item.filename }));
    event.dataTransfer.effectAllowed = "copy";
  };

  return (
    <div
      ref={itemRef}
      data-library-key={getGalleryItemKey(item)}
      className={`gallery__tile-wrap${active ? " gallery__tile-wrap--active" : ""}${item.isFavorite ? " gallery__tile-wrap--favorite" : ""}${selecting ? " gallery__tile-wrap--selecting" : ""}${checked ? " gallery__tile-wrap--checked" : ""}`}
    >
      <button
        ref={tileRef}
        type="button"
        className={`gallery__tile${active ? " gallery__tile--active" : ""}${picked ? " gallery__tile--picked" : ""}`}
        {...gestureProps}
        aria-pressed={selecting && select.selectable ? checked : undefined}
        title={item.prompt ?? ""}
        draggable
        onDragStart={onDragStart}
      >
        {isVideoItem(item) ? (
          <div className="gallery__tile-video-wrap">
            {item.thumb ? (
              <img
                src={item.thumb}
                alt={item.prompt ?? t("gallery.imageAltFallback")}
                loading="lazy"
                decoding="async"
                className="gallery__tile-video"
              />
            ) : (
              <VideoThumbPlaceholder className="gallery__tile-video" />
            )}
            <span className="gallery__play-badge" aria-hidden="true"><MenuIcon name="play" /></span>
          </div>
        ) : (
          <img
            src={item.thumb || item.image}
            alt={item.prompt ?? t("gallery.imageAltFallback")}
            loading="lazy"
            decoding="async"
          />
        )}
        {selecting && select.selectable ? <span className={`library-tile-mark${checked ? " is-checked" : ""}`} aria-hidden="true">{checked ? <CheckIcon /> : null}</span> : null}
        {picked && !selecting ? <span className="library-tile-check" aria-hidden="true"><CheckIcon /></span> : null}
        {item.isFavorite ? <span className="library-tile-favorite" aria-hidden="true"><FavoriteStarIcon filled /></span> : null}
        {item.prompt && (
          <div className="gallery__caption">
            <span className="gallery__caption-text">{item.prompt}</span>
          </div>
        )}
      </button>
      {/* Chaining overlay — always in DOM for keyboard access; CSS controls visibility */}
      <ResultChainOverlay item={item} />
      {item.filename && onToggleFavorite && (
        <FavoriteStarButton
          variant="gallery"
          active={Boolean(item.isFavorite)}
          busy={favoriteBusy}
          label={item.isFavorite ? t("gallery.unfavoriteAria") : t("gallery.favoriteAria")}
          onToggle={() => onToggleFavorite(item)}
        />
      )}
      {item.filename && (
        <button
          type="button"
          className="gallery__delete"
          onClick={(event) => onDelete(item, event)}
          title={t("gallery.deleteTitle")}
          aria-label={t("gallery.deleteAria")}
        >
          <MenuIcon name="trash" />
        </button>
      )}
      <ProvenanceChip view={buildProvenanceView(item)} />
      {editedLabel ? <span className="gallery__edited-chip">{editedLabel}</span> : null}
      {item.parentResultFilename ? (
        <span className="gallery__parent-slot">
          <button type="button" className="gallery__parent" onClick={() => openResultByFilename(item.parentResultFilename!)}>{t("chain.parent")}</button>
        </span>
      ) : null}
    </div>
  );
}
