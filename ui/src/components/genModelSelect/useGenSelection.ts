import type { ReasoningEffort } from "../../lib/reasoning";
import { useAppStore } from "../../store/useAppStore";
import type { SelectionActions } from "./selectionHandlers";

/** The store slices the generation selector reads and the setters it calls. */
export function useGenSelection() {
  const provider = useAppStore((state) => state.provider);
  const imageModel = useAppStore((state) => state.imageModel);
  const videoModel = useAppStore((state) => state.videoModelSelected);
  const comfyWorkflow = useAppStore((state) => state.comfyWorkflow);
  const comfyVideoWorkflow = useAppStore((state) => state.comfyVideoWorkflow);
  const reasoningEffort: ReasoningEffort = useAppStore((state) => state.reasoningEffort);
  const capabilities = useAppStore((state) => state.modelCapabilities);
  const actions: SelectionActions = {
    setProvider: useAppStore((state) => state.setProvider),
    setImageModel: useAppStore((state) => state.setImageModel),
    selectVideoModel: useAppStore((state) => state.selectVideoModel),
    setComfyWorkflow: useAppStore((state) => state.setComfyWorkflow),
    setComfyVideoWorkflow: useAppStore((state) => state.setComfyVideoWorkflow),
    setReasoningEffort: useAppStore((state) => state.setReasoningEffort),
  };
  return {
    provider, imageModel, videoModel,
    comfyWorkflow, comfyVideoWorkflow, reasoningEffort, capabilities, actions,
  };
}
