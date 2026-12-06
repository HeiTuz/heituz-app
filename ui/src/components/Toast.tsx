import { useEffect, useRef } from "react";
import { useI18n } from "../i18n";
import { errorCodes } from "../lib/errorCodes";
import { useAppStore } from "../store/useAppStore";
import { customerErrorMessage } from '../lib/customerDisplay';
import { openAccountSettings } from "../lib/settingsFocus";
import { distinctToastRows } from "../lib/toastRows";
import { ACCOUNT_ERROR_SPECS, creditToastCanAdd, isCreditAddToast } from "../lib/accountErrors";
import { useCreditPlan } from "../hooks/useCreditPlan";
import { alternativeLabelOf, imagesOfState, isCreateScreen, limitAlternativeOf, limitCreditsOf, type CreditAlternative, type LimitCredits } from "../lib/completionToast";
import { effectiveCoreGenerationMode } from "../lib/coreGenerationMode";
import { getLaneCatalogSnapshot } from "../lib/laneCatalog";
import { useFeedbackToasts } from "../store/feedbackToasts";
import type { Locale } from "../i18n/locale";
import type { AppState } from "../store/storeTypes";
import type { ImageModel, Provider } from "../types";
import { useToast, type ToastOptions } from "./ui";

const TOAST_MAX_VISIBLE = 5;

type Translate = (key: string) => string;

/** One stack row, from whichever log it came from: the plain toasts, the central error cards, or a toast that carries its own action. */
interface Row {
  readonly kind: "toast" | "error-card" | "feedback";
  readonly id: number;
  readonly key: string;
  readonly message: string;
  readonly error: boolean;
  readonly createdAt: number;
  readonly cta: "reauth" | "reload" | "retry" | "dismiss" | undefined;
  readonly cardKey: string | undefined;
  readonly code: string | undefined;
  readonly action?: { readonly label: string; readonly run: () => void };
}

type StackRow = Row & { readonly sameIds: readonly (number | string)[] };

/** The rows the logs hold now: the newest of each message, the last few. */
function rowsOf(t: Translate, toasts: AppState["toastLog"], cards: AppState["errorCardLog"], feedback: ReturnType<typeof useFeedbackToasts.getState>["queue"]): StackRow[] {
  const all: Row[] = [
    ...toasts.map((toast): Row => ({ kind: "toast", id: toast.id, key: `toast-${toast.id}`, message: toast.message, error: toast.error, createdAt: toast.createdAt, cta: undefined, cardKey: undefined, code: undefined })),
    ...cards.map((card): Row => {
      const spec = errorCodes[card.code];
      const cardKey = card.cardKey ?? spec?.cardKey ?? "errorCard.unknown";
      const title = t(`${cardKey}.title`);
      const body = t(`${cardKey}.body`);
      return { kind: "error-card", id: card.id, key: `error-card-${card.id}`, createdAt: card.createdAt, error: true, cta: card.cta ?? spec?.cta, cardKey, code: card.code,
        message: card.fallbackMessage ? `${title}: ${body} ${card.fallbackMessage}` : `${title}: ${body}` };
    }),
    ...feedback.map((entry): Row => ({ kind: "feedback", id: entry.id, key: `feedback-${entry.id}`, message: entry.message, error: false, createdAt: entry.createdAt, cta: undefined, cardKey: undefined, code: undefined, action: entry.action })),
  ];
  return distinctToastRows(all.sort((a, b) => a.createdAt - b.createdAt)).slice(-TOAST_MAX_VISIBLE);
}

/** Puts keyboard focus on the create screen's generate button, once the screen has drawn the model it was just switched to. It never presses it. */
function focusGenerateButton(): void {
  requestAnimationFrame(() => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(".generate-btn")];
    buttons.find((button) => !button.disabled && button.offsetParent !== null)?.focus();
  });
}

/** The credit model the "account limit" card offers, found when the card is first shown (so it is offered once for the event) and null where it does not apply. */
function alternativeNow(credits: LimitCredits): CreditAlternative | null {
  const state = useAppStore.getState();
  return limitAlternativeOf({
    catalog: getLaneCatalogSnapshot().catalog,
    provider: state.provider,
    model: state.imageModel,
    onCreateScreen: isCreateScreen(state),
    imageRun: effectiveCoreGenerationMode(state) !== "video",
    capabilities: state.modelCapabilities,
    credits,
    images: imagesOfState(state),
  });
}

/** Switches the form to the credit model and stops at the generate button: nothing is sent, the run goes through its plan dialog as ever. */
function takeAlternative(alternative: CreditAlternative): void {
  const state = useAppStore.getState();
  state.setProvider(alternative.provider as Provider);
  state.setImageModel(alternative.modelId as ImageModel);
  focusGenerateButton();
}

/**
 * Shows the app's toasts and error cards in astryx's top layer (`useToast`), so a toast over an open dialog can be reached and pressed.
 * The logs in the stores stay the record: a row that closes (its button, its time, or an astryx hide) leaves the log, and a row that leaves
 * the log closes. The old markup is kept by `useToast`: .toast, .toast__message, .toast__cta and the dismiss button, named aria-label={t("common.dismiss")}
 * by the kit (ui/overlay/toast.tsx), the way it always was.
 * Error cards stay until closed; a toast that asks for an action (add credits, or look at the credits where none can be added yet) stays too; the rest go after a few seconds, longer under the pointer.
 */
