import { askConfirm } from "./confirmQueue";
import { permanentDeleteDialog } from "./manageDialogModel";

/**
 * A permanent delete asked for in the app's own dialog (cancel is the default answer). The yes leaves a one-shot grant for that
 * file, which the store's delete reads instead of asking again with the browser's question; the paths that never ask here
 * (the canvas shortcut) keep the browser question as before.
 */
const grants = new Set<string>();

export async function confirmPermanentDelete(filename: string): Promise<boolean> {
  const ok = await askConfirm(permanentDeleteDialog(filename));
  if (ok) grants.add(filename);
  return ok;
}

/** True once for a file the user just confirmed. */
export const consumePermanentDeleteGrant = (filename: string): boolean => grants.delete(filename);

/** Drops a grant the delete did not use (it refused the item), so a later delete of the same file still asks. */
export const revokePermanentDeleteGrant = (filename: string): void => { grants.delete(filename); };
