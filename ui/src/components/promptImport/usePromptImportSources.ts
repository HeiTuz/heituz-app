import type { PromptImportCandidate } from "../../lib/api";
import type { PromptImportStatus } from "./promptImportStatus";
import { usePromptImportCurated } from "./usePromptImportCurated";
import { usePromptImportGithub } from "./usePromptImportGithub";

type Args = {
  open: boolean;
  status: PromptImportStatus;
  addPreviewCandidates: (next: PromptImportCandidate[]) => void;
};

/** Looking for prompts: a GitHub path and the curated sources. */
export function usePromptImportSources({ open, status, addPreviewCandidates }: Args) {
  return {
    ...usePromptImportGithub(status, addPreviewCandidates),
    ...usePromptImportCurated(open, status, addPreviewCandidates),
  };
}
