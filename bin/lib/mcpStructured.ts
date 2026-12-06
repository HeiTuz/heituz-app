import { isAbsolute } from "node:path";
import { z } from "zod";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { CliRunner } from "./mcpServerTools.js";
import { retryAdvice, stepCause, type FailureContext } from "./mcpFailure.js";
import { MAX_THUMBNAILS, thumbnailsOf, type ImageContent } from "./mcpThumbnails.js";

const object = z.record(z.string(), z.unknown());
/** The text is the legacy wire contract: parse it without ever reserializing it. */
export function withStructuredContent(result: CallToolResult, failure: FailureContext = {}): CallToolResult {
  const first = result.content[0];
  const text = first?.type === "text" ? first.text : "";
  let value: Record<string, unknown>;
  try {
    value = object.parse(JSON.parse(text));
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof z.ZodError)) throw error;
    value = { text };
  }
  const structuredContent = { ...value, ...result.structuredContent };
  if (result.isError) {
    // A failed run has no code of its own: the reason code of the step that failed is the real cause.
    const cause = stepCause(structuredContent);
    structuredContent.ok = false;
    structuredContent.code = typeof structuredContent.code === "string" ? structuredContent.code
      : text.startsWith(`MCP error ${ErrorCode.InvalidParams}:`) ? "MCP_PARAMETER_INVALID" : cause?.code ?? "REQUEST_FAILED";
    structuredContent.message = typeof structuredContent.message === "string" ? structuredContent.message
      : typeof structuredContent.error === "string" ? structuredContent.error : cause?.reason ?? text;
    if (typeof structuredContent.exitCode !== "number" && failure.exitCode !== undefined) structuredContent.exitCode = failure.exitCode;
    if (typeof structuredContent.retry !== "string") structuredContent.retry = retryAdvice(String(structuredContent.code), structuredContent, failure);
  }
  return { ...result, structuredContent };
}

const storedFile = z.object({ filename: z.string(), path: z.string().nullable().optional() }).passthrough();

/** Render individually so a skipped file cannot shift the following preview's identity. */
export async function runPreviews(stdout: string) {
  const parsed = z.object({ files: z.array(storedFile).optional() }).parse(JSON.parse(stdout));
  const images: ImageContent[] = [];
  const previews: Record<string, unknown>[] = [];
  let eligible = 0;
  for (const file of parsed.files ?? []) {
    const path = file.path;
    const reason = !path || !isAbsolute(path) ? "path_unavailable" : eligible++ >= MAX_THUMBNAILS ? "preview_limit" : null;
    const image = reason || typeof path !== "string" ? undefined : (await thumbnailsOf([path]))[0];
    previews.push({ filename: file.filename, path: path ?? null,
      ...(image ? { status: "delivered", contentIndex: images.length + 1, mimeType: image.mimeType }
        : { status: "omitted", reason: reason ?? "unreadable_or_unsupported" }) });
    if (image) images.push(image);
  }
  return { images, previews };
}

const resultFile = z.object({ filename: z.string() }).passthrough();
const attempt = z.object({ state: z.string(), results: z.array(resultFile).optional(), result: resultFile.nullable().optional(),
  resultText: z.string().nullable().optional() });
const step = z.object({ nodeId: z.string(), nodeType: z.string(), resultText: z.string().nullable().optional(),
  attempts: z.array(attempt) });

/** workflow status flattens the ledger; run status retains node and MPW provenance. Reads only. */
export async function runDetails(run: CliRunner, input: Record<string, unknown>, signal?: AbortSignal) {
  try {
    const { stdout } = await run(["run", "status", "--json", "--", String(input.id)], signal ? { signal } : {});
    const { run: view } = z.object({ run: z.object({ steps: z.array(step) }) }).parse(JSON.parse(stdout));
    const nodeResults = view.steps.map((entry) => ({ nodeId: entry.nodeId, files: entry.attempts
      .filter((item) => item.state === "succeeded")
      .flatMap((item) => item.results?.length ? item.results : item.result ? [item.result] : []) }));
    const mpwOutputs = view.steps.filter((entry) => entry.nodeType === "mpw.enhance").map((entry) => ({
      nodeId: entry.nodeId, text: entry.resultText ?? entry.attempts.filter((item) => item.state === "succeeded")
        .map((item) => item.resultText).filter((text) => typeof text === "string" && text !== "").at(-1) ?? null,
    }));
    return { nodeResults, mpwOutputs };
  } catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof Error)) throw error;
    return { detailsError: { code: "REQUEST_FAILED", message: error.message } };
  }
}
