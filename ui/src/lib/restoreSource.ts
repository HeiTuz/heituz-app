import type { GenerateItem } from "../types";
import type { FormBindings } from "./basicImageForm";
import { getRunByRequestId } from "./api-runs";
import { getResultOrigin, type UnresolvedReference } from "./api-results";

/**
 * Where the values of "restore settings" and "edit and run again" come from, in this order:
 *  1. the run behind the result (`GET /api/results/:filename/bindings`: the result's sidecar, then the ledger),
 *  2. the run the result's request id names (a template run's own record),
 *  3. what the result itself carries (its metadata, as the history holds it): only part of a setup is known.
 * A run's bindings hold the user's own prompt; the text MPW refined is not among them, so restoring never brings it back.
 */

export type RestoreSource =
  | {
    readonly kind: "run";
    readonly bindings: FormBindings;
    /** `<id>@<version>`. */
    readonly template: string | null;
    readonly workflowHash: string | null;
    readonly unresolved: readonly UnresolvedReference[];
  }
  | { readonly kind: "metadata"; readonly bindings: FormBindings; readonly template: null; readonly workflowHash: null; readonly unresolved: readonly [] };

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Uploaded images in a run's own record: a digest, never bytes. */
function digestReferences(bindings: Readonly<Record<string, unknown>>): { kept: unknown[]; unresolved: UnresolvedReference[] } {
  const refs = Array.isArray(bindings.references) ? bindings.references : [];
  const kept: unknown[] = [];
  const unresolved: UnresolvedReference[] = [];
  for (const ref of refs) {
    if (record(ref) && typeof ref.sha256 === "string") unresolved.push({ sha256: ref.sha256, bytes: typeof ref.bytes === "number" ? ref.bytes : null });
    else kept.push(ref);
  }
  return { kept, unresolved };
}

async function fromOrigin(filename: string): Promise<RestoreSource | null> {
  const origin = await getResultOrigin(filename).catch(() => null);
  if (!origin?.bindings) return null;
  return { kind: "run", bindings: origin.bindings as FormBindings, template: origin.template, workflowHash: origin.workflowHash, unresolved: origin.unresolvedReferences };
}

async function fromRunRecord(requestId: string): Promise<RestoreSource | null> {
  const run = await getRunByRequestId(requestId).catch(() => null);
  const bindings = run?.provenance?.bindings;
  if (!run || !bindings) return null;
  const { kept, unresolved } = digestReferences(bindings);
  const template = run.provenance?.template ? `${run.provenance.template.id}@${run.provenance.template.version}` : null;
  return { kind: "run", bindings: { ...bindings, references: kept } as FormBindings, template, workflowHash: run.provenance?.workflowHash ?? null, unresolved };
}

/** The setup a result's own fields let us rebuild. The prompt is the user's (`userPrompt`), then the one that was sent. */
export function bindingsFromItem(item: GenerateItem): FormBindings {
  const bindings: FormBindings = {};
  const prompt = item.userPrompt || item.prompt || item.revisedPrompt;
  if (prompt) bindings.prompt = prompt;
  if (item.provider) bindings.provider = item.provider;
  if (item.model) bindings.model = item.model;
  if (item.size) bindings.size = item.size;
  if (item.quality) bindings.quality = item.quality;
  if (item.format) bindings.format = item.format;
  if (item.moderation) bindings.moderation = item.moderation;
  if (item.imageToolModel) bindings.imageToolModel = item.imageToolModel;
  if (item.reasoningEffort) bindings.reasoningEffort = item.reasoningEffort;
  if (item.promptMode) bindings.promptMode = item.promptMode;
  return bindings;
}

export async function resolveRestoreSource(item: GenerateItem): Promise<RestoreSource | null> {
  const origin = item.filename ? await fromOrigin(item.filename) : null;
  if (origin) return origin;
  const record = item.requestId ? await fromRunRecord(item.requestId) : null;
  if (record) return record;
  const bindings = bindingsFromItem(item);
  return Object.keys(bindings).length > 0 ? { kind: "metadata", bindings, template: null, workflowHash: null, unresolved: [] } : null;
}
