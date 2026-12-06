import { SideNav, SideNavItem, SideNavSection } from "../ui";
import { useI18n } from "../../i18n";
import { shellText } from "../../i18n/uiShell";
import { useAttentionItems } from "../../lib/attentionItems";
import { useAppStore } from "../../store/useAppStore";
import { AccountStrip } from "./AccountStrip";
import { MakingMark } from "./MakingMark";
import { pressRailItem } from "./railPress";
import { ATTENTION_ITEM, RAIL_ITEMS, RAIL_SECTION_TITLES, railLabel, type RailItem, type RailSection } from "./railItems";

export interface DesktopNavProps {
  /** The icon rail (true) or the open rail with its section titles (false). The shell owns it (`useSidebarCollapse`). */
  readonly collapsed: boolean;
  readonly onCollapse: (next: boolean) => void;
}

/** The screens of a section, in the order of the rail table. Items a build switches off are not drawn. */
function itemsOf(section: RailSection): RailItem[] {
  return RAIL_ITEMS.filter((item) => item.enabled && item.section === section);
}

/**
 * The desktop rail: the astryx SideNav through the app's `ui/SideNav` wrapper, icon-only by default. Home sits at the head, then the three
 * groups, then the bottom (a check that waits, the account, the balance for people who hold credits, settings). Every item keeps the role
 * `button` and the name of its label, and the `nav-rail*` classes stay for the specs and styles that name them.
 */
export function DesktopNav({ collapsed, onCollapse }: DesktopNavProps) {
  const { t, locale } = useI18n();
  const uiMode = useAppStore((s) => s.uiMode);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const activeGenerations = useAppStore((s) => s.activeGenerations);
  const attentionCount = useAttentionItems().length;

  const row = (item: RailItem) => {
    const selected = item.settingsAction ? settingsOpen : !settingsOpen && item.mode === uiMode;
    // The create item carries what is being made: a count over its icon while images are in flight (S5). It is drawn, not named:
    // the item keeps the name "Create" for the specs, the keyboard and the screen reader, and the form says the progress in words.
    const making = item.id === "create" ? activeGenerations : 0;
    return (
      <SideNavItem
        key={item.id}
        label={railLabel(t, item)}
        icon={<MakingMark count={making}><item.icon /></MakingMark>}
        selectedIcon={<MakingMark count={making}><item.icon weight="bold" /></MakingMark>}
        selected={selected}
        className="nav-rail__item"
        data-testid={`rail-${item.id}`}
        onClick={() => pressRailItem(item)}
      />
    );
  };
  const section = (id: Exclude<RailSection, "head">) => {
    const items = itemsOf(id);
    return items.length === 0 ? null : (
      <SideNavSection key={id} title={shellText(locale, RAIL_SECTION_TITLES[id])} className="nav-rail__section">
        {items.map(row)}
      </SideNavSection>
    );
  };
  const settingsItem = RAIL_ITEMS.find((item) => item.settingsAction);
  return (
    <SideNav
      label={t("nav.ariaLabel")}
      collapsed={collapsed}
      onCollapse={onCollapse}
      className="nav-rail"
      data-testid="desktop-nav"
    >
      <SideNavSection title={t("nav.home")} isTitleHidden className="nav-rail__section nav-rail__section--head">
        {itemsOf("head").map(row)}
      </SideNavSection>
      {section("create")}
      {section("refine")}
      {section("advanced")}
      <SideNavSection title={shellText(locale, "sectionBottom")} isTitleHidden className="nav-rail__section nav-rail__bottom">
        {attentionCount > 0 ? (
          <SideNavItem
            // The name carries the count (the specs and the screen reader find the same button as before); the count is also drawn on the icon.
            label={t("nav.attentionCount", { n: attentionCount })}
            icon={<MakingMark count={attentionCount}><ATTENTION_ITEM.icon /></MakingMark>}
            className="nav-rail__item nav-rail__attention"
            data-testid="rail-attention"
            onClick={() => pressRailItem(ATTENTION_ITEM)}
          />
        ) : null}
        <AccountStrip />
        {settingsItem ? row(settingsItem) : null}
      </SideNavSection>
    </SideNav>
  );
}
