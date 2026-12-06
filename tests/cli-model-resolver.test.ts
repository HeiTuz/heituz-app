import { after, describe, it } from "node:test";
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import {
  resolveTarget,
  type LaneInfo,
  type ModelCatalog,
} from "../bin/lib/modelResolver.ts";
import { parseEventCursor } from "../lib/eventsPolicy.ts";

const ready = (models: Partial<LaneInfo["models"]> = {}, defaults: LaneInfo["defaults"] = {}): LaneInfo => ({
  status: "ready",
  defaults,
  models: { image: models.image ?? [], video: models.video ?? [] },
});

function makeCatalog(): ModelCatalog {
  return {
    lanes: {
      // Astra sits in BOTH lanes because that is what /api/models really
      // projects: the same supported GPT set appears under oauth and api. The
      // older single-lane entries above are long-standing fixture shorthand.
      oauth: ready({ image: [{ id: "gpt-6-luna" }, { id: "gpt-6-astra" }, { id: "shared" }] }, { image: "gpt-6-luna" }),
      api: ready({ image: [{ id: "gpt-6-astra" }, { id: "shared" }] }, { image: "shared" }),
      grok: ready({ video: [{ id: "grok-video" }] }, { video: "grok-video" }),
      "grok-api": ready(),
      agy: ready({ image: [{ id: "banana" }] }, { image: "banana" }),
      "gemini-api": ready({ image: [{ id: "gemini-image" }] }, { image: "gemini-image" }),
      atlascloud: ready(
        { image: [{ id: "openai/gpt-image-2/text-to-image" }] },
        { image: "openai/gpt-image-2/text-to-image" },
      ),
      minimax: ready(
        { image: [{ id: "image-01" }] },
        { image: "image-01" },
      ),
      comfy: ready(
        {
          image: [{ id: "sdxl" }],
          video: [{ id: "minimax-h3", executable: false, lockReason: "catalog only" }],
        },
        { image: "sdxl" },
      ),
    },
  };
}

function expectFailure(result: ReturnType<typeof resolveTarget>, code: string) {
  assert.strictEqual(result.ok, false);
  if (!result.ok) assert.strictEqual(result.code, code);
  return result.ok ? null : result;
}

