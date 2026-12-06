import type { BillingKind } from "../../../shared/capability/schema";
import type { FormBindings, FormKey } from "./basicImageForm";
import { bindingRows, formFieldLabel } from "./formFieldLabel";
import type { RestoreSource } from "./restoreSource";

/**
 * The table "restore settings" shows, as plain data: for each part of a setup, what the form holds now and what the result
 * recorded, which parts can be restored, and which cannot and why. Nothing here touches the form; the caller applies the
 * parts the user ticked. A part the form cannot take is listed under "not restored", never applied by guess.
 */

export type RestoreRowId = "prompt" | "model" | "size" | "quality" | "format" | "moderation" | "reasoningEffort" | "webSearchEnabled" | "promptMode" | "mpw" | "references";
export type SkipReason = "unavailableLane" | "unknownModel" | "unknownValue" | "uploadDigestOnly" | "referenceGone";

/** Which form keys a row moves. */
export const ROW_KEYS: Readonly<Record<RestoreRowId, readonly FormKey[]>> = {
  prompt: ["prompt"], model: ["provider", "model", "imageToolModel"], size: ["size"], quality: ["quality"], format: ["format"],
  moderation: ["moderation"], reasoningEffort: ["reasoningEffort"], webSearchEnabled: ["webSearchEnabled"], promptMode: ["promptMode"],
  mpw: ["mpwEnabled", "mpwEngine", "mpwModel"], references: ["references"],
};

const ROW_ORDER: readonly RestoreRowId[] = ["prompt", "model", "size", "quality", "format", "moderation", "reasoningEffort", "webSearchEnabled", "promptMode", "mpw", "references"];
/** A part with one value and a label of its own. */
const LABEL_KEY: Readonly<Record<RestoreRowId, FormKey>> = {
  prompt: "prompt", model: "model", size: "size", quality: "quality", format: "format", moderation: "moderation", reasoningEffort: "reasoningEffort",
  webSearchEnabled: "webSearchEnabled", promptMode: "promptMode", mpw: "mpwEnabled", references: "references",
};

const PROMPT_SHOWN = 40;

export interface RestoreRow {
  readonly id: RestoreRowId;
  readonly label: string;
  readonly current: string;
  readonly recorded: string;
  /** The form already holds this value: nothing to choose. */
  readonly same: boolean;
  /** Ticked when the dialog opens. References never are. */
  readonly checked: boolean;
  /** Who pays for the model on this row (the model row only). */
  readonly billing: BillingKind | null;
}

export interface SkippedPart {
  readonly id: RestoreRowId;
  readonly label: string;
  readonly detail: string;
  readonly reason: SkipReason;
}

export interface RestoreModel {
  readonly rows: readonly RestoreRow[];
  readonly skipped: readonly SkippedPart[];
  /** Stored results that can be put back as references (their sha256). */
  readonly resultReferences: readonly string[];
  /** The model that would be restored is paid in credits: the dialog says so, the plan dialog prices it. */
  readonly usesCredits: boolean;
}

