import type { ReactNode, Ref } from "react";
import { useI18n } from "../i18n";
import { Button, Sheet } from "./ui";
import { MenuIcon } from "./icons/MenuIcons";

export const NAV_MORE_SHEET_ID = "nav-more-sheet";

function IconMore({ active }: { readonly active: boolean }) {
  return <MenuIcon name="more" weight={active ? "bold" : "regular"} />;
}

interface NavRailMoreButtonProps {
  readonly open: boolean;
  /** The current screen is one of the sheet's rows. */
  readonly active: boolean;
  /** Requests waiting on a check; the badge and the name carry the count because that row is behind this button. */
  readonly attentionCount: number;
  readonly onPress: () => void;
  /** Lets the bar move focus here before a row of the sheet closes it. */
  readonly buttonRef?: Ref<HTMLButtonElement>;
}

/** The phone bar's fifth tab: opens the sheet of the destinations that have no tab of their own. */
export function NavRailMoreButton({ open, active, attentionCount, onPress, buttonRef }: NavRailMoreButtonProps) {
  const { t } = useI18n();
  const label = attentionCount > 0 ? `${t("nav.more")} · ${t("nav.attentionCount", { n: attentionCount })}` : t("nav.more");
  return (
    <button
      ref={buttonRef}
      type="button"
      className={`nav-rail__btn${active ? " is-active" : ""}`}
      onClick={onPress}
      aria-label={label}
      aria-current={active ? "true" : undefined}
      aria-haspopup="dialog"
      aria-expanded={open}
    >
      <IconMore active={active} />
      {attentionCount > 0 ? <span className="nav-rail__badge" aria-hidden="true">{attentionCount > 9 ? "9+" : attentionCount}</span> : null}
      <span className="nav-rail__label" aria-hidden="true">{t("nav.more")}</span>
    </button>
  );
}

interface NavRailMoreSheetProps {
  readonly onClose: () => void;
  /** One rail button per destination; they keep their own names, badges and current-page state. */
  readonly children: ReactNode;
}

/**
 * The phone bar's "More" sheet: a bottom sheet (`ui/Sheet`) over the page, with the rail's own buttons as its rows. It is a modal for the
 * keyboard and screen readers (Tab stays inside, Escape and a press outside close it). Mounted only while open, which the Sheet does itself.
 * The bar's "needs a check" row moves focus to the "More" button before it closes the sheet (the bar does that), so the sheet needs no focus
 * handling of its own.
 */
export function NavRailMoreSheet({ onClose, children }: NavRailMoreSheetProps) {
  const { t } = useI18n();
  return (
    <Sheet open onClose={() => onClose()} label={t("nav.more")} height="hug" padding={2} className="nav-more-sheet" data-testid={NAV_MORE_SHEET_ID}>
      {children}
      <Button size="lg" className="nav-more-sheet__close" onClick={onClose}>{t("common.close")}</Button>
    </Sheet>
  );
}
