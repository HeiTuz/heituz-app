import type { ModelCapability } from "../../../shared/capability/schema";
import type { LaneConnection } from "./subscriptionConnection";
import { creditRowSelectable } from "./accountStatus";
import { CREDIT_DEV_UI, creditRunStateNow, surfaceStateOfRun, type CreditSurfaceState } from "./creditPlanModel";
import { selectLaneCapabilities } from "./modelCapabilitySelectors";

/**
 * The billing chip on a row of the model list (p5b-ui-rev1 2.2). One chip kind per fact the row can state:
 *  account       the row bills the user's own AI account
 *  credits       the row bills HeiTuz credits and can run
 *  needsConnect  an account row whose account is not connected
 *  soon          a credit row that cannot be asked at all: the credit state is `unavailable` (a build with no cloud). Never a signed-out, beta,
 *                loading, failed or ready state: those rows are chosen, and the run asks at the plan dialog. A lane that is not ready says so
 *                with its own lane badge (`model.laneKeyMissing` and the like), not with this chip.
 *  unverified    no capability backs the row (video, ComfyUI workflows), so nothing is claimed
 * A credit row that cannot run carries `credits` and `soon` together. Rows under the development header carry no billing chip:
 * the header says they are not a product path.
 */
export const MODEL_CHIP_KINDS = ["account", "credits", "needsConnect", "soon", "unverified"] as const;
export type ModelChipKind = (typeof MODEL_CHIP_KINDS)[number];

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/**
 * Lanes the product build leaves out (p5b-ui.md section 11 item 8, plus KIE from p5b-ui-rev1 section 1 item 8): the API-key
 * lanes, the local CLI lane, NovelAI, ComfyUI and the KIE reference lane. A development build lists them under "Development".
 * Keeping the list here, and not deriving it from billing alone, means the product list holds none of them even while the
 * capability list has not loaded. A lane the server grows with billing `dev` joins them through the capability list.
 */
export const PRODUCT_EXCLUDED_LANES: ReadonlySet<string> = new Set([
  "api", "grok-api", "agy", "gemini-api", "atlascloud", "minimax", "nai", "comfy", "kie",
]);

/** The capability that speaks for a lane: its first image entry. Models of one lane share one billing. */
export function laneCapabilityOf(capabilities: readonly ModelCapability[] | null | undefined, lane: string): ModelCapability | undefined {
  const entries = selectLaneCapabilities(capabilities ?? [], lane);
  return entries.find((entry) => entry.kind === "image") ?? entries[0];
}

/** The lane bills HeiTuz credits: fal in every build, and any lane whose capability says so. */
export const isCreditLane = (lane: string, capabilities: readonly ModelCapability[] | null | undefined): boolean =>
  lane === "fal" || laneCapabilityOf(capabilities, lane)?.billing === "credits";

/**
 * The lane select and the model select refuse a credit lane whose row is not selectable (`creditRowSelectable`): only `unavailable`, in a product build.
 * `creditState` is the credit state of the shared read (`AccountStatus.credits.state`); left out, the newest shared read decides.
 */
export function creditLaneLocked(lane: string, capabilities: readonly ModelCapability[] | null | undefined, creditState?: CreditSurfaceState): boolean {
  return isCreditLane(lane, capabilities) && !creditRowSelectable(creditState ?? surfaceStateOfRun(creditRunStateNow()), CREDIT_DEV_UI, true);
}

export function isDevLane(lane: string, capabilities: readonly ModelCapability[] | null | undefined): boolean {
  return PRODUCT_EXCLUDED_LANES.has(lane) || laneCapabilityOf(capabilities, lane)?.billing === "dev";
}

/**
 * The model rows a product build lists: the rows of a development lane (isDevLane) are left out. A development build lists all of
 * them, and the selected row stays in either build so the select is never blank.
 */
export function modelRowsForBuild<T extends { providerHint?: string }>(
  options: readonly T[],
  context: { devUi: boolean; capabilities: readonly ModelCapability[] | null | undefined; selected: T | undefined },
): T[] {
  if (context.devUi) return [...options];
  return options.filter((option) => option === context.selected || !option.providerHint || !isDevLane(option.providerHint, context.capabilities));
}

export interface RowChipContext {
  /** A development build (`IS_DEV_UI`): a ready lane runs on the development price table even where no cloud exists. */
  readonly devUi: boolean;
  /** The credit state of the shared read (`AccountStatus.credits.state`). Left out: the newest shared read decides. */
  readonly creditState?: CreditSurfaceState;
  /** The lane is listed under the development header (or hidden in a product build). */
  readonly devLane: boolean;
  readonly connection: LaneConnection;
  /** The lane answered `ready` in the lane catalog. */
  readonly laneReady: boolean;
  /** The capability list has arrived. Before that a missing entry means "not asked yet", which is not worth a chip. */
  readonly listLoaded: boolean;
}

const creditStateOf = (context: Pick<RowChipContext, "creditState">): CreditSurfaceState => context.creditState ?? surfaceStateOfRun(creditRunStateNow());

/**
 * Whether a credit row can be asked: the row is selectable (`creditRowSelectable`), and the lane answered `ready` where the credit
 * state is an answer (`ready`, `readyBeta`). A signed-out, unregistered, loading or failed credit state is asked too, and its lane
 * is not looked at: in a product build the credit lane is ready only through the HeiTuz sign-in (the server reports a signed-out
 * fal lane as `key-missing`), so a lane that is down there is the same fact as the state, and the plan dialog says what is missing.
 */
export function creditsRunnable(context: Pick<RowChipContext, "devUi" | "laneReady" | "creditState">): boolean {
  const state = creditStateOf(context);
  if (!creditRowSelectable(state, context.devUi, context.laneReady)) return false;
  return context.laneReady || (state !== "ready" && state !== "readyBeta");
}

export function chipsOf(capability: ModelCapability | undefined, context: RowChipContext): ModelChipKind[] {
  if (!capability) return context.listLoaded ? ["unverified"] : [];
  if (context.devLane) return [];
  if (capability.billing === "subscription") return [context.connection === "disconnected" ? "needsConnect" : "account"];
  if (capability.billing === "credits") return creditRowSelectable(creditStateOf(context), context.devUi, context.laneReady) ? ["credits"] : ["credits", "soon"];
  return [];
}

/** One literal key per kind, so the dictionary contract can see every key this uses. */
export function chipLabel(t: Translate, kind: ModelChipKind): string {
  switch (kind) {
    case "account": return t("capability.billing.subscription");
    case "credits": return t("capability.billing.credits");
    case "needsConnect": return t("model.needsConnect");
    case "soon": return t("model.soon");
    default: return t("model.unverified");
  }
}

/** The chips as the text a native `<option>` can carry after the row's name. */
export function chipsText(t: Translate, chips: readonly ModelChipKind[]): string {
  return chips.map((kind) => chipLabel(t, kind)).join(" · ");
}
