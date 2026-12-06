import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { isVideoUrl } from "../../lib/videoMedia";
import { ChevronLeftIcon, ChevronRightIcon, ImageIcon } from "./AgentIcons";
import { AgentResultActions } from "./AgentResultActions";
import { AgentResultThumb } from "./AgentResultThumb";
import { AgentSafeImage } from "./AgentSafeImage";
import { AgentVideoPreview } from "./AgentVideoPreview";
import { useAgentResultPaging } from "./useAgentResultPaging";
import type { AgentImageHandle } from "./agentTypes";

type Props = {
  /** The result on screen: the one the user is looking at. */
  image: AgentImageHandle | null;
  /** Every result of this conversation, oldest first. */
  images: AgentImageHandle[];
  /** The picture the assistant edits next. Looking at another result does not change it. */
  editTargetId: string | null;
  onView: (imageId: string) => void;
  onEditThis: (imageId: string) => void;
  /** The result on screen went to the trash. */
  onRemoved?: ((image: AgentImageHandle) => void) | undefined;
  /** The viewer's close button, when this is shown in a dialog instead of beside the conversation. */
  headerAction?: ReactNode;
  /** The viewer: the preview is leafed through by swiping and by previous/next buttons, and the header says where it stands. */
  paged?: boolean;
};

type PagerProps = { previousId: string | null; nextId: string | null; onView: (imageId: string) => void };

/**
 * Previous and next over the sides of the preview. At an end of the row the button on that side stays where it is,
 * switched off: taken away, it would drop the keyboard's focus out of the viewer in the middle of leafing.
 */
function StagePager({ previousId, nextId, onView }: PagerProps) {
  const { t } = useI18n();
  const step = (side: "previous" | "next", targetId: string | null, label: string, icon: ReactNode) => (
    <button type="button" className={`agent-stage__page agent-stage__page--${side}`} aria-disabled={targetId ? undefined : true} onClick={() => { if (targetId) onView(targetId); }} aria-label={label} title={label}>
      {icon}
    </button>
  );
  return (
    <>
      {step("previous", previousId, t("library.prev"), <ChevronLeftIcon size={20} />)}
      {step("next", nextId, t("library.next"), <ChevronRightIcon size={20} />)}
    </>
  );
}

/** What the preview shows: the result, a video with its own controls, or what will appear here before there is a result. */
function StagePreview({ image, video }: { image: AgentImageHandle | null; video: boolean }) {
  const { t } = useI18n();
  if (!image) {
    return (
      <div className="agent-stage__empty">
        <ImageIcon size={34} />
        <span>{t("agent.resultEmpty")}</span>
        <small>{t("agent.firstRun.savedNote")}</small>
      </div>
    );
  }
  return video
    ? <AgentVideoPreview key={image.id} image={image} />
    : <AgentSafeImage src={image.url} alt={image.prompt ?? t("agent.imageAlt")} fallbackClassName="agent-stage__empty" iconSize={34} />;
}

type FilmstripProps = Pick<Props, "images" | "editTargetId" | "onView"> & { viewedId: string | null; onKeyDown: ((event: KeyboardEvent<HTMLElement>) => void) | undefined };

/** The conversation's results in a row. The one on screen is kept in view as the look moves. */
function StageFilmstrip({ images, viewedId, editTargetId, onView, onKeyDown }: FilmstripProps) {
  const { t } = useI18n();
  const thumbRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    if (viewedId) thumbRefs.current[viewedId]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [viewedId]);

  return (
    <div className="agent-stage__filmstrip" aria-label={t("agent.results")} onKeyDown={onKeyDown}>
      {images.map((item) => (
        <AgentResultThumb
          key={item.id}
          ref={(node) => { thumbRefs.current[item.id] = node; }}
          image={item}
          selected={item.id === viewedId}
          editTarget={item.id === editTargetId}
          onSelect={onView}
        />
      ))}
    </div>
  );
}

/** A video's own controls and an open menu use the arrow keys themselves. */
const keepsArrowKeys = (target: EventTarget): boolean => target instanceof Element && target.closest("video, [role='menu']") !== null;

/**
 * The viewer is a dialog: when the result on screen changes and what had the focus went with it (the result was sent to
 * the trash from its menu), the focus is put back inside instead of falling to the page behind.
 */
function useFocusKeptInViewer(paged: boolean, shownId: string | null) {
  const sectionRef = useRef<HTMLElement>(null);
  const lastShown = useRef(shownId);
  useEffect(() => {
    if (lastShown.current === shownId) return;
    lastShown.current = shownId;
    const section = sectionRef.current;
    if (!paged || !section || section.contains(document.activeElement)) return;
    (section.querySelector<HTMLElement>("[data-modal-initial-focus]") ?? section.querySelector<HTMLElement>("button"))?.focus();
  }, [paged, shownId]);
  return sectionRef;
}

/** The result area: one large preview with the request that made it, what can be done with it, and the conversation's results. */
export function AgentStagePane({ image, images, editTargetId, onView, onEditThis, onRemoved, headerAction, paged = false }: Props) {
  const { t } = useI18n();
  const paging = useAgentResultPaging(images, image?.id ?? null, onView);
  const sectionRef = useFocusKeptInViewer(paged, image?.id ?? null);
  const video = image ? isVideoUrl(image.url) : false;
  const leafable = images.length > 1;
  // Beside the conversation the keys belong to the preview and the filmstrip. The viewer is all there is on screen, so
  // the keys leaf through it wherever the focus stands in it.
  const partKeys = paged ? undefined : paging.onKeyDown;
  const viewerKeys = paged ? (event: KeyboardEvent<HTMLElement>) => { if (!keepsArrowKeys(event.target)) paging.onKeyDown(event); } : undefined;

  return (
    <section ref={sectionRef} className={`agent-stage${paged ? " agent-stage--paged" : ""}`} aria-label={t("agent.resultPane")} onKeyDown={viewerKeys}>
      {headerAction ? (
        <header className="agent-stage__header">
          {paged && paging.position && leafable ? <span className="agent-stage__position" aria-live="polite">{paging.position.index + 1} / {paging.position.count}</span> : null}
          {headerAction}
        </header>
      ) : null}
      <div
        className="agent-stage__viewport"
        tabIndex={leafable ? 0 : undefined}
        // Opened as a viewer, the arrow keys leaf through the results at once.
        data-modal-initial-focus={paged && leafable ? "" : undefined}
        onKeyDown={partKeys}
        aria-label={leafable ? t("agent.results") : undefined}
        // A video's own controls are dragged sideways to seek, so a video is not swiped.
        {...(paged && !video ? paging.swipe : {})}
      >
        <StagePreview image={image} video={video} />
        {paged && leafable ? <StagePager previousId={paging.previousId} nextId={paging.nextId} onView={onView} /> : null}
      </div>
      {image ? (
        <>
          <p className="agent-stage__caption">{image.prompt ?? image.revisedPrompt ?? ""}</p>
          <AgentResultActions image={image} isEditTarget={image.id === editTargetId} onEditThis={onEditThis} onRemoved={onRemoved} />
        </>
      ) : null}
      {images.length > 0 ? <StageFilmstrip images={images} viewedId={image?.id ?? null} editTargetId={editTargetId} onView={onView} onKeyDown={partKeys} /> : null}
    </section>
  );
}
