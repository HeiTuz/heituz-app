import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadJobTrackingUiRuntime, withJobTrackingUi, type JobTrackingUiFixture } from "./_jobTrackingUiFixture.ts";
import { railRestoreTarget, screenOf, sessionSurvives, type EditSession } from "../ui/src/lib/editSession.ts";
import type { GenerateItem, UIMode } from "../ui/src/types.ts";

const photo = (filename: string, extra: Record<string, unknown> = {}) =>
  ({ image: `/generated/${filename}`, url: `/generated/${filename}`, filename, createdAt: 1, ...extra }) as unknown as GenerateItem;
const sessionOf = (surface: EditSession["surface"], target = photo("a.png")): EditSession =>
  ({ target, surface, origin: "create", returnTo: "classic" });

test("screenOf maps a surface to the screen it lives on", () => {
  assert.equal(screenOf("photo"), "photo-edit");
  assert.equal(screenOf("canvas"), "classic");
});

test("a session survives its own screen and the settings cover, and ends on any other screen", () => {
  const canvas = sessionOf("canvas"), editor = sessionOf("photo");
  assert.equal(sessionSurvives(canvas, "classic", false), true);
  assert.equal(sessionSurvives(editor, "photo-edit", false), true);
  const others: UIMode[] = ["home", "node", "agent", "library", "asset-gen", "styles"];
  for (const mode of others) {
    assert.equal(sessionSurvives(canvas, mode, false), false, `canvas on ${mode}`);
    assert.equal(sessionSurvives(editor, mode, false), false, `photo on ${mode}`);
  }
  assert.equal(sessionSurvives(canvas, "library", true), true, "settings only cover the session");
  assert.equal(sessionSurvives(editor, "home", true), true);
  assert.equal(sessionSurvives(canvas, "photo-edit", false), false);
});

test("the rail restores the last edited file from the history, and nothing when it is gone or unnamed", () => {
  const history = [photo("a.png"), photo("b.png", { canvasVersion: 2 }), photo("c.png")];
  assert.equal(railRestoreTarget("c.png", history)?.filename, "c.png");
  assert.equal(railRestoreTarget("b.png", history), null, "a canvas version is not a photo of its own");
  assert.equal(railRestoreTarget("gone.png", history), null);
  assert.equal(railRestoreTarget(null, history), null);
  assert.equal(railRestoreTarget("a.png", []), null);
});

function setup(f: JobTrackingUiFixture, over: Record<string, unknown> = {}) {
  // The fixture's window has an address but no history; navigating writes the screen into the hash.
  const win = globalThis.window as unknown as { history?: unknown };
  win.history ??= { replaceState() {} };
  const app = f.runtime.useAppStore;
  const a = photo("a.png"), b = photo("b.png");
  app.setState({ history: [a, b], currentImage: a, createResultFilename: "a.png", uiMode: "classic", settingsOpen: false,
    canvasZoom: 2, canvasPanX: 5, canvasPanY: 7, showToast() {}, startInFlightPolling() {}, ...over });
  f.runtime.useEditSession.setState({ session: null });
  return { app, edit: f.runtime.useEditSession, a, b };
}

test("opening the viewer opens a canvas session on the current result through `open`, resets the view, and remembers the file for the rail", async () => {
  await withJobTrackingUi(async (f) => {
    const { app, edit, a } = setup(f);
    assert.equal(f.runtime.selectCanvasSessionOpen(edit.getState()), false);
    await edit.getState().open(a, { surface: "canvas", origin: "create" });
    const { session } = edit.getState();
    assert.equal(session?.target, a);
    assert.deepEqual([session?.surface, session?.origin, session?.returnTo], ["canvas", "create", "classic"]);
    assert.equal(f.runtime.selectCanvasSessionOpen(edit.getState()), true);
    const view = app.getState();
    assert.deepEqual([view.canvasZoom, view.canvasPanX, view.canvasPanY], [1, 0, 0]);
    assert.equal(edit.getState().lastEditFilename, "a.png", "every way into an edit remembers its file for the rail");
    assert.equal(f.storage.writes.some(([key]) => key.includes("editSession.lastFilename")), true);
  });
});

