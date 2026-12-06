import { useEffect, useRef, useState, type DragEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { useMpwStore } from "../../store/mpwStore";
import { mpwErrorMessage } from "../../lib/mpwErrorMessage";
import { refineFreePrompt, refineReady, type RefineRejection } from "../../lib/stylingRefine";
import { stylingFieldLabel, stylingOptionLabel, stylingSlotLabel, stylingText, type StylingTextKey } from "../../i18n/stylingNode";
import { characterSheetOptions } from "../../lib/characterSheetOptions";
import { readFalSize } from "../../../../lib/fal/size";
import { updateNodeFalSize } from "../../lib/nodeImageOptions";
import { resyncStylingPrompt, setNodeCount, setSlotPhotos, setStylingField } from "../../lib/stylingNode";
import { STYLING_COUNTS, STYLING_TRIAL_SLOTS, groupSlotOptions, hasPhotoOnlyOptions, optionApplies, sceneOptionFields, slotOptionFields, stylingPhotoTotal, type StylingOptionField } from "../../lib/stylingModel";
import { stylingFedImage, stylingPanelProblems } from "../../lib/stylingProblems";
import {
  STYLING_FREE_TEXT_MAX, STYLING_MAX_REFERENCES, STYLING_SLOTS, stylingOf, stylingSlotLocked, stylingSlotsOf, type StylingSlot,
} from "../../../../shared/workflow/styling";
import { CharacterSheetSelect } from "./CharacterSheetSelect";
import { NodeReferenceLoader } from "./NodeReferenceLoader";
import { useNodeReferenceLoad } from "./useNodeReferenceLoad";
import "../../styles/styling-node.css";

type Scope = StylingSlot | "scene";

const generatedUrl = (path: string): string => `/generated/${path.split("/").map(encodeURIComponent).join("/")}`;

/** The first edit of a focus session is one history step; the keystrokes after it write without one. */
function useEditSession() {
  const editing = useRef(false);
  return { first: (): boolean => { const first = !editing.current; editing.current = true; return first; }, end: (): void => { editing.current = false; } };
}

function useStylingWords() {
  const { locale, t } = useI18n();
  const text = (key: StylingTextKey, vars?: Record<string, string | number>): string => stylingText(locale, key, vars);
  const person = characterSheetOptions(t);
  const optionLabel = (group: string, field: string, value: string): string => {
    const own = group === "person" && field in person ? person[field as keyof typeof person].find(([option]) => option === value)?.[1] : undefined;
    if (own) return own;
    return stylingOptionLabel(locale, group, field, value) ?? (value === "" ? stylingText(locale, "unspecified") : value);
  };
  return { locale, text, optionLabel, slotName: (slot: StylingSlot): string => stylingSlotLabel(locale, slot) };
}

function OptionSelect({ id, field, value }: { id: string; field: StylingOptionField; value: string }) {
  const { locale, optionLabel } = useStylingWords();
  const warn: StylingTextKey | null = field.group === "outer" && field.field === "closure" && value === "open" ? "warnUnbutton" : field.field === "fit" && value === "over" ? "warnOverfit" : null;
  return <>
    <CharacterSheetSelect label={stylingFieldLabel(locale, field.group, field.field) ?? field.field} value={value} allowCustom={false}
      options={field.values.map(option => [option, field.trialValues.includes(option) ? `${optionLabel(field.group, field.field, option)} · ${stylingText(locale, "slotTrial")}` : optionLabel(field.group, field.field, option)] as const)}
      onChange={next => setStylingField(id, [field.group, field.field], next)} />
    {warn ? <small role="note">{stylingText(locale, warn)}</small> : null}
  </>;
}

/** One slot: its photos (the node's own loader, bound to this slot) and the options that act on them. */
function SlotPanel({ id, slot }: { id: string; slot: StylingSlot }) {
  const { text, slotName } = useStylingWords();
  const data = useAppStore(s => s.graphNodes.find(node => node.id === id)?.data);
  const load = useNodeReferenceLoad(id, slot);
  const edit = useEditSession();
  if (!data) return null;
  const styling = stylingOf(data.styling);
  const slots = stylingSlotsOf(data.slots);
  const paths = slots[slot] ?? [];
  const locked = stylingSlotLocked(slots, slot);
  // A dress locks top and bottom: take the drop here, so it neither loads nor reaches the canvas behind.
  const refuseDrop = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = "none";
  };
  const binding = { ...load, hasReferences: paths.length > 0, blocked: locked,
    ...(locked ? { onDragOver: refuseDrop, onDrop: refuseDrop } : {}),
    clear: () => { if (!load.disabled) { load.cancel(); setSlotPhotos(id, slot, null); } } };
  const fields = slotOptionFields(slot);
  const { fallback, state, fit, trial } = groupSlotOptions(fields);
  const valueOf = (field: StylingOptionField): string => (styling[field.group] as Readonly<Record<string, string>>)[field.field] ?? "";
  const render = (list: readonly StylingOptionField[]) => list.map(field => <div key={`${field.group}.${field.field}`} className={optionApplies(slot, field, slots, styling.scene.pose) ? "styling-option" : "styling-option is-dim"}>
    <OptionSelect id={id} field={field} value={valueOf(field)} />
  </div>);
  const garment = slot === "outer" || slot === "top" || slot === "bottom" || slot === "dress";
  return <div className={`styling-slot-panel${load.dragging ? " is-dropping" : ""}`} role="group" aria-label={text("slotPanel", { slot: slotName(slot) })}
    onDragOver={binding.onDragOver} onDragLeave={binding.onDragLeave} onDrop={binding.onDrop}>
    <strong>{slotName(slot)}</strong>
    <small>{text("slotPhotoCount", { n: paths.length, max: 6 })}</small>
    {locked ? <small role="note">{text("slotLocked")}</small> : null}
    <NodeReferenceLoader binding={binding} />
    {paths.length === 0 && hasPhotoOnlyOptions(fields) ? <small role="note">{text("slotNoPhoto")}</small> : null}
    {slot === "shoes" && paths.length > 0 ? <small role="note">{text("shoesPhotoNote")}</small> : null}
    {slot === "backdrop" ? <small role="note">{paths.length > 0 ? text("backdropPhotoNote") : text("noOptions")}</small> : null}
    {slot === "bottom" && (slots.bottom || slots.dress) ? <small role="note">{text("fallbackNote")}</small> : null}
    {garment ? <small>{text("specNote")}</small> : null}
    {fallback.length ? <div className="styling-group"><small className="styling-group__title">{text("groupFallback")}</small>{render(fallback)}</div> : null}
    {state.length ? <div className="styling-group"><small className="styling-group__title">{text("groupState")}</small>{render(state)}</div> : null}
    {fit.length ? <div className="styling-group"><small className="styling-group__title">{text("groupFit")}</small>{render(fit)}</div> : null}
    {slot === "person" ? <label>{text("extra")}
      <textarea value={styling.person.extra} maxLength={STYLING_FREE_TEXT_MAX} onBlur={edit.end}
        onChange={event => setStylingField(id, ["person", "extra"], event.target.value, edit.first())} />
    </label> : null}
    {trial.length ? <details className="styling-trial"><summary>{text("trialGroup")}</summary>{render(trial)}</details> : null}
  </div>;
}

