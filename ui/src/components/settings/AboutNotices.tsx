import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { InfoTip } from "../ui";
import { AboutNoticeBody } from "./AboutNoticeBody";
import { fetchNotices, type AboutNotices as Notices } from "../../lib/aboutApi";

type Loaded = { state: "loading" } | { state: "failed" } | { state: "ready"; notices: Notices };

/** The open-source notices the server ships, one collapsible entry per `## ` section, shown as the file has them. */
export function AboutNotices() {
  const { t } = useI18n();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });

  useEffect(() => {
    let alive = true;
    fetchNotices().then(
      (notices) => { if (alive) setLoaded({ state: "ready", notices }); },
      () => { if (alive) setLoaded({ state: "failed" }); },
    );
    return () => { alive = false; };
  }, []);

  const empty = loaded.state === "ready" && loaded.notices.sections.length === 0;
  return (
    <article className="settings-row about-notices">
      <div className="settings-row__copy">
        <h4>{t("settings.about.noticesTitle")} <InfoTip label={t("settings.about.noticesTitle")}>{t("settings.about.noticesBody")}</InfoTip></h4>
      </div>
      {loaded.state === "loading" ? <p className="settings-row__microcopy" role="status">{t("settings.about.noticesLoading")}</p> : null}
      {loaded.state === "failed" ? <p className="settings-row__microcopy" role="alert">{t("settings.about.noticesFailed")}</p> : null}
      {empty ? <p className="settings-row__microcopy">{t("settings.about.noticesEmpty")}</p> : null}
      {loaded.state === "ready" && !empty ? (
        <div className="about-notices__list">
          {loaded.notices.sections.map((section) => (
            <details key={section.title} className="about-notices__item">
              <summary>{section.title}</summary>
              <AboutNoticeBody body={section.body} />
            </details>
          ))}
        </div>
      ) : null}
    </article>
  );
}

