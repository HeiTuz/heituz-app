import assert from "node:assert/strict";
import { test } from "node:test";
import type { SkImage, SkPicture } from "@shopify/react-native-skia";
import { createStageController } from "./editorStageController";
import type { PreviewOutput } from "./photoEngine";

function fakeImageOutput(id: string): { output: PreviewOutput; disposed: () => boolean } {
  let flag = false;
  const image = { id, dispose: () => { flag = true; } } as unknown as SkImage;
  return { output: { kind: "image", image }, disposed: () => flag };
}

function fakePictureOutput(id: string): { output: PreviewOutput; disposed: () => boolean } {
  let flag = false;
  const picture = { id, dispose: () => { flag = true; } } as unknown as SkPicture;
  return { output: { kind: "picture", picture, width: 320, height: 480 }, disposed: () => flag };
}

test("stageController defers disposal until the frame is no longer shown or committed", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const retired: PreviewOutput[] = [];
  const controller = createStageController((output) => {
    retired.push(output);
    if (output.kind === "picture") output.picture.dispose();
    else output.image.dispose();
  });
  let stageCalls = 0;
  controller.subscribeStage(() => { stageCalls += 1; });

  const pic1 = fakePictureOutput("p1");
  const pic2 = fakePictureOutput("p2");
  const img1 = fakeImageOutput("i1");

  controller.setPreview(pic1.output);
  controller.markCommitted(pic1.output);
  assert.equal(pic1.disposed(), false);

  controller.setPreview(pic2.output);
  assert.equal(pic1.disposed(), false);
  controller.setPreview(img1.output);
  assert.equal(pic2.disposed(), false);
  assert.equal(pic1.disposed(), false);

  controller.markCommitted(img1.output);
  assert.equal(pic1.disposed(), false);
  t.mock.timers.runAll();
  assert.equal(pic1.disposed(), true);
  assert.equal(pic2.disposed(), true);
  assert.equal(img1.disposed(), false);

  controller.setDirectColor({ brightness: 12, contrast: 0, saturation: 0, temperature: 0 });
  assert.equal(img1.disposed(), false);
  controller.markCommitted(null);
  t.mock.timers.runAll();
  assert.equal(img1.disposed(), true);

  controller.dispose();
  assert.equal(stageCalls, 4);
  assert.equal(retired.length, 3);
});

test("stageController does not dispose a preview that becomes committed before the deferred dispose runs", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = createStageController((output) => {
    if (output.kind === "picture") output.picture.dispose();
    else output.image.dispose();
  });
  const pic = fakePictureOutput("held");
  controller.setPreview(pic.output);
  controller.setDirectColor({ brightness: 1, contrast: 0, saturation: 0, temperature: 0 });
  controller.setPreview(pic.output);
  controller.markCommitted(pic.output);
  t.mock.timers.runAll();
  assert.equal(pic.disposed(), false);
  controller.dispose();
  t.mock.timers.runAll();
  assert.equal(pic.disposed(), true);
});

test("stageController deduplicates directColor and suppresses spinner while dragging", () => {
  const controller = createStageController(() => undefined);
  let stageCalls = 0;
  let spinnerCalls = 0;
  controller.subscribeStage(() => { stageCalls += 1; });
  controller.subscribeSpinner(() => { spinnerCalls += 1; });

  controller.setDirectColor({ brightness: 0, contrast: 0, saturation: 0, temperature: 0 });
  controller.setDirectColor({ brightness: 0, contrast: 0, saturation: 0, temperature: 0 });
  assert.equal(stageCalls, 1);

  controller.setDragging(true);
  controller.setDrawing(true);
  assert.equal(controller.isSpinnerActive(), false);
  assert.equal(spinnerCalls, 0);

  controller.setDragging(false);
  assert.equal(controller.isSpinnerActive(), true);
  assert.equal(spinnerCalls, 1);
});
