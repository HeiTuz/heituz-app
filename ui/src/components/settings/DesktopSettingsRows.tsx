import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";
import { useI18n } from "../../i18n";
import { StatusNote, Switch, TextInput } from "../ui";

type RowProps = {
  title: string;
  hint?: ReactNode;
  /** Id of the hint paragraph, so a control can point `aria-describedby` at it. */
  hintId?: string;
  /** Extra copy that belongs under the control, after the hint. */
  note?: ReactNode;
  children?: ReactNode;
};

/** One Settings > Desktop app row: title, control, then the hint (the settings-row stack order). */
export function DesktopRow({ title, hint, hintId, note, children }: RowProps) {
  return (
    <article className="settings-row">
      <div className="settings-row__copy">
        <h4>{title}</h4>
        {hint ? <p id={hintId}>{hint}</p> : null}
        {note ? <p className="desktop-settings__note">{note}</p> : null}
      </div>
      {children ? <div className="settings-row__control">{children}</div> : null}
    </article>
  );
}

type ToggleRowProps = {
  title: string;
  hint: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
  note?: ReactNode;
};

export function DesktopToggleRow({ title, hint, checked, onChange, disabled, ariaLabel, note }: ToggleRowProps) {
  const { t } = useI18n();
  return (
    <DesktopRow title={title} hint={hint} note={note}>
      <Switch
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        label={ariaLabel ?? title}
        isLabelHidden
        stateLabel={checked ? t("settings.desktop.on") : t("settings.desktop.off")}
        className="desktop-settings__toggle"
        data-ui-inline
      />
    </DesktopRow>
  );
}

type TextRowProps = {
  title: string;
  hint: string;
  value: string;
  placeholder?: string;
  inputMode?: "numeric" | "text";
  /** Answers the message to show when the draft cannot be saved; null when it can. */
  validate?: (draft: string) => string | null;
  /** May return a promise; when it settles the field shows the saved value again, so a refused change snaps back. */
  onCommit: (next: string) => Promise<void> | void;
};

/** A text setting saved when the field loses focus or Enter is pressed (the native window saved on `change`). */
export function DesktopTextRow({ title, hint, value, placeholder, inputMode = "text", validate, onCommit }: TextRowProps) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const [synced, setSynced] = useState(0);
  const id = useId();
  const hintId = `${id}-hint`;
  useEffect(() => { setDraft(value); setError(null); }, [value, synced]);

  const commit = () => {
    if (draft === value) { setError(null); return; }
    const problem = validate?.(draft) ?? null;
    setError(problem);
    if (!problem) void Promise.resolve(onCommit(draft)).finally(() => setSynced((n) => n + 1));
  };
  return (
    <DesktopRow title={title} hint={hint} hintId={hintId}>
      <div className="desktop-settings__field">
        <TextInput
          className="desktop-settings__input"
          label={title}
          isLabelHidden
          type="text"
          inputMode={inputMode}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={hintId}
          value={draft}
          placeholder={placeholder}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => { if (event.key === "Enter") commit(); }}
        />
        {error ? <StatusNote tone="error">{error}</StatusNote> : null}
      </div>
    </DesktopRow>
  );
}
