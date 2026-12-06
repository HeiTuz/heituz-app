import type { ErrorSpec } from "./errorCodes";
import type { AccountProblem } from "./accountConnection";

/**
 * A failed generation on a connected account, in the four ways the user has to tell apart. The server names the cause with a code
 * (lib/responsesTransport.ts, lib/xaiAuth.ts, lib/codexBackend/session.ts); here each code is a kind, and each kind is one card with
 * its own words and the one action that helps. The same kinds name the state of the account itself (accountConnection.ts), so the
 * settings screen and the error say the same thing.
 *
 *   login_required  no account is connected: connect one
 *   expired         the login ended or was refused: log in again
 *   limit_reached   the account's usage limit (or its per-minute allowance) is used up: wait, or switch account
 *   temporary       the account service could not be reached to renew the login: nothing is wrong with the login, try again
 *   access_denied   the login is fine but the account refuses the access (a 403: plan, region, a block): logging in again will not help
 *
 * Only failures that are definite are listed (nothing was generated or billed). An answer that was lost after the request left stays
 * the "result unknown" notice, which the ledger decides before any of this is read.
 */
const KIND_BY_CODE: Readonly<Record<string, AccountProblem>> = {
  AUTH_CHATGPT_REQUIRED: "login_required",
  GROK_AUTH_REQUIRED: "login_required",
  AUTH_CHATGPT_EXPIRED: "expired",
  GROK_AUTH_FAILED: "expired",
  OAUTH_RATE_LIMITED: "limit_reached",
  LANE_COOLDOWN: "limit_reached",
  GROK_RATE_LIMITED: "limit_reached",
  GROK_USAGE_EXHAUSTED: "limit_reached",
  OAUTH_UNAVAILABLE: "temporary",
  GROK_AUTH_REFRESH_FAILED: "temporary",
  OAUTH_ACCESS_DENIED: "access_denied",
  GROK_ACCESS_DENIED: "access_denied",
  GROK_AUTH_ACCESS_DENIED: "access_denied",
};

export type AccountErrorCode = "ACCOUNT_LOGIN_REQUIRED" | "ACCOUNT_EXPIRED" | "ACCOUNT_LIMIT_REACHED" | "ACCOUNT_TEMPORARY" | "ACCOUNT_ACCESS_DENIED";

export const ACCOUNT_ERROR_CODE: Readonly<Record<AccountProblem, AccountErrorCode>> = {
  login_required: "ACCOUNT_LOGIN_REQUIRED",
  expired: "ACCOUNT_EXPIRED",
  limit_reached: "ACCOUNT_LIMIT_REACHED",
  temporary: "ACCOUNT_TEMPORARY",
  access_denied: "ACCOUNT_ACCESS_DENIED",
};

/** A card spec with the quiet second action it may carry: the credit model that can go on where the account's limit stopped (flow brief 4.3-2). */
export type AccountErrorSpec = ErrorSpec & { readonly secondaryCta?: "creditAlternative" };

export const ACCOUNT_ERROR_SPECS: Readonly<Record<AccountErrorCode, AccountErrorSpec>> = {
  ACCOUNT_LOGIN_REQUIRED: { surface: "card", cardKey: "errorCard.accountLoginRequired", cta: "reauth" },
  ACCOUNT_EXPIRED: { surface: "card", cardKey: "errorCard.accountExpired", cta: "reauth" },
  // The main button stays "view accounts"; the credit model is a small second one, only where `limitAlternativeOf` finds one (lib/completionToast.ts).
  ACCOUNT_LIMIT_REACHED: { surface: "card", cardKey: "errorCard.accountLimit", cta: "reauth", secondaryCta: "creditAlternative" },
  ACCOUNT_TEMPORARY: { surface: "card", cardKey: "errorCard.accountTemporary", cta: "retry" },
  ACCOUNT_ACCESS_DENIED: { surface: "card", cardKey: "errorCard.accountAccessDenied", cta: "dismiss" },
};

/** The kind of a failure, from the code the server gave it (the top-level one, or the provider's own in `rawCode`). */
export function accountErrorKindOf(fields: { code?: string | undefined; rawCode?: string | undefined }): AccountProblem | null {
  for (const code of [fields.code, fields.rawCode]) {
    const kind = code ? KIND_BY_CODE[code] : undefined;
    if (kind) return kind;
  }
  return null;
}

/**
 * Whether an error toast is the answer to a run that was refused for credits (HTTP 402): the toast that says `toast.creditInsufficient`
 * (`errorCodes.ts`: CREDIT_INSUFFICIENT_BALANCE), in the language it is shown in. Such a toast carries the one button that leads to the
 * credits block (flow brief 4.3-3). A spend limit the plan went over (`toast.spendCapExceeded`) is not one: the cap is the confirmed amount
 * and is only passed when the price moved after the confirmation, which more credits do not change; that toast tells the user to run again.
 * The mapping lives here so `errorCodes.ts` stays as it is; the words are looked up by a literal key, so the dictionary contract sees it.
 */
export function isCreditAddToast(message: string, t: (key: string) => string): boolean {
  return message === t("toast.creditInsufficient");
}

/** What the credit toast's button may promise: credits can be added only once payments are open and the plan is ready; before that (the beta) it leads to the block that says how credits come. */
export function creditToastCanAdd(answer: { readonly state: string; readonly paymentsOpen?: boolean } | null | undefined): boolean {
  return answer?.state === "ready" && answer.paymentsOpen !== false;
}
