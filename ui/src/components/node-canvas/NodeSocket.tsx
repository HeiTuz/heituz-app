import { useMemo } from "react";
import { Handle, Position } from "@xyflow/react";
import { useShallow } from "zustand/react/shallow";
import { ORIGINAL_SLOT, shownInputCount, usesOriginalSlot, type SlotEdge } from "../../../../shared/workflow/imageInputSlots";
import { imgHandleOf } from "../../../../shared/workflow/edgePorts";
import { useAppStore, type ImageNodeData } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { nodeMaxImageInputs } from "../../lib/imageInputSlots";

export function NodeSocket({ id, label, output = false, media = "text", badge = null, badgeTitle = null, slot = null }: { id: string; label: string; output?: boolean; media?: "text" | "image" | "images" | "video"; badge?: string | null; badgeTitle?: string | null; slot?: number | null }) {
  const props = { id, type: output ? "source" as const : "target" as const, position: output ? Position.Right : Position.Left, className: "node-socket__handle", "aria-label": label };
  const ring = media === "images" ? <rect x="1" y="1" width="14" height="14" fill="none" stroke="currentColor" />
    : media === "video" ? <rect x="1" y="1" width="14" height="14" fill="none" stroke="currentColor" strokeDasharray="2 2" /> : null;
  const glyph = <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">{media === "text" ? <circle cx="8" cy="8" r="4" fill="currentColor" /> : <><rect x="4" y="4" width="8" height="8" fill="currentColor" />{ring}</>}</svg>;
  const slotProps = slot !== null ? { "data-slot": String(slot) } : {};
  return <div className={`node-socket${output ? " node-socket--output" : ""}`} data-media={media} {...slotProps}>
    {media === "text" ? <Handle {...props} data-port="text">{glyph}</Handle> : media === "image" ? <Handle {...props} data-port="image">{glyph}</Handle> : media === "video" ? <Handle {...props} data-port="video">{glyph}</Handle> : <Handle {...props} data-port="images">{glyph}</Handle>}
    <span>{label}</span>
    {badge ? <span className="node-socket__badge" data-testid="node-original-badge" title={badgeTitle ?? undefined}>{badge}</span> : null}
  </div>;
}

export function ImageInputSockets({ id, data }: { id: string; data: ImageNodeData }) {
  const { t } = useI18n();
  const slotState = useAppStore(useShallow(s => ({ modelCapabilities: s.modelCapabilities, provider: s.provider, imageModel: s.imageModel, imageToolModel: s.imageToolModel, referenceLimit: s.referenceLimit })));
  const graphEdges = useAppStore(s => s.graphEdges);
  const { inputCount, provider, model } = data;
  const shown = useMemo(
    () => shownInputCount(inputCount, graphEdges as SlotEdge[], id, nodeMaxImageInputs(slotState, { provider, model })),
    [inputCount, provider, model, graphEdges, slotState, id],
  );
  // A boolean, so the node re-renders only when the badge flips, not on every change of the graph.
  const original = useAppStore(s => usesOriginalSlot(s.graphNodes, s.graphEdges as SlotEdge[], id));
  return <div className="node-sockets" data-dense={shown >= 5 ? "true" : undefined}><NodeSocket id="prompt-in" label={t("node.socketPrompt")} />
    {Array.from({ length: shown }, (_, i) => i + 1).map((slot) => (
      <NodeSocket key={slot} id={imgHandleOf(slot)} label={imgHandleOf(slot)} media="image" slot={slot}
        badge={slot === ORIGINAL_SLOT && original ? t("node.socketOriginal") : null}
        badgeTitle={slot === ORIGINAL_SLOT && original ? t("node.socketOriginalTitle") : null} />
    ))}</div>;
}

export function ImageOutputSockets() {
  const { t } = useI18n();
  return <div className="node-sockets"><NodeSocket id="image-out" label={t("node.socketImage")} output media="image" />
    <NodeSocket id="images-out" label={t("node.socketImages")} output media="images" /></div>;
}
