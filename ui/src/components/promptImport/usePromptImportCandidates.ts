import { useCallback, useState } from "react";
import type { PromptImportCandidate } from "../../lib/api";
import { activeIdAfterMerge, mergeCandidates, selectionOfAll, withSelection } from "./candidateTransitions";

/** The one owner of the candidates found, which of them are ticked, and which one the preview shows. */
export function usePromptImportCandidates() {
  const [candidates, setCandidates] = useState<PromptImportCandidate[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [activeCandidateId, setActiveCandidateId] = useState<string | null>(null);

  const addPreviewCandidates = useCallback((next: PromptImportCandidate[]) => {
    setCandidates((prev) => {
      const merged = mergeCandidates(prev, next);
      setActiveCandidateId((current) => activeIdAfterMerge(current, merged));
      return merged;
    });
  }, []);

  const toggleCandidateSelected = useCallback((id: string, checked: boolean) => {
    setSelected((prev) => withSelection(prev, id, checked));
  }, []);

  const selectAllCandidates = useCallback(() => {
    setSelected(selectionOfAll(candidates));
  }, [candidates]);

  const clearCandidateSelection = useCallback(() => {
    setSelected(new Set());
  }, []);

  const selectOnlyCandidate = useCallback((id: string) => {
    setSelected(new Set([id]));
  }, []);

  return {
    candidates,
    selected,
    activeCandidateId,
    setActiveCandidateId,
    addPreviewCandidates,
    toggleCandidateSelected,
    selectAllCandidates,
    clearCandidateSelection,
    selectOnlyCandidate,
  };
}
