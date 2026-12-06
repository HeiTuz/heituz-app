import { useI18n } from "../../../i18n";
import { IconButton } from "../../ui";
import { RetouchIcon } from "./RetouchIcons";
import type { RetouchController } from "./useCanvasRetouch";

/** Sits in the canvas toolbar row; the panel itself is rendered by the workspace. Named "retouch" (the editor's own canvas tools are the other buttons of the row). */
export function RetouchToolbarButton({ retouch, disabled }: { retouch: RetouchController; disabled?: boolean }) {
  const { t } = useI18n();
  const label = retouch.blocked ? t("canvas.retouch.blocked") : t("canvas.retouch.open");
  return (
    <IconButton
      variant="ghost"
      aria-pressed={retouch.requested}
      label={label}
      title={label}
      disabled={disabled || retouch.blocked}
      onClick={retouch.toggle}
      icon={<RetouchIcon />}
    />
  );
}
