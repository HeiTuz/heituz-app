import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { SegmentsSession } from "../ui/src/lib/segments.ts";

/**
 * I7: no picture leaves this computer for the cloud cut-out service unless the
 * user pressed "split image". Viewing a result, opening it, or adding it to the library only reads (`GET /api/segments`). Read as source:
 * the one place the screen code posts to `/api/segments` is `SegmentsSession.request(..., true)`, and the one caller of that is `start`,
 * which the buttons (and a node's explicit run) call. A screen rewrite cannot loosen this without failing here.
 */

const root = new URL("../", import.meta.url).pathname;
const read = (file: string) => readFileSync(join(root, file), "utf8");
function sourcesUnder(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    return entry.isDirectory() ? sourcesUnder(path) : /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

test("the segment request is a POST in exactly one place, and exactly one method asks for it", () => {
  const session = read("ui/src/lib/segments.ts");
  assert.equal(session.match(/this\.request\([^)]*\btrue\)/g)?.length, 1, "one submitting call");
  const start = session.slice(session.indexOf("async start("), session.indexOf("private publish("));
  assert.match(start, /this\.request\(filename, true\)/);
  const observe = session.slice(session.indexOf("observe("), session.indexOf("private read("));
  assert.doesNotMatch(observe, /request\(|PROCESSING|publish\(/, "observing publishes what the read found and sends nothing");
  assert.doesNotMatch(session, /autoStart|autoStarted|generated\b/, "no memory of a generation that could start a request by itself");
});

test("only the press on \"split image\" (and a node's explicit run) reaches start(); nothing else on screen or in a store calls it", () => {
  const callers = ["ui/src/components", "ui/src/hooks", "ui/src/lib", "ui/src/store"].flatMap(sourcesUnder)
    .filter((file) => /segmentsSession\.start\(/.test(read(file))).sort();
  assert.deepEqual(callers, [
    "ui/src/components/canvas-mode/SegmentsPanel.tsx",
    "ui/src/components/photo-edit/PhotoEditSegments.tsx",
    "ui/src/store/storeSegmentNodeImpl.ts",
  ]);
  for (const file of callers.slice(0, 2)) assert.match(read(file), /start=\{\(\) => \{ void segmentsSession\.start\(filename\); \}\}/, `${file}: start is the button's handler`);
  assert.doesNotMatch(read("ui/src/components/canvas-mode/SegmentsPanel.tsx"), /useEffect\(\(\) => \{[^}]*segmentsSession\.start/, "no effect starts it");
});

test("opening a result reads only: no screen asks the session to observe with a submit, and nothing posts to the segments route directly", () => {
  const posts = ["ui/src", "shared"].flatMap(sourcesUnder).filter((file) => /["'`]\/api\/segments["'`]/.test(read(file)));
  assert.deepEqual(posts, ["ui/src/lib/segments.ts"], "the one client of POST /api/segments");
  assert.match(read("ui/src/components/canvas-mode/SegmentsPanel.tsx"), /useEffect\(\(\) => \{ void segmentsSession\.observe\(filename\); \}, \[filename\]\)/);
});

test("run it: a result that was just made, observed again and again, sends no POST; start sends exactly one", async (t) => {
  const methods: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    methods.push(init?.method ?? "GET");
    return Response.json({ state: "none", items: [] });
  });
  const session = new SegmentsSession();
  session.recordGeneration({ image: "/generated/new.png", filename: "new.png" });
  await session.observe("new.png");
  await session.observe("new.png", true);
  assert.deepEqual(methods, ["GET"]);
  await session.start("new.png");
  assert.deepEqual(methods.filter((method) => method === "POST"), ["POST"]);
});
