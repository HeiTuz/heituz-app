import { useI18n } from "../../../i18n";

interface RetouchFacePickerProps {
  count: number;
  selected: number;
  onSelect: (index: number) => void;
  /** A short word per face for one that cannot be adjusted; it is part of the chip, so it is part of its accessible name. */
  reasons?: readonly (string | null)[];
}

export function RetouchFacePicker({ count, selected, onSelect, reasons }: RetouchFacePickerProps) {
  const { t } = useI18n();
  if (count <= 1) return null;
  return (
    <div className="canvas-retouch__channels" role="group" aria-label={t("canvas.retouch.faceSelect")}>
      {Array.from({ length: count }, (_, index) => (
        <button key={index} type="button"
          className={"canvas-retouch__chip" + (selected === index ? " canvas-retouch__chip--active" : "")}
          aria-pressed={selected === index}
          onClick={() => onSelect(index)}
        >{t("canvas.retouch.faceNumber", { number: index + 1 })}{reasons?.[index] ? ` · ${reasons[index]}` : ""}</button>
      ))}
    </div>
  );
}