test("a double click on the result in the canvas viewer is the same one step: the file it opens is the one the rail restores", async () => {
  await withJobTrackingUi(async (f) => {
    const { edit, a, b } = setup(f);
    // The user edited b from the library earlier; then opens the result on show (a) with a double click.
    await edit.getState().open(b, { surface: "photo", origin: "library" });
    edit.getState().close("done");
    app().setState({ currentImage: a });
    f.runtime.openViewerSession();
    await Promise.resolve();
    assert.equal(edit.getState().session?.target, a);
    assert.equal(edit.getState().lastEditFilename, "a.png", "the rail restores a, not the photo opened before it");
    function app() { return f.runtime.useAppStore; }
  });
});

test("opening the viewer with no current result opens nothing", async () => {
  await withJobTrackingUi(async (f) => {
    const { app, edit } = setup(f, { currentImage: null });
    f.runtime.openViewerSession();
    assert.equal(edit.getState().session, null);
    assert.equal(app.getState().canvasZoom, 2, "the view is left as it was");
  });
});

test("a photo session is not a canvas session", async () => {
  await withJobTrackingUi(async (f) => {
    const { edit, a } = setup(f);
    await edit.getState().open(a, { surface: "photo", origin: "rail" });
    assert.equal(f.runtime.selectCanvasSessionOpen(edit.getState()), false);
  });
});

test("close ends the session and is quiet without one", async () => {
  await withJobTrackingUi(async (f) => {
    const { edit, a } = setup(f);
    const before = edit.getState();
    edit.getState().close("done");
    assert.equal(edit.getState(), before, "nothing to close leaves the state untouched");
    await edit.getState().open(a, { surface: "canvas", origin: "create" });
    edit.getState().close("leave");
    assert.equal(edit.getState().session, null);
  });
});

test("retarget moves a canvas session to a result made inside it, and leaves a photo session on its photo", async () => {
  await withJobTrackingUi(async (f) => {
    const { edit, a, b } = setup(f);
    edit.getState().retarget(b);
    assert.equal(edit.getState().session, null, "no session: nothing to move");
    await edit.getState().open(a, { surface: "canvas", origin: "create" });
    edit.getState().retarget(b);
    assert.equal(edit.getState().session?.target, b);
    assert.equal(edit.getState().session?.surface, "canvas");
    edit.getState().close("done");
    await edit.getState().open(a, { surface: "photo", origin: "rail" });
    edit.getState().retarget(b);
    assert.equal(edit.getState().session?.target, a, "a result made beside a photo does not change the photo");
  });
});

test("open runs once inside the leave guard: it selects, moves to the screen, then holds the session", async () => {
  await withJobTrackingUi(async (f) => {
    const { app, edit, b } = setup(f, { uiMode: "library" });
    let asked = 0;
    const off = f.runtime.setLeaveGuard(async () => { asked += 1; return true; });
    const opened = await edit.getState().open(b, { surface: "canvas", origin: "library" });
    off();
    assert.equal(opened, true);
    assert.equal(asked, 1);
    assert.equal(app.getState().currentImage?.filename, "b.png");
    assert.equal(app.getState().uiMode, "classic");
    const { session } = edit.getState();
    assert.deepEqual([session?.target, session?.surface, session?.origin, session?.returnTo], [b, "canvas", "library", "library"]);
    assert.equal(app.getState().canvasZoom, 1);
  });
});

test("a refused leave guard leaves the selection, the screen and the session as they were", async () => {
  await withJobTrackingUi(async (f) => {
    const { app, edit, b } = setup(f, { uiMode: "library" });
    const off = f.runtime.setLeaveGuard(async () => false);
    const before = { app: app.getState(), edit: edit.getState() };
    const opened = await edit.getState().open(b, { surface: "photo", origin: "library" });
    off();
    assert.equal(opened, false);
    assert.equal(app.getState(), before.app);
    assert.equal(edit.getState(), before.edit);
    assert.equal(app.getState().uiMode, "library");
  });
});