/** Count and resolution are the connected image node's own values, shown and written here. */
function FedImageControls({ id }: { id: string }) {
  const { text } = useStylingWords();
  const fed = useAppStore(s => stylingFedImage(s.graphNodes, s.graphEdges, id));
  const provider = useAppStore(s => fed?.data.provider || s.provider);
  const running = useAppStore(s => s.nodeRunPlan !== null || s.nodeBatchRunning);
  if (!fed) return <small role="note">{text("imageNodeMissing")}</small>;
  const busy = running || fed.data.status === "pending" || fed.data.status === "reconciling";
  const count = fed.data.n ?? 1;
  const parts = readFalSize(fed.data.size ?? fed.data.workflowDraft?.requestOptions?.size);
  const tier = parts?.tier ?? "1.5K";
  const tiers = ["1.5K", "2K"];
  return <div className="styling-fed">
    <label>{text("count")}<select value={count} disabled={busy} onChange={event => setNodeCount(fed.id, Number(event.target.value))}>
      {!(STYLING_COUNTS as readonly number[]).includes(count) ? <option value={count} disabled>{count}</option> : null}
      {STYLING_COUNTS.map(value => <option key={value} value={value}>{value}</option>)}
    </select></label>
    {provider === "fal" ? <label>{text("resolution")}<select value={tier} disabled={busy} onChange={event => updateNodeFalSize(fed.id, `fal:${parts?.ratio ?? "3:4"}:${event.target.value}`)}>
      {!tiers.includes(tier) ? <option value={tier} disabled>{tier}</option> : null}
      {tiers.map(value => <option key={value} value={value}>{value}</option>)}
    </select></label> : null}
  </div>;
}

