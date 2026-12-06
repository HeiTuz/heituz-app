import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import sharp from "sharp";
import { engineFixture } from "./_engineFixture.ts";
import { CHARACTER_SHEET_DEFAULTS } from "../shared/workflow/characterSheet.ts";
import { composeCharacterSheetPrompt } from "../shared/workflow/characterSheetPrompt.ts";
import { hashCanonical, sha256Base64 } from "../lib/engine/hash.ts";
import { planRun } from "../lib/engine/runPlanner.ts";

/**
 * Plans of graphs that carry no styling data, pinned to the values they had before the planner learned the styling node's
 * photo slots: a direct element node plus the image node's own reference (GE1), a character sheet text node (GE2) and a
 * text node with an inserted prompt in front of a switched-off MPW node (GE3). Nothing is submitted. The values were read
 * from main at 03e90798, before the engine change, and this file is not edited afterwards: if a later change moves one of
 * them, that change moved the plan of a graph that has nothing to do with it.
 */

const fx = await engineFixture();
after(() => fx.close());

const png = async (r: number, g: number, b: number) =>
  sharp({ create: { width: 4, height: 4, channels: 3, background: { r, g, b } } }).png().toBuffer();

mkdirSync(fx.generatedDir, { recursive: true });
const files = { "a.png": await png(1, 2, 3), "b.png": await png(4, 5, 6), "c.png": await png(7, 8, 9) };
for (const [name, bytes] of Object.entries(files)) writeFileSync(join(fx.generatedDir, name), bytes);
const b64Of = (name: keyof typeof files): string => files[name].toString("base64");

const SETTINGS = { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "low", format: "png", moderation: "low",
  imageToolModel: null, reasoningEffort: "low", webSearchEnabled: false,
  mpw: { engine: "codex", models: { codex: "gpt-6-luna", claude: "claude-x", grok: "grok-x" } } };

const imageNode = { id: "img", x: 400, y: 0, data: { provider: "oauth", model: "gpt-6-luna", size: "1024x1024", prompt: "", status: "empty" } };
const promptEdge = (source: string, target: string) => ({ id: `${source}:${target}`, source, target, data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } });

const GRAPHS = {
  GE1: { nodes: [
    { id: "text", x: 0, y: 0, data: { nodeType: "text-input", prompt: "a quiet harbour" } },
    { id: "load", x: 0, y: 200, data: { nodeType: "element-reference", elementId: null, elementName: "Hero", referencePaths: ["a.png", "b.png"], missing: false } },
    imageNode,
  ], edges: [promptEdge("text", "img"), { id: "load:img", source: "load", target: "img", data: { sourceHandle: "refs", targetHandle: "refs-in" } }],
  references: [b64Of("c.png")] },
  GE2: { nodes: [
    { id: "form", x: 0, y: 0, data: { nodeType: "text-input", characterSheet: CHARACTER_SHEET_DEFAULTS, prompt: composeCharacterSheetPrompt(CHARACTER_SHEET_DEFAULTS) } },
    imageNode,
  ], edges: [promptEdge("form", "img")], references: [] },
  GE3: { nodes: [
    { id: "text", x: 0, y: 0, data: { nodeType: "text-input", prompt: "a quiet harbour", workflowDraft: { insertedPrompts: [{ text: "at golden hour", placement: "after" }] } } },
    { id: "mpw", x: 200, y: 0, data: { nodeType: "mpw", mpwEngine: "codex", mpwModel: "gpt-6-luna", mpwEnabled: false, prompt: "", status: "empty" } },
    imageNode,
  ], edges: [promptEdge("text", "mpw"), promptEdge("mpw", "img")], references: [] },
} as const;

let count = 0;
async function planOf(name: keyof typeof GRAPHS) {
  const graph = GRAPHS[name];
  const session = fx.modules.sessions.createSession({ title: name });
  const saved = fx.modules.sessions.saveGraph(session.id, { expectedVersion: 0, nodes: graph.nodes as never, edges: graph.edges as never }) as { graphVersion: number };
  const result = await planRun({ ctx: fx.ctx, core: fx.core, submission: { sessionId: session.id, graphVersion: saved.graphVersion, targets: ["img"],
    mode: "upstream", requestId: `golden-${name}-${++count}`, settings: SETTINGS,
    ...(graph.references.length ? { nodeInputs: { img: { references: [...graph.references] } } } : {}) } as never });
  if (result.ok === false) assert.fail(JSON.stringify(result.rejection));
  const { planned } = result;
  const image = planned.steps.find((step) => step.kind === "image")?.image;
  assert.ok(image);
  const { sessionId: _sessionId, requestId: _requestId, ...body } = image.body as Record<string, unknown>;
  return {
    planHash: planned.plan.planHash,
    steps: planned.plan.steps.map((step) => ({ nodeType: step.nodeType, inputHash: step.inputHash, requestHash: step.requestHash })),
    refs: image.parts.references.map((ref) => sha256Base64(ref)),
    body: hashCanonical(body),
  };
}

const GOLDEN = {
  "GE1": {
    "planHash": "fecfbb65dee6f81f172ba562bc9b39da1ad286b295013f7b9d6d98a77d07f7f9",
    "steps": [
      {
        "nodeType": "image.generate",
        "inputHash": "0d4866fe3cda01a33778966d4e1573dbd674a7cd7215e15647ce18a72d1ecf2a",
        "requestHash": "e99f101ae282548785bda548ecd991be2aaee96820c87dc89201c2bc713111e7"
      }
    ],
    "refs": [
      "999f4c11b4d77424f2d03d515f96dbbb7d1739a962c05c8c23c25c2f4cde810c",
      "57ab61d930a2b5a0cd0dc94bff2aea0dcbb28eec4e322747499340b124933543",
      "081d31e0d1b85aa31fe2f1330113be67dc0c8cf7e889d27994e1019679f53560"
    ],
    "body": "75173737b20c1562b11a9e89d470ddd50bbf72a240526a338cdb75999bdff658"
  },
  "GE2": {
    "planHash": "ee96a064b987152ba24bedf3907da2f1ed070674e689538fa36e4242032d124e",
    "steps": [
      {
        "nodeType": "image.generate",
        "inputHash": "b4d582050bc320b4300dd86f963076a96fc76c878935f807be394e23d45306fe",
        "requestHash": "6c27799b4b1208ac4ecce1f10cdb6e4dbd79fe0ffa3386d41b867e3fe1aa6adf"
      }
    ],
    "refs": [],
    "body": "edf8fe0a0293933e10fb9bda0fa23480859ebc3efad8e88570683fec962ec306"
  },
  "GE3": {
    "planHash": "f5895685b73b0feb669b83eb3db98f6fc1f2100cd639b6b5676353b0fbf3a6c2",
    "steps": [
      {
        "nodeType": "image.generate",
        "inputHash": "4eff8d3fee856f4c109242216c17afcced99be2154672604a71be7b25f3ec33d",
        "requestHash": "e7aae5cfe0685a613e9a40cd4f536fe78b440c37cba33e2ea25f6717c636283d"
      }
    ],
    "refs": [],
    "body": "ee098847fb41d5aa321a67163714b3ad8da5e2d4c03492c92d90b18d8f62c59b"
  }
} as const;

for (const name of Object.keys(GRAPHS) as (keyof typeof GRAPHS)[]) {
  test(`${name} plans to the values it had before the styling slots`, async () => {
    const actual = await planOf(name);
    assert.deepEqual(actual, GOLDEN[name]);
  });
}