test("a canvas session follows a pick made inside the create screen; a photo session keeps its photo", async () => {
  await withJobTrackingUi(async (f) => {
    const { app, edit, a, b } = setup(f);
    await edit.getState().open(f.runtime.useAppStore.getState().currentImage!, { surface: "canvas", origin: "create" });
    app.getState().selectHistory(b);
    assert.equal(edit.getState().session?.target, b, "the session target follows the selection");
    assert.equal(app.getState().currentImage?.filename, "b.png");
    edit.getState().close("done");
    await edit.getState().open(f.runtime.useAppStore.getState().currentImage!, { surface: "photo", origin: "rail" });
    app.getState().selectHistory(a);
    assert.equal(edit.getState().session?.target.filename, "b.png", "the photo being edited does not change");
  });
});

test("a result made inside the canvas (mask edit, transparency) moves the session to it, so the canvas stays open on it", async () => {
  await withJobTrackingUi(async (f) => {
    const { app, edit } = setup(f);
    await edit.getState().open(f.runtime.useAppStore.getState().currentImage!, { surface: "canvas", origin: "create" });
    const made = photo("made.png");
    await app.getState().addGeneratedHistoryItem(made);
    edit.getState().retarget(made);
    assert.equal(f.runtime.selectCanvasSessionOpen(edit.getState()), true);
    assert.equal(edit.getState().session?.target, made);
  });
});

test("session stays open after a result made inside the canvas: both places that make one call retarget right after adding it", () => {
  const source = read("ui/src/components/canvas-mode/useCanvasModeSession.ts");
  assert.equal(source.match(/addGeneratedHistoryItem\((?:edited|item)\);\s*useEditSession\.getState\(\)\.retarget\((?:edited|item)\)/g)?.length, 2);
  assert.match(read("ui/src/store/storeHistoryImpl.ts"), /if \(target\) useEditSession\.getState\(\)\.retarget\(target\)/);
});

test("showing a sequence ends the session; picking a result does not", async () => {
  await withJobTrackingUi(async (f) => {
    const seq = [photo("s1.png", { sequenceId: "q" }), photo("s2.png", { sequenceId: "q" })];
    const { app, edit, b } = setup(f);
    app.setState({ history: [...seq, b], currentImage: seq[0]! });
    await edit.getState().open(f.runtime.useAppStore.getState().currentImage!, { surface: "canvas", origin: "sequence" });
    app.getState().selectHistory(b);
    assert.equal(f.runtime.selectCanvasSessionOpen(edit.getState()), true, "selecting keeps the session open");
    app.getState().showHistorySequence("q");
    assert.equal(edit.getState().session, null);
    assert.equal(app.getState().currentImage, null);
    assert.equal(app.getState().multimodePreviewFlightId, "history:q");
  });
});

test("a result chosen for the user does not create a session", async () => {
  await withJobTrackingUi(async (f) => {
    const { app, edit } = setup(f, { currentImage: null, history: [] });
    await app.getState().addGeneratedHistoryItem(photo("new.png"));
    assert.equal(app.getState().currentImage?.filename, "new.png");
    assert.equal(edit.getState().session, null);
  });
});

const LAST_FILENAME_KEY = "imggen2.editSession.lastFilename.v1";

test("open remembers the file for the rail in the model and in storage; a new session of the app reads it back", async () => {
  await withJobTrackingUi(async (f) => {
    const { app, edit, b } = setup(f);
    assert.equal(edit.getState().lastEditFilename, null);
    await edit.getState().open(b, { surface: "photo", origin: "library" });
    assert.equal(edit.getState().lastEditFilename, "b.png");
    assert.equal(f.storage.getItem(LAST_FILENAME_KEY), "b.png");
    assert.equal(railRestoreTarget(edit.getState().lastEditFilename, app.getState().history), b);
    const next = await loadJobTrackingUiRuntime();
    assert.equal(next.useEditSession.getState().lastEditFilename, "b.png", "read from storage when the store is created");
  });
});