const REJECTED_KEY = { same: "refineSame", empty: "refineEmpty", tooLong: "refineTooLong", notKorean: "refineNotKorean", multiline: "refineMultiline" } as const satisfies Record<RefineRejection, StylingTextKey>;

/** Refines the free sentence alone through MPW. The answer is only a candidate: it joins the prompt when "use" is pressed, and editing the sentence drops it. */
function FreeRefine({ id, free, refined }: { id: string; free: string; refined: string }) {
  const { text } = useStylingWords();
  const ready = useMpwStore(refineReady);
  const refresh = useMpwStore(s => s.refresh);
  useEffect(() => { void refresh(); }, [refresh]);
  const [candidate, setCandidate] = useState<{ source: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => { setNotice(""); }, [free]);
  const shown = candidate && candidate.source === free ? candidate.text : "";
  const run = async () => {
    const { engine, models } = useMpwStore.getState();
    const own = new AbortController();
    controller.current?.abort();
    controller.current = own;
    setBusy(true); setNotice(""); setCandidate(null);
    try {
      const result = await refineFreePrompt(free, { engine, model: models[engine] }, own.signal);
      if (own.signal.aborted) return;
      if ("text" in result) setCandidate({ source: free, text: result.text }); else setNotice(text(REJECTED_KEY[result.rejected]));
    } catch (error) {
      if (!own.signal.aborted) setNotice(mpwErrorMessage(error));
    } finally { if (controller.current === own) setBusy(false); }
  };
  const box = shown || refined;
  return <div className="styling-refine">
    <button type="button" disabled={busy || !free.trim() || !ready} onClick={() => void run()}>{busy ? text("refining") : text("refine")}</button>
    {!ready ? <small role="note">{text("refineNeedsConnection")}</small> : null}
    {notice ? <small role="status">{notice}</small> : null}
    {box ? <label>{text("refinedLabel")}
      <textarea readOnly value={box} />
    </label> : null}
    {box ? <div className="styling-refine__actions">
      {shown ? <button type="button" onClick={() => { setStylingField(id, "freePromptRefined", shown); setCandidate(null); }}>{text("refineUse")}</button> : null}
      <button type="button" onClick={() => { if (shown) setCandidate(null); else if (refined) setStylingField(id, "freePromptRefined", ""); }}>{text("refineDiscard")}</button>
    </div> : null}
  </div>;
}

