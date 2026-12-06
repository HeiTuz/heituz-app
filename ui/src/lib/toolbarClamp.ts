export function clampShift(left: number, right: number, minLeft: number, maxRight: number): number {
  if (right - left > maxRight - minLeft) return minLeft - left;
  return Math.max(minLeft - left, Math.min(0, maxRight - right));
}

export interface MenuRect { readonly left: number; readonly top: number; readonly width: number; readonly height: number }
export interface MenuBounds { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }

/**
 * Where a menu of a known size has to sit so that it stays inside `bounds`: the shift of `clampShift` on each axis,
 * applied to the same rule (a menu wider or taller than the bounds is aligned to its left/top edge).
 */
export function clampMenuRect(rect: MenuRect, bounds: MenuBounds): { left: number; top: number } {
  return {
    left: rect.left + clampShift(rect.left, rect.left + rect.width, bounds.left, bounds.right),
    top: rect.top + clampShift(rect.top, rect.top + rect.height, bounds.top, bounds.bottom),
  };
}

export function boxesOverlap(a: MenuBounds, b: MenuBounds): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/**
 * `clampMenuRect`, and then out of the way of what floats over the canvas (a panel, a bar, a node's heading): a menu that still lands on one
 * of those is moved to the nearest place beside it (above, below, left or right, with `gap` between) that is inside `bounds` and clear of all
 * of them. When there is no such place the clamped position is kept, so the menu is never lost, only left where it was.
 */
export function avoidObstacles(rect: MenuRect, bounds: MenuBounds, obstacles: readonly MenuBounds[], gap = 8): { left: number; top: number } {
  const start = clampMenuRect(rect, bounds);
  const boxAt = (at: { left: number; top: number }): MenuBounds => ({ left: at.left, top: at.top, right: at.left + rect.width, bottom: at.top + rect.height });
  const blocked = (at: { left: number; top: number }) => obstacles.some((obstacle) => boxesOverlap(boxAt(at), obstacle));
  if (!blocked(start)) return start;
  const inside = (at: { left: number; top: number }) => at.left >= bounds.left && at.top >= bounds.top && at.left + rect.width <= bounds.right && at.top + rect.height <= bounds.bottom;
  const distance = (at: { left: number; top: number }) => Math.abs(at.left - start.left) + Math.abs(at.top - start.top);
  const candidates = obstacles.filter((obstacle) => boxesOverlap(boxAt(start), obstacle)).flatMap((obstacle) => [
    { left: start.left, top: obstacle.top - gap - rect.height },
    { left: start.left, top: obstacle.bottom + gap },
    { left: obstacle.left - gap - rect.width, top: start.top },
    { left: obstacle.right + gap, top: start.top },
  ]);
  const fits = candidates.filter((at) => inside(at) && !blocked(at));
  // Array.prototype.sort is stable, so equally near places keep the order above (above, below, left, right).
  return fits.sort((a, b) => distance(a) - distance(b))[0] ?? start;
}

/** What a window-coordinate box of the DOM is, as the plain box the functions above take. */
export function boxOfRect(rect: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }): MenuBounds {
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}

/** The strip at the top of a box (a node's heading), as tall as `height` or as the box when that is shorter. */
export function headingStrip(box: MenuBounds, height = 56): MenuBounds {
  return { left: box.left, top: box.top, right: box.right, bottom: Math.min(box.bottom, box.top + height) };
}

/** The elements this selector matches that take up room on screen (a hidden or off-canvas drawer has no box in the window). */
export function visibleElementsOf(selector: string, scope: ParentNode = document): Element[] {
  const viewport = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  return Array.from(scope.querySelectorAll(selector)).filter((element) => {
    const box = boxOfRect(element.getBoundingClientRect());
    return box.right > box.left && box.bottom > box.top && boxesOverlap(box, viewport);
  });
}

/** The boxes of `visibleElementsOf`. */
export function visibleBoxesOf(selector: string, scope: ParentNode = document): MenuBounds[] {
  return visibleElementsOf(selector, scope).map((element) => boxOfRect(element.getBoundingClientRect()));
}

/**
 * The area a menu may use: the canvas rect and the window intersected (so a scrolled or off-screen canvas cannot point the
 * menu outside the window), less the node studio sidebar on the left, with a margin on every side. Without a canvas rect (the
 * canvas is not mounted yet, or the menu opened from the window's edge) the whole window, less the margin.
 */
