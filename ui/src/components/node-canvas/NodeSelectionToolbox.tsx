import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { NodeToolbar, Position, useStore } from "@xyflow/react";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { useConfirmedNodeBatchRun } from "./useConfirmedNodeBatchRun";
import { deleteNodesConfirmed } from "./deleteNodesConfirmed";
import {
  boxOfRect, clampMenuElement, headingStrip, menuBounds, menuCanvasOf, placeCanvasAddButton, placeSelectionToolbox, TOOLBOX_OBSTACLE_SELECTORS, TOOLBOX_OBSTACLE_SELECTORS_PHONE, visibleBoxesOf, visibleElementsOf,
  type MenuBounds,
} from "../../lib/toolbarClamp";
import { rootScale } from "../../lib/rootScale";
import { clampNodeMenuAnchor, isNodeMenuKey, nodeMenuAnchorFromRect } from "../../lib/nodeStudioKeyboard";

const FOLLOW_QUERY = "(min-width: 801px)";
const PHONE_QUERY = "(max-width: 680px)";
const PLACEMENT_VARS = ["--node-toolbar-shift", "--node-toolbar-lift", "--node-toolbar-max", "--node-toolbox-top", "--node-toolbox-left"] as const;

const unionOf = (boxes: readonly MenuBounds[]): MenuBounds => ({
  left: Math.min(...boxes.map((box) => box.left)), top: Math.min(...boxes.map((box) => box.top)),
  right: Math.max(...boxes.map((box) => box.right)), bottom: Math.max(...boxes.map((box) => box.bottom)),
});

// This lives outside ToolbarClamp: the add button also appears with no node selected.
function useAddButtonClearance() {
  useLayoutEffect(() => {
    const button = document.querySelector<HTMLButtonElement>(".node-canvas__add-root");
    const canvas = button?.closest(".node-canvas");
    if (!button || !canvas) return;
    const previousTop = button.style.top;
    const observer = new ResizeObserver(run);
    function run() {
      if (!button || !canvas) return;
      button.style.top = previousTop;
      const raw = button.getBoundingClientRect();
      const offsetTop = button.offsetTop;
      const obstacles = TOOLBOX_OBSTACLE_SELECTORS.flatMap((selector) => visibleElementsOf(selector)).filter((element) => element !== button);
      obstacles.forEach((element) => observer.observe(element));
      const at = placeCanvasAddButton(raw, menuBounds(canvas.getBoundingClientRect(), null, { width: innerWidth, height: innerHeight }), obstacles.map((element) => boxOfRect(element.getBoundingClientRect())));
      button.style.top = `${offsetTop + at.top - raw.top}px`;
    }
    run();
    observer.observe(canvas);
    observer.observe(button);
    window.addEventListener("resize", run);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", run);
      button.style.top = previousTop;
    };
  });
}

/**
 * Measures what the toolbox has to keep clear of and writes where it goes (toolbarClamp.placeSelectionToolbox decides): a wide window moves it from
 * where xyflow put it by `--node-toolbar-shift` and `--node-toolbar-lift`; a narrow one (CSS puts it under the run bar) only sets its own left and top
 * when the place differs. On a phone it also tells the template panel where its bottom is. Every obstacle element measured is handed to `observe`.
 */
