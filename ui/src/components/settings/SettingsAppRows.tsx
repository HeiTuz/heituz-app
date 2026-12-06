import { HistoryStripLayoutToggle } from "../HistoryStripLayoutToggle";
import { LanguageToggle } from "../LanguageToggle";
import { ThemeToggle } from "../ThemeToggle";
import { LanSessionControls } from "../LanSignIn";
import { Select } from "../controls";
import { InfoTip } from "../ui";
import { WorkspaceProfileSettings } from "./WorkspaceProfileSettings";
import { KakaotalkSettings } from "./KakaotalkSettings";
import { useAppStore } from "../../store/useAppStore";
import type { GalleryScope } from "../../store/useAppStore";
import { useI18n } from "../../i18n";

/** The rows of the "workspace" section: the profile, the history strip layout and the gallery's default scope. */
export function SettingsWorkspaceRows() {
  const { t } = useI18n();
  const galleryDefaultScope = useAppStore((s) => s.galleryDefaultScope);
  const setGalleryDefaultScope = useAppStore((s) => s.setGalleryDefaultScope);

  return (
    <>
      <article className="settings-row">
        <div className="settings-row__copy">
          <h4>{t("workspace.sectionTitle")} <InfoTip label={t("workspace.sectionTitle")}>{t("workspace.sectionBody")}</InfoTip></h4>
        </div>
        <div className="settings-row__control">
          <WorkspaceProfileSettings />
        </div>
      </article>
      <article className="settings-row">
        <div className="settings-row__copy">
          <h4>{t("settings.appearance.historyStripLayoutTitle")} <InfoTip label={t("settings.appearance.historyStripLayoutTitle")}>{t("settings.appearance.historyStripLayoutBody")}</InfoTip></h4>
        </div>
        <div className="settings-row__control">
          <HistoryStripLayoutToggle />
        </div>
      </article>
      <article className="settings-row">
        <div className="settings-row__copy">
          <h4>{t("settings.gallery.defaultScopeTitle")} <InfoTip label={t("settings.gallery.defaultScopeTitle")}>{t("settings.gallery.defaultScopeBody")}</InfoTip></h4>
        </div>
        <div className="settings-row__control">
          <Select
            ariaLabel={t("settings.gallery.defaultScopeTitle")}
            value={galleryDefaultScope}
            onChange={(v) => setGalleryDefaultScope(v as GalleryScope)}
            items={[
              { value: "current-session", label: t("gallery.scope.current") },
              { value: "all", label: t("gallery.scope.all") },
            ]}
          />
        </div>
      </article>
    </>
  );
}

/** The rows of the "general" section: the LAN session, the chat bridge, the language and the theme. */
export function SettingsGeneralRows() {
  const { t } = useI18n();

  return (
    <>
      <LanSessionControls />
      <KakaotalkSettings />
      <article className="settings-row">
        <div className="settings-row__copy">
          <h4>{t("settings.language.title")} <InfoTip label={t("settings.language.title")}>{t("settings.language.body")}</InfoTip></h4>
        </div>
        <div className="settings-row__control">
          <LanguageToggle />
        </div>
      </article>
      <article className="settings-row">
        <div className="settings-row__copy">
          <h4>{t("settings.theme.title")} <InfoTip label={t("settings.theme.title")}>{t("settings.theme.body")}</InfoTip></h4>
        </div>
        <div className="settings-row__control">
          <ThemeToggle />
        </div>
      </article>
    </>
  );
}