describe("resolveTarget", () => {
  it("rejects removed provider auto with actionable guidance", () => {
    const failure = expectFailure(resolveTarget("image", { provider: "auto" }, makeCatalog(), {}), "PROVIDER_AUTO_REMOVED");
    assert.match(failure!.message, /heituz models/);
    assert.match(failure!.message, /--provider <lane>/);
  });

  it("resolves namespaced models and canonicalizes only the model segment", () => {
    assert.deepStrictEqual(resolveTarget("image", { model: "oauth/luna" }, makeCatalog(), {}), {
      ok: true, lane: "oauth", model: "gpt-6-luna",
    });
    assert.deepStrictEqual(resolveTarget("video", { model: "grok/grok-video" }, makeCatalog(), {}), {
      ok: true, lane: "grok", model: "grok-video",
    });
  });

  // The CLI alias map in bin/lib/model-aliases.ts is maintained separately from
  // the registry's aliases field, which never reaches the resolver, so this is
  // the only place proving a short alias actually resolves for a user.
  it("canonicalizes the astra alias and reports both lanes when it is bare", () => {
    assert.deepStrictEqual(resolveTarget("image", { model: "oauth/astra" }, makeCatalog(), {}), {
      ok: true, lane: "oauth", model: "gpt-6-astra",
    });
    assert.deepStrictEqual(resolveTarget("image", { model: "api/astra" }, makeCatalog(), {}), {
      ok: true, lane: "api", model: "gpt-6-astra",
    });
    // Bare "astra" is ambiguous rather than oauth-by-default, because the
    // registry puts Astra on both GPT lanes. The alias still resolves to the
    // canonical id first, which is what the candidate list proves.
    const failure = expectFailure(resolveTarget("image", { model: "astra" }, makeCatalog(), {}), "MODEL_AMBIGUOUS");
    assert.deepStrictEqual(failure!.extra?.candidates, ["oauth/gpt-6-astra", "api/gpt-6-astra"]);
  });

  it("returns MODEL_LOCKED for a catalog-only Comfy video workflow", () => {
    const failure = expectFailure(
      resolveTarget("video", { model: "comfy/minimax-h3" }, makeCatalog(), {}),
      "MODEL_LOCKED",
    );
    assert.equal(failure?.extra?.reason, "catalog only");
    assert.deepStrictEqual(resolveTarget("image", { model: "comfy/sdxl" }, makeCatalog(), {}), {
      ok: true, lane: "comfy", model: "sdxl",
    });
  });

  it("rejects unknown lanes, missing models, kind mismatches, and lane conflicts", () => {
    expectFailure(resolveTarget("image", { model: "unknown/x" }, makeCatalog(), {}), "UNKNOWN_LANE");
  });

  // GPT OAuth keeps only GPT-6. Saved defaults and scripts that still name a pre-GPT-6 id land
  // on its GPT-6 tier inside the oauth lane; a bare legacy id never silently moves to the API lane.
  it("maps legacy GPT OAuth ids to their GPT-6 tier only on the oauth lane", () => {
    const catalog = makeCatalog();
    catalog.lanes.api = ready({ image: [{ id: "gpt-5.6-luna" }, { id: "gpt-6-astra" }] }, { image: "gpt-5.6-luna" });
    catalog.lanes.oauth = ready({ image: [{ id: "gpt-6-luna" }, { id: "gpt-6-sol" }, { id: "gpt-6-astra" }] }, { image: "gpt-6-luna" });
    assert.deepStrictEqual(resolveTarget("image", { model: "oauth/gpt-5.6-luna" }, catalog, {}), {
      ok: true, lane: "oauth", model: "gpt-6-luna",
    });
    assert.deepStrictEqual(resolveTarget("image", { model: "oauth/gpt-5.6-sol" }, catalog, {}), {
      ok: true, lane: "oauth", model: "gpt-6-sol",
    });
    assert.deepStrictEqual(resolveTarget("image", { model: "api/gpt-5.6-luna" }, catalog, {}), {
      ok: true, lane: "api", model: "gpt-5.6-luna",
    });
    assert.deepStrictEqual(resolveTarget("image", {}, catalog, { image: "oauth/gpt-5.5" }), {
      ok: true, lane: "oauth", model: "gpt-6-luna",
    });
    const bare = expectFailure(resolveTarget("image", { model: "gpt-5.6-luna" }, catalog, {}), "MODEL_AMBIGUOUS");
    assert.deepStrictEqual(bare!.extra?.candidates, ["oauth/gpt-5.6-luna", "api/gpt-5.6-luna"]);
  });

  it("rejects missing models, kind mismatches, and lane conflicts", () => {
    expectFailure(resolveTarget("image", { model: "unknown/x" }, makeCatalog(), {}), "UNKNOWN_LANE");
    expectFailure(resolveTarget("image", { model: "oauth/missing" }, makeCatalog(), {}), "MODEL_NOT_FOUND");
    expectFailure(resolveTarget("image", { model: "grok/grok-video" }, makeCatalog(), {}), "KIND_MISMATCH");
    expectFailure(
      resolveTarget("image", { provider: "api", model: "oauth/luna" }, makeCatalog(), {}),
      "LANE_CONFLICT",
    );
  });

  it("resolves a unique bare alias and lets provider narrow an ambiguous id", () => {
    assert.deepStrictEqual(resolveTarget("image", { model: "luna" }, makeCatalog(), {}), {
      ok: true, lane: "oauth", model: "gpt-6-luna",
    });
    assert.deepStrictEqual(resolveTarget("image", { model: "shared", provider: "api" }, makeCatalog(), {}), {
      ok: true, lane: "api", model: "shared",
    });
  });

  it("returns stable candidates for ambiguous bare ids", () => {
    const failure = expectFailure(resolveTarget("image", { model: "shared" }, makeCatalog(), {}), "MODEL_AMBIGUOUS");
    assert.deepStrictEqual(failure!.extra?.candidates, ["oauth/shared", "api/shared"]);
  });

  it("rejects missing bare ids and bare kind mismatches within a provider", () => {
    expectFailure(resolveTarget("image", { model: "missing" }, makeCatalog(), {}), "MODEL_NOT_FOUND");
    expectFailure(
      resolveTarget("image", { model: "grok-video", provider: "grok" }, makeCatalog(), {}),
      "KIND_MISMATCH",
    );
  });

  it("uses lane defaults for provider-only resolution and rejects absent defaults", () => {
    assert.deepStrictEqual(resolveTarget("image", { provider: "atlascloud" }, makeCatalog(), {}), {
      ok: true, lane: "atlascloud", model: "openai/gpt-image-2/text-to-image",
    });
    assert.deepStrictEqual(resolveTarget("image", { provider: "minimax" }, makeCatalog(), {}), {
      ok: true, lane: "minimax", model: "image-01",
    });
    expectFailure(resolveTarget("video", { provider: "agy" }, makeCatalog(), {}), "NO_DEFAULT_MODEL");
  });

  it("uses and validates CLI defaults when no flags are supplied", () => {
    assert.deepStrictEqual(resolveTarget("video", {}, makeCatalog(), { video: "grok/grok-video" }), {
      ok: true, lane: "grok", model: "grok-video",
    });
    expectFailure(resolveTarget("image", {}, makeCatalog(), { image: "oauth/missing" }), "MODEL_NOT_FOUND");
    expectFailure(resolveTarget("image", {}, makeCatalog(), { image: "not-namespaced" }), "MODEL_NOT_FOUND");
  });

  it("returns grouped models and two fix commands when the CLI default is absent", () => {
    const failure = expectFailure(resolveTarget("image", {}, makeCatalog(), {}), "NO_DEFAULT_MODEL");
    const models = failure!.extra?.models as Record<string, string[]>;
    assert.deepStrictEqual(models.oauth, ["gpt-6-luna", "gpt-6-astra", "shared"]);
    assert.deepStrictEqual(models.minimax, ["image-01"]);
    assert.deepStrictEqual(failure!.extra?.fix, [
      "heituz defaults set image <lane>/<model>",
      "heituz models --kind image",
    ]);
  });

  for (const status of ["locked", "disconnected", "key-missing"] as const) {
    it(`fails closed when a resolved lane is ${status}`, () => {
      const catalog = makeCatalog();
      catalog.lanes.grok!.status = status;
      catalog.lanes.grok!.reason = `${status} reason`;
      const failure = expectFailure(
        resolveTarget("video", { model: "grok/grok-video" }, catalog, {}),
        "LANE_UNAVAILABLE",
      );
      assert.strictEqual(failure!.extra?.status, status);
      assert.strictEqual(failure!.extra?.reason, `${status} reason`);
    });
  }
});

