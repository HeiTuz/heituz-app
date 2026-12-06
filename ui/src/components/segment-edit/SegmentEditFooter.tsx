import { useEffect, useRef, type KeyboardEvent } from "react";
import type { SegmentEditMode } from "../../../../shared/segments/selection";
import type { SelectionSummary } from "../../lib/segmentSelection";
import { LaneCooldownNotice } from "../form/LaneCooldownNotice";
import { Button } from "../ui";
import type { PartialEditRun } from "./useSegmentEdit";
import type { SegmentEditT } from "./useSegmentEditText";

interface FooterProps {
  readonly tr: SegmentEditT;
  readonly summary: SelectionSummary;
  readonly payer: string;
  readonly switched: boolean;
  /** No account or key that can run a partial edit is connected. */
  readonly unavailable: boolean;
  readonly mode: SegmentEditMode;
  readonly instruction: string;
  readonly sent: string;
  readonly canRun: boolean;
  readonly cooldown: number;
  readonly run: PartialEditRun;
  setInstruction(value: string): void;
  onClose(): void;
}

function confirmLine(tr: SegmentEditT, summary: SelectionSummary, payer: string): string {
  if (summary.percent === 0) return tr("confirmNone", { payer });
  if (summary.empty) return tr("confirmEmpty", { payer });
  return summary.underOne ? tr("confirmUnderOne", { payer }) : tr("confirm", { percent: summary.percent, payer });
}

/**
 * Enter sends, Shift+Enter breaks the line. An Enter that only accepts an input-method (Korean, Chinese) composition sends nothing, and neither
 * does an Escape that only cancels one: it is kept from the dialog's close handler (which listens on the document, above this field).
 */
function sendOnEnter(event: KeyboardEvent<HTMLTextAreaElement>, send: () => void): void {
  if (event.key === "Escape" && event.nativeEvent.isComposing) event.stopPropagation();
  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
  event.preventDefault();
  send();
}

/**
 * The button and the field that had the focus are disabled while the edit runs, and a disabled element drops the focus to the page, where
 * the dialog's Tab trap no longer holds. It goes to the stop button, and back to the field if the edit ends without closing the dialog.
 */
function useBusyFocus(busy: boolean) {
  const stop = useRef<HTMLButtonElement>(null), field = useRef<HTMLTextAreaElement>(null), wasBusy = useRef(false);
  useEffect(() => {
    if (busy) { wasBusy.current = true; stop.current?.focus(); return; }
    if (!wasBusy.current) return;
    wasBusy.current = false;
    if (!document.activeElement || document.activeElement === document.body) field.current?.focus();
  }, [busy]);
  return { stop, field };
}

/** What the edit will do and who pays, the instruction, the exact text that is sent, and the buttons. */
export function SegmentEditFooter(props: FooterProps) {
  const { tr, summary, payer, run } = props, focus = useBusyFocus(run.busy);
  return <>
    <footer className="segment-edit__footer">
      <p className="segment-edit__confirm" role="status">{confirmLine(tr, summary, payer)}</p>
      {summary.items.length > 0 && !summary.underOne ? <p className="segment-edit__note">{tr("confirmEstimate")}</p> : null}
      {props.switched ? <p className="segment-edit__note">{tr("laneSwitched", { payer })}</p> : null}
      <label className="segment-edit__instruction"><span>{tr("instruction")}</span>
        <textarea ref={focus.field} rows={2} value={props.instruction} disabled={run.busy} placeholder={tr("instructionPlaceholder")}
          onChange={event => props.setInstruction(event.target.value)} onKeyDown={event => sendOnEnter(event, () => { if (props.canRun) void run.run(); })} />
      </label>
      <details className="segment-edit__request"><summary>{tr("requestSummary")}</summary>
        <p className="segment-edit__note">{tr("requestHelp")}</p>
        <p className="segment-edit__note">{tr(props.mode === "mask" ? "modeMask" : "modeComposite")}</p>
        <pre>{props.sent || tr("requestEmpty")}</pre>
      </details>
      <LaneCooldownNotice remaining={props.cooldown} />
      {props.unavailable ? <p role="alert" className="segment-edit__error">{tr("errNoAccount")}</p> : null}
      {run.errorKey ? <p role="alert" className="segment-edit__error">{tr(run.errorKey)}</p> : null}
    </footer>
    <div className="ui-dialog__actions segment-edit__actions">
      <Button disabled={run.busy} onClick={props.onClose}>{tr("cancel")}</Button>
      {run.busy
        ? <Button ref={focus.stop} disabled={run.stopping} onClick={() => void run.stop()}>{run.stopping ? tr("stopping") : tr("stop")}</Button> : null}
      <Button variant="primary" disabled={!props.canRun || run.busy} aria-busy={run.busy}
        onClick={() => void run.run()}>{run.busy ? tr("working") : tr("run")}</Button>
    </div>
  </>;
}
