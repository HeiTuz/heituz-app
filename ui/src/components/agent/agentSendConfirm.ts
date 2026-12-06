import { askConfirm } from "../../lib/confirmQueue";
import { confirmManyImagesDialog, confirmVideoDialog, connectForVideoDialog } from "../../lib/manageDialogModel";
import { openAccountSettings } from "../../lib/settingsFocus";
import type { AgentSendCheck } from "./agentSendCheck";

type Ask = typeof askConfirm;

/** The app's dialog and the way to the account settings; a test stands in for both. */
export type AgentSendConfirmDeps = { ask: Ask; openAccounts: () => void };

const appDeps: AgentSendConfirmDeps = { ask: askConfirm, openAccounts: () => openAccountSettings("connections") };

/**
 * Asks, in the app's dialog, before a request that would make five pictures or more, or a video. Resolves to whether the
 * request goes out. A video without the Grok account never goes out: the dialog offers the account settings instead.
 */
export async function confirmAgentSend(check: AgentSendCheck, deps: AgentSendConfirmDeps = appDeps): Promise<boolean> {
  if (check.kind === "none") return true;
  if (check.kind === "many") return deps.ask(confirmManyImagesDialog(check.count));
  if (check.kind === "video") return deps.ask(confirmVideoDialog());
  if (await deps.ask(connectForVideoDialog())) deps.openAccounts();
  return false;
}
