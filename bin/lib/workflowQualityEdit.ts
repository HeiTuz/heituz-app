import { effectiveImageControls } from "../../lib/modelControls.js";
import { API_IMAGE_TOOL_MODELS } from "../../lib/oauthNormalize.js";
import { REGISTRY } from "../../lib/providers/registry.js";

/**
 * The quality edit of a generator node in `workflow plan --edits`. The engine reads a node's quality from its draft's request options
 * (lib/engine/request/imageBody.ts) and keeps it only when the lane takes a quality and the model's spec lists the value
 * (lib/modelControls.ts normalizeStepQuality); anything else silently becomes the default. So an edit is checked against that same list
 * before the plan creates anything, and only a quality the user named is written.
 */

export const QUALITY_VOCABULARY = [...new Set(REGISTRY.flatMap((lane) => lane.models.filter((model) => model.kind === "image")
  .flatMap((model) => [undefined, ...API_IMAGE_TOOL_MODELS].flatMap((renderer) => effectiveImageControls(lane.id, model.id, renderer)?.qualities ?? []))))] as [string, ...string[]];

const text = (value: unknown): string | undefined => typeof value === "string" && value !== "" ? value : undefined;
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function generatorQualities(data: Record<string, unknown>): readonly string[] | null {
  const provider = text(data.provider) ?? "oauth";
  const fields = REGISTRY.find((entry) => entry.id === provider)?.imageOptions?.fields as readonly string[] | undefined;
  if (!fields?.includes("quality")) return null;
  const options = record(record(data.workflowDraft).requestOptions);
  return effectiveImageControls(provider, text(data.model), options.imageToolModel)?.qualities ?? null;
}

/** The request options (quality, size, format, ...) a generator node saved in its draft, by node id; nodes with none are left out. */
export function requestOptionsByNode(nodes: ReadonlyArray<{ readonly id: string; readonly data: Record<string, unknown> }>): Record<string, Record<string, unknown>> {
  return Object.fromEntries(nodes.flatMap((node) => {
    const options = record(record(node.data.workflowDraft).requestOptions);
    return Object.keys(options).length > 0 ? [[node.id, options]] : [];
  }));
}

export const draftQualityOf = (data: Record<string, unknown>): string | null => text(record(record(data.workflowDraft).requestOptions).quality) ?? null;

/** A node without a draft gets the one the app gives a node it sets a quality on (ui/src/lib/imageOptionSupport.ts withGrokDefaultQuality). */
export function withDraftQuality(data: Record<string, unknown>, quality: string): Record<string, unknown> {
  const draft = record(data.workflowDraft);
  return { version: 1, presetIds: [], insertedPrompts: [], promptMode: "auto", ...draft, requestOptions: { ...record(draft.requestOptions), quality } };
}
