import type { ReactNode } from "react";
import { Select, type SelectItem } from "./controls/Select";
import { InfoTip } from "./controls/InfoTip";
export type OptionItem<V extends string> = SelectItem<V> & { color?: string };
/**
 * `help` is one of two things. "notice" (the default) is text that must be seen without asking: a cost warning, the reason a control is
 * locked. It stays a paragraph. "info" is an explanation of the control itself and goes behind an (i) next to the title; it needs a
 * title to name the button, so without one it falls back to the paragraph.
 */
export function OptionGroup<V extends string>({ title, help, helpTone = "notice", items, value, onChange, className, disabled }: {
  title?: string; help?: ReactNode; helpTone?: "info" | "notice"; items: ReadonlyArray<OptionItem<V>>;
  value: V; onChange: (value: V) => void; className?: string; disabled?: boolean;
}) {
  const tip = helpTone === "info" && title && help;
  return <div className={`option-group${className ? ` ${className}` : ""}`}>
    {tip ? <div className="section-title section-title--tip">{title}<InfoTip label={title}>{help}</InfoTip></div>
      : title ? <div className="section-title">{title}</div> : null}
    <Select items={items} value={value} onChange={onChange} ariaLabel={title} disabled={disabled} />
    {help && !tip ? <p className="option-help">{help}</p> : null}
  </div>;
}
