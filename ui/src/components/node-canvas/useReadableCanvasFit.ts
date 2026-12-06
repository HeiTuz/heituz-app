import { useEffect, useRef } from "react";
import { useNodesInitialized, useReactFlow } from "@xyflow/react";
import { useAppStore } from "../../store/useAppStore";
import { REQUEST_LIFE_MS, centeredViewport, shouldFollow, useNodeFocus, type FocusFrame } from "../../store/storeGraphNodeFocus";
import { readableViewport } from "./readableViewport";
import { rootScale, rootScaleFloor } from "../../lib/rootScale";

const PHONE_QUERY = "(max-width: 680px)";
const PHONE_FLOOR = 1;
const DESKTOP_FLOOR = 0.8;
const CHROME_GAP = 16;
const TOOLBOX_ROOM = 56;

function chromeClearance(): { left: number; top: number } | null {
  const canvas = document.querySelector(".node-canvas")?.getBoundingClientRect();
  if (!canvas) return null;
  const toolbar = document.querySelector(".node-studio-toolbar")?.getBoundingClientRect();
  const top = (toolbar?.bottom ?? canvas.top) - canvas.top + 8;
  if (window.matchMedia(PHONE_QUERY).matches) return { left: 12, top };
  const sidebar = document.querySelector(".node-studio-sidebar")?.getBoundingClientRect();
  return { left: (sidebar?.right ?? canvas.left) - canvas.left + CHROME_GAP * rootScale(), top };
}

/** After the first fit of a session: runs once its nodes and the toolbar have their measured sizes. */
export function useReadableCanvasFit(): void {
  const ready = useNodesInitialized();
  const sessionId = useAppStore((state) => state.activeSessionId);
  const { getNodes, getNodesBounds, getViewport, setViewport } = useReactFlow();
  const settled = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || !sessionId || settled.current === sessionId) return;
    settled.current = sessionId;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const clear = chromeClearance();
        const nodes = getNodes();
        if (!clear || nodes.length === 0) return;
        const floor = window.matchMedia(PHONE_QUERY).matches ? PHONE_FLOOR : DESKTOP_FLOOR;
        const next = readableViewport(getViewport(), { bounds: getNodesBounds(nodes), floor, clear });
        if (next) void setViewport(next);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [getNodes, getNodesBounds, getViewport, ready, sessionId, setViewport]);
}

/** What the chrome covers on each side of the canvas, measured now: the sidebar (and its open panel) on the left, the run bar on top, the controls at the foot. */
function focusFrame(): FocusFrame | null {
  const canvas = document.querySelector(".node-canvas")?.getBoundingClientRect();
  const clear = chromeClearance();
  if (!canvas || !clear) return null;
  const phone = window.matchMedia(PHONE_QUERY).matches;
  // The selection toolbox floats just above the chosen node (on a phone, in the row under the run bar): the node is kept that far below the run bar, so the toolbox is not on it.
  const scale = rootScale();
  return { width: canvas.width, height: canvas.height, clear: { left: clear.left, top: clear.top + TOOLBOX_ROOM * scale, right: CHROME_GAP * scale, bottom: (phone ? 72 : 64) * rootScaleFloor() } };
}

const SETTLE_FRAMES = 2;
const SETTLE_GIVE_UP = 60;
const FLASH_MS = 1400;

/** A short outline on the node that was brought into view, so the eye finds it. The attribute is the whole mechanism: the stylesheet draws it. */
function flashNode(id: string): void {
  const element = Array.from(document.querySelectorAll<HTMLElement>("[data-id]")).find((candidate) => candidate.dataset.id === id && candidate.classList.contains("react-flow__node"));
  if (!element) return;
  element.setAttribute("data-node-flash", "");
  setTimeout(() => element.removeAttribute("data-node-flash"), FLASH_MS);
}

/**
 * Takes the canvas to the node a request names (a node that was added, a node whose run ended or failed), once the layout has stopped moving: the
 * panel an added node opens, the sidebar and the node's own size all change the visible part, so the move waits until the canvas box, the chrome and
 * the node's measured size have been the same for two frames. The person's own moving of the canvas is not overridden by a run's end.
 */
export function useNodeFocusFollow(): void {
  const request = useNodeFocus((state) => state.request);
  const { getNode, getViewport, setViewport } = useReactFlow();
  useEffect(() => {
    if (!request) return;
    const { seq, clientId, reason, at } = request;
    if (Date.now() - at > REQUEST_LIFE_MS) { useNodeFocus.getState().take(seq); return; }
    let frame = 0, steady = 0, waited = 0, last = "";
    const step = () => {
      const node = getNode(clientId);
      const box = focusFrame();
      const measured = node?.measured;
      const reading = JSON.stringify([box, measured?.width, measured?.height]);
      waited += 1;
      steady = reading === last ? steady + 1 : 0;
      last = reading;
      const ready = node && box && measured?.width && measured.height && steady >= SETTLE_FRAMES;
      if (!ready && waited < SETTLE_GIVE_UP) { frame = requestAnimationFrame(step); return; }
      useNodeFocus.getState().take(seq);
      if (!node || !box) return;
      const seen = useNodeFocus.getState();
      if (!shouldFollow(reason, { now: Date.now(), lastPanAt: seen.lastPanAt, panning: seen.panning })) return;
      const phone = window.matchMedia(PHONE_QUERY).matches;
      const next = centeredViewport({ x: node.position.x, y: node.position.y, width: measured?.width ?? 320, height: measured?.height ?? 480 }, getViewport().zoom, box, phone ? PHONE_FLOOR : DESKTOP_FLOOR);
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      void setViewport(next, { duration: calm ? 0 : 240 });
      flashNode(clientId);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [getNode, getViewport, request, setViewport]);
}
