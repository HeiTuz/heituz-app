import { useAppStore } from "../../store/useAppStore";
import { PromptComposerToolbar } from "./PromptComposerToolbar";

/** The prompt tools the first run keeps in the form's folded part (variation, video, save, storyboard); the attach button stays under the prompt. */
export function ComposerMoreTools() {
  const canAddMore = useAppStore((state) => state.trayItems.length < state.activeReferenceLimit());
  return <PromptComposerToolbar part="rest" canAddMore={canAddMore} onAttach={() => undefined} inForm />;
}
