import { useI18n } from "../../i18n";

export interface ModelSelectNoticeProps {
  /** The ComfyUI line: its message, and the refresh that follows a failed read. */
  readonly comfy: { readonly message: string; readonly onRefresh?: () => void } | null;
}

/** The one status line under the selects: what the ComfyUI catalog is doing. */
export function ModelSelectNotice({ comfy }: ModelSelectNoticeProps) {
  const { t } = useI18n();
  if (!comfy) return null;
  return (
    <span className="gen-provider-model__catalog-state" role="status">
      <span>{comfy.message}</span>
      {comfy.onRefresh ? <button type="button" className="image-model-select__retry" onClick={comfy.onRefresh}>{t("comfy.display.refresh")}</button> : null}
    </span>
  );
}
