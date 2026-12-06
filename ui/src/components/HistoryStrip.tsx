import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { openLibrary } from "../lib/navigate";
import { handleHorizontalWheel } from "../lib/horizontalWheel";
import { isVideoItem, isVideoUrl } from "../lib/videoMedia";
import { buildVideoDragPayload } from "../lib/videoContinuity";
import {
  getGalleryItemKey,
  isGalleryVisibleItem,
  uniqueGalleryItems,
} from "../lib/galleryNavigation";
import { VideoThumbPlaceholder } from "./VideoThumbPlaceholder";
import { ResultChainOverlay, RESULT_ACTION_IDS } from "./result/ResultChainOverlay";
import { selectCreateVisibleImage } from "../store/createVisibleImage";
import { PhosphorIcon } from "./icons/PhosphorIcon";

function SkeletonThumb({ id }: { id: string }) {
  const { t } = useI18n();
  return (
    <div
      key={id}
      className="history-thumb history-thumb--skeleton"
      aria-label={t("common.generating")}
    />
  );
}

function CollectionSkeleton({ id, count }: { id: string; count: number }) {
  const { t } = useI18n();
  const slots = Math.min(count, 4);
  return (
    <div
      key={`coll-${id}`}
      className="history-thumb history-thumb--collection-skeleton"
      aria-label={t("history.generatingCollection", { count })}
    >
      {Array.from({ length: slots }, (_, i) => (
        <div key={i} className="collection-mini collection-mini--skeleton" />
      ))}
    </div>
  );
}

function CollectionThumb({
  sequenceId,
  images,
}: {
  sequenceId: string;
  images: Array<{ url?: string; image: string; thumb?: string }>;
}) {
  const showHistorySequence = useAppStore((s) => s.showHistorySequence);
  const previewId = useAppStore((s) => s.multimodePreviewFlightId);
  const active = previewId === `history:${sequenceId}`;
  const slots = images.slice(0, 4);
  const { t } = useI18n();
  return (
    <button
      type="button"
      className={`history-thumb history-thumb--collection${active ? " active" : ""}`}
      onClick={() => showHistorySequence(sequenceId)}
      aria-label={t("common.imageCollection", { n: images.length })}
    >
      {slots.map((img, i) => {
        const isVid = !img.thumb && (isVideoUrl(img.url) || isVideoUrl(img.image));
        return isVid ? (
          <VideoThumbPlaceholder key={i} className="collection-mini" />
        ) : (
          <img
            key={i}
            className="collection-mini"
            src={img.thumb || img.url || img.image}
            alt=""
            loading="lazy"
            decoding="async"
          />
        );
      })}
    </button>
  );
}

function useLazyHistoryThumbs(root: HTMLDivElement | null) {
  const observerRef = useRef<IntersectionObserver | null>(null);
  const nodesRef = useRef(new Map<string, HTMLElement>());
  const [visibleKeys, setVisibleKeys] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!root || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const entered = entries.filter((entry) => entry.isIntersecting);
      if (entered.length === 0) return;
      setVisibleKeys((current) => {
        const next = new Set(current);
        for (const entry of entered) {
          const key = (entry.target as HTMLElement).dataset.historyLazyKey;
          if (key) next.add(key);
        }
        return next;
      });
    }, { root, rootMargin: "0px 200% 0px 200%" });
    observerRef.current = observer;
    for (const node of nodesRef.current.values()) observer.observe(node);
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [root]);

  const register = useCallback((key: string, node: HTMLElement | null) => {
    const previous = nodesRef.current.get(key);
    if (previous && previous !== node) observerRef.current?.unobserve(previous);
    if (node) {
      nodesRef.current.set(key, node);
      observerRef.current?.observe(node);
    } else {
      nodesRef.current.delete(key);
    }
  }, []);

  return { visibleKeys, register, supported: typeof IntersectionObserver !== "undefined" };
}

