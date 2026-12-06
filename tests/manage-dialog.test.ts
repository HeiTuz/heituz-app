import assert from "node:assert/strict";
import { test } from "node:test";
import { askConfirm, askName, attachConfirmHost, currentConfirm, settleConfirm } from "../ui/src/lib/confirmQueue.ts";
import {
  deleteSessionDialog, deleteTemplateDialog, discardPhotoEditDialog, discardRetouchDialog, renameSessionDialog, renameTemplateDialog, replaceGraphDialog, saveTemplateDialog, type ManageDialogModel,
} from "../ui/src/lib/manageDialogModel.ts";
import { loadUiModule } from "./_renderUi.ts";
import { buttonsOf, type ButtonView } from "./_runPlanRender.ts";

/**
 * The questions about a session or a template (P5b S12) are the app's dialog, not the browser's: delete and replace are
 * yes-or-no questions that start on "cancel"; a name is typed into a field that starts focused. Nothing is asked without a host.
 */

test("a delete or replace question answers yes or no; a name question answers the name, trimmed, or nothing", async () => {
  const detach = attachConfirmHost();
  try {
    const sure = askConfirm(deleteSessionDialog("Harbour"));
    assert.equal((currentConfirm() as ManageDialogModel).kind, "deleteSession");
    settleConfirm(true);
    assert.equal(await sure, true);

    const named = askName(renameSessionDialog("Harbour"));
    assert.equal((currentConfirm() as ManageDialogModel).name, "Harbour", "the field starts with the current name");
    settleConfirm(true, { name: "  Quarry  " });
    assert.equal(await named, "Quarry");

    const cancelled = askName(saveTemplateDialog());
    settleConfirm(false, { name: "never mind" });
    assert.equal(await cancelled, null, "a no carries no name");

    const blank = askName(renameTemplateDialog("Old"));
    settleConfirm(true, { name: "   " });
    assert.equal(await blank, null, "a blank name is no name");

    const nameless = askName(saveTemplateDialog());
    settleConfirm(true);
    assert.equal(await nameless, null, "a yes without a name is no name");
  } finally { detach(); }
});

test("with no dialog host nothing is deleted, replaced or renamed", async () => {
  assert.equal(await askConfirm(deleteSessionDialog("x")), false);
  assert.equal(await askConfirm(replaceGraphDialog()), false);
  assert.equal(await askName(saveTemplateDialog()), null);
});

type Render = { render(locale: string, model: ManageDialogModel): string };

async function renderer(): Promise<Render["render"]> {
  const ui = await loadUiModule<Render>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { RunPlanDialog } from "./ui/src/components/run-plan/RunPlanDialog.tsx";
    export function render(locale, model) {
      Object.assign(useAppStore.getState(), { locale });
      return renderToStaticMarkup(createElement(RunPlanDialog, { model, onSettle() {} }));
    }`);
  return ui.render;
}

const buttons = (html: string): ButtonView[] => buttonsOf(html);

test("delete and replace start on cancel and name the thing; every wording exists in the four languages", async () => {
  const render = await renderer();
  const cases: Array<[ManageDialogModel, RegExp]> = [
    [deleteSessionDialog("Harbour"), /Delete session &quot;Harbour&quot;\?/],
    [deleteTemplateDialog("Quarry"), /Delete template “Quarry”\?/],
    [replaceGraphDialog(), /Replace the current graph with a copy of this template\?/],
    [discardRetouchDialog(), /Retouch edits you have not applied will be lost/],
    [discardPhotoEditDialog(), /You have edits on this photo that are not applied yet/],
  ];
  for (const [model, text] of cases) {
    const html = render("en", model);
    assert.match(html, text);
    const [cancel, action] = buttons(html);
    assert.match(cancel!.tag, /data-modal-initial-focus="true"/, "a habitual Enter cancels");
    assert.equal(cancel!.text, "Cancel");
    assert.doesNotMatch(action!.tag, /data-modal-initial-focus/);
    assert.match(action!.tag, /type="submit"/);
    assert.match(html, /role="dialog"/);
  }
  for (const locale of ["ko", "zh-Hans", "zh-Hant"]) {
    for (const [model] of cases) assert.doesNotMatch(render(locale, model), /\b(session\.|nodeStudio\.|manage\.|common\.)\w+/, `${locale}: no raw key on screen`);
  }
  assert.match(render("ko", deleteSessionDialog("항구")), /항구/);
});

test("a name question starts on its field; the save button waits for a name", async () => {
  const render = await renderer();
  const blank = render("en", saveTemplateDialog());
  assert.match(blank, /<input data-modal-initial-focus="true" type="text"[^>]*value=""/);
  assert.match(blank, /Template name/);
  assert.match(blank, /Description \(optional\)<\/span><input type="text"[^>]*maxLength="2000"[^>]*value=""/, "saving a template also offers the optional description");
  assert.doesNotMatch(render("en", renameTemplateDialog("Old")), /Description \(optional\)/, "renaming asks no description");
  assert.equal(buttons(blank).at(-1)!.text, "Save");
  assert.match(buttons(blank).at(-1)!.tag, /aria-disabled="true"/, "no name, no save");
  assert.doesNotMatch(buttons(blank)[0]!.tag, /data-modal-initial-focus/, "focus is on the field, not on cancel");
  const renaming = render("en", renameSessionDialog("Harbour"));
  assert.match(renaming, /value="Harbour"/);
  assert.doesNotMatch(buttons(renaming).at(-1)!.tag, /aria-disabled="true"/);
  assert.match(renaming, />Session name</);
  assert.match(render("ko", renameTemplateDialog("항구")), /템플릿 이름 변경/);
});

test("only the saveTemplate question carries a description field", () => {
  assert.equal(saveTemplateDialog().description, "", "saving a template starts with an empty description");
  for (const model of [
    deleteSessionDialog("Harbour"),
    deleteTemplateDialog("Quarry"),
    replaceGraphDialog(),
    renameSessionDialog("Harbour"),
    renameTemplateDialog("Old"),
    discardRetouchDialog(),
    discardPhotoEditDialog(),
  ]) {
    assert.equal(model.description, undefined, `${model.kind} asks no description`);
  }
});
