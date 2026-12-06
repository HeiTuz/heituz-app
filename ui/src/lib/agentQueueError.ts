import { resolveErrorSpec, type ResolvedErrorSpec } from "./errorCodes";

export function resolveAgentQueueError(item: {
  errorCode?: string | null;
  errorClass?: string | null;
  errorRawCode?: string | null;
  errorMessage?: string | null;
}): ResolvedErrorSpec | null {
  if (!item.errorCode && !item.errorClass && !item.errorMessage) return null;
  return resolveErrorSpec({
    code: item.errorCode,
    errorClass: item.errorClass,
    // resolveErrorSpec already falls back to rawCode when the top-level code is a
    // wrapper; the queue path just never forwarded it, so the user saw the generic
    // AGENT_TEXT_ONLY_RESULT instead of the real cause (issue #192).
    rawCode: item.errorRawCode,
    message: item.errorMessage,
  });
}

export type AgentFailureCopy = {
  title: string;
  body: string;
  /** The words of the way to the account settings, when the account is what has to change (connect, log in again, look at it). */
  accountAction: string | null;
  /** False when sending the same request again cannot help (it was refused for what it asks). */
  canRetry: boolean;
};

type QueueErrorFields = Parameters<typeof resolveAgentQueueError>[0];
type Translate = (key: string, vars?: Record<string, string | number>) => string;

/**
 * What a failed request says in the conversation: a title, one line about it, and whether the account or a retry is the way
 * out. The cards of the create screen are used where one fits the cause, so the same failure reads the same on both screens.
 * `item` is null when nothing but the failed turn is known.
 */
export function agentFailureCopy(item: QueueErrorFields | null, t: Translate): AgentFailureCopy {
  // The app's own endings have no provider code behind them.
  if (item?.errorCode === "timeout") return { title: t("agent.failure.timeoutTitle"), body: t("agent.failure.timeoutBody"), accountAction: null, canRetry: true };
  if (item?.errorCode === "server_restart") return { title: t("agent.failure.restartTitle"), body: t("agent.failure.restartBody"), accountAction: null, canRetry: true };
  const spec = item ? resolveAgentQueueError(item)?.spec : undefined;
  if (spec?.cardKey) {
    return {
      title: t(`${spec.cardKey}.title`),
      body: t(`${spec.cardKey}.body`),
      accountAction: spec.cta === "reauth" ? t(`${spec.cardKey}.cta`) : null,
      canRetry: spec.cta !== "dismiss",
    };
  }
  // "Generation failed" is what an unrecognised failure resolves to; the conversation has its own words for that.
  const title = spec?.toastKey && spec.toastKey !== "toast.generateFailed" ? t(spec.toastKey) : t("agent.failure.title");
  return { title, body: t("agent.failure.body"), accountAction: null, canRetry: true };
}
