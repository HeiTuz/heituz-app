/**
 * Back closes the library's viewer instead of leaving the app. Opening the viewer pushes one history entry at the address the
 * screen already has (no URL is passed, so no hash event fires and `navigate.ts`, which only ever replaces, never sees it).
 * Back from that entry closes the viewer. A viewer closed from inside the app (Esc, the "grid" buttons) takes its entry off with
 * `back()`, but only while the screen is still the one the entry was made on: when a tab or screen change closed the viewer, the
 * address was already rewritten and going back would drag the app to the address the entry was made at.
 */

export interface HistoryPort {
  readonly state: unknown;
  pushState(state: unknown, title: string, url?: string): void;
  replaceState(state: unknown, title: string, url?: string): void;
  back(): void;
}

export interface ViewerHistoryRead {
  /** The library screen is up and its viewer is open. */
  readonly showing: boolean;
  /** The address the screen on show has (`hashOfState`). */
  readonly screenHash: string;
  /** The screen on show can bring a viewer up (the library, with a list to show). */
  readonly canReopen: boolean;
}

export interface ViewerHistoryOptions {
  readonly history: HistoryPort;
  readonly read: () => ViewerHistoryRead;
  readonly openViewer: () => void;
  readonly closeViewer: () => void;
}

/** What the viewer's entry carries: the address of the screen it was made on. */
interface ViewerEntry { readonly imggen2LibraryViewer: string }

function viewerEntry(state: unknown): ViewerEntry | null {
  if (typeof state !== "object" || state === null) return null;
  const hash = (state as Partial<ViewerEntry>).imggen2LibraryViewer;
  return typeof hash === "string" ? { imggen2LibraryViewer: hash } : null;
}

export function createViewerHistory({ history, read, openViewer, closeViewer }: ViewerHistoryOptions) {
  /** The viewer owns the history entry on top of the stack. */
  let armed = false;
  let madeAt = "";

  return {
    /** Call once when the app starts: an entry marked by the previous page load (a reload keeps `history.state`) is made ordinary. */
    start() {
      if (viewerEntry(history.state)) history.replaceState(null, "");
    },
    /** Call after every change of the screen: pushes the entry when the viewer comes up, takes it off when the viewer goes. */
    sync() {
      const { showing, screenHash } = read();
      if (showing && !armed) {
        history.pushState({ imggen2LibraryViewer: screenHash } satisfies ViewerEntry, "");
        armed = true;
        madeAt = screenHash;
      } else if (!showing && armed) {
        armed = false;
        if (screenHash === madeAt && viewerEntry(history.state)) history.back();
      }
    },
    /** Call on `popstate`. Leaving the entry backwards closes the viewer; arriving on one forwards brings the viewer back. */
    popstate() {
      const entry = viewerEntry(history.state);
      if (armed && !entry) {
        armed = false;
        closeViewer();
      } else if (!armed && entry) {
        const { canReopen, screenHash } = read();
        if (canReopen && entry.imggen2LibraryViewer === screenHash) {
          armed = true;
          madeAt = screenHash;
          openViewer();
        } else {
          history.replaceState(null, "");
        }
      }
    },
  };
}

export type ViewerHistory = ReturnType<typeof createViewerHistory>;
