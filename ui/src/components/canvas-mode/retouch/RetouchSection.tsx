import { useId, type ReactNode } from "react";

interface RetouchSectionProps {
  title: string;
  open: boolean;
  active: boolean;
  resetLabel: string;
  disabled?: boolean;
  onToggle: () => void;
  onReset: () => void;
  children: ReactNode;
}

/** A foldable group of sliders with its own reset in the header. */
export function RetouchSection({ title, open, active, resetLabel, disabled, onToggle, onReset, children }: RetouchSectionProps) {
  const id = useId();
  return (
    <section className={`canvas-retouch__group${open ? " canvas-retouch__group--open" : ""}`}>
      <div className="canvas-retouch__group-head">
        <button type="button" className="canvas-retouch__group-toggle" aria-expanded={open} aria-controls={id} onClick={onToggle}>
          <span className="canvas-retouch__group-caret" aria-hidden="true" />
          <span>{title}</span>
          {active ? <span className="canvas-retouch__group-dot" aria-hidden="true" /> : null}
        </button>
        <button type="button" className="canvas-retouch__chip canvas-retouch__group-reset" aria-label={resetLabel} title={resetLabel}
          disabled={!active || disabled} onClick={onReset}>↺</button>
      </div>
      <div id={id} className="canvas-retouch__group-body" hidden={!open}>{children}</div>
    </section>
  );
}

