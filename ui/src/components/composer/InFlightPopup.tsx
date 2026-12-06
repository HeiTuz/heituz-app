import { useLayoutEffect, useRef, type PointerEventHandler, type RefObject } from "react";
import { useI18n } from "../../i18n";
import { InFlightList } from "../InFlightList";
import { Popover } from "../ui";

type InFlightPopupProps = {
  anchorRef: RefObject<HTMLButtonElement | null>;
  panelId: string;
  focusOnOpen: boolean;
  onRequestClose: (restoreFocus: boolean) => void;
  onPointerEnter: PointerEventHandler<HTMLDivElement>;
  onPointerLeave: PointerEventHandler<HTMLDivElement>;
};

/**
 * The list of running jobs beside the badge that counts them. It is an astryx Popover in the top layer, anchored to the badge, to the right of it
 * and bottom-aligned (it used to place itself as a fixed-position portal and listen for Escape on the document). Astryx
 * places it, closes it on Escape or a press outside (Escape closes this one layer only) and hands focus back to the badge; the badge's pointer
 * hover keeps it open while the pointer is on it.
 */
export function InFlightPopup({ anchorRef, panelId, focusOnOpen, onRequestClose, onPointerEnter, onPointerLeave }: InFlightPopupProps) {
  const { t } = useI18n();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (focusOnOpen) headingRef.current?.focus();
  }, [focusOnOpen]);
  const titleId = `${panelId}-title`;
  const content = (
    <div className="inflight-popup" aria-labelledby={titleId} data-positioned="true" onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
      <header className="inflight-popup__header">
        <h2 ref={headingRef} id={titleId} tabIndex={-1}>{t("inflight.title")}</h2>
        <button type="button" className="inflight-popup__close" aria-label={t("common.close")} title={t("common.close")} onClick={() => onRequestClose(true)}>
          <span aria-hidden="true">×</span>
        </button>
      </header>
      <InFlightList variant="popup" panelId={panelId} />
      <footer className="inflight-popup__footer">{t("inflight.footerHint")}</footer>
    </div>
  );
  return (
    <Popover anchorRef={anchorRef as RefObject<HTMLElement>} isOpen onOpenChange={(open) => { if (!open) onRequestClose(false); }} content={content}
      label={t("inflight.title")} placement="end" alignment="end" isModal={false} hasAutoFocus={false} padding={0} />
  );
}
