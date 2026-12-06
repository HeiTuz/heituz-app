import { useEffect, useMemo } from "react";
import "../styles/ui-settings.css";
import { AccountCreditsSection } from "./settings/AccountCreditsSection";
import { AboutSection } from "./settings/AboutSection";
import { DesktopSettingsSection } from "./settings/DesktopSettingsSection";
import { ExternalToolsSection } from "./settings/ExternalToolsSection";
import { SettingsGeneralRows, SettingsWorkspaceRows } from "./settings/SettingsAppRows";
import { SettingsProvidersRows } from "./settings/SettingsProvidersRows";
import { SettingsSectionBlock } from "./settings/SettingsSectionBlock";
import { SettingsTabBar } from "./settings/SettingsTabBar";
import { tabsFor } from "./settings/settingsTabs";
import { useSettingsScroll } from "./settings/useSettingsScroll";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { desktopBridge } from "../lib/desktopShell";
import { MenuIcon } from "./icons/MenuIcons";
import { ConnectedNextStep } from "./shell/ConnectedNextStep";
import { ContinueChip } from "./shell/ContinueChip";
import { settingsBackLabel } from "../i18n/uiFirstRun";
import { normalizeUIMode } from "../lib/uiMode";

export function SettingsWorkspace({ onOpenWorkSettings }: { onOpenWorkSettings: () => void }) {
  const { t, locale } = useI18n();
  const backLabel = settingsBackLabel(locale, normalizeUIMode(useAppStore((s) => s.uiMode)));
  const inDesktopShell = Boolean(desktopBridge()?.openSettings);
  const tabs = useMemo(() => tabsFor(inDesktopShell), [inDesktopShell]);
  const closeSettings = useAppStore((s) => s.closeSettings);
  const { contentRef, activeTab, goToTab } = useSettingsScroll(tabs);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // A dialog over the page (the work-defaults dialog, the readiness popup) has already taken the key (useModalFocus prevents it
      // on the document, before this window listener runs) and closes alone. A tab of the tab bar prevents Escape too (astryx TabList),
      // but it is not a dialog: the settings close from there.
      const fromTabs = event.target instanceof Element && event.target.closest(".settings-tabbar") !== null;
      if (event.key === "Escape" && (!event.defaultPrevented || fromTabs)) closeSettings();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeSettings]);

  return (
    <main className="settings-workspace" aria-labelledby="settings-title">
      <div className="settings-shell">
        <ContinueChip inline />
        <header className="settings-header">
          <div>
            <h2 id="settings-title">{t("settings.title")}</h2>
          </div>
          <button
            type="button"
            className="settings-close"
            onClick={closeSettings}
            aria-label={backLabel}
            title={backLabel}
          >
            <MenuIcon name="close" />
          </button>
        </header>

        <div className="settings-layout">
          <div className="settings-tabbar-slot">
            <SettingsTabBar tabs={tabs} active={activeTab} onGo={goToTab} />
          </div>

          <section ref={contentRef} className="settings-content" aria-label={t("settings.contentAria")}>
            <SettingsSectionBlock id="account">
              <ConnectedNextStep />
              <AccountCreditsSection />
            </SettingsSectionBlock>

            <SettingsSectionBlock id="providers">
              <SettingsProvidersRows onOpenWorkSettings={onOpenWorkSettings} />
            </SettingsSectionBlock>

            {inDesktopShell ? <ExternalToolsSection /> : null}

            <SettingsSectionBlock id="workspace">
              <SettingsWorkspaceRows />
            </SettingsSectionBlock>

            <SettingsSectionBlock id="general">
              <SettingsGeneralRows />
            </SettingsSectionBlock>

            {inDesktopShell ? (
              <SettingsSectionBlock id="desktop">
                <DesktopSettingsSection />
              </SettingsSectionBlock>
            ) : null}

            <SettingsSectionBlock id="about">
              <AboutSection />
            </SettingsSectionBlock>
          </section>
        </div>
      </div>
    </main>
  );
}