function placeToolbox(toolbar: HTMLElement, flow: HTMLElement, canvas: Element | null, sidebar: Element | null, observe: (element: Element) => void): void {
  for (const name of PLACEMENT_VARS) toolbar.style.removeProperty(name);
  const follow = window.matchMedia(FOLLOW_QUERY).matches;
  const phone = window.matchMedia(PHONE_QUERY).matches;
  const flowBox = flow.getBoundingClientRect();
  const bounds = menuBounds(flowBox, sidebar?.getBoundingClientRect().right ?? null, { width: window.innerWidth, height: window.innerHeight });
  if (follow) toolbar.style.setProperty("--node-toolbar-max", `${Math.max(0, bounds.right - bounds.left)}px`);
  const home = toolbar.getBoundingClientRect();
  const selected = Array.from((canvas ?? flow).querySelectorAll(".react-flow__node.selected"), (node) => boxOfRect(node.getBoundingClientRect()));
  const obstacleElements = (phone ? TOOLBOX_OBSTACLE_SELECTORS_PHONE : TOOLBOX_OBSTACLE_SELECTORS).flatMap((selector) => visibleElementsOf(selector));
  obstacleElements.forEach(observe);
  const barBottom = Math.max(...visibleBoxesOf(".node-run-bar").map((box) => box.bottom), Number.NEGATIVE_INFINITY);
  const at = placeSelectionToolbox({
    raw: { left: home.left, top: home.top, width: home.width, height: home.height },
    selection: selected.length > 0 ? unionOf(selected) : boxOfRect(home),
    bounds,
    obstacles: obstacleElements.map((element) => boxOfRect(element.getBoundingClientRect())),
    headings: selected.map((box) => headingStrip(box, 56 * rootScale())),
    dock: { left: bounds.left + 4, top: Math.max(follow ? bounds.top : home.top, barBottom + 8) },
    follow,
  });
  toolbar.dataset.placement = at.placement;
  if (follow) {
    toolbar.style.setProperty("--node-toolbar-shift", `${at.left - home.left}px`);
    toolbar.style.setProperty("--node-toolbar-lift", `${at.top - home.top}px`);
  } else if (at.left !== home.left || at.top !== home.top) {
    toolbar.style.setProperty("--node-toolbox-left", `${at.left}px`);
    toolbar.style.setProperty("--node-toolbox-top", `${at.top}px`);
  }
  if (phone) flow.style.setProperty("--node-toolbox-bottom", `${at.top + home.height - flowBox.top}px`);
  else flow.style.removeProperty("--node-toolbox-bottom");
}

function ToolbarClamp({ children }: { readonly children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const update = useRef(() => {});
  useStore((state) => state.transform);
  useStore((state) => state.nodes);
  // Observers live as long as the toolbar; each render (pan, zoom, node drag) only measures again.
  useLayoutEffect(() => {
    const toolbar = ref.current?.parentElement;
    const canvas = toolbar?.closest(".node-canvas") ?? null;
    const flow = (toolbar?.closest(".react-flow") ?? canvas) as HTMLElement | null;
    const sidebar = canvas?.querySelector(".node-studio-sidebar") ?? null;
    if (!toolbar || !flow) return;
    const run = () => update.current();
    // A bar that grows (a size line, a reason, a panel that opens) moves the places that are free, so what is measured is watched too; observing an element twice is a no-op.
    const observer = new ResizeObserver(run);
    update.current = () => placeToolbox(toolbar, flow, canvas, sidebar, (element) => observer.observe(element));
    observer.observe(flow);
    if (canvas && canvas !== flow) observer.observe(canvas);
    if (sidebar) observer.observe(sidebar);
    window.addEventListener("resize", run);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", run);
      update.current = () => {};
      for (const name of PLACEMENT_VARS) toolbar.style.removeProperty(name);
      flow.style.removeProperty("--node-toolbox-bottom");
    };
  }, []);
  useLayoutEffect(() => update.current());
  return <div ref={ref} style={{ display: "contents" }}>{children}</div>;
}

