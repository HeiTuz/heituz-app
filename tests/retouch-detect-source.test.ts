import assert from "node:assert/strict";
import { after, before, it, mock } from "node:test";
import { detectionBlob } from "../ui/src/lib/retouch/detectSource.ts";

const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
before(() => {
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { href: "http://127.0.0.1:34342/#create", origin: "http://127.0.0.1:34342" },
  });
});
after(() => {
  if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation);
  else Reflect.deleteProperty(globalThis, "location");
});

it("returns local image bytes as a Blob for the detector", async () => {
  // Given a loaded same-origin image and an image response.
  const original = new Blob(["image bytes"], { type: "image/png" });
  const fetcher = mock.method(globalThis, "fetch", async () => new Response(original));
  try {
    // When the source is prepared for the worker.
    const blob = await detectionBlob({ currentSrc: "/generated/version-2.png" } as HTMLImageElement);
    // Then it carries the image bytes, not a CSP-blocked URL string.
    assert.ok(blob instanceof Blob);
    assert.equal(await blob.text(), "image bytes");
    assert.equal(fetcher.mock.calls[0]?.arguments[0], "http://127.0.0.1:34342/generated/version-2.png");
  } finally {
    fetcher.mock.restore();
  }
});

it("refuses to fetch an image from another origin", async () => {
  // Given an image on a foreign origin.
  const fetcher = mock.method(globalThis, "fetch", async () => new Response());
  try {
    // When the source is prepared for the worker.
    await assert.rejects(detectionBlob({ currentSrc: "https://example.org/person.png" } as HTMLImageElement));
    // Then no remote request was made.
    assert.equal(fetcher.mock.callCount(), 0);
  } finally {
    fetcher.mock.restore();
  }
});
