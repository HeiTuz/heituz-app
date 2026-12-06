import { useState } from "react";
import type { NodeProps } from "@xyflow/react";
import { useI18n } from "../../i18n";
import { useAppStore, type GraphNode } from "../../store/useAppStore";
import { savedNodeImages, savedNodeImagePrompts, savingProgress, downloadImageArchive, downloadImage } from "../../lib/nodeSaveImages";
import { handleError } from "../../lib/errorHandler";
import { nodeDownloadFailure } from "../../i18n/nodeSave";
import { NodeSocket } from "./NodeSocket";
import { NodeImageSlides, slideIndex } from "./NodeImageSlides";

/** The "wide" view is node data so it is saved and restored with the graph; it is not a run parameter. */
function toggleWide(id: string) {
  const state = useAppStore.getState();
  state.recordGraphHistory("node-wide");
  useAppStore.setState({ graphNodes: state.graphNodes.map(node => {
    if (node.id !== id) return node;
    const { wide, ...rest } = node.data;
    return { ...node, data: wide ? rest : { ...rest, wide: true } };
  }) });
  state.scheduleGraphSave();
}

/** The prompt the shown image was sent with, two lines until opened (U3c: shown only when the images have different prompts). */
function SlidePrompt({ text }: { text: string | undefined }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  if (!text) return null;
  return <div className={`image-save-node__prompt nodrag${open ? " is-open" : ""}`}>
    <p title={text}>{text}</p>
    <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? t("node.promptLess") : t("node.promptMore")}</button>
  </div>;
}

export function ImageSaveNode({ id, selected, data }: NodeProps<GraphNode>) {
  const { t, locale } = useI18n(), [busy, setBusy] = useState(false), [index, setIndex] = useState(0), [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [saved, setSaved] = useState<ReadonlySet<string>>(new Set()), [zipCount, setZipCount] = useState(0);
  const nodes = useAppStore(state => state.graphNodes), edges = useAppStore(state => state.graphEdges);
  const images = savedNodeImages(id, nodes, edges);
  const progress = savingProgress(id, nodes, edges);
  const current = images[slideIndex(index, images.length)];
  const prompts = savedNodeImagePrompts(id, nodes, edges);
  // Picks and "saved" marks are screen-only, never written to node data. When the list changes, those of images that left it are dropped.
  const imagesKey = images.join("\n"), [pickedFor, setPickedFor] = useState(imagesKey);
  if (pickedFor !== imagesKey) {
    setPickedFor(imagesKey); setPicked(new Set(images.filter(url => picked.has(url)))); setSaved(new Set(images.filter(url => saved.has(url)))); setZipCount(0);
  }
  const pickedNow = images.filter(url => picked.has(url));
  const showDownloadError = () => useAppStore.getState().showToast(nodeDownloadFailure[locale], true);
  const reportError = (error: unknown) => handleError(error, { showErrorCard: showDownloadError, showToast: showDownloadError });
  const saveOne = async (url: string) => {
    if (busy) return;
    setBusy(true); setZipCount(0);
    setSaved(prev => { const next = new Set(prev); next.delete(url); return next; });
    try { await downloadImage(url); setSaved(prev => new Set(prev).add(url)); }
    catch (error) { reportError(error); }
    finally { setBusy(false); }
  };
  const saveAll = async () => {
    if (busy || !images.length) return;
    const urls = pickedNow.length ? pickedNow : images;
    setBusy(true); setZipCount(0);
    setSaved(prev => new Set([...prev].filter(url => !urls.includes(url))));
    try { await downloadImageArchive(urls); setSaved(prev => new Set([...prev, ...urls])); setZipCount(urls.length); }
    catch (error) { reportError(error); }
    finally { setBusy(false); }
  };
  const wide = data?.wide === true;
  // The header says what is still to be saved, never that it is saved: the files are downloaded only on a button press.
  const doneText = zipCount ? t("node.savedZip", { count: zipCount }) : current && saved.has(current) ? t("node.savedOne") : "";
  return <section className={`workflow-node image-save-node${wide ? " image-save-node--wide" : ""}${selected ? " is-selected" : ""}`} aria-label={t("node.saveImages")}>
    <header>{t("node.saveImages")}{progress ? <small role="status">{t("node.generatingProgress", progress)}</small>
      : images.length ? <small role="status">{t("node.toSaveCount", { count: images.length })}</small> : null}
      <button className="image-save-node__wide nodrag" type="button" aria-pressed={wide} onClick={() => toggleWide(id)}>{t("node.slideWide")}</button>
    </header>
    <NodeSocket id="images-in" label={t("node.socketImages")} media="images" />
    <NodeImageSlides images={images} index={index} onIndexChange={next => { setIndex(next); setZipCount(0); }}
      emptyLabel={progress ? t("node.generatingProgress", progress) : undefined} onSaveImage={url => { void saveOne(url); }}
      picked={picked} onTogglePick={url => setPicked(prev => {
        const next = new Set(prev);
        if (next.has(url)) next.delete(url); else next.add(url);
        return next;
      })} />
    <SlidePrompt key={current} text={current ? prompts.get(current) : undefined} />
    <small className="image-save-node__done" role="status">{doneText}</small>
    <div className="image-save-node__actions">
      <button className="btn is-primary nodrag" type="button" disabled={!current || busy} onClick={() => { if (current) void saveOne(current); }}>{busy ? t("node.saving") : t("node.saveCurrent")}</button>
      {images.length > 1 ? <button className="btn nodrag" type="button" disabled={busy}
        onClick={() => void saveAll()}>{busy ? t("node.saving") : pickedNow.length ? t("node.savePicked", { count: pickedNow.length }) : t("node.saveAll")}</button> : null}
      {images.length > 1 && pickedNow.length ? <button className="btn nodrag" type="button" onClick={() => setPicked(new Set())}>{t("node.pickClear")}</button> : null}
    </div>
  </section>;
}
