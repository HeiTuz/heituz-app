import { isAbsolute, resolve, sep } from "node:path";
import { config } from "../config.js";
import { laneMaxReferences } from "./modelCapabilities.js";

export type ElementKind = "character" | "product" | "style" | "scene";
export type ElementProvider = "gpt" | "gemini" | "grok";
export type ElementMode = "image" | "edit" | "video";

export interface ElementDefinition {
  id: string;
  name: string;
  kind: ElementKind;
  refs: string[];
  notes?: string | undefined;
  defaultStrength?: number | undefined;
  createdAt: number;
  updatedAt: number;
}

export interface ExistingReferenceInput {
  source: "composer" | "node" | "continuity";
  path: string;
  strength?: number | undefined;
}

export interface ElementReferenceSlot {
  elementId: string;
  elementName: string;
  kind: ElementKind;
  path: string;
  strength?: number | undefined;
  priority: number;
}

export interface ElementCapacity {
  maxTotalRefs: number;
  maxRefsPerElement: number;
}

export interface CompileElementsInput {
  elementIds: readonly string[];
  elements: ReadonlyMap<string, ElementDefinition>;
  existingRefs: readonly ExistingReferenceInput[];
  provider: ElementProvider;
  mode: ElementMode;
  capacity: ElementCapacity;
  missingPolicy?: "error" | "collect" | undefined;
}

export interface CompileElementsOutput {
  elementIds: string[];
  notesFragment: string;
  referenceSlots: ElementReferenceSlot[];
  retainedExistingRefs: ExistingReferenceInput[];
  droppedRefs: Array<{ path: string; reason: string; elementId?: string }>;
  missingElementIds: string[];
}

/** The registry lane each element provider's references go to. */
const ELEMENT_LANE: Record<ElementProvider, string> = { gpt: "oauth", gemini: "gemini-api", grok: "grok" };

/**
 * Image and edit capacity is the lane's own input limit (lib/modelCapabilities.ts `laneMaxReferences`: registry `referenceLimits`,
 * with the GPT lane's 16 from `OAUTH_MAX_EDIT_IMAGES`), so a compiled element set never exceeds what admission lets through.
 * An edit leaves the source one slot. Video capacity is a separate limit and stays as written.
 */
function inputCapacity(provider: ElementProvider, hasSource: boolean): ElementCapacity {
  const total = laneMaxReferences(ELEMENT_LANE[provider], hasSource, config.limits.maxRefCount);
  if (total === undefined) throw new Error(`ELEMENT_CAPACITY_LANE_UNKNOWN:${provider}`);
  return { maxTotalRefs: total, maxRefsPerElement: total };
}

export const ELEMENT_CAPACITY_DEFAULTS: Record<ElementProvider, Record<ElementMode, ElementCapacity>> = {
  gpt: { image: inputCapacity("gpt", false), edit: inputCapacity("gpt", true), video: { maxTotalRefs: 1, maxRefsPerElement: 6 } },
  gemini: { image: inputCapacity("gemini", false), edit: inputCapacity("gemini", true), video: { maxTotalRefs: 3, maxRefsPerElement: 6 } },
  grok: { image: inputCapacity("grok", false), edit: inputCapacity("grok", true), video: { maxTotalRefs: 1, maxRefsPerElement: 4 } },
};

const SOURCE_PRIORITY = { continuity: 0, node: 1, composer: 2, element: 3 } as const;
const MAX_ELEMENT_NOTES = 800;
const MAX_NOTES_FRAGMENT = 2400;

class ElementCompilerError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
    this.name = new.target.name;
  }
}

export class UnknownElementIdError extends ElementCompilerError {
  readonly elementId: string;
  constructor(elementId: string) {
    super(`Unknown element ID: ${elementId}`, "UNKNOWN_ELEMENT_ID");
    this.elementId = elementId;
  }
}

export class ElementRefsEmptyError extends ElementCompilerError {
  readonly elementId: string;
  constructor(elementId: string) {
    super(`Element has no usable references: ${elementId}`, "ELEMENT_REFS_EMPTY");
    this.elementId = elementId;
  }
}

export class ElementNotesTooLongError extends ElementCompilerError {
  readonly elementId: string;
  constructor(elementId: string) {
    super(`Element notes exceed ${MAX_ELEMENT_NOTES} characters: ${elementId}`, "ELEMENT_NOTES_TOO_LONG");
    this.elementId = elementId;
  }
}

export class ReferenceCapacityExceededError extends ElementCompilerError {
  constructor() {
    super("No reference capacity remains for selected elements", "REFERENCE_CAPACITY_EXCEEDED");
  }
}

export function formatElementNote(element: ElementDefinition): string | null {
  const notes = element.notes?.trim();
  return notes ? `[Element: ${element.name}] ${notes}` : null;
}

function uniqueElementIds(ids: readonly string[]) {
  return [...new Set(ids)];
}

