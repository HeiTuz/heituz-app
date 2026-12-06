import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { engineFixture } from "./_engineFixture.ts";
import { tinyPng } from "./_fakeProvider.ts";
import { planRun } from "../lib/engine/runPlanner.ts";

test("E1: refs-only image inputs preserve generation, bytes and slot order", async () => {
  const fx = await engineFixture();
  try {
    const images = await Promise.all(["#336699", "#993366"].map(color => tinyPng(color)));
    const ids = ["b", "a"];
    for (const [index, bytes] of images.entries()) await writeFile(join(fx.generatedDir, `${ids[index]}.png`), bytes);
    for (const count of [1, 2]) {
      const refs = ids.slice(0, count);
      const session = fx.modules.sessions.createSession({ title: "E1 synthetic references" });
      const saved = fx.modules.sessions.saveGraph(session.id, { expectedVersion: 0,
        nodes: [...refs.map(id => ({ id, x: 0, y: 0, data: {
          prompt: "", serverNodeId: id, imageUrl: `/generated/${id}.png` } })),
          { id: "t", x: 300, y: 0, data: { provider: "oauth", model: "gpt-6-luna", quality: "low", prompt: "a quiet harbour" } }],
        edges: refs.map((id, index) => ({ id: `e${index}`, source: id, target: "t",
          data: { sourceHandle: "image-out", targetHandle: `img${index + 2}`, toPort: "refs", toIndex: index } })) });
      assert.ok("graphVersion" in saved);
      const result = await planRun({ ctx: fx.ctx, core: fx.core, submission: {
        sessionId: session.id, graphVersion: saved.graphVersion, targets: ["t"],
        mode: "upstream", requestId: `e1-refs-${count}`, dryRun: true } });
      if (result.ok === false) assert.fail(JSON.stringify(result.rejection));
      assert.equal(result.planned.steps.length, 1);
      const step = result.planned.steps[0];
      assert.ok(step?.image);
      assert.equal(step.image.prepared.operation, "generate", `${count} refs`);
      assert.equal(step.image.prepared.parentB64, null);
      assert.deepEqual(step.image.prepared.references.map(ref => ref.b64),
        images.slice(0, count).map(bytes => bytes.toString("base64")));
      assert.equal(step.planStep.inputs.filter(input => input.port === "source").length, 0);
      assert.deepEqual(step.planStep.inputs.filter(input => input.port === "refs").map(input =>
        [input.index, input.fromNode, input.sha256]), images.slice(0, count).map((bytes, index) =>
        [index, refs[index], createHash("sha256").update(bytes).digest("hex")]));
    }
    assert.equal(fx.fake.calls.length, 0);
  } finally { await fx.close(); }
});
