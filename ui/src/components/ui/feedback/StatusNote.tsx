import type { ReactNode } from "react";
import "../../../styles/ui-feedback.css";
import { useI18n } from "../../../i18n";
import { uiStatusLabel } from "../../../i18n/uiStatus";
import { PhosphorIcon } from "../../icons/PhosphorIcon";
import { STATUS_TONES, dataAttributesOf, statusRole, type StatusDataAttributes, type StatusLive, type StatusTone } from "./statusTones";

export type StatusNoteProps = StatusDataAttributes & {
  readonly tone: StatusTone;
  /** An error the user must deal with before anything else (a sign-in that lapsed, a lost connection): drawn as an inverted band. Only errors use it. */
  readonly blocking?: boolean;
  readonly title?: ReactNode;
  readonly children?: ReactNode;
  /** For `progress`: how far along, shown as "n/m · %" in the machine-value face. */
  readonly value?: number;
  readonly max?: number;
  readonly className?: string;
  /** Lets an input point at the note with aria-describedby (the error text of a field). */
  readonly id?: string;
  /** Overrides the tone's own announcement: `off` for a note drawn on the page at load that should not interrupt (two connected accounts, say). */
  readonly live?: StatusLive;
  readonly "data-testid"?: string;
};

function progressText(value: number, max: number): string {
  const percent = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return `${value}/${max} · ${percent}%`;
}

/**
 * A status in a block: the tone's icon, its visible word, the line its tone draws and the message. The role is the tone's own: an error is an
 * alert, a finished step a status, a running one is marked busy. A `progress`, `info` or `warning` note says nothing on its own: one that
 * appears because of what the user just did (a sign-in that started, a canceled one, a save that is waiting) asks for `live="polite"`. Colour comes from the --state-* tokens and never carries the meaning alone.
 */
export function StatusNote({ tone, blocking, title, children, value, max, className, id, live, "data-testid": testId, ...rest }: StatusNoteProps) {
  const { locale } = useI18n();
  const spec = STATUS_TONES[tone];
  const counted = tone === "progress" && value !== undefined && max !== undefined;
  return (
    <div
      {...dataAttributesOf(rest)}
      id={id}
      className={`ui-status-note${className ? ` ${className}` : ""}`}
      data-tone={tone}
      data-blocking={blocking && tone === "error" ? "true" : undefined}
      role={statusRole(live, spec.role)}
      aria-busy={tone === "progress" ? true : undefined}
      data-testid={testId}
    >
      <PhosphorIcon name={spec.icon} size={16} className="ui-status-note__icon" />
      <div className="ui-status-note__body">
        <div className="ui-status-note__head">
          <span className="ui-status-note__label">{uiStatusLabel(locale, tone)}</span>
          {title ? <strong className="ui-status-note__title">{title}</strong> : null}
          {counted ? <span className="ui-status-note__count">{progressText(value, max)}</span> : null}
        </div>
        {children ? <div className="ui-status-note__text">{children}</div> : null}
      </div>
    </div>
  );
}