export interface RestoreInput {
  readonly source: RestoreSource;
  /** What the form would send now. */
  readonly current: FormBindings;
  readonly isApplicable: (key: FormKey, value: unknown) => boolean;
  /** The lane can be chosen on the form. */
  readonly laneSelectable: (provider: string) => boolean;
  /** Result references (by hash) the library no longer holds: listed as gone, never offered. */
  readonly goneResults?: ReadonlySet<string>;
  readonly billingOf: (provider: string | undefined, model: string | undefined, imageToolModel: string | undefined) => BillingKind | null;
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;
type Values = Readonly<Record<string, unknown>>;

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const clip = (value: string): string => (value.length > PROMPT_SHOWN ? `${value.slice(0, PROMPT_SHOWN)}...` : value);

/** The recorded value of every key of a row that the result knows. */
function recordedOf(id: RestoreRowId, bindings: Values): FormBindings {
  const out: Record<string, unknown> = {};
  for (const key of ROW_KEYS[id]) if (bindings[key] !== undefined) out[key] = bindings[key];
  return out as FormBindings;
}

function display(t: Translate, id: RestoreRowId, values: Values): string {
  if (id === "model") return [text(values.provider), text(values.model)].filter(Boolean).join(" · ") || "—";
  if (id === "mpw") return values.mpwEnabled === true ? [text(values.mpwEngine), text(values.mpwModel)].filter(Boolean).join(" · ") || t("form.value.on") : t("form.value.off");
  const key = LABEL_KEY[id];
  const row = bindingRows(t, values as FormBindings, [key])[0];
  return id === "prompt" && typeof values.prompt === "string" ? clip(values.prompt) : row?.value ?? "—";
}

function modelSkip(input: RestoreInput, recorded: Values): { reason: SkipReason; detail: string } | null {
  const provider = text(recorded.provider);
  const detail = [provider, text(recorded.model)].filter(Boolean).join(" · ");
  if (provider !== undefined && !input.isApplicable("provider", provider)) return { reason: "unknownModel", detail };
  if (provider !== undefined && !input.laneSelectable(provider)) return { reason: "unavailableLane", detail };
  if (recorded.model !== undefined && !input.isApplicable("model", recorded.model)) return { reason: "unknownModel", detail };
  return null;
}

function valueSkip(input: RestoreInput, id: RestoreRowId, recorded: Values): { reason: SkipReason; detail: string } | null {
  if (id === "model") return modelSkip(input, recorded);
  const bad = ROW_KEYS[id].find((key) => recorded[key] !== undefined && !input.isApplicable(key, recorded[key]));
  return bad ? { reason: "unknownValue", detail: String(recorded[bad]) } : null;
}

const sameValues = (a: Values, b: Values, keys: readonly FormKey[]): boolean => keys.every((key) => JSON.stringify(a[key] ?? null) === JSON.stringify(b[key] ?? null));

/** The stored results (by content hash) a setup records as references. */
export function resultRefsOf(bindings: Values): string[] {
  const refs = Array.isArray(bindings.references) ? bindings.references : [];
  return refs.flatMap((ref) => (typeof ref === "object" && ref !== null && typeof (ref as { result?: unknown }).result === "string" ? [(ref as { result: string }).result] : []));
}

function referencesRow(t: Translate, input: RestoreInput, results: readonly string[]): RestoreRow | null {
  if (results.length === 0) return null;
  const now = Array.isArray(input.current.references) ? input.current.references.length : 0;
  return { id: "references", label: formFieldLabel(t, "references"), current: t("form.value.images", { n: now }), recorded: t("form.value.images", { n: results.length }), same: false, checked: false, billing: null };
}

/** The table for one result. */
export function buildRestoreModel(t: Translate, input: RestoreInput): RestoreModel {
  const recordedAll = input.source.bindings as Values;
  const rows: RestoreRow[] = [];
  const skipped: SkippedPart[] = [];
  const recordedResults = resultRefsOf(recordedAll);
  const results = recordedResults.filter((sha) => !input.goneResults?.has(sha));
  for (const id of ROW_ORDER) {
    if (id === "references") continue;
    const recorded = recordedOf(id, recordedAll);
    if (Object.keys(recorded).length === 0) continue;
    const skip = valueSkip(input, id, recorded);
    if (skip) { skipped.push({ id, label: formFieldLabel(t, LABEL_KEY[id]), ...skip }); continue; }
    const same = sameValues(recorded as Values, input.current as Values, ROW_KEYS[id]);
    const billing = id === "model" ? input.billingOf(text(recorded.provider), text(recorded.model), text(recorded.imageToolModel)) : null;
    rows.push({ id, label: formFieldLabel(t, LABEL_KEY[id]), current: display(t, id, input.current as Values), recorded: display(t, id, recorded), same, checked: !same, billing });
  }
  const refs = referencesRow(t, input, results);
  if (refs) rows.push(refs);
  const gone = recordedResults.length - results.length;
  if (gone > 0) skipped.push({ id: "references", label: formFieldLabel(t, "references"), detail: t("form.value.images", { n: gone }), reason: "referenceGone" });
  const uploads = input.source.unresolved.length;
  if (uploads > 0) skipped.push({ id: "references", label: formFieldLabel(t, "references"), detail: t("form.value.images", { n: uploads }), reason: "uploadDigestOnly" });
  const modelRow = rows.find((row) => row.id === "model");
  return { rows, skipped, resultReferences: results, usesCredits: modelRow?.billing === "credits" };
}

/** The form keys the ticked parts move. */
export function keysOfParts(parts: Iterable<RestoreRowId>): Set<FormKey> {
  const keys = new Set<FormKey>();
  for (const part of parts) for (const key of ROW_KEYS[part]) keys.add(key);
  return keys;
}
