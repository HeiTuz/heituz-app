import type { ManageDialogModel } from "./manageDialogModel";
import type { ConfirmDialogModel, DialogOutcome, PlanDialogModel, PlanDialogOutcome } from "./runPlanDialogModel";

/**
 * The app's own "are you sure": a store action awaits `askConfirm(model)`, the dialog host shows one ask at a time, and the
 * answer is the user's click. Whenever nobody is there to answer (no host mounted, or the last host went away) the answer
 * is no, so a decision that costs money is never taken on the user's behalf and never left hanging.
 */

interface Ask {
  /** Which ask this is. Two asks can carry equal models; the dialog host tells them apart by this, never by the model. */
  readonly id: number;
  readonly model: ConfirmDialogModel;
  readonly answer: (ok: boolean, outcome?: DialogOutcome) => void;
}

const waiting: Ask[] = [];
const listeners = new Set<() => void>();
let open: Ask | null = null;
let hosts = 0;
let nextId = 1;

const notify = (): void => { for (const listener of [...listeners]) listener(); };

function showNext(): void {
  if (open || waiting.length === 0) return;
  open = waiting.shift()!;
}

function enqueue(model: ConfirmDialogModel, answer: Ask["answer"]): void {
  waiting.push({ id: nextId++, model, answer });
  showNext();
  notify();
}

export function askConfirm(model: ConfirmDialogModel): Promise<boolean> {
  if (hosts === 0) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => enqueue(model, (ok) => resolve(ok)));
}

/** The plan dialog's ask: what the user confirmed (the spend ceiling, "don't ask again"), or null for no. */
export function askPlanConfirm(model: PlanDialogModel): Promise<PlanDialogOutcome | null> {
  if (hosts === 0) return Promise.resolve(null);
  return new Promise<PlanDialogOutcome | null>((resolve) => enqueue(model, (ok, outcome) => resolve(ok && outcome && "dontAsk" in outcome ? outcome : null)));
}

/** A question that asks for a name: what the user typed (not empty), or null for no. */
export function askName(model: ManageDialogModel): Promise<string | null> {
  if (hosts === 0) return Promise.resolve(null);
  return new Promise<string | null>((resolve) => enqueue(model, (ok, outcome) => resolve(ok && outcome && "name" in outcome && outcome.name.trim() ? outcome.name.trim() : null)));
}

/**
 * A save-template question: the name (same rules as askName) plus the optional description, trimmed, "" when none was typed.
 * Null for no, or when no host is there to answer.
 */
export function askTemplateDetails(model: ManageDialogModel): Promise<{ name: string; description: string } | null> {
  if (hosts === 0) return Promise.resolve(null);
  return new Promise<{ name: string; description: string } | null>((resolve) =>
    enqueue(model, (ok, outcome) => {
      if (!ok || !outcome || !("name" in outcome) || !outcome.name.trim()) { resolve(null); return; }
      const description = "description" in outcome && typeof outcome.description === "string" ? outcome.description.trim() : "";
      resolve({ name: outcome.name.trim(), description });
    }));
}

/** The user's answer to the ask on screen. With nothing on screen it does nothing. */
export function settleConfirm(ok: boolean, outcome?: DialogOutcome): void {
  const ask = open;
  if (!ask) return;
  open = null;
  ask.answer(ok, outcome);
  showNext();
  notify();
}

/** The ask on screen, if any. The same object until it is answered. */
export const currentConfirm = (): ConfirmDialogModel | null => open?.model ?? null;

/** The id of the ask on screen (0 with none). A dialog shown for the next ask must start from nothing, so the host keys on this. */
export const currentConfirmId = (): number => open?.id ?? 0;

export function subscribeConfirm(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** A dialog host is mounted. Returns the function that detaches it; when the last one goes, every waiting ask is refused. */
export function attachConfirmHost(): () => void {
  hosts += 1;
  let attached = true;
  return () => {
    if (!attached) return;
    attached = false;
    hosts -= 1;
    if (hosts > 0) return;
    const refused = [...(open ? [open] : []), ...waiting.splice(0)];
    open = null;
    for (const ask of refused) ask.answer(false);
    notify();
  };
}