/**
 * Where a compiled element slot's file lives. The compiler keeps the stored (generated-dir-relative) path as written, so a
 * reader must resolve it against the storage folder, never the process cwd. A relative path that climbs out of that folder
 * is refused (null); absolute paths pass through as stored.
 */
export function resolveElementRefPath(generatedDir: string, refPath: string): string | null {
  const raw = refPath.trim();
  if (!raw) return null;
  if (isAbsolute(raw)) return raw;
  const root = resolve(generatedDir);
  const full = resolve(root, raw);
  return full.startsWith(`${root}${sep}`) ? full : null;
}

function canonicalPath(path: string) {
  return resolve(path.trim());
}

function sortedExistingRefs(refs: readonly ExistingReferenceInput[]) {
  return refs.map((ref, index) => ({ ref, index })).sort((a, b) =>
    SOURCE_PRIORITY[a.ref.source] - SOURCE_PRIORITY[b.ref.source] || a.index - b.index,
  );
}

function compileNotes(elements: readonly ElementDefinition[]) {
  const notes = elements.map((element) => {
    const note = formatElementNote(element);
    if (note && element.notes!.trim().length > MAX_ELEMENT_NOTES) throw new ElementNotesTooLongError(element.id);
    return note;
  }).filter((note): note is string => note !== null);
  const fragment = notes.join("\n");
  if (fragment.length > MAX_NOTES_FRAGMENT) throw new ElementNotesTooLongError("all-elements");
  return fragment;
}

function retainExistingRefs(input: CompileElementsInput, droppedRefs: CompileElementsOutput["droppedRefs"]) {
  const retained: ExistingReferenceInput[] = [];
  const paths = new Set<string>();
  for (const { ref } of sortedExistingRefs(input.existingRefs)) {
    if (!ref.path.trim()) {
      droppedRefs.push({ path: ref.path, reason: "empty_path" });
    } else if (paths.has(canonicalPath(ref.path))) {
      droppedRefs.push({ path: ref.path, reason: "duplicate_higher_priority_source" });
    } else if (retained.length >= input.capacity.maxTotalRefs) {
      droppedRefs.push({ path: ref.path, reason: "reference_capacity_exceeded" });
    } else {
      paths.add(canonicalPath(ref.path));
      retained.push({ ...ref, path: canonicalPath(ref.path) });
    }
  }
  return { retained, paths };
}

function appendElementSlots(
  elements: readonly ElementDefinition[],
  input: CompileElementsInput,
  paths: Set<string>,
  retainedExistingRefs: ExistingReferenceInput[],
  droppedRefs: CompileElementsOutput["droppedRefs"],
) {
  const slots: ElementReferenceSlot[] = [];
  for (const [elementIndex, element] of elements.entries()) {
    const refs = element.refs.slice(0, 6).filter((path) => path.trim());
    if (!refs.length) throw new ElementRefsEmptyError(element.id);
    for (const path of refs.slice(0, input.capacity.maxRefsPerElement)) {
      const canonical = canonicalPath(path);
      if (paths.has(canonical)) {
        droppedRefs.push({ path, reason: "duplicate_higher_priority_source", elementId: element.id });
      } else if (retainedExistingRefs.length + slots.length >= input.capacity.maxTotalRefs) {
        droppedRefs.push({ path, reason: "reference_capacity_exceeded", elementId: element.id });
      } else {
        paths.add(canonical);
        // Keep the raw (possibly generated-dir-relative) path — the caller
        // resolves it against its own generated dir. Absolutizing here against
        // process.cwd() silently broke every relative ref (070 QA refsCount:0).
        slots.push({ elementId: element.id, elementName: element.name, kind: element.kind, path: path.trim(), strength: element.defaultStrength, priority: elementIndex });
      }
    }
  }
  return slots;
}

export function compileElements(input: CompileElementsInput): CompileElementsOutput {
  const elementIds = uniqueElementIds(input.elementIds);
  const missingElementIds = elementIds.filter((id) => !input.elements.has(id));
  const missingId = missingElementIds[0];
  if (missingId && input.missingPolicy !== "collect") throw new UnknownElementIdError(missingId);
  const elements = elementIds.flatMap((id) => {
    const element = input.elements.get(id);
    return element ? [element] : [];
  });
  const droppedRefs: CompileElementsOutput["droppedRefs"] = [];
  const { retained, paths } = retainExistingRefs(input, droppedRefs);
  const referenceSlots = appendElementSlots(elements, input, paths, retained, droppedRefs);
  if (elements.length && !referenceSlots.length && retained.length >= input.capacity.maxTotalRefs) {
    throw new ReferenceCapacityExceededError();
  }
  return { elementIds, notesFragment: compileNotes(elements), referenceSlots, retainedExistingRefs: retained, droppedRefs, missingElementIds };
}
