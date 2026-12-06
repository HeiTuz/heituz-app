import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { useIsMobile } from "../../hooks/useIsMobile";
import { VideoThumbPlaceholder } from "../VideoThumbPlaceholder";
import { moveOfKey, stepIndex } from "./filmstrip";
import { useStripScroll } from "./useStripScroll";
import { MenuIcon } from "../icons/MenuIcons";

export interface FilmstripItem {
  readonly key: string;
  /** What a screen reader says for the thumbnail. */
  readonly label: string;
  readonly src: string | null;
  readonly video: boolean;
}

interface LibraryFilmstripProps {
  readonly count: number;
  readonly itemAt: (index: number) => FilmstripItem;
  readonly index: number;
  readonly onSelect: (index: number) => void;
  /** Called while the last item is in view, so the list can load older ones; the caller decides whether there are any. */
  readonly onReachEnd?: () => void;
  /** One more cell after the last thumbnail, the size of a thumbnail: the button that brings in older items. */
  readonly tail?: ReactNode;
  /** The viewer's arrow-key handler; the strip hands the focus on to the thumbnail the keys land on. */
  readonly onKeyDown: (event: KeyboardEvent) => void;
}

const SIZES = { wide: { thumb: 72, gap: 8 }, narrow: { thumb: 52, gap: 6 } } as const;

function Thumb({ item, selected, left, size, number, onSelect }: {
  item: FilmstripItem; selected: boolean; left: number; size: number; number: number; onSelect: () => void;
}) {
  const { t } = useI18n();
  return (
    <button type="button" role="option" aria-selected={selected} tabIndex={selected ? 0 : -1} data-strip-key={item.key}
      className={`library-strip__thumb${selected ? " is-current" : ""}`} style={{ left, width: size }} onClick={onSelect}
      aria-label={t("library.stripItem", { n: number, name: item.label })} title={item.label}>
      {item.src ? <img src={item.src} alt="" loading="lazy" decoding="async" draggable={false} />
        : item.video ? <VideoThumbPlaceholder className="library-strip__blank" /> : <span className="library-strip__blank" aria-hidden="true" />}
      {item.video ? <span className="library-strip__badge" aria-hidden="true"><MenuIcon name="play" /></span> : null}
    </button>
  );
}

/**
 * The thumbnail strip under the viewer: the whole current list in one row, the current item marked and kept in view. Only the
 * thumbnails near the visible part are drawn (and their images load lazily), so a list of thousands scrolls as lightly as ten.
 */
export function LibraryFilmstrip({ count, itemAt, index, onSelect, onReachEnd, tail, onKeyDown: handleKeys }: LibraryFilmstripProps) {
  const { t } = useI18n();
  const { thumb, gap } = SIZES[useIsMobile() ? "narrow" : "wide"];
  const pitch = thumb + gap;
  const { scrollRef, onScroll, range } = useStripScroll(count, index, pitch, gap);
  const refocus = useRef(false);

  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    scrollRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
  }, [index, scrollRef]);
  useEffect(() => {
    if (count > 0 && range.end >= count) onReachEnd?.();
  }, [count, range.end, onReachEnd]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const move = moveOfKey(event.key);
    if (move && stepIndex(index, count, move) !== index) refocus.current = true;
    handleKeys(event);
  };
  const drawn: number[] = [];
  for (let i = range.start; i < range.end; i += 1) drawn.push(i);
  if (index >= 0 && (index < range.start || index >= range.end)) drawn.push(index);

  return (
    <div className="library-strip" style={{ "--strip-thumb": `${thumb}px` } as CSSProperties}>
      <div className="library-strip__bar">
        <span className="library-strip__position" aria-live="polite">
          {count > 0 ? t("library.position", { n: index + 1, total: count }) : ""}
        </span>
      </div>
      <div ref={scrollRef} className="library-strip__scroll" role="listbox" aria-orientation="horizontal"
        aria-label={t("library.stripAria")} onScroll={onScroll} onKeyDown={onKeyDown}>
        <div className="library-strip__track" style={{ width: Math.max(0, (count + (tail ? 1 : 0)) * pitch - gap) }}>
          {drawn.map((i) => {
            const item = itemAt(i);
            return <Thumb key={item.key} item={item} selected={i === index} left={i * pitch} size={thumb} number={i + 1}
              onSelect={() => onSelect(i)} />;
          })}
          {tail && range.end >= count ? <div className="library-strip__tail" style={{ left: count * pitch, width: thumb }}>{tail}</div> : null}
        </div>
      </div>
    </div>
  );
}