export function menuBounds(
  canvas: MenuBounds | null,
  sidebarRight: number | null,
  viewport: { readonly width: number; readonly height: number },
  margin = 8,
): MenuBounds {
  if (!canvas) return { left: margin, top: margin, right: viewport.width - margin, bottom: viewport.height - margin };
  const right = Math.min(canvas.right, viewport.width) - margin;
  const left = Math.max(canvas.left, 0) + margin;
  // A sidebar that would leave no room (on a phone it lies over the whole canvas) is not a column to keep clear of.
  const besideSidebar = sidebarRight === null ? left : Math.max(left, sidebarRight + margin);
  return {
    left: besideSidebar < right ? besideSidebar : left,
    top: Math.max(canvas.top, 0) + margin,
    right,
    bottom: Math.min(canvas.bottom, viewport.height) - margin,
  };
}

/** Measures a rendered menu and writes the corrected position back; the menu is `position: fixed`, so left/top are window coordinates. Menus that open at a point also keep clear of the `obstacleSelectors` (floating panels and bars over the canvas). */
export function clampMenuElement(element: HTMLElement | null, canvas: Element | null, sidebar: Element | null, obstacleSelectors: readonly string[] = []): void {
  if (!element) return;
  const rect = element.getBoundingClientRect();
  const bounds = menuBounds(
    canvas?.getBoundingClientRect() ?? null,
    // The sidebar is a column beside the canvas only on a wide window, as for the selection toolbar.
    window.matchMedia("(min-width: 801px)").matches ? sidebar?.getBoundingClientRect().right ?? null : null,
    { width: window.innerWidth, height: window.innerHeight },
  );
  const obstacles = obstacleSelectors.flatMap((selector) => visibleBoxesOf(selector));
  const { left, top } = avoidObstacles({ left: rect.left, top: rect.top, width: rect.width, height: rect.height }, bounds, obstacles);
  element.style.left = `${left}px`;
  element.style.top = `${top}px`;
}

/** The canvas a menu belongs to: the flow area (the sidebar is excluded from the bounds separately), or the wrapper as a fallback. */
export function menuCanvasOf(scope: ParentNode = document): Element | null {
  return scope.querySelector(".node-canvas .react-flow") ?? scope.querySelector(".node-canvas");
}

/** What floats over the canvas and is not part of it: the right panel (a drawer over the canvas on a narrow window) and the output review and batch bars. */
export const CANVAS_OVERLAY_SELECTORS = [".right-panel", ".node-output-review-panel", ".node-batch-bar"] as const;

/**
 * A point of the window moved to where a node or a menu opened there can be seen: inside the canvas, clear of the sidebar and of the overlays.
 * Without a canvas (not mounted) the point is returned as it is.
 */
export function visiblePointOfCanvas(point: { readonly x: number; readonly y: number }, scope: ParentNode = document): { x: number; y: number } {
  const canvas = menuCanvasOf(scope);
  if (!canvas) return { x: point.x, y: point.y };
  const bounds = menuBounds(
    canvas.getBoundingClientRect(),
    window.matchMedia("(min-width: 801px)").matches ? scope.querySelector(".node-studio-sidebar")?.getBoundingClientRect().right ?? null : null,
    { width: window.innerWidth, height: window.innerHeight },
  );
  const obstacles = CANVAS_OVERLAY_SELECTORS.flatMap((selector) => visibleBoxesOf(selector, scope));
  const at = avoidObstacles({ left: point.x, top: point.y, width: 1, height: 1 }, bounds, obstacles);
  return { x: at.left, y: at.top };
}

/** What floats over the canvas that the selection toolbox has to keep 8px clear of: every panel and bar, the status line, the add button and the hint, besides the overlays above. */
export const TOOLBOX_OBSTACLE_SELECTORS = [".react-flow__panel", ".node-studio-status", ".node-canvas__add-root", ".node-canvas__hint", ...CANVAS_OVERLAY_SELECTORS] as const;
/** Window width <= 680: the template setup panel is placed under the toolbox, so it is not an obstacle to it. */
export const TOOLBOX_OBSTACLE_SELECTORS_PHONE = [".react-flow__panel:not(.template-setup-panel)", ...TOOLBOX_OBSTACLE_SELECTORS.slice(1)] as const;

