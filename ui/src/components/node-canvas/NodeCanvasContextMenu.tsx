import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useI18n } from "../../i18n";
import { clampMenuElement, menuCanvasOf } from "../../lib/toolbarClamp";
import { rootScale } from "../../lib/rootScale";

export interface NodeCanvasContextMenuProps {
  /** Where the menu opens; null keeps it closed. */
  anchor: { clientX: number; clientY: number } | null;
  /** Opens the node search at the same point. */
  onSearch(): void;
  onAddCommand(type: string): void;
  onClose(restoreFocus?: boolean): void;
}

const MENU_WIDTH = 208;
const MENU_HEIGHT = 188;

export function NodeCanvasContextMenu({ anchor, onSearch, onAddCommand, onClose }: NodeCanvasContextMenuProps) {
  const { t } = useI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!anchor) return;
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    // Only a press has a DOM target to test; resize and blur target the window, which `Node.contains` rejects with a TypeError.
    const pressAway = (event: Event) => { if (!menuRef.current?.contains(event.target as Node)) onClose(); };
    const close = () => onClose();
    document.addEventListener("pointerdown", pressAway, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", pressAway, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [anchor, onClose]);
  // The pointer and the estimated size above are only a first guess; the rendered size decides where the menu truly fits,
  // inside the canvas and clear of the node studio sidebar, so a right-click near an edge cannot open it off screen.
  useLayoutEffect(() => {
    if (!anchor) return;
    clampMenuElement(menuRef.current, menuCanvasOf(), document.querySelector(".node-studio-sidebar"));
  }, [anchor]);
  if (!anchor) return null;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); onClose(true); return; }
    const items = [...menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) items[(index + step + items.length) % items.length]?.focus();
    else if (event.key === "Home") items[0]?.focus();
    else if (event.key === "End") items[items.length - 1]?.focus();
    else return;
    event.preventDefault();
  };
  // Raw pointer coordinates overflow on the right and bottom edges, so the menu is pulled back inside the window.
  const left = Math.max(8, Math.min(anchor.clientX, window.innerWidth - MENU_WIDTH - 8));
  const top = Math.max(8, Math.min(anchor.clientY, window.innerHeight - MENU_HEIGHT * rootScale() - 8));
  return <div ref={menuRef} className="node-canvas-menu" role="menu" aria-label={t("nodeStudio.contextMenu.ariaLabel")} style={{ left, top }} onKeyDown={onKeyDown} onContextMenu={(event) => event.preventDefault()}>
    <button type="button" role="menuitem" onClick={onSearch}>{t("nodeStudio.contextMenu.search")}</button>
    <button type="button" role="menuitem" onClick={() => onAddCommand("text-input")}>{t("workflow.addText")}</button>
    <button type="button" role="menuitem" onClick={() => onAddCommand("image-generate")}>{t("nodeStudio.toolbar.addImage")}</button>
    <button type="button" role="menuitem" onClick={() => onAddCommand("image-save")}>{t("node.saveImages")}</button>
  </div>;
}
