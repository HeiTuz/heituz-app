import "../../../styles/ui-feedback.css";
import { useI18n } from "../../../i18n";
import { uiStatusLabel } from "../../../i18n/uiStatus";
import { PhosphorIcon } from "../../icons/PhosphorIcon";
import { STATUS_TONES, dataAttributesOf, statusRole, type StatusDataAttributes, type StatusLive, type StatusTone } from "./statusTones";

export type StatusMarkProps = StatusDataAttributes & {
  readonly tone: StatusTone;
  /** Replaces the tone's own word (for example "3 failed"); it still sits next to the icon. */
  readonly label?: string;
  readonly className?: string;
  readonly id?: string;
  /** A mark says nothing on its own; `polite` or `assertive` makes it a live region (a chip whose change should be read out). */
  readonly live?: Exclude<StatusLive, "off">;
  readonly "data-testid"?: string;
};

/** The small form of a status: the tone's icon and its visible word on one line, for a row or a chip where a whole note does not fit. */
export function StatusMark({ tone, label, className, id, live, "data-testid": testId, ...rest }: StatusMarkProps) {
  const { locale } = useI18n();
  return (
    <span {...dataAttributesOf(rest)} id={id} className={`ui-status-mark${className ? ` ${className}` : ""}`} data-tone={tone} role={statusRole(live, undefined)} data-testid={testId}>
      <PhosphorIcon name={STATUS_TONES[tone].icon} size={14} className="ui-status-mark__icon" />
      <span className="ui-status-mark__label">{label ?? uiStatusLabel(locale, tone)}</span>
    </span>
  );
}
