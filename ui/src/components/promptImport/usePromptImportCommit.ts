import { useCallback } from "react";
import { commitPromptImport, type PromptImportCandidate } from "../../lib/api";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import { pickedCandidates } from "./candidateTransitions";
import { runImportStep, type PromptImportStatus } from "./promptImportStatus";

type Args = {
  status: PromptImportStatus;
  candidates: PromptImportCandidate[];
  selected: ReadonlySet<string>;
  selectOnlyCandidate: (id: string) => void;
  onClose: () => void;
  onImported: () => Promise<void>;
};

/** Saving: send the picked candidates, refresh the library, tell the user, close. */
export function usePromptImportCommit({ status, candidates, selected, selectOnlyCandidate, onClose, onImported }: Args) {
  const { t } = useI18n();
  const showToast = useAppStore((s) => s.showToast);
  const { setBusy, setError } = status;

  const commitCandidates = useCallback(async (picked: PromptImportCandidate[]) => {
    if (picked.length === 0) {
      setError(t("promptLibrary.importSelectAtLeastOne"));
      return;
    }
    await runImportStep(setBusy, setError, t("promptLibrary.importFailed"), async () => {
      const result = await commitPromptImport({ candidates: picked });
      await onImported();
      showToast(t("promptLibrary.imported", { count: result.promptsImported }));
      onClose();
    });
  }, [onClose, onImported, setBusy, setError, showToast, t]);

  const commitSelected = useCallback(async () => {
    await commitCandidates(pickedCandidates(candidates, selected));
  }, [candidates, commitCandidates, selected]);

  const importOneCandidate = useCallback((candidate: PromptImportCandidate) => {
    selectOnlyCandidate(candidate.id);
    void commitCandidates([candidate]);
  }, [commitCandidates, selectOnlyCandidate]);

  return { commitSelected, importOneCandidate };
}
