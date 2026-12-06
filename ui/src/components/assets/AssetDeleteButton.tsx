import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";

/** Deletes one asset after a second press, as the grid's tile does; the viewer has no tile to carry that button. */
export function AssetDeleteButton({ id }: { id: string }) {
  const { t } = useI18n();
  const deleteItem = useAppStore((s) => s.deleteAssetItem);
  const showToast = useAppStore((s) => s.showToast);
  const [armed, setArmed] = useState(false);
  useEffect(() => setArmed(false), [id]);
  const press = async () => {
    if (!armed) { setArmed(true); return; }
    if (!await deleteItem(id)) showToast(t("assets.actionFailed"), true);
    setArmed(false);
  };
  return (
    <button type="button" className={`assets-workspace__detail-delete${armed ? " is-danger" : ""}`} onClick={() => void press()}>
      {armed ? t("assets.confirmDelete") : t("assets.deleteAsset")}
    </button>
  );
}
