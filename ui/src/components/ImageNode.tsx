import { memo, useCallback, useRef, useState, type ClipboardEvent, type CSSProperties, type DragEvent } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { useAppStore, type ImageNodeData, type GraphNode } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { isManagedProvider } from '../lib/customerDisplay';
import { ManagedNodeModel } from './node-canvas/ManagedNodeModel';
import { WorkflowDraftSettings } from './node-canvas/WorkflowDraftSettings';
import { NodeImageOptions } from './node-canvas/NodeImageOptions';
import { NodeResultSettings } from './node-canvas/NodeResultSettings';
import { isVideoUrl } from "../lib/videoMedia";
import { SavePromptPopover } from "./SavePromptPopover";
import { NodeIdentityHeader } from "./node-canvas/NodeIdentityHeader";
import { nodeModelLabel } from "../lib/nodeModelLabel";
import { NodeImagePreview } from "./node-canvas/NodeImagePreview";
import { NodePreviewSection } from "./node-canvas/NodePreviewSection";
import { NodeBatchResults } from "./node-canvas/NodeBatchResults";
import { ImageInputSockets, ImageOutputSockets } from "./node-canvas/NodeSocket";
import { NodeInputCount } from "./node-canvas/NodeInputCount";
import { getPreviewWidth, NODE_PREVIEW_HEIGHT } from "../lib/nodePreviewWidth";
import { nodeReferenceLimit } from "../lib/referenceLimits";
import { PhosphorIcon } from "./icons/PhosphorIcon";
import { IconButton } from "./ui";
import { ImageNodeFooter } from "./node-canvas/ImageNodeFooter";
import { NodeBillingBadge } from "./node-canvas/NodeBillingBadge";
import { nodeStatusLabel } from "./node-canvas/imageNodeStatus";

const NODE_HANDLE_POSITIONS = [
  { id: "top", position: Position.Top },
  { id: "right", position: Position.Right },
  { id: "bottom", position: Position.Bottom },
  { id: "left", position: Position.Left },
] as const;

