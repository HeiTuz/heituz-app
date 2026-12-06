import type { Locale } from "../i18n/locale";
import { uiFeedbackCreditAlternative, uiFeedbackCreditAlternativeFrom, uiFeedbackText } from "../i18n/uiFeedback";
import type { CreditPlanAnswer } from "../../../shared/cloud/plans";
import { creditAlternativeOf, type CreditHints, type LaneEntry } from "./accountStatus";
import { creditSurfaceStateOf, type CreditSurfaceState } from "./creditPlanModel";
import type { LaneCatalog } from "./api-comfy";
import { lanePinsOneImage } from "./basicImageForm";
import { isCreditLane } from "./modelRowChips";
import type { ModelCapability } from "../../../shared/capability/schema";

/**
 * What a finished generation says and where its "view" button goes (flow brief A.8 and S5), and which credit model a reached account limit
 * may offer (4.3-2). Pure: the store (feedbackToasts.ts) reads the screen and the saved flag and acts on the answers.
 */

/** `plain` is the old one-line toast; `first` is the first result ever (it says where results are kept); `elsewhere` is a result finished while another screen was showing. */
export type CompletionToastKind = "plain" | "first" | "elsewhere";

export interface CompletionToastInput {
  /** The first-result toast has been shown on this device (`FIRST_RESULT_TOAST_SHOWN_STORAGE_KEY`). */
  readonly firstResultShown: boolean;
  /** The library held results before this one: it is not the first, so the toast is not shown (and is not owed later). */
  readonly earlierResults: boolean;
  /** The create screen is the one showing: a result that finishes there is already in front of the user. */
  readonly onCreateScreen: boolean;
}

export interface CompletionToastDecision {
  readonly kind: CompletionToastKind;
  /** Where "view" goes: the library for a first result, the create screen for one finished elsewhere. Null for the plain toast. */
  readonly view: "library" | "classic" | null;
  /** The first-result flag is to be written (the toast was shown, or the user already had results and never needs it). */
  readonly markShown: boolean;
}

export function completionToastOf(input: CompletionToastInput): CompletionToastDecision {
  const owed = !input.firstResultShown;
  if (owed && !input.earlierResults) return { kind: "first", view: "library", markShown: true };
  const kind: CompletionToastKind = input.onCreateScreen ? "plain" : "elsewhere";
  return { kind, view: kind === "elsewhere" ? "classic" : null, markShown: owed };
}

/** How many images the create form would make: the multimode cap in multimode, else the count. The one source of `images` for every place that prices the credit model. */
export function imagesOfState(state: { readonly multimode: boolean; readonly multimodeMaxImages: number; readonly count: number }): number {
  return state.multimode ? state.multimodeMaxImages : state.count;
}

/** The create screen is the one in front: it is the create mode, and the settings page is not covering it. */
export function isCreateScreen(state: { readonly uiMode: string; readonly settingsOpen: boolean }): boolean {
  return state.uiMode === "classic" && !state.settingsOpen;
}

export interface CreditAlternative {
  /** The lane to switch to (the provider). */
  readonly provider: string;
  readonly modelId: string;
  readonly credits: number;
  readonly basis: "firm" | "provisional";
}

/** What the offer needs to know of the credits: the surface state and, where credits can be used, what is available now. */
export interface LimitCredits {
  readonly state: CreditSurfaceState;
  readonly balance: number | null;
}

/** The credit state and balance of a credit-plan answer (the same reading the account status makes; the balance only where credits can be used). */
export function limitCreditsOf(answer: CreditPlanAnswer | null): LimitCredits {
  const state = creditSurfaceStateOf(answer);
  if ((answer?.state === "ready" || answer?.state === "ready-beta") && (state === "ready" || state === "readyBeta")) return { state, balance: answer.view.balance.available };
  return { state, balance: null };
}

