import { z } from "zod";

const optional = (flag: string, value: unknown) => value === undefined ? [] : [flag, String(value)];
const text = z.string().trim().min(1);
const generatedVideo = text.regex(/^[^/\\]+\.mp4$/i).refine((value) => !value.includes(".."), "Use a generated mp4 filename");
const buildShape = {
  message: text.describe("User intent to refine"),
  backend: z.enum(["oauth", "grok"]).default("oauth").describe("Connected account only; API and auto fallback are excluded"),
  model: text.optional(),
  language: z.enum(["ko", "en", "both"]).optional(),
  refs: z.array(text).max(8).optional().describe("Local image paths readable by the MCP process"),
};
const vectorShape = {
  source: text.describe("Generated image relative path; stored SVG is returned by the server"),
  preset: z.enum(["auto", "flat", "detailed", "mono"]).optional(),
  colorPrecision: z.number().int().min(1).max(8).optional(),
  filterSpeckle: z.number().int().min(0).max(128).optional(),
  cornerThreshold: z.number().int().min(0).max(180).optional(),
  name: text.optional(),
  folderId: text.optional(),
};
type Args<S extends z.ZodRawShape> = z.infer<z.ZodObject<S>>;

/** Additive CLI adapters; callTool preserves the CLI envelope as structuredContent. */
export const MCP_MORE_TOOLS = {
  heituz_prompt_build: {
    description: "Refine a prompt through prompt build and /api/prompt-builder/chat using a connected ChatGPT or Grok account. Defaults to oauth, never auto or API credit fallback. Uses the account's limits. Returns the builder message and backend metadata.",
    shape: buildShape,
    toArgs: (a: Args<typeof buildShape>) => ["prompt", "build", "--json", "--message", a.message,
      "--backend", a.backend ?? "oauth", ...optional("--model", a.model), ...optional("--language", a.language),
      ...(a.refs ?? []).flatMap((ref) => ["--ref", ref])],
  },
  heituz_metadata: {
    description: "Read embedded metadata via metadata and /api/metadata/read. file is a local image path or @last; the MCP process must be able to read it. Does not generate.",
    shape: { file: text },
    toArgs: (a: { file: string }) => ["metadata", "--json", "--", a.file],
  },
  heituz_result_prompt: {
    description: "Read a stored result's prompt and history fields through show. Optional metadata reads embedded image metadata when the MCP process can read the stored file; unavailable metadata is null. filename accepts @last.",
    shape: { filename: text, metadata: z.boolean().optional() },
    toArgs: (a: { filename: string; metadata?: boolean }) => ["show", "--json", ...(a.metadata ? ["--metadata"] : []), "--", a.filename],
  },
  heituz_vectorize: {
    description: "Trace a generated raster into SVG and save it to the library through vectorize --save and /api/assets/derived. Local server processing, no AI credits. Returns the stored asset/filePath; source is a generated relative path.",
    shape: vectorShape,
    toArgs: (a: Args<typeof vectorShape>) => ["vectorize", "--save", "--json", ...optional("--preset", a.preset),
      ...optional("--color-precision", a.colorPrecision), ...optional("--filter-speckle", a.filterSpeckle),
      ...optional("--corner-threshold", a.cornerThreshold), ...optional("--name", a.name),
      ...optional("--folder-id", a.folderId), "--", a.source],
  },
  heituz_video_frame: {
    description: "Extract one video frame through video frame and /api/video/frame (server ffmpeg required). A readable local video is uploaded; otherwise file is a generated filename. Omitted position extracts the last frame. Saves to out on the MCP machine. This CLI returns a text receipt, exposed as structuredContent.text rather than a JSON file manifest.",
    shape: { file: text, out: text, position: z.string().regex(/^\d+(\.\d+)?$/).optional().describe("Exact non-negative seconds, e.g. 0 or 1.25; omitted = last frame") },
    toArgs: (a: { file: string; out: string; position?: string }) => ["video", "frame", "--out", a.out,
      ...(a.position === undefined ? ["--last"] : ["--position", a.position]), "--", a.file],
  },
  heituz_video_analyze: {
    description: "Analyze first and last frames of a generated mp4 through video analyze and /api/video/analyze. Uses the connected Grok account's vision model and account limits, with no API provider override. Returns analysis/model/method.",
    shape: { file: generatedVideo },
    toArgs: (a: { file: string }) => ["video", "analyze", "--json", "--", a.file],
  },
  heituz_history_import: {
    description: "Import a local image into the server library through history import and /api/history/import-local. file must be readable by the MCP process. Does not generate or use credits.",
    shape: { file: text },
    toArgs: (a: { file: string }) => ["history", "import", "--json", "--", a.file],
  },
} as const;
