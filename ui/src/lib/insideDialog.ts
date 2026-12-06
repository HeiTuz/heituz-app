/** Surfaces that hold Escape and the other keys for themselves while focus is inside them: dialogs, modal surfaces and the open menus and listboxes. */
const HOLDING_SURFACE = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"]';

/** True when `target` sits inside an open dialog, modal surface, menu or listbox, which holds Escape and the other keys for itself. */
export function insideDialog(target: EventTarget | null): boolean {
  const node = target as { closest?: (selector: string) => unknown } | null;
  return typeof node?.closest === "function" && node.closest(HOLDING_SURFACE) !== null;
}

/* ---- Escape that a layer other than the modal already owns ---- */

/** What the check reads of an element: the two calls a real Element answers and a test stand-in can fake. */
interface PopoverLike {
  getAttribute(name: string): string | null;
  matches(selector: string): boolean;
  querySelector(selector: string): unknown;
}
/** What the check reads of a document. */
interface PopoverHost {
  querySelectorAll(selector: string): ArrayLike<PopoverLike>;
}

/**
 * A popover in the `manual` mode is a layer the page shows and hides itself; the toast viewport is one, and it stays shown (and empty)
 * for as long as the app runs, so it never holds Escape. Three manual layers do answer Escape: a tooltip (and so an InfoTip), which
 * carries its role on the popover element, and a context menu or a list, whose role sits on the element inside it. astryx dismisses
 * exactly one layer per Escape, the topmost.
 */
const ESCAPE_ANSWERING_ROLES = new Set(["tooltip", "menu", "listbox"]);
const ESCAPE_ANSWERING_CONTENT = '[role="menu"], [role="listbox"]';

function isShown(element: PopoverLike): boolean {
  try {
    return element.matches(":popover-open");
  } catch {
    return false; // an engine without :popover-open has no popover to read
  }
}

/** True when an open popover is one the browser or astryx closes on Escape: any mode but `manual`, or a manual one that has such a role. */
function holdsEscape(element: PopoverLike): boolean {
  if (!isShown(element)) return false;
  const mode = element.getAttribute("popover");
  if (mode !== "manual") return true; // auto (and the empty value, which means auto): menus, selector lists, popovers
  return ESCAPE_ANSWERING_ROLES.has(element.getAttribute("role") ?? "") || element.querySelector(ESCAPE_ANSWERING_CONTENT) !== null;
}

/**
 * The Escapes an astryx dialog took (astryx always prevents the default of an Escape it handles) and then handed to a legacy dialog opened
 * over it, because that dialog is the one the press is for. The legacy dialog's `defaultPrevented` check reads this so it is not deadlocked
 * against the dialog that deferred to it. Keyed by the event, so it holds for that one press only and nothing is left to clear.
 */
const handedToLegacy = new WeakSet<object>();

/** Says that an astryx dialog left this Escape to a legacy dialog above it. Call it while the press is being dispatched. */
export function handEscapeToLegacyDialog(event: object): void {
  handedToLegacy.add(event);
}

/**
 * True when this Escape belongs to something other than the modal that is listening on the document, so the modal leaves it alone:
 * another handler already took the key (`defaultPrevented`, unless an astryx dialog handed the press to this one), or a menu, list,
 * popover, tooltip or InfoTip is open and closes first.
 * The next Escape then closes the modal. A toast, or anything else shown in the manual mode without such a role, does not count:
 * a toast on screen must not keep a modal from closing.
 */
export function escapeHeldElsewhere(event: { readonly defaultPrevented: boolean }, doc: PopoverHost): boolean {
  if (event.defaultPrevented && !handedToLegacy.has(event)) return true;
  const popovers = doc.querySelectorAll("[popover]");
  for (let index = 0; index < popovers.length; index += 1) {
    if (holdsEscape(popovers[index]!)) return true;
  }
  return false;
}
