import { useEffect, useCallback, useRef, type ReactNode } from "react";
import { useAppStore } from "../store/useAppStore";
import { useAttentionItems } from "../lib/attentionItems";
import { useI18n } from "../i18n";
import { useIsMobile } from "../hooks/useIsMobile";
import { usePhoneNav } from "../hooks/usePhoneNav";
import { NavRailMoreButton, NavRailMoreSheet } from "./NavRailMoreSheet";
import type { UIMode } from "../types";
import { useSidebarCollapse } from "../hooks/useSidebarCollapse";
import { DesktopNav } from "./shell/DesktopNav";
import { MakingMark } from "./shell/MakingMark";
import { ATTENTION_ITEM, RAIL_ITEMS, type RailItem } from "./shell/railItems";
import { pressRailItem } from "./shell/railPress";

/* The desktop rail is shell/DesktopNav (the astryx SideNav). The phone's bottom tab bar is drawn here, with the same items and names. */

/* ── Component ── */

/** The mobile tab bar scrolls on its own: the active tab (and whatever takes focus) is brought into view. */
function useMobileReveal(uiMode: UIMode, settingsOpen: boolean) {
  const ref = useRef<HTMLElement>(null);
  const reveal = useCallback((button: HTMLElement | null) => {
    const nav = ref.current;
    if (!nav || !button) return;
    const navRect = nav.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    if (buttonRect.left < navRect.left) nav.scrollLeft -= navRect.left - buttonRect.left;
    else if (buttonRect.right > navRect.right) nav.scrollLeft += buttonRect.right - navRect.right;
  }, []);
  useEffect(() => {
    reveal(ref.current?.querySelector<HTMLElement>(".nav-rail__btn.is-active") ?? null);
  }, [uiMode, settingsOpen, reveal]);
  return { ref, reveal };
}

interface RailButtonProps {
  readonly item: RailItem;
  readonly active: boolean;
  /** How many requests wait on a check; shown on, and named by, the attention item only. */
  readonly attentionCount: number;
  readonly expanded: boolean;
  readonly onPress: () => void;
}

function RailButton({ item, active, attentionCount, expanded, onPress }: RailButtonProps) {
  const { t } = useI18n();
  const label = item.attentionAction ? t("nav.attentionCount", { n: attentionCount }) : t(item.labelKey);
  const making = useAppStore((state) => (item.id === "create" ? state.activeGenerations : 0));
  return (
    <button
      type="button"
      className={`nav-rail__btn${active ? " is-active" : ""}`}
      onClick={onPress}
      aria-label={label}
      aria-current={active && !item.attentionAction ? "page" : undefined}
      aria-expanded={item.attentionAction ? expanded : undefined}
      aria-controls={item.attentionAction ? "hold-center" : undefined}
    >
      <MakingMark count={making}><item.icon weight={active ? "bold" : "regular"} /></MakingMark>
      {item.attentionAction ? <span className="nav-rail__badge" aria-hidden="true">{attentionCount > 9 ? "9+" : attentionCount}</span> : null}
      <span className="nav-rail__label" aria-hidden="true">{t(item.labelKey)}</span>
    </button>
  );
}

interface PhoneNavProps {
  readonly items: readonly RailItem[];
  readonly attentionCount: number;
  /** A rail button for the item. With `defer` the item's own action is handed to it instead of running at once. */
  readonly renderItem: (item: RailItem, defer?: (run: () => void) => void) => ReactNode;
}

/** The phone bar: four screens, "More" (the sheet holds the rest) and settings, so settings is always one tap away. */
function PhoneNav({ items, attentionCount, renderItem }: PhoneNavProps) {
  const { t } = useI18n();
  const uiMode = useAppStore((s) => s.uiMode);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const { ref: mobileNavRef, reveal: revealMobileItem } = useMobileReveal(uiMode, settingsOpen);
  const phone = usePhoneNav(items, uiMode, settingsOpen);
  const moreRef = useRef<HTMLButtonElement>(null);
  // A row of the sheet closes it, and its own button goes with it. The row's action waits until the sheet is gone and focus is back on
  // "More" (a modal sheet keeps the bar out of reach while it is open), so a panel the row opens (the "needs a check" sheet) remembers
  // the bar button, not the row that is about to disappear.
  const queued = useRef<(() => void) | null>(null);
  const pickRow = (run: () => void) => { queued.current = run; phone.closeSheet(); };
  useEffect(() => {
    if (phone.sheetOpen || !queued.current) return;
    const run = queued.current;
    queued.current = null;
    moreRef.current?.focus();
    run();
  }, [phone.sheetOpen]);
  return (
    <>
      <nav ref={mobileNavRef} className="nav-rail nav-rail--mobile" aria-label={t("nav.ariaLabel")}
        onFocusCapture={(event) => {
          if (event.target instanceof HTMLElement) revealMobileItem(event.target.closest<HTMLElement>(".nav-rail__btn"));
        }}>
        {phone.primary.map((item) => renderItem(item))}
        <NavRailMoreButton buttonRef={moreRef} open={phone.sheetOpen} active={phone.moreActive} attentionCount={attentionCount} onPress={phone.toggleSheet} />
        {phone.settings.map((item) => renderItem(item))}
      </nav>
      {phone.sheetOpen ? (
        <NavRailMoreSheet onClose={phone.closeSheet}>{phone.more.map((item) => renderItem(item, pickRow))}</NavRailMoreSheet>
      ) : null}
    </>
  );
}

export function NavRail() {
  const uiMode = useAppStore((s) => s.uiMode);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const holdCenterOpen = useAppStore((s) => s.holdCenterOpen);
  const attentionCount = useAttentionItems().length;
  const isMobile = useIsMobile();
  const { collapsed, setCollapsed } = useSidebarCollapse();

  const isActive = (item: RailItem) => {
    if (item.attentionAction) return holdCenterOpen;
    if (item.settingsAction) return settingsOpen;
    return !settingsOpen && item.mode === uiMode;
  };

  const enabledItems = RAIL_ITEMS.filter((it) => it.enabled);
  const topItems = enabledItems.filter((it) => !it.bottom);
  // The "needs a check" item sits above settings, and only while something waits.
  const bottomItems = [...(attentionCount > 0 ? [ATTENTION_ITEM] : []), ...enabledItems.filter((it) => it.bottom)];
  const renderItem = (item: RailItem, defer?: (run: () => void) => void) => (
    <RailButton key={item.id} item={item} active={isActive(item)} attentionCount={attentionCount} expanded={holdCenterOpen}
      onPress={() => { const run = () => pressRailItem(item); if (defer) defer(run); else run(); }} />
  );

  if (isMobile) return <PhoneNav items={[...topItems, ...bottomItems]} attentionCount={attentionCount} renderItem={renderItem} />;

  return <DesktopNav collapsed={collapsed} onCollapse={setCollapsed} />;
}