function useNodeContextMenu() {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const viewport = () => ({ width: innerWidth, height: innerHeight });
    // Set when the key opened the menu: Windows follows the ContextMenu key with its own contextmenu event, which must not open a second menu.
    let openedByKey = false;

    // Anchor for a specific node element: below its bottom-left, flipped above
    // when the menu would overflow the viewport bottom.
    const anchorForNode = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return nodeMenuAnchorFromRect(
        { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        viewport(),
      );
    };
    const anchorForCanvas = () => {
      const canvas = document.querySelector(".node-canvas");
      const rect = canvas?.getBoundingClientRect();
      const point = rect
        ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
        : { x: innerWidth / 2, y: innerHeight / 2 };
      return clampNodeMenuAnchor(point, viewport());
    };

    const show = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || event.target.closest("input, textarea, [contenteditable]")) return;
      const element = event.target.closest(".node-canvas .react-flow__node");
      const id = element?.getAttribute("data-id");
      const state = useAppStore.getState();
      if (!element || !id || !state.graphNodes.some((node) => node.id === id)) return;
      event.preventDefault();
      if (!state.graphNodes.find((node) => node.id === id)?.selected) {
        state.setGraphNodes(state.graphNodes.map((node) => ({ ...node, selected: node.id === id })));
      }
      // Keyboard-triggered contextmenu (ContextMenu key on Windows) has 0/0 coords.
      if (event.clientX === 0 && event.clientY === 0) { setAnchor(anchorForNode(element)); return; }
      setAnchor(clampNodeMenuAnchor({ x: event.clientX, y: event.clientY }, viewport()));
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (!isNodeMenuKey(event)) return;
      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, select, [contenteditable], [role=dialog]")) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const focusInCanvas = document.activeElement?.closest?.(".node-canvas")
        || (target instanceof Element && target.closest(".node-canvas"));
      if (!focusInCanvas) return;
      const state = useAppStore.getState();
      const selected = state.graphNodes.find((node) => node.selected);
      if (!selected) return;
      const element = document.querySelector(`.node-canvas .react-flow__node[data-id="${CSS.escape(selected.id)}"]`);
      event.preventDefault();
      openedByKey = true;
      setAnchor(element ? anchorForNode(element) : anchorForCanvas());
    };
    const swallowKeyMenu = (event: MouseEvent) => {
      if (!openedByKey) return;
      openedByKey = false;
      event.preventDefault();
      event.stopPropagation();
    };

    const hide = (event: Event) => {
      openedByKey = false;
      if (event.target instanceof Node && ref.current?.contains(event.target)) return;
      setAnchor(null);
    };
    document.addEventListener("contextmenu", swallowKeyMenu, true);
    document.addEventListener("contextmenu", show);
    document.addEventListener("pointerdown", hide);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("contextmenu", swallowKeyMenu, true);
      document.removeEventListener("contextmenu", show);
      document.removeEventListener("pointerdown", hide);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", hide);
    };
  }, []);
  // The anchor is a first guess from a fixed size; once the menu is in the DOM its real size is measured and it is pulled
  // back inside the canvas (less the sidebar), so neither the node's position nor a phone width can push it off screen.
  useLayoutEffect(() => {
    if (!anchor) return;
    clampMenuElement(ref.current, menuCanvasOf(), document.querySelector(".node-studio-sidebar"));
  }, [anchor]);
  useEffect(() => { if (anchor) ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus(); }, [anchor]);
  return { anchor, close: () => setAnchor(null), ref };
}

function SelectionActions({ onBranch, canBranch, close }: { readonly onBranch: () => void; readonly canBranch: boolean; readonly close: () => void }) {
  const { t } = useI18n();
  const nodes = useAppStore((state) => state.graphNodes);
  const selected = nodes.filter((node) => node.selected);
  const single = selected.length === 1 ? selected[0] : null;
  const run = useConfirmedNodeBatchRun(true);
  const act = (action: () => void) => { close(); action(); };
  return <>
    {single ? <>
      <button type="button" disabled={!canBranch} onClick={() => act(onBranch)}>{t("nodeStudio.toolbar.branch")}</button>
      <button type="button" onClick={() => act(() => { useAppStore.setState({ rightPanelOpen: true, promptBuilderOpen: false, promptLibraryOpen: false }); window.dispatchEvent(new Event("imggen2.node-properties")); })}>{t("nodeStudio.sidebar.tabs.properties")}</button>
    </> : <>
      <button type="button" onClick={() => act(() => run("missing-only"))}>{t("nodeBatch.generateMissing")}</button>
      <button type="button" onClick={() => act(() => run("regenerate-all"))}>{t("nodeBatch.regenerateSelected")}</button>
    </>}
    <button type="button" className="node-batch-bar__danger" onClick={() => act(() => void deleteNodesConfirmed(selected.map((node) => node.id)))}>{t("common.delete")}</button>
  </>;
}

export function NodeSelectionToolbox({ onBranch, canBranch }: { readonly onBranch: () => void; readonly canBranch: boolean }) {
  const { t } = useI18n();
  const nodes = useAppStore((state) => state.graphNodes);
  const selected = nodes.filter((node) => node.selected).map((node) => node.id);
  const menu = useNodeContextMenu();
  useAddButtonClearance();
  if (selected.length === 0) return null;
  const actions = <SelectionActions onBranch={onBranch} canBranch={canBranch} close={menu.close} />;
  return <>
    <NodeToolbar nodeId={selected} position={Position.Top} offset={8} isVisible={!menu.anchor} className="node-selection-toolbox node-canvas-menu" role="toolbar" aria-label={t("nodeBatch.selectionOn")}><ToolbarClamp>{actions}</ToolbarClamp></NodeToolbar>
    {menu.anchor ? <div ref={menu.ref} className="node-canvas-menu" role="toolbar" aria-label={t("nodeBatch.selectionOn")}
      style={{ left: menu.anchor.x, top: menu.anchor.y }} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); menu.close(); } }}>{actions}</div> : null}
  </>;
}
