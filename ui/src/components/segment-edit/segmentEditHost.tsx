import { createRoot, type Root } from "react-dom/client";
import { AstryxHost } from "../../theme/AstryxHost";
import { SegmentEditDialog } from "./SegmentEditDialog";

/**
 * Shows the dialog in a root of its own, next to the app's. The segments panels swallow every key press that bubbles through them (so the
 * viewer's shortcuts do not fire while someone types there), and the shared modal hook listens for Escape and Tab on the document: a dialog
 * that is a React child of a panel would never hear them. Outside the panel's tree it behaves like every other dialog.
 *
 * The dialog's life is also its own, not the panel's: the panel is rebuilt whenever the picture on screen changes (a generation that finishes
 * in the background selects its result), and a dialog that went with it would take the picks, the instruction and a running request with it.
 * It lives here until it is closed or its edit is done.
 */
let shown: { readonly root: Root; readonly host: HTMLElement } | null = null;

export function closeSegmentEditDialog(): void {
  const current = shown;
  shown = null;
  // Unmounting a root while React is still rendering the tree that asked for it is refused; the next microtask is safe.
  if (current) queueMicrotask(() => { current.root.unmount(); current.host.remove(); });
}

/** Opens the dialog for the library picture `filename`. One dialog at a time: asking again while it is open does nothing. */
export function openSegmentEditDialog(filename: string): void {
  if (shown) return;
  const host = document.createElement("div");
  document.body.append(host);
  // The identifier prefix keeps this root's generated ids apart from the app's (two roots on one page would both start at the same counter).
  const root = createRoot(host, { identifierPrefix: "segment-edit-" });
  shown = { root, host };
  // A root of its own has none of the app's astryx context: the host gives it the detached provider, so an astryx primitive used in the dialog
  // later finds the theme and the language's messages. Until one is used it renders nothing of its own.
  root.render(<AstryxHost detached><SegmentEditDialog filename={filename} onClose={closeSegmentEditDialog} onDone={closeSegmentEditDialog} /></AstryxHost>);
}
