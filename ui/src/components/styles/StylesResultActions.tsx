import { useI18n } from "../../i18n";
import { editSessionText } from "../../i18n/uiEditSession";
import { useResultActions, type ShownActionView } from "../../hooks/useResultActions";
import type { ResultActionId } from "../../lib/resultActions/catalog";
import type { ResultActionHandlers } from "../../lib/resultActions/run";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import { Button, MoreMenu, type MenuItem } from "../ui";
import { useReasonNote, type ReasonNote } from "../result/ActionReasons";

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // Released after the click has handed the file to the browser, not in the same task.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Saves the result: the share sheet where the device offers one for files (phones), a download otherwise or if sharing is refused. */
async function saveResult(image: string, filename: string | null): Promise<void> {
  const name = filename?.split("/").at(-1) || "heituz-style.png";
  const blob = await (await fetch(image)).blob();
  const file = new File([blob], name, { type: blob.type || "image/png" });
  if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
    }
  }
  download(blob, name);
}

/** The one action of the dictionary that needs this screen: save is the share sheet or a download of the picked candidate. */
const HANDLERS: ResultActionHandlers = {
  save: async (item, deps) => {
    try {
      await saveResult(item.url || item.image, item.filename ?? null);
    } catch {
      useAppStore.getState().showToast(deps.t("styles.saveFailed"), true);
    }
  },
};

/** What the dictionary lists for a style result that runs without a screen of its own: edit, vary, save, and "to a new workflow" under "more". */
const SHOWN: ReadonlySet<ResultActionId> = new Set<ResultActionId>(["edit", "vary", "save", "toWorkflowNew"]);

function ActionButton({ view, variant, run, why }: { view: ShownActionView; variant: "primary" | "secondary"; run: (id: ResultActionId) => Promise<void>; why: ReasonNote }) {
  return (
    <Button variant={variant} size="md" className="styles-studio__action" disabled={!view.available} isLoading={view.busy} title={view.reason ?? undefined} aria-describedby={why.describedBy(view)}
      data-action={view.id} onClick={() => void run(view.id)}>
      {view.label}
    </Button>
  );
}

/**
 * The picked candidate's actions, from the result-action dictionary (`styles` surface): edit and vary first, save beside them, "to a new
 * workflow" under "more". Viewing a result spends nothing, so the row is there whatever the account says.
 */
export function StylesResultActions({ item }: { readonly item: GenerateItem }) {
  const { locale } = useI18n();
  const { groups, run } = useResultActions(item, "styles", { handlers: HANDLERS });
  const primary = groups.primary.filter((view) => SHOWN.has(view.id));
  const secondary = groups.secondary.filter((view) => SHOWN.has(view.id));
  const why = useReasonNote([...primary, ...secondary], "styles-studio__saved-hint");
  const more: MenuItem[] = groups.more.filter((view) => SHOWN.has(view.id)).map((view) => ({
    id: view.id, label: view.label, disabled: !view.available || view.busy, description: view.reason ?? undefined, onSelect: () => void run(view.id),
  }));
  return (
    <div className="styles-studio__next" data-testid="style-result-actions">
      {primary.map((view) => <ActionButton key={view.id} view={view} variant="secondary" run={run} why={why} />)}
      {secondary.map((view) => <ActionButton key={view.id} view={view} variant="secondary" run={run} why={why} />)}
      {more.length > 0 ? <MoreMenu label={editSessionText(locale, "cellMore")} items={more} data-testid="style-result-more" /> : null}
      {why.note}
    </div>
  );
}