function ScenePanel({ id }: { id: string }) {
  const { text } = useStylingWords();
  const data = useAppStore(s => s.graphNodes.find(node => node.id === id)?.data);
  const edit = useEditSession();
  if (!data) return null;
  const styling = stylingOf(data.styling);
  return <div className="styling-slot-panel" role="group" aria-label={text("sceneOptions")}>
    <strong>{text("sceneOptions")}</strong>
    <FedImageControls id={id} />
    <label>{text("freePrompt")}
      <textarea value={styling.freePrompt} maxLength={STYLING_FREE_TEXT_MAX} onBlur={edit.end}
        onChange={event => setStylingField(id, "freePrompt", event.target.value, edit.first())} />
    </label>
    <small>{text("freePromptHint")}</small>
    <small>{text("freePromptNoGuarantee")}</small>
    <FreeRefine id={id} free={styling.freePrompt} refined={styling.freePromptRefined} />
    {sceneOptionFields().map(field => <div key={field.field} className="styling-option">
      <OptionSelect id={id} field={field} value={styling.scene[field.field as "pose" | "background"]} />
    </div>)}
  </div>;
}

export function StylingPanel({ id }: { id: string }) {
  const { t } = useI18n();
  const { text, slotName } = useStylingWords();
  const [scope, setScope] = useState<Scope>("person");
  const data = useAppStore(s => s.graphNodes.find(node => node.id === id)?.data);
  const problems = useAppStore(useShallow(s => stylingPanelProblems(s.graphNodes, s.graphEdges, id)));
  if (!data) return null;
  const slots = stylingSlotsOf(data.slots);
  const total = stylingPhotoTotal(slots);
  return <div className="workflow-node__controls styling-panel nodrag nowheel nokey">
    <div className="styling-panel__total" data-over={total > STYLING_MAX_REFERENCES ? "true" : undefined}>
      <strong>{text("refsTotal", { n: total, max: STYLING_MAX_REFERENCES })}</strong>
      {total > STYLING_MAX_REFERENCES ? <small role="alert">{text("slotsTotalOver", { max: STYLING_MAX_REFERENCES })}</small> : null}
    </div>
    <div className="styling-panel__tiles" role="group" aria-label={text("slotTiles")}>
      {STYLING_SLOTS.map(slot => {
        const paths = slots[slot] ?? [];
        const locked = stylingSlotLocked(slots, slot);
        const name = slotName(slot);
        const label = [name, paths.length ? text("slotCount", { n: paths.length }) : text("slotEmpty"), slot === "person" ? text("slotRequired") : "", STYLING_TRIAL_SLOTS.includes(slot) ? text("slotTrial") : "", locked ? text("slotLocked") : ""].filter(Boolean).join(", ");
        return <button key={slot} type="button" className={`styling-tile${paths.length ? "" : " is-empty"}${locked ? " is-locked" : ""}`} aria-pressed={scope === slot} aria-label={label} title={label}
          onClick={() => setScope(slot)}>
          {paths[0] ? <img src={generatedUrl(paths[0])} alt="" loading="lazy" /> : null}
          <span className="styling-tile__name">{name}</span>
          {paths.length ? <span className="styling-tile__badge">{text("slotCount", { n: paths.length })}</span> : null}
          {slot === "person" ? <span className="styling-tile__mark">{text("slotRequired")}</span> : STYLING_TRIAL_SLOTS.includes(slot) ? <span className="styling-tile__mark">{text("slotTrial")}</span> : null}
        </button>;
      })}
    </div>
    <button type="button" className="styling-panel__scene" aria-pressed={scope === "scene"} onClick={() => setScope("scene")}>{text("slotScope")}</button>
    {scope === "scene" ? <ScenePanel id={id} /> : <SlotPanel key={scope} id={id} slot={scope} />}
    {problems.length ? <div className="styling-panel__problems" role="status">
      <strong>{text("problemsTitle")}</strong>
      <ul>{problems.map(code => <li key={code}>{t(`styling.problem.${code}`)}</li>)}</ul>
      {problems.includes("STYLING_PROMPT_STALE") ? <button type="button" onClick={() => resyncStylingPrompt(id)}>{text("resync")}</button> : null}
    </div> : null}
    <details className="styling-preview"><summary>{text("preview")}</summary>
      <textarea readOnly aria-label={text("preview")} value={data.prompt} />
      <small>{text("previewReadonly")}</small>
    </details>
  </div>;
}
