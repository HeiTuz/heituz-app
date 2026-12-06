import type { ReactNode } from "react";
import { useI18n } from "../../i18n";
import type { SettingsSection } from "../../types";

export type SettingsSectionBlockProps = {
  id: SettingsSection;
  children: ReactNode;
};

/** One section of the settings page: its title, then its rows. Its id is what the tabs and the scroll watcher find it by. */
export function SettingsSectionBlock({ id, children }: SettingsSectionBlockProps) {
  const { t } = useI18n();

  return (
    <section
      id={id}
      className="settings-section"
      aria-labelledby={`settings-section-${id}`}
    >
      <header className="settings-section__header">
        <h3 id={`settings-section-${id}`}>
          {t(`settings.sections.${id}.title`)}
        </h3>
      </header>
      <div className="settings-section__body">{children}</div>
    </section>
  );
}