export interface LimitAlternativeInput {
  /** The lane catalog (/api/models): each lane's status and the price hints of its credit models. */
  readonly catalog: LaneCatalog | null;
  /** The model list (/api/capabilities/models): which models each lane has and what they bill. */
  readonly capabilities: readonly ModelCapability[] | null | undefined;
  /** The lane and model the failed request used. */
  readonly provider: string;
  readonly model: string;
  /** A reached limit offers a credit model only on the create screen, where the model and the generate button are. */
  readonly onCreateScreen: boolean;
  /** The create form is making an image (a video limit is not offered a credit model here). */
  readonly imageRun: boolean;
  /** The credits now: a credit model is offered only to someone who can run it, with at least its price available. */
  readonly credits: LimitCredits;
  /** How many images the create form makes (default 1). A credit lane that pins one image per request (fal, kie) is priced at one whatever this says; any other is priced at the hint times this. */
  readonly images?: number;
}

/**
 * The credit model the "account limit reached" card may offer beside its own button: `creditAlternativeOf` over the credit lane's ready
 * image models and the price hints the lane catalog carries. Null when there is nothing to offer: the failed request was already on a
 * credit lane, the create screen is not showing, or no ready credit model has a price the available credits cover. A model the user cannot run
 * (not signed in to HeiTuz, not registered for the beta, nothing available, less than its price) is not offered as the way to "continue":
 * it would only lead back to a block, from an account whose limit was just reached.
 */
const imagesOnLane = (lane: string, images: number): number => (lanePinsOneImage(lane) ? 1 : images);

export function limitAlternativeOf(input: LimitAlternativeInput): CreditAlternative | null {
  const { catalog, capabilities } = input;
  if (!input.onCreateScreen || !input.imageRun || !catalog || !capabilities || isCreditLane(input.provider, capabilities)) return null;
  const { state, balance } = input.credits;
  const images = Math.max(1, Math.floor(input.images ?? 1));
  if ((state !== "ready" && state !== "readyBeta") || balance === null) return null;
  const lanes: LaneEntry[] = [];
  const laneOf = new Map<string, ModelCapability>();
  let hints: CreditHints = {};
  for (const capability of capabilities) {
    if (capability.kind !== "image" || capability.model === input.model || !isCreditLane(capability.lane, capabilities)) continue;
    const entry = catalog[capability.lane];
    if (!entry) continue;
    // Only a model whose price the credits now available cover is a way to go on. The price is read the way it is shown (rounded up per image, then times the images the lane really runs), so the check and the label are one sum.
    const price = entry.creditHints?.[capability.model]?.amount;
    if (price === undefined || !Number.isFinite(price) || Math.ceil(price) * imagesOnLane(capability.lane, images) > balance) continue;
    // A model ID can occur on several lanes, each with its own price and image count.
    const id = JSON.stringify([capability.lane, capability.model]);
    const hint = entry.creditHints?.[capability.model];
    if (!hint) continue;
    hints = { ...hints, [id]: hint };
    lanes.push({ id, billing: "credits", purpose: "image", status: entry.status });
    laneOf.set(id, capability);
  }
  const current: LaneEntry = { id: input.model, billing: "subscription", purpose: "image", status: "ready" };
  const best = creditAlternativeOf(lanes, current, hints);
  const provider = best ? laneOf.get(best.lane.id) : undefined;
  if (!best || !provider) return null;
  return { provider: provider.lane, modelId: provider.model, credits: best.credits * imagesOnLane(provider.lane, images), basis: best.basis };
}

/** The second button's words: "about N credits", or "from about N credits" where the price is a start. */
export function alternativeLabelOf(alternative: Pick<CreditAlternative, "credits" | "basis">, locale: Locale): string {
  const table = alternative.basis === "provisional" ? uiFeedbackCreditAlternativeFrom : uiFeedbackCreditAlternative;
  return uiFeedbackText(table, locale, { n: Math.ceil(alternative.credits) });
}