test("a session ends when another screen shows, survives the settings cover, and is not watched once it is closed", async () => {
  await withJobTrackingUi(async (f) => {
    const { app, edit } = setup(f);
    await edit.getState().open(f.runtime.useAppStore.getState().currentImage!, { surface: "canvas", origin: "create" });
    app.setState({ settingsOpen: true });
    assert.equal(f.runtime.selectCanvasSessionOpen(edit.getState()), true, "the settings page only covers the canvas");
    app.setState({ uiMode: "library" });
    assert.equal(f.runtime.selectCanvasSessionOpen(edit.getState()), true, "still covered: the screen behind is not on show");
    app.setState({ settingsOpen: false });
    assert.equal(edit.getState().session, null, "settings closed on another screen: the session is over");

    app.setState({ uiMode: "classic" });
    await edit.getState().open(f.runtime.useAppStore.getState().currentImage!, { surface: "canvas", origin: "create" });
    edit.getState().close("done");
    edit.setState({ session: { target: app.getState().currentImage!, surface: "canvas", origin: "create", returnTo: "classic" } });
    app.setState({ uiMode: "home" });
    assert.notEqual(edit.getState().session, null, "no watcher is left behind after close");
  });
});

test("opening a photo session from the canvas ends the canvas session and leaves exactly the new one", async () => {
  await withJobTrackingUi(async (f) => {
    const { app, edit, b } = setup(f);
    await edit.getState().open(f.runtime.useAppStore.getState().currentImage!, { surface: "canvas", origin: "create" });
    assert.equal(await edit.getState().open(b, { surface: "photo", origin: "sequence" }), true);
    assert.equal(app.getState().uiMode, "photo-edit");
    assert.deepEqual([edit.getState().session?.target, edit.getState().session?.surface], [b, "photo"]);
    app.setState({ uiMode: "classic" });
    assert.equal(edit.getState().session, null, "the photo session follows its screen too");
  });
});

