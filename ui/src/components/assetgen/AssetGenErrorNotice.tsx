import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";

/** Last generation failure; the settings hint is for real failures only, not for the "completion unknown" tracking warning. */
export function AssetGenErrorNotice() {
  const { t } = useI18n();
  const lastError = useAppStore((s) => s.assetGenLastError);
  const unconfirmed = useAppStore((s) => s.assetGenLastErrorUnconfirmed);
  const setLastError = useAppStore((s) => s.setAssetGenLastError);
  if (!lastError) return null;
  return (
    <div className="assetgen-error" role="alert">
      <div className="assetgen-error__text">
        <strong>{t("assetGen.errorTitle")}</strong>
        <span>{lastError}</span>
        {!unconfirmed && <span className="assetgen-error__hint">{t("assetGen.errorHint")}</span>}
      </div>
      <button type="button" className="assetgen-error__dismiss" onClick={() => setLastError(null)}>
        {t("assetGen.errorDismiss")}
      </button>
    </div>
  );
}
