import { create } from "zustand";
import { uiFeedbackSavedToLibrary, uiFeedbackText, uiFeedbackView } from "../i18n/uiFeedback";
import { completionToastOf, isCreateScreen } from "../lib/completionToast";
import { navigateTo } from "../lib/navigate";
import { FIRST_RESULT_TOAST_SHOWN_STORAGE_KEY } from "./persistenceRegistry";
import type { AppState } from "./storeTypes";

/**
 * The toasts that carry an action of their own ("view" a finished result), kept apart from the app store: the plain toasts and the error
 * cards are rows of `toastLog` and `errorCardLog`, and a button needs a function, which the persisted log does not hold. The toast host
 * (components/Toast.tsx) shows both kinds in one stack.
 */

export interface FeedbackToastAction {
  readonly label: string;
  readonly run: () => void;
}

export interface FeedbackToast {
  readonly id: number;
  readonly createdAt: number;
  readonly message: string;
  readonly tone: "success" | "error";
  readonly action: FeedbackToastAction;
}

interface FeedbackToastState {
  readonly queue: readonly FeedbackToast[];
  readonly push: (entry: Omit<FeedbackToast, "id" | "createdAt">) => number;
  readonly dismiss: (id: number) => void;
}

let nextId = 1;

export const useFeedbackToasts = create<FeedbackToastState>((set) => ({
  queue: [],
  push: (entry) => {
    const id = nextId++;
    set((state) => ({ queue: [...state.queue, { ...entry, id, createdAt: Date.now() }] }));
    return id;
  },
  dismiss: (id) => set((state) => ({ queue: state.queue.filter((toast) => toast.id !== id) })),
}));

/** What a finished generation needs of the app store: the words' language, the screen on show, the results, and the two actions it may take. */
export type GeneratedHost = Pick<AppState, "locale" | "uiMode" | "settingsOpen" | "history" | "showToast" | "selectHistory">;

// Where storage is blocked or full the device cannot remember: the flag is kept for the session instead, so the toast is not shown for every result.
let rememberedInMemory = false;

function firstResultShown(): boolean {
  try { return localStorage.getItem(FIRST_RESULT_TOAST_SHOWN_STORAGE_KEY) === "1"; } catch { return rememberedInMemory; }
}

function rememberFirstResult(): void {
  rememberedInMemory = true;
  try { localStorage.setItem(FIRST_RESULT_TOAST_SHOWN_STORAGE_KEY, "1"); } catch { /* storage disabled */ }
}

/**
 * Says a generation finished (the one line the app always said), once for the event. The first result ever adds where results are kept
 * and a "view" button (once per device); a result that finishes while another screen is showing carries the same button; a result that
 * finishes on the create screen is the plain line. The result is the history item of `filename`: "view" opens it. One toast either way,
 * never two for one event. `added` is the number of results the event just put in the history.
 */
export function notifyGenerated(app: GeneratedHost, message: string, filename: string | null, added = 1): void {
  const decision = completionToastOf({
    firstResultShown: firstResultShown(),
    // `added` is how many results this event put in the history (a batch adds them all before it says so): the library held earlier ones
    // only when it holds more than that.
    earlierResults: app.history.length > added,
    onCreateScreen: isCreateScreen(app),
  });
  const view = decision.view;
  if (decision.markShown && (decision.kind !== "first" || filename !== null)) rememberFirstResult();
  if (view === null || filename === null) { app.showToast(message); return; }
  const text = decision.kind === "first" ? `${message} · ${uiFeedbackText(uiFeedbackSavedToLibrary, app.locale)}` : message;
  const open = (): void => {
    const item = app.history.find((entry) => entry.filename === filename);
    navigateTo(view);
    if (item) app.selectHistory(item);
  };
  useFeedbackToasts.getState().push({ message: text, tone: "success", action: { label: uiFeedbackText(uiFeedbackView, app.locale), run: open } });
}
