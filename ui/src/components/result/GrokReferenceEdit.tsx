import { useRef, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { readFileAsDataURL } from "../../lib/image";
import { postEdit } from "../../lib/api";
import { handleError } from "../../lib/errorHandler";
import { captureLaneRequest, laneCooldownRemaining } from "../../lib/laneCooldownUi";
import { LaneCooldownNotice, useLaneCooldown } from "../form/LaneCooldownNotice";
import { capabilityForSelection, maxReferences } from "../../lib/modelCapabilitySelectors";
import { PROVIDER_REFERENCE_LIMITS } from "../../generated/providers";
import { loadCleanSourceDataUrl, responseToGenerateItem } from "../canvas-mode/canvasModeHelpers";
import type { GenerateItem } from "../../types";
import { Button, Modal, TextArea } from "../ui";
import "../../styles/grok-reference-edit.css";

function useEdit(item: GenerateItem, close: () => void) {
  const { t } = useI18n();
  const [prompt, setPrompt] = useState("");
  const [references, setReferences] = useState<Array<{ name: string; data: string }>>([]);
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(false);
  const sending = useRef(false), reading = useRef(false);
  const capabilities = useAppStore((state) => state.modelCapabilities);
  const serverLimit = useAppStore((state) => state.referenceLimit);
  const provider = item.provider === "grok-api" ? "grok-api" : "grok";
  const capability = capabilityForSelection(capabilities ?? [], { provider, model: item.model }, provider);
  const limit = Math.min(serverLimit, capability ? maxReferences(capability, true) : Math.max(0, PROVIDER_REFERENCE_LIMITS[provider].edit - 1));
  const add = async (files: File[]) => {
    if (reading.current) return;
    if (files.length + references.length > limit) { useAppStore.getState().showToast(t("grokEdit.limit", { n: limit }), true); return; }
    reading.current = true; setLoading(true);
    try { const next = await Promise.all(files.map(async (file) => ({ name: file.name, data: await readFileAsDataURL(file) }))); setReferences((current) => [...current, ...next]); }
    catch (error) { handleError(error, useAppStore.getState()); }
    finally { reading.current = false; setLoading(false); }
  };
  const run = async () => {
    if (sending.current || loading || !prompt.trim() || references.length > limit || laneCooldownRemaining(provider) > 0) return;
    sending.current = true; setBusy(true);
    const requestId = `edit_${crypto.randomUUID()}`, lane = captureLaneRequest(provider);
    try {
      const response = await postEdit({ requestId, image: await loadCleanSourceDataUrl(item), prompt: prompt.trim(), provider,
        model: item.model ?? undefined, references: references.map((reference) => reference.data), n: 1 });
      useAppStore.getState().addHistoryItem(responseToGenerateItem(response, prompt.trim())); close();
    } catch (error) { if (!useAppStore.getState().noteClassicFailure(error, requestId)) handleError(error, useAppStore.getState(), lane); }
    finally { sending.current = false; setBusy(false); }
  };
  return { prompt, setPrompt, references, limit, busy, loading, add, run, remove: (index: number) => setReferences((current) => current.filter((_, i) => i !== index)) };
}

function EditDialog({ item, close }: { readonly item: GenerateItem; readonly close: () => void }) {
  const { t } = useI18n();
  const edit = useEdit(item, close);
  const cooldown = useLaneCooldown(item.provider === "grok-api" ? "grok-api" : "grok");
  const cannotRun = edit.busy || edit.loading || !edit.prompt.trim() || edit.references.length > edit.limit || cooldown > 0;
  return (
    <Modal open labelledBy="grok-reference-edit-title" size="md" onClose={() => { if (!edit.busy) close(); }}>
      <section className="ui-dialog grok-reference-edit">
        <h2 id="grok-reference-edit-title" className="ui-dialog__title">{t("grokEdit.title")}</h2>
        <TextArea label={t("form.field.prompt")} value={edit.prompt} disabled={edit.busy} rows={4} onValueChange={edit.setPrompt} />
        <p>{t("grokEdit.limit", { n: edit.limit })}</p>
        <label>{t("grokEdit.add")}<input type="file" accept="image/*" multiple disabled={edit.busy || edit.loading || edit.references.length >= edit.limit}
          onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ""; void edit.add(files); }} /></label>
        <ul>{edit.references.map((reference, index) => <li key={`${index}-${reference.name}`}>{reference.name}
          <Button size="sm" disabled={edit.busy} onClick={() => edit.remove(index)}>{t("common.delete")}</Button>
        </li>)}</ul>
        <p>{t("grokEdit.cost")}</p>
        <LaneCooldownNotice remaining={cooldown} />
        <div className="ui-dialog__actions">
          <Button disabled={edit.busy} onClick={close}>{t("common.cancel")}</Button>
          <Button variant="primary" disabled={cannotRun} onClick={() => void edit.run()}>{edit.busy ? t("inflight.streaming") : t("grokEdit.run")}</Button>
        </div>
      </section>
    </Modal>
  );
}

/** The Grok reference edit as a dialog; the caller's own control (a menu item) opens it. */
export function GrokReferenceEditDialog({ item, open, onClose }: { readonly item: GenerateItem; readonly open: boolean; readonly onClose: () => void }) {
  return open ? <EditDialog item={item} close={onClose} /> : null;
}

export function GrokReferenceEdit({ item }: { readonly item: GenerateItem }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return <>
    <Button onClick={() => setOpen(true)}>{t("grokEdit.title")}</Button>
    <GrokReferenceEditDialog item={item} open={open} onClose={() => setOpen(false)} />
  </>;
}