function ImageNodeImpl({ id, data, selected }: NodeProps<GraphNode>) {
  const { t } = useI18n();
  const d = data as ImageNodeData;
  const inheritedProvider = useAppStore(s => s.provider), inheritedModel = useAppStore(s => s.imageModel);
  const managed = isManagedProvider(d.provider ?? inheritedProvider);
  const updateNodePrompt = useAppStore((s) => s.updateNodePrompt);
  const addNodeReferences = useAppStore((s) => s.addNodeReferences);
  const addNodeReferenceFromUrl = useAppStore((s) => s.addNodeReferenceFromUrl);
  const readDroppedImageMetadata = useAppStore((s) => s.readDroppedImageMetadata);
  const removeNodeReference = useAppStore((s) => s.removeNodeReference);
  const fileInput = useRef<HTMLInputElement>(null);
  const [isDraggingRef, setIsDraggingRef] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const refs = d.referenceImages ?? [];
  const isBusy = d.status === "pending" || d.status === "reconciling";
  const refLimit = useAppStore((s) => nodeReferenceLimit(s, d));
  const canAttachRefs = !isBusy && refs.length < refLimit;
  const nodeStyle = {
    "--node-preview-w": `${getPreviewWidth(d)}px`,
    "--node-preview-h": `${NODE_PREVIEW_HEIGHT}px`,
  } as CSSProperties;

  const onPromptChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => updateNodePrompt(id, e.target.value),
    [id, updateNodePrompt],
  );

  const extractClipboardImages = (items: DataTransferItemList | null): File[] => {
    if (!items) return [];
    const files: File[] = [];
    for (const it of Array.from(items)) {
      if (it.kind !== "file") continue;
      if (!it.type.startsWith("image/")) continue;
      const f = it.getAsFile();
      if (f) files.push(f);
    }
    return files;
  };

  const handleNodeImageFiles = async (files: File[]) => {
    if (files.length === 0) return;
    if (files.length === 1) {
      const handled = await readDroppedImageMetadata(files[0], id);
      if (handled) return;
    }
    await addNodeReferences(id, files);
  };

  const onDropRefs = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingRef(false);
    // Internal gallery/history drag — payload is a URL, not a File
    const refData = e.dataTransfer.getData("application/imggen2-ref");
    if (refData) {
      if (!canAttachRefs) return;
      try {
        const item = JSON.parse(refData) as { image?: string; url?: string; filename?: string };
        const src = item.url || item.image;
        if (src) void addNodeReferenceFromUrl(id, src, item.filename);
      } catch { /* ignore malformed */ }
      return;
    }
    const files = Array.from(e.dataTransfer.files).filter((f) =>
      f.type.startsWith("image/"),
    );
    if (files.length === 1) {
      const handled = await readDroppedImageMetadata(files[0], id);
      if (handled) return;
    }
    if (!canAttachRefs) return;
    if (files.length > 0) void addNodeReferences(id, files);
  };

  const onDragOverRefs = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (canAttachRefs && !isDraggingRef) setIsDraggingRef(true);
  };

  const onDragLeaveRefs = (e: DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setIsDraggingRef(false);
  };

  const onPasteRefs = (e: ClipboardEvent<HTMLDivElement>) => {
    const files = extractClipboardImages(e.clipboardData?.items ?? null);
    if (files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (!canAttachRefs) return;
    const room = refLimit - refs.length;
    void addNodeReferences(id, files.slice(0, room));
  };

  // A node held by the ledger says what is known - never "failed, retry": the earlier work may have been billed.
  const statusLabel = nodeStatusLabel(d, t, managed);

  return (
    <div
      className={`image-node image-node--${d.status}${selected ? " image-node--selected" : ""}`}
      style={nodeStyle}
    >
      {NODE_HANDLE_POSITIONS.map(({ id: handleId, position }) => (
        <Handle
          key={`target-${handleId}`}
          type="target"
          id={`target-${handleId}`}
          data-port="image"
          position={position}
          className={`image-node__handle image-node__handle--target image-node__handle--${handleId}`}
        />
      ))}
      <NodeIdentityHeader nodeId={id} title={nodeModelLabel(t, d.provider ?? inheritedProvider, d.model ?? (d.provider ? null : inheritedModel), !!d.video || !!d.videoContinuity)} badge={<NodeBillingBadge provider={d.provider} />} />
      <ImageInputSockets id={id} data={d} />
      <NodePreviewSection id={id} data={d} statusLabel={statusLabel}>
        {d.imageUrl && d.status !== "asset-missing" ? (
          isVideoUrl(d.imageUrl) ? (
            <video src={d.imageUrl} controls loop playsInline muted className="image-node__video nodrag" />
          ) : (
            <NodeImagePreview imageUrl={d.imageUrl} prompt={d.prompt || ""} />
          )
        ) : isBusy && d.partialImageUrl ? (
          <img
            className="image-node__partial"
            src={d.partialImageUrl}
            alt={t("node.partialImageAlt")}
          />
        ) : isBusy ? (
          <div className="image-node__skeleton" />
        ) : d.status === "asset-missing" ? (
          <div className="image-node__placeholder">{t("node.noAsset")}</div>
        ) : d.status === "stale" ? (
          <div className="image-node__placeholder">{t("node.stateStale")}</div>
        ) : (
          <div className="image-node__placeholder">{t("node.noImage")}</div>
        )}
      </NodePreviewSection>
      <div
        className={`image-node__composer nodrag${isDraggingRef ? " is-dragging" : ""}`}
        onDrop={(event) => void onDropRefs(event)}
        onDragOver={onDragOverRefs}
        onDragLeave={onDragLeaveRefs}
        onPaste={onPasteRefs}
      >
        {refs.length > 0 ? (
          <div className="image-node__refs">
            {refs.map((src, i) => (
              <div
                key={i}
                className="image-node__ref-chip"
                title={t("node.refAlt", { n: i + 1 })}
              >
                <img src={src} alt={t("node.refAlt", { n: i + 1 })} />
                <span className="image-node__ref-role" aria-hidden="true">{t("node.refRole", { n: i + 1 })}</span>
                <button
                  type="button"
                  className="image-node__ref-remove"
                  onClick={() => removeNodeReference(id, i)}
                  disabled={isBusy}
                  aria-label={t("node.removeRef", { n: i + 1 })}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        ) : null}
        <textarea
          className="image-node__prompt"
          value={d.prompt}
          onChange={onPromptChange}
          onKeyDown={(e) => e.stopPropagation()}
          placeholder={d.parentServerNodeId ? t("node.editPromptPlaceholder") : t("node.promptPlaceholder")}
          rows={2}
          disabled={isBusy}
        />
        <ManagedNodeModel id={id} model={d.model} provider={d.provider ?? inheritedProvider} video={!!d.video || !!d.videoContinuity} disabled={isBusy} />
        <NodeResultSettings data={d}/>
        <NodeInputCount id={id} data={d}/><NodeImageOptions id={id} data={d}/><NodeBatchResults id={id} data={d}/><ImageOutputSockets />
        <div className="image-node__composer-bar">
          <WorkflowDraftSettings data={d}/>
          <button
            type="button"
            className="image-node__attach"
            onClick={() => canAttachRefs && fileInput.current?.click()}
            disabled={!canAttachRefs}
            title={d.parentServerNodeId ? t("node.nodeRefsUsedWithParent") : t("node.attachRefTitle")}
          >
            {t("node.attachRef")}
          </button>
          {isDraggingRef ? (
            <span className="image-node__drop-hint">{t("node.dropRefs")}</span>
          ) : refs.length > 0 ? (
            <span className="image-node__ref-count">{refs.length}/{refLimit}</span>
          ) : null}
        </div>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length > 0) void handleNodeImageFiles(files);
            e.target.value = "";
          }}
        />
      </div>
      <ImageNodeFooter id={id} data={d} managed={managed} statusLabel={statusLabel} saveControl={
        <div style={{ position: "relative" }}>
          <IconButton
            variant="ghost"
            size="sm"
            onClick={() => setSaveOpen((v) => !v)}
            disabled={!d.prompt?.trim()}
            title={t("promptLibrary.saveTitle")}
            label={t("promptLibrary.saveTitle")}
            aria-haspopup="dialog"
            aria-expanded={saveOpen}
            icon={/* Bookmark, not a star: this opens the save-prompt popover. A favorite
                star here would claim an action the button does not perform. */
              <PhosphorIcon name="bookmark-simple" size={15} />}
          />
          {saveOpen && (
            <SavePromptPopover
              text={d.prompt || ""}
              onClose={() => setSaveOpen(false)}
            />
          )}
        </div>
      } />
      {NODE_HANDLE_POSITIONS.map(({ id: handleId, position }) => (
        <Handle
          key={`source-${handleId}`}
          type="source"
          id={`source-${handleId}`}
          data-port="image"
          position={position}
          className={`image-node__handle image-node__handle--source image-node__handle--${handleId}`}
        />
      ))}
    </div>
  );
}

export const ImageNode = memo(ImageNodeImpl);
