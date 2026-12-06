import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { fetchAppVersion as fetchServerVersion } from "../../lib/aboutApi";
import { getStorageStatus, type StorageStatus } from "../../lib/api";
import { desktopBridge } from "../../lib/desktopShell";
import { useGalleryFolderOpen } from "../../hooks/useGalleryFolderOpen";
import { useAppStore } from "../../store/useAppStore";
import { AboutNotices } from "./AboutNotices";
import { AboutUpdateRow } from "./AboutUpdateRow";
import { Button } from "../ui";

function useAboutFacts() {
  const [serverVersion, setServerVersion] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [storage, setStorage] = useState<StorageStatus | null>(null);
  useEffect(() => {
    let alive = true;
    fetchServerVersion().then((v) => { if (alive) setServerVersion(v); }, () => {});
    desktopBridge()?.getInfo?.().then((info) => { if (alive) setAppVersion(info.appVersion); }, () => {});
    getStorageStatus().then((s) => { if (alive) setStorage(s); }, () => {});
    return () => { alive = false; };
  }, []);
  return { serverVersion, appVersion, storage, setStorage };
}

/** Settings > About: the version, the update state, where the image library lives, and the open-source notices. */
export function AboutSection() {
  const { t } = useI18n();
  const showToast = useAppStore((s) => s.showToast);
  const { serverVersion, appVersion, storage, setStorage } = useAboutFacts();
  // Same rule as the library's storage bar: the desktop app opens the folder, a browser only copies its path.
  const [desktop] = useState(() => desktopBridge() !== null);
  const { opening, openFolder } = useGalleryFolderOpen(t, showToast, setStorage, storage, desktop);
  const version = desktop ? appVersion : serverVersion;

  return (
    <>
      <article className="settings-row">
        <div className="settings-row__copy">
          <h4>{t(desktop ? "settings.about.appVersionTitle" : "settings.about.serverVersionTitle")}</h4>
          <p>{version ? t("settings.about.versionValue", { version }) : t("settings.about.versionUnknown")}</p>
        </div>
      </article>
      {desktop ? (
        <article className="settings-row">
          <div className="settings-row__copy">
            <h4>{t("settings.about.serverVersionTitle")}</h4>
            <p>{serverVersion ? t("settings.about.versionValue", { version: serverVersion }) : t("settings.about.versionUnknown")}</p>
          </div>
        </article>
      ) : null}
      <AboutUpdateRow />
      <article className="settings-row about-data-row">
        <div className="settings-row__copy">
          <h4 title={t("settings.about.dataFolderBody")}>{t("settings.about.dataFolderTitle")}</h4>
          <p className="about-data-path">{storage?.generatedDirLabel || t("settings.about.dataFolderUnknown")}</p>
        </div>
        <div className="settings-row__control">
          <Button variant="secondary" size="md" className="settings-btn" data-ui-inline disabled={opening} onClick={() => void openFolder()}>
            {t(desktop ? "settings.about.dataFolderOpen" : "settings.about.dataFolderCopyPath")}
          </Button>
        </div>
      </article>
      <AboutNotices />
    </>
  );
}

