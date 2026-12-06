import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Distribution = "product" | "development";

export const MARKER_NAMESPACE = "imggen2";
export const MARKER_KEY = "distribution";

export function readDistribution(rootDir: string, env: NodeJS.ProcessEnv = process.env): Distribution {
  // Set by the desktop while its development-features switch is off; it only narrows, so a product marker is never lowered.
  if (env.IMGGEN2_PRODUCT_BOUNDARY === "1") return "product";
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8"));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const noManifest = code === "ENOENT" || code === "ENOTDIR";
    return noManifest ? "development" : "product";
  }
  const namespace = manifest && typeof manifest === "object" ? (manifest as Record<string, unknown>)[MARKER_NAMESPACE] : undefined;
  const marker = namespace && typeof namespace === "object" ? (namespace as Record<string, unknown>)[MARKER_KEY] : undefined;
  return marker === undefined || marker === "development" ? "development" : "product";
}

export interface DistributionHolder {
  distribution?: Distribution | undefined;
  cloudSession?: { loggedIn(): boolean } | undefined;
  cloudPort?: unknown;
}

export function cloudFalAvailable(ctx: DistributionHolder | null | undefined): boolean {
  return Boolean(ctx?.cloudPort && ctx.cloudSession?.loggedIn());
}

export function isProductBuild(ctx: DistributionHolder | null | undefined): boolean {
  return ctx?.distribution === "product";
}

export type ProductBoundaryCode =
  | "PRODUCT_OUTBOUND_MCP_UNAVAILABLE"
  | "PRODUCT_BYOK_UNAVAILABLE"
  | "PRODUCT_LANE_UNAVAILABLE"
  | "PRODUCT_VIDEO_UNAVAILABLE"
  | "PRODUCT_CREDIT_UNAVAILABLE";

export interface ProductBoundaryVerdict { readonly status: 409; readonly code: ProductBoundaryCode; readonly message: string }

const refuse = (code: ProductBoundaryCode, message: string): ProductBoundaryVerdict => ({ status: 409, code, message });

export const PRODUCT_IMAGE_LANES: ReadonlySet<string> = new Set(["oauth", "grok"]);
export const PRODUCT_VIDEO_LANES: ReadonlySet<string> = new Set(["grok"]);
export const BYOK_LANES: ReadonlySet<string> = new Set(["api", "grok-api", "gemini-api", "atlascloud", "minimax", "nai"]);
export const CREDIT_LANE = "fal";

export type LaneKind = "image" | "video";

function shownLane(lane: string): string {
  return /^[A-Za-z0-9._-]{1,40}$/.test(lane) ? lane : "requested";
}

export function productLaneVerdict(ctx: DistributionHolder | null | undefined, lane: unknown, kind: LaneKind): ProductBoundaryVerdict | null {
  if (!isProductBuild(ctx)) return null;
  // "auto" is the default of the generate route; images resolve it to the ChatGPT subscription lane
  // and video resolves it to the Grok subscription lane.
  const id = typeof lane === "string" && lane && lane !== "auto" ? lane : kind === "video" ? "grok" : "oauth";
  if (kind === "video") {
    if (PRODUCT_VIDEO_LANES.has(id)) return null;
    return id === CREDIT_LANE
      ? refuse("PRODUCT_CREDIT_UNAVAILABLE", "Video generation with HeiTuz credits is not available yet.")
      : refuse("PRODUCT_VIDEO_UNAVAILABLE", "Video generation is available through your Grok subscription only in this build.");
  }
  if (PRODUCT_IMAGE_LANES.has(id)) return null;
  if (id === CREDIT_LANE) return cloudFalAvailable(ctx) ? null
    : refuse("PRODUCT_CREDIT_UNAVAILABLE", "Image generation with HeiTuz credits is not available yet.");
  if (BYOK_LANES.has(id)) return refuse("PRODUCT_BYOK_UNAVAILABLE", "The " + shownLane(id) + " lane needs your own API key, which this build does not use.");
  return refuse("PRODUCT_LANE_UNAVAILABLE", "The " + shownLane(id) + " lane is a development path and is not available in this build.");
}

export function productBoundaryError(verdict: ProductBoundaryVerdict): Error & { status: number; code: string } {
  return Object.assign(new Error(verdict.message), { status: verdict.status, code: verdict.code });
}

export function assertProductLane(ctx: DistributionHolder | null | undefined, lane: unknown, kind: LaneKind): void {
  const verdict = productLaneVerdict(ctx, lane, kind);
  if (verdict) throw productBoundaryError(verdict);
}

export interface BoundaryRequest { method: string; path: string; body?: unknown }
export interface RouteRefusal { verdict: ProductBoundaryVerdict; shape: "nested" | "flat" }

const READ_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);
const MCP_READ_ONLY_PATHS = /^\/api\/mcp\/providers(?:\/[^/]+\/status)?$/;
const VIDEO_SUBMISSION_PATHS: ReadonlySet<string> = new Set(["/api/video/generate", "/api/video/edit", "/api/video/extend", "/api/video/extend/native"]);
const PRODUCT_ONLY: DistributionHolder = { distribution: "product" };

function providerOf(body: unknown): unknown {
  return body && typeof body === "object" ? (body as { provider?: unknown }).provider : undefined;
}

function normalizedPath(rawPath: string): string {
  return rawPath.toLowerCase().replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
}

export function productRouteVerdict(req: BoundaryRequest): RouteRefusal | null {
  const path = normalizedPath(req.path);
  const method = req.method.toUpperCase();
  if (path === "/api/mcp" || path.startsWith("/api/mcp/")) {
    if ((method === "GET" || method === "HEAD") && MCP_READ_ONLY_PATHS.test(path)) return null;
    return { shape: "nested", verdict: refuse("PRODUCT_OUTBOUND_MCP_UNAVAILABLE", "Direct connections to outside generation services (Runway, Higgsfield) are not part of this build.") };
  }
  if (path === "/api/keys" || path.startsWith("/api/keys/")) {
    if (READ_METHODS.has(method) || method === "DELETE") return null;
    return { shape: "flat", verdict: refuse("PRODUCT_BYOK_UNAVAILABLE", "Your own API keys are not stored or used in this build. Sign in with ChatGPT or Grok, or use HeiTuz credits.") };
  }
  if (VIDEO_SUBMISSION_PATHS.has(path) && !READ_METHODS.has(method)) {
    const verdict = productLaneVerdict(PRODUCT_ONLY, providerOf(req.body), "video");
    return verdict ? { shape: "flat", verdict } : null;
  }
  return null;
}
