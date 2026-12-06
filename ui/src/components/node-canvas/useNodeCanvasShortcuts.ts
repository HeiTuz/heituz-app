import type { KeyboardEvent, RefObject } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { graphHistoryChord, nodeClipboardChord, nodeRunChord, paletteAnchor, shouldOpenNodePalette } from "../../lib/nodeStudioKeyboard";
import { nodeClipboard } from "../../lib/nodeClipboard";
import { pasteIntoGraph } from "../../lib/nodePaste";
import { useConfirmedNodeBatchRun } from "./useConfirmedNodeBatchRun";

interface ShortcutOptions {
  readonly wrapper: RefObject<HTMLElement | null>;
  readonly graphEmpty: boolean;
  readonly overlayOpen: boolean;
  readonly closeOverlays: () => void;
  readonly openPalette: (anchor: { clientX: number; clientY: number }) => void;
}

export function useNodeCanvasShortcuts(options: ShortcutOptions) {
  const { t } = useI18n();
  const run = useConfirmedNodeBatchRun();
  return (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (options.overlayOpen) {
      if (event.key === "Escape") { event.preventDefault(); options.closeOverlays(); }
      return;
    }
    const target = event.target;
    if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable], [role=dialog]")) return;
    if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
    const state = useAppStore.getState();
    const chord = graphHistoryChord(event);
    if (chord) {
      const handled = chord === "undo" ? state.undoGraph() : state.redoGraph();
      if (handled) { event.preventDefault(); state.showToast(chord === "undo" ? t("graph.undone") : t("graph.redone")); }
      return;
    }
    const clipChord = nodeClipboardChord(event);
    // A held key would paste (and record history) once per repeat.
    if (clipChord && event.repeat) { event.preventDefault(); return; }
    if (clipChord === "copy") {
      if (window.getSelection()?.toString()) return;
      const copied = nodeClipboard.copy({ nodes: state.graphNodes, edges: state.graphEdges });
      if (copied > 0) { event.preventDefault(); state.showToast(t("graph.copied", { count: copied })); }
      return;
    }
    if (clipChord === "paste") {
      // A session that is still loading would overwrite the pasted nodes, so the paste waits for it.
      if (!nodeClipboard.hasContent() || state.sessionLoading) return;
      const next = nodeClipboard.paste({ nodes: state.graphNodes, edges: state.graphEdges });
      if (!next) return;
      event.preventDefault();
      const pastedIds = next.nodes.slice(state.graphNodes.length).map((node) => node.id);
      if (pasteIntoGraph(next, pastedIds) === "pasted") { nodeClipboard.markPasted(); state.showToast(t("graph.pasted", { count: pastedIds.length })); }
      else state.showToast(t("nodeStudio.insertFailed"), true);
      return;
    }
    const action = nodeRunChord(event);
    if (action) {
      event.preventDefault();
      if (action === "select-all") state.selectAllGraphNodes(); else run(action);
      return;
    }
    if (!shouldOpenNodePalette(event, options.wrapper.current, options.graphEmpty)) return;
    event.preventDefault(); options.openPalette(paletteAnchor(options.wrapper.current));
  };
}
