import { useEffect, useState } from "react";
import { readCreditContext } from "../../hooks/useCreditPlan";
import { planOutcome, withCreditContext, type PlanDialogModel, type PlanDialogOutcome } from "../../lib/runPlanDialogModel";

/** `waiting`: a payment page may be open and the plan is blocked for want of credits; `resumed`: it was, and the credits now cover the plan. */
export type PaymentPhase = "idle" | "waiting" | "resumed";

export interface PlanState {
  readonly model: PlanDialogModel;
  readonly setModel: (model: PlanDialogModel) => void;
  readonly dontAsk: boolean;
  readonly setDontAsk: (value: boolean) => void;
  readonly ack: boolean;
  readonly setAck: (value: boolean) => void;
  readonly payment: PaymentPhase;
  readonly startPayment: () => void;
  /** Reads the credits again now and puts the same plan to the answer: what coming back to the window does, and what the button does by hand. */
  readonly recheck: () => Promise<void>;
  /** What a yes sends back, or null while the plan cannot be confirmed. */
  readonly outcome: PlanDialogOutcome | null;
}

/**
 * The plan dialog's own state: the plan (a sign-in, a payment or a raised limit can lift a credit block without asking the server for a new
 * plan), the two boxes, and the way back from the payment page. After "add credits" opens the page the dialog stays; when the window gets focus
 * or the page becomes visible again (the two ways the person comes back, never a timer) the credits are read again, and a plan that is now
 * covered says so and offers to go on. A plan the server meanwhile changed is not decided here: the send carries the plan's hash, and a
 * 409 PLAN_CHANGED asks the form for the new plan and shows it again (store/storeFormPlan.ts).
 */
export function usePlanState(asked: PlanDialogModel): PlanState {
  const [model, setModel] = useState(asked);
  const [dontAsk, setDontAsk] = useState(false);
  const [ack, setAck] = useState(false);
  const [payment, setPayment] = useState<PaymentPhase>("idle");
  const recheck = () => readCreditContext().then((context) => setModel((current) => withCreditContext(current, context)));
  useEffect(() => {
    if (payment !== "waiting") return;
    const back = () => { if (document.visibilityState !== "hidden") void recheck(); };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => { window.removeEventListener("focus", back); document.removeEventListener("visibilitychange", back); };
  }, [payment]);
  useEffect(() => { if (payment === "waiting" && model.blocked === null) setPayment("resumed"); }, [payment, model.blocked]);
  return {
    model, setModel, dontAsk, setDontAsk, ack, setAck, payment, recheck,
    startPayment: () => setPayment((current) => (current === "idle" ? "waiting" : current)),
    outcome: planOutcome(model, dontAsk, ack),
  };
}