export type ToolboxPlacement = "above" | "below" | "dock";
export interface ToolboxPlaceInput {
  /** Where xyflow put the toolbox, with no correction applied. */
  readonly raw: MenuRect;
  /** The union of the selected nodes' boxes. */
  readonly selection: MenuBounds;
  /** `menuBounds` of the canvas. */
  readonly bounds: MenuBounds;
  readonly obstacles: readonly MenuBounds[];
  /** One `headingStrip` per selected node; only the dock keeps clear of them. */
  readonly headings: readonly MenuBounds[];
  /** Where the dock starts: left of the column + 12, and below the run bar. */
  readonly dock: { readonly left: number; readonly top: number };
  /** Window wider than 800px: the toolbox follows its node. Otherwise it only docks. */
  readonly follow: boolean;
}

const inflateBox = (box: MenuBounds, by: number): MenuBounds => ({ left: box.left - by, top: box.top - by, right: box.right + by, bottom: box.bottom + by });

/** The add button keeps its right-hand column and CSS starting height, clear of the same floating obstacles as the toolbox. */
export function placeCanvasAddButton(raw: MenuRect, bounds: MenuBounds, obstacles: readonly MenuBounds[], gap = 8): { left: number; top: number } {
  return avoidObstacles(raw, { ...bounds, left: raw.left, right: raw.left + raw.width, top: raw.top }, obstacles.map((obstacle) => inflateBox(obstacle, gap)), 0);
}

/** The left edge on the row at `top` that is inside `bounds`, clear of the (inflated) obstacles and attached to the selection, nearest to `x0` (the left one on a tie); null when the row has none. */
function pickToolboxRow(size: { readonly width: number; readonly height: number }, top: number, x0: number, input: Pick<ToolboxPlaceInput, "selection" | "bounds">, inflated: readonly MenuBounds[]): number | null {
  const { selection, bounds } = input;
  const boxAt = (left: number): MenuBounds => ({ left, top, right: left + size.width, bottom: top + size.height });
  const blockers = (left: number) => inflated.filter((obstacle) => boxesOverlap(boxAt(left), obstacle));
  const needed = Math.min(44, size.width, selection.right - selection.left);
  const usable = (left: number) => {
    const box = boxAt(left);
    const inside = box.left >= bounds.left && box.right <= bounds.right && box.top >= bounds.top && box.bottom <= bounds.bottom;
    const attached = Math.min(box.right, selection.right) - Math.max(box.left, selection.left) >= needed;
    return inside && attached && blockers(left).length === 0;
  };
  const lefts = [x0, ...blockers(x0).flatMap((obstacle) => [obstacle.left - size.width, obstacle.right])];
  return lefts.filter(usable).sort((a, b) => Math.abs(a - x0) - Math.abs(b - x0) || a - b)[0] ?? null;
}

/**
 * Where the selection toolbox sits: on the row above the selection (where xyflow put it), else on the row below it, each only where it is
 * clear of everything floating over the canvas by `gap` and still attached to the selection; else docked under the run bar. Window coordinates.
 */
export function placeSelectionToolbox(input: ToolboxPlaceInput, gap = 8): { placement: ToolboxPlacement; left: number; top: number } {
  const { raw, selection, bounds, obstacles, headings, dock, follow } = input;
  const size = { width: raw.width, height: raw.height };
  if (follow) {
    const x0 = raw.left + clampShift(raw.left, raw.left + raw.width, bounds.left, bounds.right);
    const inflated = obstacles.map((obstacle) => inflateBox(obstacle, gap));
    const rows = [["above", raw.top], ["below", selection.bottom + gap]] as const;
    for (const [placement, top] of rows) {
      const left = pickToolboxRow(size, top, x0, input, inflated);
      if (left !== null) return { placement, left, top };
    }
  }
  // The dock starts under the bar, so its area begins at its own top: it never climbs back toward the bar.
  const at = avoidObstacles({ left: dock.left, top: dock.top, ...size }, { ...bounds, top: dock.top }, [...obstacles, ...headings], gap);
  return { placement: "dock", ...at };
}
