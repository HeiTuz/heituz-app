import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import {
  BYOK_LANES, CREDIT_LANE, MARKER_KEY, MARKER_NAMESPACE, PRODUCT_IMAGE_LANES,
  assertProductLane, productLaneVerdict, productRouteVerdict, readDistribution,
} from "../lib/productBoundary.ts";
import { REGISTRY } from "../lib/providers/registry.ts";
import { PRODUCT_EXCLUDED_LANES } from "../ui/src/lib/modelRowChips.ts";
import verifyProductBuild, { PRODUCT_MARKER, packagedDistribution } from "../desktop/build/verify-product-build.mjs";
import afterPack from "../desktop/build/after-pack.mjs";
import { packagedAppDir } from "../desktop/build/verify-bundled-deps.mjs";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const PRODUCT = { distribution: "product" } as const;
const DEVELOPMENT = { distribution: "development" } as const;

async function rootWith(manifest: string | null): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "imggen2-distribution-"));
  if (manifest !== null) await writeFile(join(dir, "package.json"), manifest);
  return dir;
}

function deepAssign(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  for (const [key, value] of Object.entries(source)) {
    const current = target[key];
    if (value && typeof value === "object" && !Array.isArray(value) && current && typeof current === "object") {
      deepAssign(current as Record<string, unknown>, value as Record<string, unknown>);
    } else target[key] = value;
  }
  return target;
}

