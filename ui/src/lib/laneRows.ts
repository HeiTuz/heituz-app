import type { Provider } from "../types";
import type { ModelCapability } from "../../../shared/capability/schema";
import type { LaneCatalog } from "./api-comfy";
import { laneSelectable } from "./basicImageForm";
import { billingRowFacts, creditRowNote, creditRowsNow, type CreditRows, type RowFacts } from "./creditRow";
import { chipsOf, chipsText, isCreditLane, isDevLane, laneCapabilityOf, type ModelChipKind } from "./modelRowChips";
import type { LaneConnection } from "./subscriptionConnection";

/**
 * The lane list of the generation selector, built without React: which lanes show, under which header, with which billing chip.
 * Rows are plain data shaped like the Select kit's items, so the list can be tested without rendering.
 */

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export type ListItem = {
  value: string;
  label: string;
  /** Text after the name and the chips (a lane badge, a lock reason, the effort marker). `withChipText` joins it to the chips. */
  note?: string | undefined;
  /** What the Select kit shows after the name: the chips as words, then the note. Set by `withChipText`. */
  sub?: string | undefined;
  title?: string;
  stacked?: boolean;
  disabled?: boolean;
  /** The billing chips of this row, so the selected row's chips can also be drawn outside the list. */
  chips?: readonly ModelChipKind[];
  /** What the row states about who pays and what it costs (`billingRowFacts`); none for a row that makes no billing claim. The picker draws its value and price lines from it. */
  facts?: RowFacts;
};
export type ListGroup = {
  label?: string;
  items: ListItem[];
  /** The group of lanes that cannot run right now: whoever joins the lists keeps it last, after every other block. */
  trailing?: boolean;
};

/**
 * The rows as the Select kit takes them. A native option can only carry text, so each row says its chips as words after its
 * name. The row in `hiddenFor` (the selected one, when the chips are drawn beside the selects) leaves them out, so the narrow
 * closed control keeps the name instead of truncating it behind chip words.
 */
export function withChipText(groups: ListGroup[], t: Translate, hiddenFor: string | null): ListGroup[] {
  return groups.map((group) => ({
    ...group,
    items: group.items.map(({ note, ...item }) => {
      const sub = [item.value === hiddenFor ? "" : chipsText(t, item.chips ?? []), note].filter(Boolean).join(" · ");
      return sub ? { ...item, sub } : item;
    }),
  }));
}

export const CORE_PREFIX = "core:";

/**
 * Brand labels. This is a LABEL map, not the list of lanes that exist - that comes from /api/models, so a lane the server
 * grows cannot go missing here. A lane with no entry falls back to its id and renders unselectable, because `Provider` is a
 * generated literal union and the store's coercion branches only know these ids. KIE and fal are not here: they are named by
 * dictionary keys (`laneLabelOf`), because their names say they are development paths.
 */
export const CORE_PROVIDER_OPTIONS: ReadonlyArray<{ value: Provider; label: string }> = [
  { value: "oauth", label: "GPT" },
  { value: "api", label: "GPT API" },
  { value: "grok", label: "Grok" },
  { value: "grok-api", label: "xAI API" },
  { value: "agy", label: "agy" },
  { value: "gemini-api", label: "Gem API" },
  { value: "atlascloud", label: "Atlas" },
  { value: "minimax", label: "MiniMax" },
  { value: "nai", label: "NovelAI" },
  { value: "comfy", label: "ComfyUI" },
];
const BRAND_LABELS = new Map<string, string>(CORE_PROVIDER_OPTIONS.map((option) => [option.value as string, option.label]));
/** Before /api/models answers, the lanes this client knows by name. */
const FALLBACK_LANES: readonly string[] = [...CORE_PROVIDER_OPTIONS.map((option) => option.value as string), "kie"];

export function displayProviderId(id: string): string {
  return id.replace(/(^|-)([a-z])/g, (_match, prefix: string, letter: string) => `${prefix}${letter.toUpperCase()}`);
}

/**
 * The name of the two credit-billed lanes, or null for any other lane: KIE is a development reference lane and says so, and
 * fal says in a development build that it runs on a development key. Every surface that names these lanes goes through here.
 */
export function creditLaneLabel(lane: string, t: Translate, devUi: boolean): string | null {
  if (lane === "kie") return t("model.kieDev");
  if (lane === "fal") return t(devUi ? "model.falDev" : "model.creditLane");
  return null;
}

/** The row name of a lane. KIE and fal come from the dictionary; the others are brands. */
export function laneLabelOf(lane: string, t: Translate, devUi: boolean): string {
  return creditLaneLabel(lane, t, devUi) ?? BRAND_LABELS.get(lane) ?? displayProviderId(lane);
}

/** A lane this client has a name for, and so can route. */
export const isNamedLane = (lane: string): boolean => lane === "kie" || lane === "fal" || BRAND_LABELS.has(lane);

/**
 * Short badge for a lane that cannot run right now. Ready lanes get nothing: labelling the normal case is noise on a dense
 * surface, and the exception is the only thing worth a second line.
 */
function laneStatusBadge(status: string, t: Translate): string | null {
  if (status === "key-missing") return t("model.laneKeyMissing");
  if (status === "disconnected") return t("model.laneOffline");
  if (status === "locked") return t("model.laneLocked");
  return null;
}