describe("loadCliDefaults", () => {
  it("reads only string defaults from the raw CLI config file", () => {
    const dir = mkdtempSync(join(tmpdir(), "imggen2-cli-defaults-"));
    const moduleUrl = new URL("../bin/lib/config-store.ts", import.meta.url).href;
    try {
      writeFileSync(join(dir, "config.json"), JSON.stringify({
        defaults: { image: "oauth/gpt-5.6-luna", video: 42 },
        oauth: { model: "ignored" },
      }));
      const child = spawnSync(process.execPath, [
        "--input-type=module",
        "--eval",
        `const { loadCliDefaults } = await import(${JSON.stringify(moduleUrl)}); console.log(JSON.stringify(loadCliDefaults()));`,
      ], { encoding: "utf8", env: { ...process.env, IMGGEN2_CONFIG_DIR: dir } });
      assert.strictEqual(child.status, 0, child.stderr);
      assert.strictEqual(child.stdout, '{"image":"oauth/gpt-5.6-luna"}\n');
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});

const transpiledDir = mkdtempSync(join(tmpdir(), "imggen2-sse-"));
const binLibDir = fileURLToPath(new URL("../bin/lib/", import.meta.url));
const serverLibDir = fileURLToPath(new URL("../lib/", import.meta.url));
writeFileSync(join(transpiledDir, "package.json"), '{"type":"module"}');
// sse imports shared server modules with ../../lib/... specifiers, so the
// temp tree mirrors both directories instead of flattening them.
mkdirSync(join(transpiledDir, "bin", "lib"), { recursive: true });
mkdirSync(join(transpiledDir, "lib"), { recursive: true });
mkdirSync(join(transpiledDir, "lib", "errors"), { recursive: true });
for (const [sourceDir, targetDir, names] of [
  [binLibDir, join(transpiledDir, "bin", "lib"), ["sse", "client"]],
  [serverLibDir, join(transpiledDir, "lib"), ["appIdentity", "appPaths", "jobStatus", "eventsPolicy", "responsesErrors"]],
  [join(serverLibDir, "errors"), join(transpiledDir, "lib", "errors"), ["providerMap"]],
] as const) {
  for (const name of names) {
    const source = readFileSync(join(sourceDir, `${name}.ts`), "utf8");
    const output = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      fileName: `${name}.ts`,
    }).outputText;
    writeFileSync(join(targetDir, `${name}.js`), output);
  }
}
const sseModule = await import(pathToFileURL(join(transpiledDir, "bin", "lib", "sse.js")).href) as typeof import("../bin/lib/sse.ts");
const serverBase = "http://127.0.0.1:1";

after(() => {
  rmSync(transpiledDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("SSE cursor contract", () => {
  it("parses only decimal nonnegative safe integers", () => {
    for (const [value, expected] of [["0", 0], ["007", 7], ["9007199254740991", 9007199254740991]] as const) {
      assert.equal(parseEventCursor(value), expected);
    }
    for (const value of [null, "", " ", "7\n", "7\r", "7\t", " 7", "7 ", "-1", "+1", "1.5", "1e2", "0x10", "7junk", "7,8", "9007199254740992"]) {
      assert.equal(parseEventCursor(value), null, JSON.stringify(value));
    }
  });

  for (const cursor of [null, "0", "007", "9007199254740991"]) {
    it(`accepts cursor ${cursor ?? "absent (legacy)"} before reading frames`, async (t) => {
      t.mock.method(globalThis, "fetch", async () => new Response(null, {
        headers: cursor === null ? {} : { "x-imggen2-event-cursor": cursor },
      }));
      const stream = await sseModule.openSse(`${serverBase}/api/events`);
      try { assert.equal(stream.initialEventId, cursor ?? undefined); } finally { stream.close(); }
    });
  }

  for (const cursor of ["", "-1", "+1", "1.5", "1e2", "0x10", "7junk", "7, 8", "9007199254740992"]) {
    it(`rejects malformed cursor ${JSON.stringify(cursor)} and cancels the stream`, async (t) => {
      const methods: string[] = [];
      let signal: AbortSignal | null | undefined;
      t.mock.method(globalThis, "fetch", async (_input: unknown, init?: RequestInit) => {
        methods.push(init?.method ?? "GET"); signal = init?.signal;
        if (methods.length > 1) throw new Error("unexpected request after invalid cursor");
        return new Response(null, { headers: { "x-imggen2-event-cursor": cursor } });
      });
      await assert.rejects(sseModule.openSse(`${serverBase}/api/events`), { message: "SSE_INVALID_EVENT_CURSOR" });
      assert.deepEqual(methods, ["GET"]); assert.equal(signal?.aborted, true);
    });
  }
});
