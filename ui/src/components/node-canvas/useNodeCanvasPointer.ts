import { useCallback, useState, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import { useReactFlow } from "@xyflow/react";
import { useI18n } from "../../i18n";
import { insertCommandNode } from "../../lib/nodeStudioGraph";
import { recordRecentCommandType } from "../../lib/nodeRecentCommands";
import { isCanvasBackground } from "../../lib/nodeStudioKeyboard";
import { useAppStore } from "../../store/useAppStore";
import type { useNodeStudioController } from "./useNodeStudioController";

type StudioController = ReturnType<typeof useNodeStudioController>;
type ClientPoint = { clientX: number; clientY: number };

/**
 * The pointer routes that add a node on the canvas itself: a double click and a right click on empty canvas.
 * One returned object carries every prop, so the canvas component passes it on instead of growing its own handlers.
 * Both routes end in the studio's palette or `insertCommandNode`, the same insertion the toolbar and the sidebar use.
 */
export function useNodeCanvasPointer(wrapperRef: RefObject<HTMLElement | null>, studio: StudioController, disabled: boolean) {
  const { t } = useI18n();
  const { screenToFlowPosition } = useReactFlow();
  const showToast = useAppStore((state) => state.showToast);
  const [menuAnchor, setMenuAnchor] = useState<ClientPoint | null>(null);
  const { setPalette } = studio;

  const closeMenu = useCallback((restoreFocus = false) => {
    setMenuAnchor(null);
    if (restoreFocus) requestAnimationFrame(() => wrapperRef.current?.focus());
  }, [wrapperRef]);
  const onDoubleClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (disabled || !isCanvasBackground(event.target, wrapperRef.current)) return;
    event.preventDefault();
    setMenuAnchor(null);
    setPalette({ anchor: { clientX: event.clientX, clientY: event.clientY } });
  }, [disabled, setPalette, wrapperRef]);
  const onPaneContextMenu = useCallback((event: ReactMouseEvent | MouseEvent) => {
    event.preventDefault();
    if (disabled) return;
    setPalette(null);
    setMenuAnchor({ clientX: event.clientX, clientY: event.clientY });
  }, [disabled, setPalette]);
  const onSearch = useCallback(() => {
    if (menuAnchor) setPalette({ anchor: menuAnchor });
    setMenuAnchor(null);
  }, [menuAnchor, setPalette]);
  const onAddCommand = useCallback((type: string) => {
    if (!menuAnchor) return;
    const graph = { nodes: useAppStore.getState().graphNodes, edges: useAppStore.getState().graphEdges };
    if (insertCommandNode(graph, screenToFlowPosition({ x: menuAnchor.clientX, y: menuAnchor.clientY }), type)) recordRecentCommandType(type);
    else showToast(t("nodeStudio.insertFailed"), true);
    closeMenu(true);
  }, [closeMenu, menuAnchor, screenToFlowPosition, showToast, t]);

  return {
    /** Props for the `<main>` that wraps the canvas. */
    mainProps: { onDoubleClick },
    /** Props for `<ReactFlow>`: a double click no longer zooms, a right click on the pane opens the menu. */
    flowProps: { zoomOnDoubleClick: false, onPaneContextMenu },
    /** Props for `<NodeCanvasContextMenu>`. */
    menuProps: { anchor: menuAnchor, onSearch, onAddCommand, onClose: closeMenu },
  };
}
