import type { FormLanguageProbe } from "./_probe";

/**
 * The form-language probes of the credit surfaces (plan v2 V1, V2, shard of bundle BC). A probe opens a screen by its hash and measures a control that is
 * already on it; the credit surfaces' controls are not: the plan dialog opens only after a generate with a credit model (a credit answer and a plan from a
 * fixture), the settings' plan buttons exist only for a signed-in account, and the cost line's sign-in only while signed out. So there is no probe that a bare
 * route can run, and the values are measured where those states are served: `deferred` says where, and `ui-form-language.spec.ts` lists the shard all the same, so
 * the day a route shows one of them its probe is added here and nothing else changes.
 */
export const probes: readonly FormLanguageProbe[] = [];

export interface DeferredProbe {
  readonly id: string;
  /** The spec that measures it, and what it measures. */
  readonly checkedIn: string;
  readonly expect: string;
}

export const deferred: readonly DeferredProbe[] = [
  { id: "BC.run-plan-actions", checkedIn: "flow-credit-confirm.spec.ts › C4", expect: "cancel (secondary) and the confirm (primary) are both 36px high: the same size, in height and in width class" },
  { id: "BC.run-plan-actions-phone", checkedIn: "flow-credit-confirm.spec.ts › C4 (phone)", expect: "the two answers share one row at 375 wide, each at least 44px high" },
  { id: "BC.settings-plan-buttons", checkedIn: "credit-plan-ui.test.ts", expect: "the plan block's buttons are the Button primitive with the screen's `settings-btn` class (32px, 44px on a phone by that class)" },
  { id: "BC.cost-line-login", checkedIn: "flow-credit-states.spec.ts › C3", expect: "a signed-out credit model has one sign-in control on the cost line" },
];
