import { useI18n } from "../../i18n";
import { createText } from "../../i18n/uiCreate";
import { ClassicHoldNotice } from "../ClassicHoldNotice";
import { InFlightList } from "../InFlightList";
import { Button, Sheet } from "../ui";
import { CreateInputs } from "./CreateInputs";

interface PromptBarProps {
  /** A result is on the screen: the button says "edit" instead of "write". */
  readonly hasResult: boolean;
  readonly open: boolean;
  readonly onOpen: () => void;
}

/** The label of the bar's button and of the sheet it opens: one name for both. */
export function promptLabelKey(hasResult: boolean): "promptEdit" | "promptWrite" {
  return hasResult ? "promptEdit" : "promptWrite";
}

/**
 * The phone's way to the form: one bar under the result, above the tab bar (flow brief B.4, S4). The result and the form are never on the screen
 * together; the requests waiting on a check and the ones running sit here, where the result is, and the form opens as a sheet.
 */
export function PromptBar({ hasResult, open, onOpen }: PromptBarProps) {
  const { locale } = useI18n();
  return (
    <div className="create-bar" data-testid="create-bar">
      <ClassicHoldNotice withBar />
      <InFlightList />
      <Button variant="primary" size="lg" className="create-bar__open" aria-haspopup="dialog" aria-expanded={open} onClick={onOpen}>
        {createText(locale, promptLabelKey(hasResult))}
      </Button>
    </div>
  );
}

interface PromptSheetProps extends Pick<PromptBarProps, "hasResult" | "open"> {
  readonly submit: () => void;
  readonly firstRun: boolean;
  readonly onClose: () => void;
}

/** The form as a sheet (`ui/Sheet`, a modal): Escape or the close button put it away, the text stays in the draft. Mounted only while open. */
export function PromptSheet({ hasResult, open, submit, firstRun, onClose }: PromptSheetProps) {
  const { locale } = useI18n();
  const label = createText(locale, promptLabelKey(hasResult));
  return (
    <Sheet open={open} onClose={() => onClose()} label={label} height="hug" padding={3} className="create-sheet" data-testid="create-prompt-sheet">
      <div className="create-sheet__head">
        <h2 className="create-sheet__title">{label}</h2>
        <Button variant="ghost" size="md" className="create-sheet__close" onClick={onClose}>{createText(locale, "promptSheetClose")}</Button>
      </div>
      <CreateInputs submit={submit} firstRun={firstRun} placement="sheet" />
    </Sheet>
  );
}