export interface LaneRowsInput {
  readonly t: Translate;
  /** A development build (`IS_DEV_UI`). A product build lists no development lane. */
  readonly devUi: boolean;
  readonly laneCatalog: LaneCatalog;
  readonly capabilities: readonly ModelCapability[] | null | undefined;
  readonly connectionOf: (lane: string) => LaneConnection;
  /** The core lane the form has selected. It stays listed even where the build hides it. */
  readonly selectedLane: string | null;
  /** The credit rows of the shared credit read. Left out: the newest shared read (`creditRowsNow`). */
  readonly credit?: CreditRows;
}

interface LaneRow { readonly id: string; readonly devLane: boolean; readonly unavailable: boolean; readonly item: ListItem }

function laneRow(id: string, input: LaneRowsInput, credit: CreditRows): LaneRow {
  const { t, devUi, laneCatalog, capabilities } = input;
  const lane = laneCatalog[id];
  const devLane = isDevLane(id, capabilities);
  const chips = chipsOf(laneCapabilityOf(capabilities, id), {
    devUi, devLane, connection: input.connectionOf(id), laneReady: lane?.status === "ready", listLoaded: capabilities != null,
    creditState: credit.state,
  });
  // A credit lane says what the credit state is (signed out, not registered, checking...) after its chips, unless a lane badge speaks first.
  const creditRow = isCreditLane(id, capabilities) && !devLane
    ? credit.rowOf({ id, billing: "credits", purpose: "image", status: lane?.status ?? "disconnected" }, credit.hintOf(id, null)) : null;
  // A signed-out account lane already says "connect needed"; the offline badge would say the same thing twice. A credit lane in a
  // product build has no key to miss: the server calls it `key-missing` until the HeiTuz sign-in, and the credit state says that.
  const sayingState = creditRow !== null && !devUi && lane?.status === "key-missing";
  const badge = lane && !sayingState && !(chips.includes("needsConnect") && lane.status === "disconnected") ? laneStatusBadge(lane.status, t) : null;
  const note = badge ?? (creditRow ? creditRowNote(creditRow) : undefined);
  const facts = billingRowFacts(credit, chips, { id, purpose: "image", status: lane?.status ?? "disconnected" }, null);
  // Selectable where the classic request runs the lane or the template run does: fal has only the second.
  const supported = isNamedLane(id) && laneSelectable(id);
  // A row the user cannot act on (needs a connection, not runnable yet, disabled, or carrying a lane status badge) is sorted
  // into the trailing "unavailable" group by buildCoreLaneGroups.
  const unavailable = chips.includes("needsConnect") || chips.includes("soon")
    || badge !== null || !supported;
  return {
    id,
    devLane,
    unavailable,
    item: {
      value: `${CORE_PREFIX}${id}`,
      label: laneLabelOf(id, t, devUi),
      ...(note ? { note } : {}),
      chips,
      ...(facts ? { facts } : {}),
      ...(lane?.reason && id !== "kie" ? { title: lane.reason } : {}),
      // A lane the client has no name for is also a lane the store cannot route; showing it disabled beats hiding it (the
      // user sees the server grew a lane) and beats enabling it (which would pin a GPT model to it and revert on reload).
      ...(supported && creditRow?.selectable !== false ? {} : { disabled: true }),
    },
  };
}

/** Every core lane the list may show: what the server published, else what this client knows; ComfyUI is always offered. */
export function coreLaneIdsOf(laneCatalog: LaneCatalog): string[] {
  const published = Object.keys(laneCatalog);
  const ids = published.length > 0 ? published : [...FALLBACK_LANES];
  return ids.includes("comfy") ? ids : [...ids, "comfy"];
}

/**
 * Core lanes in one block with no billing header (the billing shows on each row), a development block only in a development
 * build, the selected lane kept visible when the build would hide it, so the trigger never goes blank, and last the product lanes
 * that cannot run now (marked `trailing`).
 */
export function buildCoreLaneGroups(input: LaneRowsInput): ListGroup[] {
  const credit = input.credit ?? creditRowsNow(input.t, input.devUi);
  const rows = coreLaneIdsOf(input.laneCatalog).map((id) => laneRow(id, input, credit));
  const product = rows.filter((row) => !row.devLane);
  const dev = rows.filter((row) => row.devLane);
  const groups: ListGroup[] = [{ label: input.t("model.coreProviders"), items: product.filter((row) => !row.unavailable).map((row) => row.item) }];
  // Lanes that cannot run now go under their own header at the very end, so the first rows are the ones a user can pick and use.
  // They stay selectable (picking one is how its connect button shows), and the selected one keeps its place in this group.
  const unavailable: ListGroup = { label: input.t("model.unavailableGroup"), items: product.filter((row) => row.unavailable).map((row) => row.item), trailing: true };
  if (input.devUi) {
    groups.push({ label: input.t("capability.billing.dev"), items: dev.map((row) => row.item) });
    if (unavailable.items.length > 0) groups.push(unavailable);
    return groups;
  }
  const kept = dev.filter((row) => row.id === input.selectedLane).map((row) => row.item);
  if (kept.length > 0) groups.push({ items: kept });
  if (unavailable.items.length > 0) groups.push(unavailable);
  return groups;
}