export function Toast() {
  const { t, locale } = useI18n();
  const show = useToast();
  const toasts = useAppStore((s) => s.toastLog);
  const errorCards = useAppStore((s) => s.errorCardLog);
  const dismissToast = useAppStore((s) => s.dismissToast);
  const dismissErrorCard = useAppStore((s) => s.dismissErrorCard);
  const feedback = useFeedbackToasts((s) => s.queue);
  const dismissFeedback = useFeedbackToasts((s) => s.dismiss);
  const creditPlan = useCreditPlan();
  const canAddCredits = creditToastCanAdd(creditPlan);
  const credits = limitCreditsOf(creditPlan);
  const open = useRef(new Map<string, () => void>());
  const rows = rowsOf(t, toasts, errorCards, feedback);
  const latest = useRef<HostRefs>({ rows, show, t, locale, canAddCredits, credits, dismissToast, dismissErrorCard, dismissFeedback });
  latest.current = { rows, show, t, locale, canAddCredits, credits, dismissToast, dismissErrorCard, dismissFeedback };
  const signature = rows.map((row) => row.key).join("|");

  useEffect(() => {
    const { rows: wanted, show: showToast } = latest.current;
    const keys = new Set(wanted.map((row) => row.key));
    for (const [key, close] of [...open.current]) {
      if (keys.has(key)) continue;
      open.current.delete(key);
      close();
    }
    for (const row of wanted) {
      if (open.current.has(row.key)) continue;
      const close = showToast(optionsOf(row, latest, open.current));
      open.current.set(row.key, close);
    }
  }, [signature]);

  useEffect(() => () => {
    const pending = [...open.current.values()];
    open.current.clear();
    pending.forEach((close) => close());
  }, []);

  return null;
}

/** What the effect and the options read of the latest render, so the toasts are made once per row and never from a stale closure. */
interface HostRefs {
  readonly rows: StackRow[];
  readonly show: (options: ToastOptions) => () => void;
  readonly t: Translate;
  readonly locale: Locale;
  /** Payments are open and the plan is ready: only then can the credit toast's button say "add credits". */
  readonly canAddCredits: boolean;
  /** The credits now, so the credit model is offered only to someone who can run it. */
  readonly credits: LimitCredits;
  readonly dismissToast: (id: number) => void;
  readonly dismissErrorCard: (id?: number) => void;
  readonly dismissFeedback: (id: number) => void;
}

/** Takes a row out of its log (every row that says the same words). The toast closes when the effect sees the row gone. */
function leaveLog(row: StackRow, refs: HostRefs): void {
  row.sameIds.forEach((id) => {
    if (row.kind === "error-card") refs.dismissErrorCard(Number(id));
    else if (row.kind === "feedback") refs.dismissFeedback(Number(id));
    else refs.dismissToast(Number(id));
  });
}

/** What `useToast` is asked to show for a row; the row's `onHide` takes it out of its log, so a toast closed by its button, its timer or astryx is gone from the store too. */
function optionsOf(row: StackRow, latest: { readonly current: HostRefs }, open: Map<string, () => void>): ToastOptions {
  const { t } = latest.current;
  // The effect forgets a row before it closes the toast, so only a hide the user or the timer made (the row still open) takes the row out of its log.
  const onHide = (): void => { if (!open.delete(row.key)) return; leaveLog(row, latest.current); };
  const base = { id: row.key, onHide } as const;
  if (row.kind === "feedback" && row.action) {
    // The button did what the toast was for: the toast goes.
    return { ...base, message: row.message, tone: "success", cta: { label: row.action.label, onClick: () => { row.action?.run(); leaveLog(row, latest.current); } } };
  }
  if (row.kind === "toast") {
    const credit = row.error && isCreditAddToast(row.message, t);
    return {
      ...base, message: row.error ? customerErrorMessage(row.message) : row.message, error: row.error, card: row.error, tone: row.error ? "error" : undefined,
      ...(credit ? { sticky: true, cta: { label: t(latest.current.canAddCredits ? "credits.addCredits" : "credits.viewCredits"), onClick: () => { openAccountSettings("plan"); leaveLog(row, latest.current); } } } : {}),
    };
  }
  return cardOptions(row, base, latest.current);
}

/** An error card: its own message, the button its code asks for, and for an account limit the quiet credit-model button (decided once, now). */
function cardOptions(row: StackRow, base: { readonly id: string; readonly onHide: () => void }, refs: HostRefs): ToastOptions {
  const common = { ...base, message: customerErrorMessage(row.message), error: true, card: true, sticky: true, tone: "error" } as const;
  if (row.cta !== "reauth" && row.cta !== "reload") return common;
  const cta = {
    label: refs.t(`${row.cardKey ?? "errorCard.unknown"}.cta`),
    onClick: () => { if (row.cta === "reauth") openAccountSettings("connections"); if (row.cta === "reload") window.location.reload(); },
  };
  const spec = row.code === undefined ? undefined : (ACCOUNT_ERROR_SPECS as Record<string, { readonly secondaryCta?: string } | undefined>)[row.code];
  const alternative = spec?.secondaryCta === "creditAlternative" ? alternativeNow(refs.credits) : null;
  if (!alternative) return { ...common, cta };
  return { ...common, cta, secondaryCta: { label: alternativeLabelOf(alternative, refs.locale), onClick: () => { takeAlternative(alternative); leaveLog(row, refs); } } };
}
