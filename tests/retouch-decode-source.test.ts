import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchSourceBlob } from "../ui/src/lib/retouch/fetchSource.ts";
import { DetectorError } from "../ui/src/lib/retouch/detectTypes.ts";

const origin = "http://127.0.0.1:47333";
const respond = (body: BodyInit, init?: ResponseInit) => async () => new Response(body, init);
const kindOf = (kind: string) => (error: unknown) => error instanceof DetectorError && error.kind === kind;

test("a cross-origin URL is refused before any request is made", async () => {
  let calls = 0;
  const fetcher = async () => { calls += 1; return new Response("x"); };
  await assert.rejects(fetchSourceBlob("https://evil.example/a.png", 1024, { fetch: fetcher, origin }), kindOf("decode"));
  await assert.rejects(fetchSourceBlob("blob:https://evil.example/uuid", 1024, { fetch: fetcher, origin }), kindOf("decode"));
  assert.equal(calls, 0);
});

test("same-origin, relative and data: URLs are read", async () => {
  const seen: string[] = [];
  const fetcher = async (url: string) => { seen.push(url); return new Response("abc"); };
  for (const url of [origin + "/a.png", "/a.png", "data:image/png;base64,AAAA", "blob:" + origin + "/uuid"]) {
    const blob = await fetchSourceBlob(url, 1024, { fetch: fetcher, origin });
    assert.equal(blob.size, 3);
  }
  assert.equal(seen.length, 4);
});

test("a declared Content-Length over the limit is refused without reading the body", async () => {
  const fetcher = respond("x", { headers: { "content-length": "5000" } });
  await assert.rejects(fetchSourceBlob("/a.png", 1024, { fetch: fetcher, origin }), kindOf("decode"));
});

test("a body that grows past the limit is cut off while streaming", async () => {
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(400)); },
  });
  await assert.rejects(fetchSourceBlob("/a.png", 1000, { fetch: respond(stream), origin }), kindOf("decode"));
  assert.ok(pulled <= 4, "reading stops soon after the limit, pulled " + pulled);
});

test("a failed response is a decode error and a body at the limit passes", async () => {
  await assert.rejects(fetchSourceBlob("/a.png", 1024, { fetch: respond("no", { status: 404 }), origin }), kindOf("decode"));
  const blob = await fetchSourceBlob("/a.png", 4, { fetch: respond("abcd"), origin });
  assert.equal(blob.size, 4);
});
