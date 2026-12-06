import { test } from "node:test";
import assert from "node:assert/strict";
import { rootScale, rootScaleFloor } from "../ui/src/lib/rootScale.ts";

type Globals = { document?: unknown; getComputedStyle?: unknown };
const g = globalThis as unknown as Globals;

function withRootFont(fontSize: string | null, run: () => void): void {
  const saved = { document: g.document, getComputedStyle: g.getComputedStyle };
  g.document = fontSize === null ? undefined : { documentElement: {} };
  g.getComputedStyle = fontSize === null ? undefined : () => ({ fontSize });
  try { run(); } finally { g.document = saved.document; g.getComputedStyle = saved.getComputedStyle; }
}

test("rootScale is the root font size over 16px, and 1 where there is no document or no readable size", () => {
  withRootFont("16px", () => assert.equal(rootScale(), 1));
  withRootFont("20px", () => assert.equal(rootScale(), 1.25));
  withRootFont("12px", () => assert.equal(rootScale(), 0.75));
  withRootFont("", () => assert.equal(rootScale(), 1));
  withRootFont(null, () => assert.equal(rootScale(), 1));
});

test("rootScaleFloor follows a larger root but never drops below 1", () => {
  withRootFont("12px", () => assert.equal(rootScaleFloor(), 1));
  withRootFont("16px", () => assert.equal(rootScaleFloor(), 1));
  withRootFont("20px", () => assert.equal(rootScaleFloor(), 1.25));
});
