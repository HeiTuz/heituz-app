import { useRef, useState, type DragEvent } from "react";
import { useAppStore } from "../../store/useAppStore";
import { importLocalImage } from "../../lib/api-generation";
import { getAssetById } from "../../lib/api-assets";
import { assetReferenceChoices, type NodeReferenceChoice } from "../../lib/nodeReferenceLibrary";
import { referencePathsOf } from "../../../../shared/workflow/referencePaths";
import { useI18n } from "../../i18n";
import { nodeReferenceCopy } from "../../i18n/nodeReference";
import { stylingText } from "../../i18n/stylingNode";
import { setSlotPhotos } from "../../lib/stylingNode";
import type { StylingSlot } from "../../../../shared/workflow/styling";

export type ReferenceLoadOutcome = "loaded" | "canceled" | "failed";

/** `slot` names a photo slot of a styling node: the photos go straight into `slots[slot]` (and its prompt is composed again), not into the node's own reference. */
export function useNodeReferenceLoad(id: string, slot?: StylingSlot) {
  const { locale } = useI18n(), copy = nodeReferenceCopy[locale];
  const lock = useRef(false);
  const epoch = useRef(0);
  const [busy, setBusy] = useState(false), [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const running = useAppStore(state => state.nodeRunPlan !== null || state.nodeBatchRunning);
  const available = (sessionId: string | null) => {
    const state = useAppStore.getState();
    return state.activeSessionId === sessionId && !state.nodeRunPlan && !state.nodeBatchRunning && state.graphNodes.some(node => node.id === id);
  };
  const load = async (resolveChoice: (isCurrent: () => boolean) => Promise<NodeReferenceChoice>): Promise<ReferenceLoadOutcome> => {
    const sessionId = useAppStore.getState().activeSessionId;
    if (lock.current || !available(sessionId)) return "canceled";
    const attempt = ++epoch.current;
    const isCurrent = () => epoch.current === attempt && available(sessionId);
    lock.current = true; setBusy(true); setError("");
    try {
      const choice = await resolveChoice(isCurrent);
      if (!isCurrent()) return "canceled";
      const paths = referencePathsOf(choice.paths);
      if (!paths) throw new Error("INVALID_REFERENCE_PATHS");
      if (slot) {
        const put = setSlotPhotos(id, slot, paths);
        if (put === "ok") return "loaded";
        setError(stylingText(locale, put === "locked" ? "slotLockedLoad" : put === "duplicate" ? "slotDuplicate" : "slotLoadFailed"));
        return "failed";
      }
      const state = useAppStore.getState();
      state.recordGraphHistory("reference-load");
      useAppStore.setState({ graphNodes: state.graphNodes.map(node => {
        if (node.id !== id) return node;
        const data: typeof node.data & { referencePaths?: unknown; resolvedRevision?: unknown } = { ...node.data };
        delete data.referencePaths; delete data.resolvedRevision;
        return { ...node, data: { ...data, elementId: choice.elementId ?? null, ...(choice.elementId ? {} : { referencePaths: [...paths] }),
          elementName: choice.name, notesPreview: "", thumbnailUrl: `/generated/${paths[0].split("/").map(encodeURIComponent).join("/")}`,
          refCount: paths.length, missing: false } };
      }) });
      useAppStore.getState().scheduleGraphSave();
      return "loaded";
    } catch { if (isCurrent()) { setError(copy.failed); return "failed"; } return "canceled"; }
    finally { if (epoch.current === attempt) { lock.current = false; setBusy(false); } }
  };
  const loadFiles = (files: readonly File[]) => {
    if (files.length < 1 || files.length > 6 || files.some(file => file.type ? !["image/png", "image/jpeg", "image/webp"].includes(file.type) : !/\.(png|jpe?g|webp)$/i.test(file.name))) {
      setError(copy.invalid); return;
    }
    void load(async isCurrent => {
      const items = [];
      for (const file of files) {
        if (!isCurrent()) throw new Error("REFERENCE_LOAD_CANCELED");
        items.push(await importLocalImage(file));
      }
      const paths = items.map(item => item.filename);
      if (paths.some(path => !path)) throw new Error("REFERENCE_IMPORT_MISSING_FILE");
      return { id: "local", name: files[0].name, paths: paths.filter((path): path is string => Boolean(path)), thumbnail: "" };
    });
  };
  const onDragOver = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault(); event.stopPropagation();
    event.dataTransfer.dropEffect = busy || running ? "none" : "copy";
    setDragging(!busy && !running);
  };
  const onDrop = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault(); event.stopPropagation(); setDragging(false);
    if (!busy && !running) loadFiles(Array.from(event.dataTransfer.files));
  };
  return { busy, disabled: busy || running, error, dragging, onDragOver, onDrop,
    cancel: () => { epoch.current++; lock.current = false; setBusy(false); setError(""); },
    onDragLeave: () => setDragging(false), loadFiles, loadChoice: (choice: NodeReferenceChoice) => load(async () => {
      if (!choice.elementId) return choice;
      const fresh = assetReferenceChoices([(await getAssetById(choice.elementId)).asset])[0];
      if (!fresh) throw new Error("REFERENCE_NOT_FOUND");
      return fresh;
    }) };
}