describe("distribution marker", () => {
  it("is product only when the app root package.json carries imggen2.distribution=product", async () => {
    assert.equal(readDistribution(await rootWith(JSON.stringify({ name: "x", imggen2: { distribution: "product" } }))), "product");
    assert.equal(readDistribution(await rootWith(JSON.stringify({ name: "x" }))), "development");
    assert.equal(readDistribution(await rootWith(JSON.stringify({ imggen2: { distribution: "development" } }))), "development");
    assert.equal(readDistribution(await rootWith(JSON.stringify({ imggen2: {} }))), "development");
  });

  it("IMGGEN2_PRODUCT_BOUNDARY=1 narrows to product and nothing lowers a product marker", async () => {
    const bare = await rootWith(JSON.stringify({ name: "x" }));
    assert.equal(readDistribution(bare, { IMGGEN2_PRODUCT_BOUNDARY: "1" }), "product");
    for (const value of ["0", "true", undefined]) assert.equal(readDistribution(bare, { IMGGEN2_PRODUCT_BOUNDARY: value }), "development");
    const product = await rootWith(JSON.stringify({ imggen2: { distribution: "product" } }));
    for (const env of [{}, { IMGGEN2_PRODUCT_BOUNDARY: "0" }]) assert.equal(readDistribution(product, env), "product");
  });

  it("treats a missing manifest as no installed app and an unreadable or unknown marker as the product", async () => {
    assert.equal(readDistribution(await rootWith(null)), "development");
    assert.equal(readDistribution(await rootWith("{ not json")), "product");
    assert.equal(readDistribution(await rootWith(JSON.stringify({ imggen2: { distribution: "anything-else" } }))), "product");
  });

  it("leaves the source checkout in development, so fixtures and approved fal development checks keep working", () => {
    assert.equal(readDistribution(REPO_ROOT), "development");
    assert.equal(JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")).imggen2, undefined);
  });

  it("ignores IMGGEN2_DEV: the log level setting can neither make nor lift a product", async () => {
    const previous = process.env.IMGGEN2_DEV;
    process.env.IMGGEN2_DEV = "1";
    try {
      assert.equal(readDistribution(await rootWith(JSON.stringify({ imggen2: { distribution: "product" } }))), "product");
      assert.equal(readDistribution(REPO_ROOT), "development");
      assert.equal(productLaneVerdict(PRODUCT, "api", "image")?.code, "PRODUCT_BYOK_UNAVAILABLE");
      assert.equal(productRouteVerdict({ method: "POST", path: "/api/mcp/generate" })?.verdict.code, "PRODUCT_OUTBOUND_MCP_UNAVAILABLE");
    } finally {
      if (previous === undefined) delete process.env.IMGGEN2_DEV; else process.env.IMGGEN2_DEV = previous;
    }
  });
});

describe("lane verdicts", () => {
  const BLOCKED_IMAGE_LANES: Record<string, string> = {
    api: "PRODUCT_BYOK_UNAVAILABLE", "grok-api": "PRODUCT_BYOK_UNAVAILABLE", "gemini-api": "PRODUCT_BYOK_UNAVAILABLE",
    atlascloud: "PRODUCT_BYOK_UNAVAILABLE", minimax: "PRODUCT_BYOK_UNAVAILABLE", nai: "PRODUCT_BYOK_UNAVAILABLE",
    agy: "PRODUCT_LANE_UNAVAILABLE", kie: "PRODUCT_LANE_UNAVAILABLE", comfy: "PRODUCT_LANE_UNAVAILABLE",
    fal: "PRODUCT_CREDIT_UNAVAILABLE",
  };

  it("lets a product run images only on the ChatGPT and Grok subscriptions", () => {
    for (const lane of ["oauth", "grok", "auto", undefined, null, ""]) assert.equal(productLaneVerdict(PRODUCT, lane, "image"), null, String(lane));
    for (const [lane, code] of Object.entries(BLOCKED_IMAGE_LANES)) {
      const verdict = productLaneVerdict(PRODUCT, lane, "image");
      assert.equal(verdict?.code, code, lane);
      assert.equal(verdict?.status, 409, lane);
    }
    assert.equal(productLaneVerdict(PRODUCT, "somewhere-new", "image")?.code, "PRODUCT_LANE_UNAVAILABLE");
  });

  it("lets a product run video on the Grok subscription, by name or as the default, and closes every other lane", () => {
    for (const lane of ["grok", "auto", undefined, null, ""]) assert.equal(productLaneVerdict(PRODUCT, lane, "video"), null, String(lane));
    for (const lane of ["grok-api", "comfy", "agy", "somewhere-new"]) {
      assert.equal(productLaneVerdict(PRODUCT, lane, "video")?.code, "PRODUCT_VIDEO_UNAVAILABLE", lane);
    }
    assert.equal(productLaneVerdict(PRODUCT, "fal", "video")?.code, "PRODUCT_CREDIT_UNAVAILABLE");
  });

  it("changes nothing in development or without a distribution", () => {
    for (const holder of [DEVELOPMENT, {}, null, undefined]) {
      for (const lane of [...Object.keys(BLOCKED_IMAGE_LANES), "oauth", "grok"]) {
        assert.equal(productLaneVerdict(holder, lane, "image"), null);
        assert.equal(productLaneVerdict(holder, lane, "video"), null);
      }
    }
  });

  it("throws the verdict as an error with its status and code where no response can be sent", () => {
    assert.throws(() => assertProductLane(PRODUCT, "grok-api", "video"), { status: 409, code: "PRODUCT_VIDEO_UNAVAILABLE" });
    assert.throws(() => assertProductLane(PRODUCT, "fal", "video"), { status: 409, code: "PRODUCT_CREDIT_UNAVAILABLE" });
    assert.doesNotThrow(() => assertProductLane(PRODUCT, "grok", "video"));
    assert.doesNotThrow(() => assertProductLane(PRODUCT, "oauth", "image"));
    assert.doesNotThrow(() => assertProductLane(DEVELOPMENT, "grok", "video"));
  });

  it("classifies every registry lane, and the lanes the product UI hides are refused here too", () => {
    const classified = new Set<string>([...PRODUCT_IMAGE_LANES, ...BYOK_LANES, CREDIT_LANE, "agy", "kie", "comfy"]);
    for (const entry of REGISTRY) assert.ok(classified.has(entry.id), "registry lane " + entry.id + " has no product decision");
    for (const lane of PRODUCT_EXCLUDED_LANES) assert.notEqual(productLaneVerdict(PRODUCT, lane, "image"), null, lane);
    for (const lane of PRODUCT_IMAGE_LANES) assert.equal(PRODUCT_EXCLUDED_LANES.has(lane), false, lane);
  });
});

describe("route verdicts", () => {
  const OUTBOUND = [
    ["POST", "/api/mcp/providers/runway/connect"], ["POST", "/api/mcp/providers/higgsfield/refresh"],
    ["DELETE", "/api/mcp/providers/runway/connection"], ["GET", "/api/mcp/oauth/callback"],
    ["GET", "/api/mcp/providers/runway/models"], ["POST", "/api/mcp/generate"], ["POST", "/api/mcp/media-action"],
    ["POST", "/api/mcp/multishot"], ["POST", "/api/mcp/tasks/abc/recover"], ["POST", "/api/mcp/temp-references"],
    ["POST", "/API/MCP/Generate/"], ["POST", "/api//mcp/generate"], ["GET", "/api/mcp/providers/runway/status/extra"],
  ] as const;

  it("refuses the outbound MCP routes in the error shape the mcp routes use", () => {
    for (const [method, path] of OUTBOUND) {
      const refusal = productRouteVerdict({ method, path });
      assert.equal(refusal?.verdict.code, "PRODUCT_OUTBOUND_MCP_UNAVAILABLE", method + " " + path);
      assert.equal(refusal?.shape, "nested", path);
    }
  });

  it("refuses key storage and keeps key status and key removal", () => {
    for (const method of ["PUT", "POST", "PATCH"]) {
      assert.equal(productRouteVerdict({ method, path: "/api/keys/openai" })?.verdict.code, "PRODUCT_BYOK_UNAVAILABLE", method);
    }
    assert.equal(productRouteVerdict({ method: "PUT", path: "/api/keys/vertex" })?.shape, "flat");
    assert.equal(productRouteVerdict({ method: "PUT", path: "/api/keys/gemini-auth-mode" })?.verdict.status, 409);
    assert.equal(productRouteVerdict({ method: "GET", path: "/api/keys/status" }), null);
    assert.equal(productRouteVerdict({ method: "DELETE", path: "/api/keys/openai" }), null);
  });

  it("lets the four video submissions through on the Grok subscription and refuses every other provider by name", () => {
    const submissions = ["/api/video/generate", "/api/video/edit", "/api/video/extend", "/api/video/extend/native", "/API/Video/Generate/"];
    for (const path of submissions) {
      for (const body of [{}, { provider: "grok" }, { provider: "auto" }, { provider: 7 }, undefined]) {
        assert.equal(productRouteVerdict({ method: "POST", path, body }), null, path + " " + JSON.stringify(body));
      }
      assert.equal(productRouteVerdict({ method: "POST", path, body: { provider: "grok-api" } })?.verdict.code, "PRODUCT_VIDEO_UNAVAILABLE", path);
      assert.equal(productRouteVerdict({ method: "POST", path, body: { provider: "comfy" } })?.verdict.code, "PRODUCT_VIDEO_UNAVAILABLE", path);
      assert.equal(productRouteVerdict({ method: "POST", path, body: { provider: "fal", expectedPlanHash: "h", requestId: "r" } })?.verdict.code, "PRODUCT_CREDIT_UNAVAILABLE", path);
    }
  });

  it("lets through everything that only reads, looks up, cancels or quotes, so no earlier result is lost", () => {
    const open = [
      ["POST", "/api/video/fal/quote"], ["GET", "/api/video/fal/jobs/abc"], ["POST", "/api/video/fal/jobs/abc/lookup"],
      ["POST", "/api/video/fal/jobs/abc/cancel"], ["POST", "/api/video/frame"], ["GET", "/api/video/frame"],
      ["POST", "/api/video/keying"], ["POST", "/api/video/analyze"], ["GET", "/generated/a.mp4"], ["GET", "/api/inflight"],
      ["DELETE", "/api/inflight/abc"], ["GET", "/api/history"], ["GET", "/api/health"], ["POST", "/api/generate"],
      ["POST", "/api/edit"], ["POST", "/api/multimode"], ["GET", "/api/mcp/providers"], ["HEAD", "/api/mcp/providers"],
      ["GET", "/api/mcp/providers/runway/status"], ["GET", "/api/video/generate"],
    ] as const;
    for (const [method, path] of open) assert.equal(productRouteVerdict({ method, path, body: { provider: "fal" } }), null, method + " " + path);
  });
});

describe("packaging marker", () => {
  const layout = async (manifest: Record<string, unknown>) => {
    const outDir = await mkdtemp(join(tmpdir(), "imggen2-packaged-"));
    const context = { electronPlatformName: "linux", appOutDir: outDir, packager: { appInfo: { productFilename: "HeiTuz" } } };
    const appDir = packagedAppDir(context);
    await mkdir(appDir, { recursive: true });
    await writeFile(join(appDir, "package.json"), JSON.stringify(manifest));
    return { context, appDir };
  };

  it("keeps the packaging marker and the server reader on the same key", () => {
    assert.deepEqual(PRODUCT_MARKER, { namespace: MARKER_NAMESPACE, key: MARKER_KEY, value: "product" });
  });

  it("writes the marker into the packaged package.json through electron-builder extraMetadata, and the server reads it back", async () => {
    const builder = parse(readFileSync(join(REPO_ROOT, "desktop", "electron-builder.yml"), "utf8")) as { extraMetadata: Record<string, unknown> };
    assert.deepEqual(builder.extraMetadata.imggen2, { distribution: "product" });
    assert.equal(builder.extraMetadata.main, "desktop/main.mjs");
    const source = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as Record<string, unknown>;
    const packaged = deepAssign(structuredClone(source), builder.extraMetadata);
    const { context, appDir } = await layout(packaged);
    assert.equal(packagedDistribution(appDir), "product");
    assert.equal(readDistribution(appDir), "product");
    assert.equal(packaged.main, "desktop/main.mjs");
    assert.doesNotThrow(() => verifyProductBuild(context));
  });

  it("fails the package when the marker is missing, before anything is signed", async () => {
    const { context } = await layout({ name: "imggen2", dependencies: {} });
    assert.throws(() => verifyProductBuild(context), /\[product-build\] packaged package\.json lacks imggen2\.distribution=product/);
    await assert.rejects(afterPack(context), /\[product-build\] packaged package\.json lacks imggen2\.distribution=product/);
  });

  it("checks the packaged marker against the requested edition, which defaults to the product", async () => {
    const development = await layout({ imggen2: { distribution: "development" } });
    const product = await layout({ imggen2: { distribution: "product" } });
    const asked = { IMGGEN2_BUILD_DISTRIBUTION: "development" };
    assert.doesNotThrow(() => verifyProductBuild(development.context, asked));
    assert.throws(() => verifyProductBuild(product.context, asked), /lacks imggen2\.distribution=development/);
    assert.throws(() => verifyProductBuild(development.context, {}), /lacks imggen2\.distribution=product/);
  });
});
