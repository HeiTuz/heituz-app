import { useCallback, type ReactNode } from "react";
import { useToast as useAstryxToast } from "@astryxdesign/core/Toast";
import "../../../styles/ui-overlay.css";
import { useI18n } from "../../../i18n";
import { PhosphorIcon } from "../../icons/PhosphorIcon";
import { StatusMark } from "../feedback/StatusMark";
import type { StatusTone } from "../feedback/statusTones";

/** How long a toast stays, as the app's own toasts do today. Astryx also pauses the timer while the pointer or focus is on the toast. */
export const TOAST_VISIBLE_MS = 3_000;
/** How long a toast that carries a button stays: long enough to reach the button from the keyboard (Tab goes to the top layer's end) and to read what it offers. */
export const TOAST_ACTION_VISIBLE_MS = 15_000;

/** The time a toast stays before it goes by itself: a toast with a button is kept longer than a plain line. */
export function toastVisibleMsOf(options: Pick<ToastOptions, "cta">): number {
  return options.cta ? TOAST_ACTION_VISIBLE_MS : TOAST_VISIBLE_MS;
}

export interface ToastCta {
  readonly label: string;
  readonly onClick: () => void;
}

/** The four kinds of toast. Each is told by an icon and a word before the message, never by colour alone. */
export type ToastTone = "info" | "success" | "warning" | "error";

const TONE_STATUS: Readonly<Record<ToastTone, StatusTone>> = { info: "info", success: "done", warning: "warning", error: "error" };

export interface ToastOptions {
  readonly message: ReactNode;
  /** An error: the toast is announced assertively, and an alert needing action should carry a `cta`. Same as `tone: "error"`. */
  readonly error?: boolean;
  /** The kind. When given, the toast opens with the tone's icon and word (the status grammar of StatusNote); without it the message stands alone. */
  readonly tone?: ToastTone;
  /** A button under the message (sign in again, reload, retry). */
  readonly cta?: ToastCta;
  /** A second, quieter button beside `cta` (the link to the plan next to the retry). It goes with `cta`, never alone. */
  readonly secondaryCta?: ToastCta;
  /** Several lines or a button: the wider card layout (`toast--card`) of the error cards. */
  readonly card?: boolean;
  /** Stays until dismissed. Default false: it goes after `toastVisibleMsOf` (longer when it carries a button). */
  readonly sticky?: boolean;
  /** A toast with the same id replaces the one already showing instead of stacking. */
  readonly id?: string;
  readonly onHide?: () => void;
}

/**
 * Shows a toast (astryx useToast) in the app's own toast markup: .toast, .toast__message, .toast__cta and a .toast__dismiss named by
 * common.dismiss. Returns a function that closes it. Astryx hosts the card in the top layer, so a toast over an open dialog can be
 * clicked and its button reached by Tab; with no LayerProvider above (the detached React roots) it mounts its own viewport.
 * `tone` puts the tone's icon and word (`StatusMark`) ahead of the message; `secondaryCta` adds a second button in a `.toast__actions` row with `cta`.
 * The app does not call this yet: toasts still come from components/Toast.tsx until the toast bundle moves.
 */
export function useToast(): (options: ToastOptions) => () => void {
  const showAstryxToast = useAstryxToast();
  const { t } = useI18n();
  const dismissLabel = t("common.dismiss");
  return useCallback((options: ToastOptions) => showAstryxToast({
    body: options.message,
    type: options.error || options.tone === "error" ? "error" : "info",
    isAutoHide: !options.sticky,
    autoHideDuration: toastVisibleMsOf(options),
    uniqueID: options.id,
    onHide: options.onHide ? () => options.onHide?.() : undefined,
    renderContent: ({ body, dismiss }) => {
      const tone = options.tone ?? (options.error ? "error" : undefined);
      const cta = options.cta ? <button type="button" className="toast__cta" onClick={() => { options.cta?.onClick(); }}>{options.cta.label}</button> : null;
      const secondary = options.cta && options.secondaryCta
        ? <button type="button" className="toast__cta toast__cta--secondary" onClick={() => { options.secondaryCta?.onClick(); }}>{options.secondaryCta.label}</button>
        : null;
      return (
        <div className={`toast ui-toast${tone === "error" ? " error" : ""}${options.card || options.cta ? " toast--card" : ""}`} data-tone={tone}>
          <span className="toast__message">
            {options.tone ? <StatusMark tone={TONE_STATUS[options.tone]} className="toast__status" /> : null}
            {body}
          </span>
          {secondary ? <span className="toast__actions">{cta}{secondary}</span> : cta}
          <button type="button" className="toast__dismiss" aria-label={dismissLabel} onClick={dismiss}>
            <PhosphorIcon name="x" size={14} />
          </button>
        </div>
      );
    },
  }), [showAstryxToast, dismissLabel]);
}
