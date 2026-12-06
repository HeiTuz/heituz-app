import type { GenerateItem, UIMode } from "../types";

/**
 * The edit session: which result is being edited, on which surface, and where it came from. Pure model (no React, no store);
 * the one store that holds it is `store/storeEditSession.ts`.
 *
 * `photo` is the photo-edit screen (`#photo-edit`); `canvas` is the canvas tool inside the create screen (`#create`).
 */
export type EditSurface = "photo" | "canvas";

/** Where the edit started, for the screens that explain or undo it. */
export type EditOrigin = "create" | "library" | "styles" | "agent" | "rail" | "sequence" | "blank" | "canvasTool";

export interface EditSession {
  readonly target: GenerateItem;
  readonly surface: EditSurface;
  readonly origin: EditOrigin;
  /** The screen the user was on when the session opened. */
  readonly returnTo: UIMode;
}

/** What opening an edit asks for: the surface it lands on and the screen that asked. */
export interface OpenEditOptions {
  readonly surface: EditSurface;
  readonly origin: EditOrigin;
}

/** Opens an edit on `item`; resolves false when the screen being left refused (its leave guard said no). */
export type OpenEditSession = (item: GenerateItem, options: OpenEditOptions) => Promise<boolean>;

/** The screen a surface lives on. */
export function screenOf(surface: EditSurface): UIMode {
  return surface === "photo" ? "photo-edit" : "classic";
}

/** A session lives while its own screen is on show; the settings page only covers it. Any other screen ends it. */
export function sessionSurvives(session: EditSession, nextMode: UIMode, settingsOpen: boolean): boolean {
  if (settingsOpen) return true;
  return nextMode === screenOf(session.surface);
}

/**
 * The photo the rail's edit entry restores: the history item of the last edited file, or null when there is none to restore
 * (nothing remembered, or the file left the history). Canvas versions are not photos of their own.
 */
export function railRestoreTarget(lastFilename: string | null, history: readonly GenerateItem[]): GenerateItem | null {
  if (!lastFilename) return null;
  return history.find((item) => item.filename === lastFilename && !item.canvasVersion) ?? null;
}