/** `createScreen`: the strip under the create screen follows only the result that screen shows, not a restored `currentImage`. */
export function HistoryStrip({ createScreen = false }: { createScreen?: boolean } = {}) {
  const history = useAppStore((s) => s.history);
  const currentImage = useAppStore((s) => (createScreen ? selectCreateVisibleImage(s) : s.currentImage));
  const historyStripLayout = useAppStore((s) => s.historyStripLayout);
  const selectHistory = useAppStore((s) => s.selectHistory);
  const inFlight = useAppStore((s) => s.inFlight);
  const multimodeSequences = useAppStore((s) => s.multimodeSequences);
  const thumbRefs = useRef<Record<string, HTMLElement | null>>({});
  const [stripElement, setStripElement] = useState<HTMLDivElement | null>(null);
  const lazyThumbs = useLazyHistoryThumbs(stripElement);
  const { t } = useI18n();
  const activeKey = currentImage ? getGalleryItemKey(currentImage) : null;
  const visibleHistory = useMemo(() => {
    return uniqueGalleryItems(history.filter(isGalleryVisibleItem));
  }, [history]);

  const skeletonCards = useMemo(() => {
    const cards: Array<{ type: "skeleton" | "collection-skeleton"; id: string; count: number }> = [];
    for (const flight of inFlight) {
      const seq = multimodeSequences[flight.id];
      if (flight.kind === "multimode" && seq) {
        cards.push({ type: "collection-skeleton", id: flight.id, count: seq.requested });
        for (let i = 0; i < seq.requested; i++) {
          if (!seq.images[i]) {
            cards.push({ type: "skeleton", id: `${flight.id}_${i}`, count: 1 });
          }
        }
      } else {
        cards.push({ type: "skeleton", id: flight.id, count: 1 });
      }
    }
    return cards;
  }, [inFlight, multimodeSequences]);

  const { completedSequences, sequenceFirstKeys } = useMemo(() => {
    const seqMap = new Map<string, typeof visibleHistory>();
    const firstKeys = new Set<string>();
    for (const item of visibleHistory) {
      if (item.sequenceId && (item.sequenceTotalRequested ?? 0) > 1) {
        if (!seqMap.has(item.sequenceId)) {
          firstKeys.add(getGalleryItemKey(item));
        }
        const arr = seqMap.get(item.sequenceId) || [];
        arr.push(item);
        seqMap.set(item.sequenceId, arr);
      }
    }
    return { completedSequences: seqMap, sequenceFirstKeys: firstKeys };
  }, [visibleHistory]);

  useEffect(() => {
    if (!activeKey) return;
    thumbRefs.current[activeKey]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeKey, visibleHistory]);

  const renderLazyThumb = (key: string, content: ReactNode) => {
    const shouldRender = lazyThumbs.supported ? lazyThumbs.visibleKeys.has(key) : true;
    return (
      <div
        key={key}
        ref={(node) => {
          thumbRefs.current[key] = node;
          lazyThumbs.register(key, node);
        }}
        className="history-thumb"
        data-history-lazy-key={key}
        aria-hidden={shouldRender ? undefined : true}
        style={{ padding: 0, overflow: "hidden" }}
      >
        {shouldRender ? content : null}
      </div>
    );
  };

  return (
    <div
      ref={setStripElement}
      className={`history-strip${
        historyStripLayout === "horizontal" ? " history-strip--horizontal" : ""
      }${historyStripLayout === "sidebar" ? " history-strip--sidebar" : ""
      }`}
      onWheel={handleHorizontalWheel}
      data-layout={historyStripLayout}
    >
      <button
        type="button"
        className="history-thumb history-thumb--add"
        onClick={() => openLibrary("results")}
        aria-label={t("history.openGalleryAria")}
        title={t("history.openGalleryTitle")}
      >
        <PhosphorIcon name="squares-four" size={18} />
      </button>
      {/* The create screen already shows these four commands in its result actions row; the other mounts (App strip, node sidebar) keep them here. */}
      {!createScreen && currentImage ? <ResultChainOverlay item={currentImage} className="history-strip__chain" only={RESULT_ACTION_IDS} /> : null}
      {skeletonCards.map((card) =>
        card.type === "collection-skeleton" ? (
          <CollectionSkeleton key={`coll-${card.id}`} id={card.id} count={card.count} />
        ) : (
          <SkeletonThumb key={card.id} id={card.id} />
        ),
      )}
      {visibleHistory.map((item, historyIndex) => {
        const key = getGalleryItemKey(item);
        const active = activeKey === key;
        const itemLabel = item.prompt?.trim().slice(0, 80) || String(historyIndex + 1);

        if (item.sequenceId && completedSequences.has(item.sequenceId) && sequenceFirstKeys.has(key)) {
          const seqImages = completedSequences.get(item.sequenceId)!;
          return [
            renderLazyThumb(`coll-${item.sequenceId}`, (
              <CollectionThumb sequenceId={item.sequenceId} images={seqImages} />
            )),
            ...seqImages.map((seqItem, sequenceIndex) => {
              const seqKey = getGalleryItemKey(seqItem);
              const seqActive = activeKey === seqKey;
              const seqLabel = seqItem.prompt?.trim().slice(0, 80) || String(sequenceIndex + 1);
              if (isVideoItem(seqItem)) {
                return renderLazyThumb(seqKey, (
                  <button
                    type="button"
                    className={`history-thumb history-thumb--selectable history-thumb--video history-thumb--fade-in${seqActive ? " active" : ""}`}
                    onClick={() => selectHistory(seqItem)}
                    aria-label={t("home.openRecentResult", { prompt: seqLabel })}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData("application/imggen2-ref", JSON.stringify(buildVideoDragPayload(seqItem)));
                      e.dataTransfer.effectAllowed = "copy";
                    }}
                  >
                    {seqItem.thumb ? (
                      <img src={seqItem.thumb} alt="" loading="lazy" decoding="async" draggable={false} />
                    ) : (
                      <VideoThumbPlaceholder />
                    )}
                    <span className="history-thumb__play-badge" aria-hidden="true">▶</span>
                  </button>
                ));
              }
              return renderLazyThumb(seqKey, (
                <button
                  type="button"
                  className={`history-thumb history-thumb--selectable history-thumb--fade-in${seqActive ? " active" : ""}`}
                  onClick={() => selectHistory(seqItem)}
                  aria-label={t("home.openRecentResult", { prompt: seqLabel })}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData("application/imggen2-ref", JSON.stringify({ image: seqItem.url || seqItem.image, filename: seqItem.filename }));
                    e.dataTransfer.effectAllowed = "copy";
                  }}
                >
                  <img
                    src={seqItem.thumb || seqItem.url || seqItem.image}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                  />
                </button>
              ));
            }),
          ];
        }

        if (item.sequenceId && completedSequences.has(item.sequenceId) && !sequenceFirstKeys.has(key)) {
          return null;
        }

        if (isVideoItem(item)) {
          return renderLazyThumb(key, (
            <button
              type="button"
              className={`history-thumb history-thumb--selectable history-thumb--video${active ? " active" : ""}`}
              onClick={() => selectHistory(item)}
              aria-label={t("home.openRecentResult", { prompt: itemLabel })}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData("application/imggen2-ref", JSON.stringify(buildVideoDragPayload(item)));
                e.dataTransfer.effectAllowed = "copy";
              }}
            >
              {item.thumb ? (
                <img src={item.thumb} alt="" loading="lazy" decoding="async" draggable={false} />
              ) : (
                <VideoThumbPlaceholder />
              )}
              <span className="history-thumb__play-badge" aria-hidden="true">▶</span>
            </button>
          ));
        }
        return renderLazyThumb(key, (
          <button
            type="button"
            className={`history-thumb history-thumb--selectable${active ? " active" : ""}`}
            onClick={() => selectHistory(item)}
            aria-label={t("home.openRecentResult", { prompt: itemLabel })}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData("application/imggen2-ref", JSON.stringify({ image: item.url || item.image, filename: item.filename }));
              e.dataTransfer.effectAllowed = "copy";
            }}
          >
            <img
              src={item.thumb || item.url || item.image}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
            />
          </button>
        ));
      })}
    </div>
  );
}