const root = new URL("../", import.meta.url).pathname;
const read = (file: string) => readFileSync(join(root, file), "utf8");
function sourcesUnder(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    return entry.isDirectory() ? sourcesUnder(path) : /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

test("every way into an edit goes through open(item, ...): no screen opens the session on whatever is current", () => {
  const screens = ["ui/src/components", "ui/src/lib", "ui/src/hooks"].flatMap(sourcesUnder);
  assert.deepEqual(screens.filter((file) => /\bopenCurrent\(/.test(read(file))), []);
  // Each entry and where it says it started (the surface is the destination the button already had).
  const entries: Array<[string, RegExp]> = [
    // The result row's edit and area edit: the dictionary's run.ts opens the session with the origin of the surface that was pressed.
    ["ui/src/lib/resultActions/run.ts", /deps\.openEditSession\(item, \{ surface, origin: ORIGIN_OF\[deps\.surface\] \}\)/],
    ["ui/src/components/Canvas.tsx", /openEdit\(currentImage, \{ surface: "canvas", origin: "create" \}\)/],
    // The canvas viewer's own double click (CanvasModeStage -> CanvasModeWorkspace) is the same step, through the store's wrapper.
    ["ui/src/store/storeEditSession.ts", /openViewerSession[\s\S]{0,300}\.open\(item, \{ surface: "canvas", origin: "create" \}\)/],
    ["ui/src/components/MultimodeSequencePreview.tsx", /openEdit\(image, \{ surface: "canvas", origin: "sequence" \}\)/],
    // The agent screen's "edit" is the dictionary's, which opens the session on the result and says it started on the agent surface.
    ["ui/src/components/agent/AgentResultActions.tsx", /useResultActions\(item, "agent"/],
    ["ui/src/lib/resultActions/run.ts", /agent: "agent",/],
    // The styles screen's edit is the dictionary's `edit` on the `styles` surface (runResultAction opens the session as origin "styles").
    ["ui/src/components/styles/StylesResultActions.tsx", /useResultActions\(item, "styles", \{ handlers: HANDLERS \}\)/],
    ["ui/src/hooks/useCreateBlankCanvas.ts", /openEdit\(item, \{ surface: "canvas", origin: "blank" \}\)/],
    ["ui/src/components/photo-edit/PhotoEditEditor.tsx", /openEdit\(photo, \{ surface: "canvas", origin: "canvasTool" \}\)/],
  ];
  for (const [file, pattern] of entries) assert.match(read(file), pattern, file);
});

test("the rail ends an open session on any entry, asks the screen first, and a refusal changes nothing", async () => {
  await withJobTrackingUi(async (f) => {
    const { app, edit } = setup(f);
    await edit.getState().open(f.runtime.useAppStore.getState().currentImage!, { surface: "canvas", origin: "create" });
    let asked = 0;
    const refuse = f.runtime.setLeaveGuard(async () => { asked += 1; return false; });
    assert.equal(await f.runtime.railNavigate("home"), false);
    refuse();
    assert.equal(asked, 1);
    assert.equal(f.runtime.selectCanvasSessionOpen(edit.getState()), true);
    assert.equal(app.getState().uiMode, "classic");

    // "Create" on the create screen is the form, not the canvas it was in.
    assert.equal(await f.runtime.railNavigate("classic"), true);
    assert.equal(edit.getState().session, null);
    assert.equal(app.getState().uiMode, "classic");

    await edit.getState().open(f.runtime.useAppStore.getState().currentImage!, { surface: "canvas", origin: "create" });
    assert.equal(await f.runtime.railNavigate("home"), true);
    assert.equal(edit.getState().session, null);
    assert.equal(app.getState().uiMode, "home");
  });
});

test("without a session the rail only moves: staying asks nothing", async () => {
  await withJobTrackingUi(async (f) => {
    const { app } = setup(f);
    let asked = 0;
    const off = f.runtime.setLeaveGuard(async () => { asked += 1; return true; });
    assert.equal(await f.runtime.railNavigate("classic"), true);
    assert.equal(asked, 0);
    assert.equal(await f.runtime.railNavigate("library"), true);
    off();
    assert.equal(asked, 1);
    assert.equal(app.getState().uiMode, "library");
  });
});

test("the rail's edit entry restores the last edited photo, and opens the picker when there is none to restore", async () => {
  await withJobTrackingUi(async (f) => {
    const { app, edit, b } = setup(f, { uiMode: "home" });
    await f.runtime.railEditEntry();
    assert.equal(app.getState().uiMode, "photo-edit");
    assert.equal(edit.getState().session, null, "nothing remembered: the picker");

    app.setState({ uiMode: "home" });
    edit.setState({ lastEditFilename: "gone.png" });
    await f.runtime.railEditEntry();
    assert.equal(edit.getState().session, null, "the file left the history: the picker");

    app.setState({ uiMode: "home" });
    edit.setState({ lastEditFilename: "b.png" });
    await f.runtime.railEditEntry();
    assert.equal(app.getState().uiMode, "photo-edit");
    assert.deepEqual([edit.getState().session?.target, edit.getState().session?.surface, edit.getState().session?.origin], [b, "photo", "rail"]);
    assert.equal(app.getState().currentImage?.filename, "b.png");

    // Already on the edit screen it keeps what it shows.
    edit.setState({ lastEditFilename: "a.png" });
    await f.runtime.railEditEntry();
    assert.equal(edit.getState().session?.target, b);
  });
});

test("the follow-up card is the one place an applied retouch reaches the references, mounted once for both screens", () => {
  const card = read("ui/src/components/edit/EditFollowUp.tsx");
  assert.match(card, /await addResultReference\(item\)/);
  assert.match(card, /requestPromptFocus\(\)/);
  assert.match(card, /result\.action\.save/);
  assert.match(card, /result\.action\.showInLibrary/);
  const panel = read("ui/src/components/canvas-mode/retouch/CanvasRetouchPanel.tsx");
  assert.equal(panel.match(/<EditFollowUp /g)?.length, 1, "the canvas tool and the photo editor share this one panel");
  assert.match(panel, /retouch\.applied \? <EditFollowUp item=\{retouch\.applied\} \/>/);
});
