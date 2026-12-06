import test from "node:test";
import assert from "node:assert/strict";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";
import type { GenerateItem } from "../ui/src/types.ts";

const photo = (filename: string) =>
  ({ image: `/generated/${filename}`, url: `/generated/${filename}`, filename, createdAt: 1 }) as unknown as GenerateItem;

test("an offered result waits until it is accepted; accepting selects it without moving the screen", async () => {
  await withJobTrackingUi(async (f) => {
    const app = f.runtime.useAppStore, target = f.runtime.useWorkTarget;
    const a = photo("a.png"), b = photo("b.png");
    app.setState({ history: [a, b], currentImage: a, uiMode: "library", showToast() {}, startInFlightPolling() {} });
    target.setState({ offer: null });
    target.getState().offerTarget(b, "library");
    assert.deepEqual(target.getState().offer, { item: b, from: "library" });
    assert.equal(app.getState().currentImage, a, "offering changes nothing");
    target.getState().accept();
    assert.equal(app.getState().currentImage?.filename, "b.png");
    assert.equal(app.getState().uiMode, "library");
    assert.equal(target.getState().offer, null);
  });
});

test("dismissing clears the offer and leaves the current result; accepting with no offer does nothing", async () => {
  await withJobTrackingUi(async (f) => {
    const app = f.runtime.useAppStore, target = f.runtime.useWorkTarget;
    const a = photo("a.png"), b = photo("b.png");
    app.setState({ history: [a, b], currentImage: a, showToast() {}, startInFlightPolling() {} });
    target.setState({ offer: null });
    target.getState().accept();
    assert.equal(app.getState().currentImage, a);
    target.getState().offerTarget(b, "agent");
    target.getState().dismiss();
    assert.equal(target.getState().offer, null);
    assert.equal(app.getState().currentImage, a);
    target.getState().offerTarget(a, "styles");
    target.getState().offerTarget(b, "agent");
    assert.deepEqual(target.getState().offer, { item: b, from: "agent" }, "a newer offer replaces the older one");
  });
});
