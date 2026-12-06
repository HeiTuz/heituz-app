import { useI18n } from "../../i18n";
import { openAccountSettings } from "../../lib/settingsFocus";

/**
 * The way from a "Connect needed" row to the account block of the settings. It is a button the user presses, not something the
 * list does when a row is picked: a native select fires its change event as the keyboard moves through it, and moving through a
 * list must not change the screen.
 */
export function ConnectAccountAction() {
  const { t } = useI18n();
  return (
    <button type="button" className="image-model-select__retry gen-provider-model__connect" onClick={() => openAccountSettings("connections")}>
      {t("home.connect.action")}
    </button>
  );
}
